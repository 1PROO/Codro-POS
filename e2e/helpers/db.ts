import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from '../../apps/api/src/lib/password.ts';
import {
  createDb,
  type Database,
  type DbConnection,
} from '../../packages/db/src/client.ts';
import {
  stores,
  users,
  type StoreRow,
  type UserRow,
} from '../../packages/db/src/schema.ts';
import { initializeStore } from '../../packages/db/src/store-init.ts';
import type { UserRole } from '../../packages/shared/src/index.ts';

export const E2E_DEFAULT_PASSWORD = 'Password123!';

export const E2E_USERS = {
  owner: {
    username: 'owner',
    fullName: 'أحمد المالك',
    role: 'owner' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
  manager: {
    username: 'manager',
    fullName: 'محمود المدير',
    role: 'manager' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
  cashier: {
    username: 'cashier',
    fullName: 'سارة الكاشير',
    role: 'cashier' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
} as const;

export interface SeededE2eContext {
  store: StoreRow;
  users: {
    owner: UserRow;
    manager: UserRow;
    cashier: UserRow;
  };
}

export interface E2eUserRecord {
  id: string;
  store_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  deleted_at: Date | null;
}

export interface E2eSessionRecord {
  id: string;
  store_id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface E2eAuditLogRecord {
  id: string;
  store_id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  metadata: Record<string, unknown>;
  created_at: Date;
}

let cachedConnection: DbConnection | null = null;
let migrationsApplied = false;
let cachedDefaultHash: string | null = null;

function findRepoRoot(startDir = process.cwd()): string {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not locate repository root (pnpm-workspace.yaml not found from ${startDir}).`,
      );
    }
    current = parent;
  }
}

function loadRootEnvIfPresent(): void {
  const repoRoot = findRepoRoot();
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) {
    return;
  }

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Resolves the E2E database URL and enforces the `*_test` suffix guard so
 * test helpers can never truncate development or production databases.
 */
export function resolveE2eDatabaseUrl(): string {
  loadRootEnvIfPresent();
  const url =
    process.env['TEST_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    'postgres://pos:pos@localhost:5432/pos_test';

  const parsed = new URL(url);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run E2E tests against non-test database "${dbName}". Set TEST_DATABASE_URL to a *_test database.`,
    );
  }
  return url;
}

function getConnection(): DbConnection {
  if (!cachedConnection) {
    cachedConnection = createDb(resolveE2eDatabaseUrl());
  }
  return cachedConnection;
}

export function getTestDb(): Database {
  return getConnection().db;
}

export async function closeTestDb(): Promise<void> {
  if (cachedConnection) {
    await cachedConnection.close();
    cachedConnection = null;
  }
}

async function getDefaultPasswordHash(): Promise<string> {
  if (!cachedDefaultHash) {
    cachedDefaultHash = await hashPassword(E2E_DEFAULT_PASSWORD);
  }
  return cachedDefaultHash;
}

function applyMigrationsOnce(databaseUrl: string): void {
  if (migrationsApplied) return;
  const repoRoot = findRepoRoot();
  if (process.platform === 'win32') {
    execFileSync(
      'cmd.exe',
      ['/c', 'pnpm.cmd', '--filter', '@codro/db', 'db:migrate'],
      {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        stdio: 'pipe',
      },
    );
  } else {
    execFileSync('pnpm', ['--filter', '@codro/db', 'db:migrate'], {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
  }
  migrationsApplied = true;
}

/**
 * Applies pending migrations once per worker, truncates all store-scoped
 * tables, and seeds a clean store with owner, manager, and cashier accounts.
 */
export async function resetE2eDb(): Promise<SeededE2eContext> {
  const databaseUrl = resolveE2eDatabaseUrl();
  applyMigrationsOnce(databaseUrl);

  const { db, pool } = getConnection();
  await pool.query('TRUNCATE TABLE stores RESTART IDENTITY CASCADE');

  const [store] = await db
    .insert(stores)
    .values({
      nameAr: 'سوبر ماركت كودرو',
      nameEn: 'Codro Supermarket',
    })
    .returning();
  if (!store) {
    throw new Error('Failed to seed E2E store');
  }

  await initializeStore(db, store.id);

  const passwordHash = await getDefaultPasswordHash();
  const insertedUsers = await db
    .insert(users)
    .values([
      {
        storeId: store.id,
        username: E2E_USERS.owner.username,
        fullName: E2E_USERS.owner.fullName,
        role: E2E_USERS.owner.role,
        passwordHash,
      },
      {
        storeId: store.id,
        username: E2E_USERS.manager.username,
        fullName: E2E_USERS.manager.fullName,
        role: E2E_USERS.manager.role,
        passwordHash,
      },
      {
        storeId: store.id,
        username: E2E_USERS.cashier.username,
        fullName: E2E_USERS.cashier.fullName,
        role: E2E_USERS.cashier.role,
        passwordHash,
      },
    ])
    .returning();

  const owner = insertedUsers.find((u) => u.role === 'owner');
  const manager = insertedUsers.find((u) => u.role === 'manager');
  const cashier = insertedUsers.find((u) => u.role === 'cashier');

  if (!owner || !manager || !cashier) {
    throw new Error('Failed to seed default E2E users');
  }

  return {
    store,
    users: { owner, manager, cashier },
  };
}

export async function seedExtraUser(params: {
  storeId: string;
  username: string;
  fullName: string;
  role: UserRole;
  password?: string;
  isActive?: boolean;
}): Promise<UserRow> {
  const db = getTestDb();
  const passwordHash =
    params.password && params.password !== E2E_DEFAULT_PASSWORD
      ? await hashPassword(params.password)
      : await getDefaultPasswordHash();

  const [user] = await db
    .insert(users)
    .values({
      storeId: params.storeId,
      username: params.username,
      fullName: params.fullName,
      role: params.role,
      passwordHash,
      isActive: params.isActive ?? true,
    })
    .returning();
  if (!user) {
    throw new Error(`Failed to seed user "${params.username}"`);
  }
  return user;
}

export async function findUserByUsername(
  storeId: string,
  username: string,
): Promise<E2eUserRecord | null> {
  const { pool } = getConnection();
  const result = await pool.query<E2eUserRecord>(
    `SELECT id, store_id, username, full_name, role, is_active, deleted_at
     FROM users
     WHERE store_id = $1 AND username = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [storeId, username],
  );
  return result.rows[0] ?? null;
}

export async function listStoreUsers(
  storeId: string,
): Promise<E2eUserRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<E2eUserRecord>(
    `SELECT id, store_id, username, full_name, role, is_active, deleted_at
     FROM users
     WHERE store_id = $1 AND deleted_at IS NULL
     ORDER BY created_at ASC`,
    [storeId],
  );
  return result.rows;
}

export async function listActiveSessionsForUser(
  storeId: string,
  userId: string,
): Promise<E2eSessionRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<E2eSessionRecord>(
    `SELECT id, store_id, user_id, expires_at, revoked_at
     FROM sessions
     WHERE store_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [storeId, userId],
  );
  return result.rows;
}

export async function listAuditLogsForStore(
  storeId: string,
  action?: string,
): Promise<E2eAuditLogRecord[]> {
  const { pool } = getConnection();
  if (action) {
    const result = await pool.query<E2eAuditLogRecord>(
      `SELECT id, store_id, actor_id, action, entity_type, entity_id, metadata, created_at
       FROM audit_logs
       WHERE store_id = $1 AND action = $2
       ORDER BY created_at DESC`,
      [storeId, action],
    );
    return result.rows;
  }

  const result = await pool.query<E2eAuditLogRecord>(
    `SELECT id, store_id, actor_id, action, entity_type, entity_id, metadata, created_at
     FROM audit_logs
     WHERE store_id = $1
     ORDER BY created_at DESC`,
    [storeId],
  );
  return result.rows;
}
