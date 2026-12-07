import {
  auditLogs,
  desc,
  eq,
  sessions,
  users,
  type DbConnection,
} from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashSessionToken } from '../lib/session-token.ts';
import {
  createTestApp,
  createTestDbConnection,
  extractCookiePair,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('auth security: cookies, session revocation, audit logs, origin guard', () => {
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

  it('sets HttpOnly + Secure + SameSite=Lax cookie, stores only token hash, and leaks no token in JSON', async () => {
    const store = await seedStore(conn.db);
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'المالك',
      role: 'owner',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const { response, cookie } = await loginAs(app, 'owner1', 'Password123!');

    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const rawToken = decodeURIComponent(cookie.slice('codro_session='.length));
    const bodyText = await response.text();
    expect(bodyText).not.toContain(rawToken);
    expect(bodyText).not.toContain('passwordHash');
    expect(bodyText).not.toContain('tokenHash');

    const sessionRows = await conn.db.select().from(sessions);
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0]?.tokenHash).toBe(hashSessionToken(rawToken));
    expect(sessionRows[0]?.tokenHash).not.toBe(rawToken);
  });

  it('immediately invalidates sessions on logout, deactivation, soft delete, and expiry', async () => {
    const store = await seedStore(conn.db);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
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
    const cashierSession1 = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;

    // Logout immediately invalidates session
    const logoutRes = await app.request(
      '/api/auth/logout',
      { method: 'POST', headers: { Cookie: cashierSession1 } },
      makeBindings(),
    );
    expect(logoutRes.status).toBe(200);
    const clearedCookie = logoutRes.headers.get('set-cookie') ?? '';
    expect(clearedCookie).toContain('Max-Age=0');

    const afterLogoutMe = await app.request(
      '/api/me',
      { headers: { Cookie: cashierSession1 } },
      makeBindings(),
    );
    expect(afterLogoutMe.status).toBe(401);

    // Log cashier in again, then owner deactivates cashier -> immediate 401
    const cashierSession2 = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;
    const deactivateRes = await app.request(
      `/api/users/${cashier.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isActive: false }),
      },
      makeBindings(),
    );
    expect(deactivateRes.status).toBe(200);

    const afterDeactivateMe = await app.request(
      '/api/me',
      { headers: { Cookie: cashierSession2 } },
      makeBindings(),
    );
    expect(afterDeactivateMe.status).toBe(401);

    const deactivatedLogin = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'cashier1',
          password: 'Password123!',
        }),
      },
      makeBindings(),
    );
    expect(deactivatedLogin.status).toBe(401);

    // Reactivate + promote to manager, verify login + soft delete invalidation
    await app.request(
      `/api/users/${cashier.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isActive: true, role: 'manager' }),
      },
      makeBindings(),
    );

    const cashierSession3 = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;
    await conn.db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, cashier.id));

    const afterSoftDeleteMe = await app.request(
      '/api/me',
      { headers: { Cookie: cashierSession3 } },
      makeBindings(),
    );
    expect(afterSoftDeleteMe.status).toBe(401);

    // Expired session returns 401
    const rawToken = decodeURIComponent(
      extractCookiePair(`codro_session=${ownerCookie.split('=')[1]}`).slice(
        'codro_session='.length,
      ),
    );
    await conn.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 10_000) })
      .where(eq(sessions.tokenHash, hashSessionToken(rawToken)));

    const expiredMe = await app.request(
      '/api/me',
      { headers: { Cookie: ownerCookie } },
      makeBindings(),
    );
    expect(expiredMe.status).toBe(401);

    // Unknown username failed login writes audit_logs row with actor_id = null
    await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ghost_user', password: 'bad' }),
      },
      makeBindings(),
    );

    // Owner cannot deactivate self
    const ownerCookie2 = (await loginAs(app, 'owner1', 'Password123!')).cookie;
    const selfDeactivate = await app.request(
      `/api/users/${owner.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie2,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isActive: false }),
      },
      makeBindings(),
    );
    expect(selfDeactivate.status).toBe(400);

    // Owner cannot demote last active owner
    const selfDemote = await app.request(
      `/api/users/${owner.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie2,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: 'manager' }),
      },
      makeBindings(),
    );
    expect(selfDemote.status).toBe(400);

    // Verify audit log entries
    const logs = await conn.db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt));
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('auth.login_success');
    expect(actions).toContain('auth.login_failed');
    expect(actions).toContain('auth.logout');
    expect(actions).toContain('user.updated');
    expect(actions).toContain('user.role_changed');

    const unknownLoginLog = logs.find(
      (l) => l.action === 'auth.login_failed' && l.actorId === null,
    );
    expect(unknownLoginLog).toBeDefined();
  });

  it('rejects cross-origin mutating requests with 403 INVALID_ORIGIN', async () => {
    const { app } = createTestApp(conn.db);
    const res = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ username: 'owner1', password: 'Password123!' }),
      },
      makeBindings(),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('INVALID_ORIGIN');
  });
});
