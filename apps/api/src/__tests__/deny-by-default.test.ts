import type { DbConnection } from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getExpectedRoutePolicies } from '../middleware/rbac.ts';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('deny-by-default RBAC & production probe exclusion', () => {
  let conn: DbConnection;

  beforeAll(() => {
    conn = createTestDbConnection();
  });

  beforeEach(async () => {
    await truncateAllTables(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('requires every registered concrete route in test mode to declare an explicit policy', () => {
    const { app, registeredPolicies, env } = createTestApp(conn.db, {
      NODE_ENV: 'test',
    });
    const expected = getExpectedRoutePolicies(env.NODE_ENV);

    const concreteRoutes = app.routes.filter(
      (r) => !(r.method === 'ALL' && r.path === '/api/*'),
    );

    const routeKeys = new Set(
      concreteRoutes.map((r) => `${r.method.toUpperCase()} ${r.path}`),
    );

    expect([...routeKeys].sort()).toEqual(Object.keys(expected).sort());

    for (const key of routeKeys) {
      const policy = registeredPolicies.get(key);
      expect(policy).toBeDefined();
      if (policy?.access === 'authenticated') {
        expect(policy.roles.length).toBeGreaterThan(0);
      }
    }
  });

  it('rejects any route added without a registered policy at runtime (403 POLICY_MISSING)', async () => {
    const { app } = createTestApp(conn.db);
    let handlerExecuted = false;

    app.get('/api/unprotected-oops', (c) => {
      handlerExecuted = true;
      return c.json({ leaked: true });
    });

    const res = await app.request(
      '/api/unprotected-oops',
      { method: 'GET' },
      makeBindings(),
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('POLICY_MISSING');
    expect(handlerExecuted).toBe(false);
  });

  it('does NOT register /api/probes/* routes when NODE_ENV is production', async () => {
    const store = await seedStore(conn.db);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'prod_owner',
      fullName: 'Prod Owner',
      role: 'owner',
      password: 'Password123!',
    });

    const { app, registeredPolicies } = createTestApp(conn.db, {
      NODE_ENV: 'production',
    });

    const probeRoutes = app.routes.filter((r) =>
      r.path.startsWith('/api/probes'),
    );
    expect(probeRoutes).toHaveLength(0);
    expect(
      [...registeredPolicies.keys()].some((k) => k.includes('/api/probes')),
    ).toBe(false);

    const { cookie } = await loginAs(app, 'prod_owner', 'Password123!');

    const managerProbe = await app.request(
      '/api/probes/manager-only',
      { method: 'GET', headers: { Cookie: cookie } },
      makeBindings(),
    );
    expect(managerProbe.status).toBe(404);

    const userProbe = await app.request(
      `/api/probes/users/${owner.id}/summary`,
      { method: 'GET', headers: { Cookie: cookie } },
      makeBindings(),
    );
    expect(userProbe.status).toBe(404);
  });
});
