import {
  createDb,
  sql,
  stores,
  users,
  type Database,
  type DbConnection,
} from '@codro/db';
import type { UserRole } from '@codro/shared';
import type { Hono } from 'hono';
import { createApp } from '../app.ts';
import { parseEnv, type AppConfigEnv } from '../config/env.ts';
import { LoginRateLimiter } from '../lib/login-rate-limiter.ts';
import { hashPassword } from '../lib/password.ts';
import type { AppEnv, HttpBindings } from '../types.ts';
import { resolveTestDatabaseUrl } from './global-setup.ts';

export function buildTestEnv(
  overrides: Partial<Record<string, string>> = {},
): AppConfigEnv {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: resolveTestDatabaseUrl(),
    API_HOST: '127.0.0.1',
    API_PORT: '3001',
    CORS_ORIGIN: 'http://localhost:5173',
    SESSION_COOKIE_NAME: 'codro_session',
    SESSION_COOKIE_SECURE: 'true',
    SESSION_COOKIE_SAME_SITE: 'Lax',
    SESSION_TTL_HOURS: '12',
    TRUSTED_PROXY_IPS: '',
    LOGIN_USERNAME_MAX_ATTEMPTS: '5',
    LOGIN_IP_MAX_ATTEMPTS: '15',
    LOGIN_WINDOW_SECONDS: '900',
    LOGIN_LOCKOUT_BASE_SECONDS: '60',
    LOGIN_LOCKOUT_MAX_SECONDS: '900',
    ...overrides,
  });
}

export function createTestDbConnection(): DbConnection {
  return createDb(resolveTestDatabaseUrl());
}

export async function truncateAllTables(db: Database): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE audit_logs, sessions, users, stores CASCADE`,
  );
}

export async function seedStore(
  db: Database,
  nameAr = 'سوبر ماركت التجربة',
  nameEn: string | null = 'Test Market',
) {
  const [store] = await db
    .insert(stores)
    .values({ nameAr, nameEn })
    .returning();
  if (!store) throw new Error('Failed to seed store');
  return store;
}

export async function seedUser(
  db: Database,
  params: {
    storeId: string;
    username: string;
    fullName: string;
    role: UserRole;
    password: string;
    isActive?: boolean;
    deletedAt?: Date | null;
  },
) {
  const passwordHash = await hashPassword(params.password);
  const [user] = await db
    .insert(users)
    .values({
      storeId: params.storeId,
      username: params.username,
      fullName: params.fullName,
      role: params.role,
      passwordHash,
      isActive: params.isActive ?? true,
      deletedAt: params.deletedAt ?? null,
    })
    .returning();
  if (!user) throw new Error('Failed to seed user');
  return user;
}

export function extractCookiePair(
  setCookieHeader: string | null,
  cookieName = 'codro_session',
): string {
  if (!setCookieHeader) {
    throw new Error('Missing Set-Cookie header');
  }
  const firstPart = setCookieHeader.split(';')[0]?.trim();
  if (!firstPart || !firstPart.startsWith(`${cookieName}=`)) {
    throw new Error(`Expected ${cookieName} cookie, got: ${setCookieHeader}`);
  }
  return firstPart;
}

export function makeBindings(remoteAddress = '127.0.0.1'): HttpBindings {
  return {
    incoming: {
      socket: {
        remoteAddress,
      },
    },
  };
}

export async function loginAs(
  app: Hono<AppEnv>,
  username: string,
  password: string,
  remoteAddress = '127.0.0.1',
): Promise<{ response: Response; cookie: string }> {
  const response = await app.request(
    '/api/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    },
    makeBindings(remoteAddress),
  );
  const cookie = extractCookiePair(response.headers.get('set-cookie'));
  return { response, cookie };
}

export function createTestApp(
  db: Database,
  envOverrides: Partial<Record<string, string>> = {},
  rateLimiter?: LoginRateLimiter,
) {
  const env = buildTestEnv(envOverrides);
  const created = createApp({
    db,
    env,
    ...(rateLimiter ? { rateLimiter } : {}),
  });
  return { ...created, env };
}
