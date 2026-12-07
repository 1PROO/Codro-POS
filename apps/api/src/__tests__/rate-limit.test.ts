import type { DbConnection } from '@codro/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LoginRateLimiter } from '../lib/login-rate-limiter.ts';
import {
  createTestApp,
  createTestDbConnection,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('login rate limiting, backoff, and trusted-proxy X-Forwarded-For', () => {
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

  it('blocks on 6th wrong password and applies exponential backoff', async () => {
    const store = await seedStore(conn.db);
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier1',
      fullName: 'Cashier',
      role: 'cashier',
      password: 'Password123!',
    });

    let nowMs = 1_700_000_000_000;
    const limiter = new LoginRateLimiter({
      usernameMaxAttempts: 5,
      ipMaxAttempts: 50,
      windowMs: 900_000,
      lockoutBaseMs: 60_000,
      lockoutMaxMs: 900_000,
      now: () => nowMs,
    });
    const { app } = createTestApp(conn.db, {}, limiter);

    const attempt = (password: string) =>
      app.request(
        '/api/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'cashier1', password }),
        },
        makeBindings('198.51.100.10'),
      );

    for (let i = 0; i < 5; i++) {
      expect((await attempt('wrong-password')).status).toBe(401);
    }

    // 6th attempt blocked even with right password during lockout
    const blocked = await attempt('Password123!');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');

    // Advance past 60s lockout, fail 5 more times -> 120s backoff
    nowMs += 61_000;
    for (let i = 0; i < 5; i++) {
      expect((await attempt('wrong-password')).status).toBe(401);
    }
    const secondLockout = await attempt('wrong-password');
    expect(secondLockout.status).toBe(429);
    expect(secondLockout.headers.get('retry-after')).toBe('120');
  });

  it('ignores spoofed X-Forwarded-For from an untrusted sender', async () => {
    const store = await seedStore(conn.db);
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
      password: 'Password123!',
    });

    const limiter = new LoginRateLimiter({
      usernameMaxAttempts: 50,
      ipMaxAttempts: 4,
      windowMs: 900_000,
      lockoutBaseMs: 60_000,
      lockoutMaxMs: 900_000,
    });
    const { app } = createTestApp(
      conn.db,
      { TRUSTED_PROXY_IPS: '127.0.0.1' },
      limiter,
    );

    const sendSpoofed = (username: string, spoofIp: string) =>
      app.request(
        '/api/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': spoofIp,
          },
          body: JSON.stringify({ username, password: 'wrong' }),
        },
        makeBindings('203.0.113.99'),
      );

    for (let i = 0; i < 4; i++) {
      const res = await sendSpoofed(`user_${i}`, `198.51.100.${i + 1}`);
      expect(res.status).toBe(401);
    }

    // 5th request rotates username AND X-Forwarded-For, yet socket IP 203.0.113.99 is still blocked
    const blocked = await sendSpoofed('user_999', '198.51.100.250');
    expect(blocked.status).toBe(429);
  });

  it('trusts X-Forwarded-For only from configured trusted proxy and parses right-to-left', async () => {
    const limiter = new LoginRateLimiter({
      usernameMaxAttempts: 50,
      ipMaxAttempts: 3,
      windowMs: 900_000,
      lockoutBaseMs: 60_000,
      lockoutMaxMs: 900_000,
    });
    const { app } = createTestApp(
      conn.db,
      { TRUSTED_PROXY_IPS: '127.0.0.1' },
      limiter,
    );

    const viaProxy = (xff: string, username: string) =>
      app.request(
        '/api/auth/login',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': xff,
          },
          body: JSON.stringify({ username, password: 'wrong' }),
        },
        makeBindings('::ffff:127.0.0.1'),
      );

    // Client 198.51.100.5 spoofs changing left-most IPs, rightmost untrusted IP stays 198.51.100.5
    expect((await viaProxy('10.1.1.1, 198.51.100.5', 'user1')).status).toBe(
      401,
    );
    expect((await viaProxy('10.2.2.2, 198.51.100.5', 'user2')).status).toBe(
      401,
    );
    expect((await viaProxy('10.3.3.3, 198.51.100.5', 'user3')).status).toBe(
      401,
    );
    expect((await viaProxy('10.4.4.4, 198.51.100.5', 'user4')).status).toBe(
      429,
    );

    // Different real client behind the same trusted proxy is NOT blocked
    expect((await viaProxy('198.51.100.6', 'user5')).status).toBe(401);
  });
});
