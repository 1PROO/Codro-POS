import type { DbConnection } from '@codro/db';
import type { SafeUser } from '@codro/shared';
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

describe('IDOR & multi-store tenant isolation', () => {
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

  it('prevents cashier from reading another user summary via IDOR and isolates stores', async () => {
    const storeA = await seedStore(conn.db, 'متجر أ', 'Store A');
    const storeB = await seedStore(conn.db, 'متجر ب', 'Store B');

    const ownerA = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'owner_a',
      fullName: 'Owner A',
      role: 'owner',
      password: 'Password123!',
    });
    const cashierA1 = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a1',
      fullName: 'Cashier A1',
      role: 'cashier',
      password: 'Password123!',
    });
    const cashierA2 = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a2',
      fullName: 'Cashier A2',
      role: 'cashier',
      password: 'Password123!',
    });
    const cashierB1 = await seedUser(conn.db, {
      storeId: storeB.id,
      username: 'cashier_b1',
      fullName: 'Cashier B1',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);

    const cashierCookie = (await loginAs(app, 'cashier_a1', 'Password123!'))
      .cookie;
    const ownerACookie = (await loginAs(app, 'owner_a', 'Password123!')).cookie;

    // Cashier can read own summary
    const ownRes = await app.request(
      `/api/probes/users/${cashierA1.id}/summary`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(ownRes.status).toBe(200);

    // Cashier probing sibling cashier or owner in same store gets 404
    const siblingRes = await app.request(
      `/api/probes/users/${cashierA2.id}/summary`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(siblingRes.status).toBe(404);

    const ownerSummaryRes = await app.request(
      `/api/probes/users/${ownerA.id}/summary`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(ownerSummaryRes.status).toBe(404);

    // Store A owner only sees Store A users
    const listRes = await app.request(
      '/api/users',
      { headers: { Cookie: ownerACookie } },
      makeBindings(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { users: SafeUser[] };
    expect(listBody.users.every((u) => u.storeId === storeA.id)).toBe(true);
    expect(listBody.users.some((u) => u.id === cashierB1.id)).toBe(false);

    // Store A owner cannot inspect or modify Store B user
    const foreignProbe = await app.request(
      `/api/probes/users/${cashierB1.id}/summary`,
      { headers: { Cookie: ownerACookie } },
      makeBindings(),
    );
    expect(foreignProbe.status).toBe(404);

    const foreignPatch = await app.request(
      `/api/users/${cashierB1.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerACookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isActive: false }),
      },
      makeBindings(),
    );
    expect(foreignPatch.status).toBe(404);
  });
});
