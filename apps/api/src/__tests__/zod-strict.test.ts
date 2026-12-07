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

describe('zod .strict() unknown field rejection', () => {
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

  it('rejects extra fields on login, create user, and patch user with 400 VALIDATION_ERROR', async () => {
    const store = await seedStore(conn.db);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);

    const badLogin = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'owner1',
          password: 'Password123!',
          extraField: true,
        }),
      },
      makeBindings(),
    );
    expect(badLogin.status).toBe(400);
    expect(
      ((await badLogin.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    const { cookie } = await loginAs(app, 'owner1', 'Password123!');

    const badCreate = await app.request(
      '/api/users',
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          username: 'cashier_x',
          fullName: 'Cashier X',
          role: 'cashier',
          password: 'Password123!',
          storeId: store.id,
        }),
      },
      makeBindings(),
    );
    expect(badCreate.status).toBe(400);
    expect(
      ((await badCreate.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    const badPatch = await app.request(
      `/api/users/${owner.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'New Name',
          deletedAt: null,
        }),
      },
      makeBindings(),
    );
    expect(badPatch.status).toBe(400);
    expect(
      ((await badPatch.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');
  });
});
