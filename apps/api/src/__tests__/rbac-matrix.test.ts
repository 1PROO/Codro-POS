import type { DbConnection } from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('RBAC role matrix across all routes', () => {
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

  it('enforces exact role permissions for every endpoint x every role (+ unauthenticated)', async () => {
    const store = await seedStore(conn.db);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
      password: 'Password123!',
    });
    const manager = await seedUser(conn.db, {
      storeId: store.id,
      username: 'manager1',
      fullName: 'Manager',
      role: 'manager',
      password: 'Password123!',
    });
    const cashier = await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier1',
      fullName: 'Cashier',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);

    const ownerCookie = (await loginAs(app, 'owner1', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager1', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;

    const req = async (
      method: string,
      path: string,
      cookie?: string,
      body?: unknown,
    ) =>
      app.request(
        path,
        {
          method,
          headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        makeBindings(),
      );

    // GET /api/health (public)
    expect((await req('GET', '/api/health')).status).toBe(200);

    // GET /api/me
    expect((await req('GET', '/api/me')).status).toBe(401);
    expect((await req('GET', '/api/me', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/me', managerCookie)).status).toBe(200);
    expect((await req('GET', '/api/me', cashierCookie)).status).toBe(200);

    // GET /api/users (owner only)
    expect((await req('GET', '/api/users')).status).toBe(401);
    expect((await req('GET', '/api/users', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/users', managerCookie)).status).toBe(403);
    expect((await req('GET', '/api/users', cashierCookie)).status).toBe(403);

    // POST /api/users (owner only)
    const createPayload = {
      username: 'new_cashier',
      fullName: 'New Cashier',
      role: 'cashier',
      password: 'Password123!',
    };
    expect(
      (await req('POST', '/api/users', undefined, createPayload)).status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/users', managerCookie, createPayload)).status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/users', cashierCookie, createPayload)).status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/users', ownerCookie, createPayload)).status,
    ).toBe(201);

    // PATCH /api/users/:id (owner only)
    const patchPayload = { fullName: 'Updated Cashier' };
    expect(
      (await req('PATCH', `/api/users/${cashier.id}`, undefined, patchPayload))
        .status,
    ).toBe(401);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          managerCookie,
          patchPayload,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          cashierCookie,
          patchPayload,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          ownerCookie,
          patchPayload,
        )
      ).status,
    ).toBe(200);

    // GET /api/probes/manager-only (owner | manager)
    expect((await req('GET', '/api/probes/manager-only')).status).toBe(401);
    expect(
      (await req('GET', '/api/probes/manager-only', ownerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/probes/manager-only', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/probes/manager-only', cashierCookie)).status,
    ).toBe(403);

    // GET /api/probes/users/:userId/summary (owner | manager | self-cashier)
    expect(
      (await req('GET', `/api/probes/users/${owner.id}/summary`)).status,
    ).toBe(401);
    expect(
      (await req('GET', `/api/probes/users/${cashier.id}/summary`, ownerCookie))
        .status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${cashier.id}/summary`,
          managerCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${cashier.id}/summary`,
          cashierCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${manager.id}/summary`,
          cashierCookie,
        )
      ).status,
    ).toBe(404);

    // POST /api/auth/logout
    expect((await req('POST', '/api/auth/logout')).status).toBe(401);
    expect((await req('POST', '/api/auth/logout', cashierCookie)).status).toBe(
      200,
    );
    expect((await req('POST', '/api/auth/logout', managerCookie)).status).toBe(
      200,
    );
    expect((await req('POST', '/api/auth/logout', ownerCookie)).status).toBe(
      200,
    );
  });
});
