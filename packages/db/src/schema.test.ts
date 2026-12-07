import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import { auditLogs, sessions, stores, users } from './schema.ts';

function getTestDatabaseUrl(): string {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    'postgres://pos:pos@localhost:5432/pos_test';
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run DB tests against non-test database "${dbName}".`,
    );
  }
  return url;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null) {
    const rec = error as { code?: unknown; cause?: unknown };
    if (typeof rec.code === 'string') return rec.code;
    if (typeof rec.cause === 'object' && rec.cause !== null) {
      const cause = rec.cause as { code?: unknown };
      if (typeof cause.code === 'string') return cause.code;
    }
  }
  return undefined;
}

describe('packages/db phase 1 auth schema', () => {
  const databaseUrl = getTestDatabaseUrl();
  let conn: DbConnection;

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    conn = createDb(databaseUrl);
  });

  beforeEach(async () => {
    await conn.db.execute(
      sql`TRUNCATE TABLE audit_logs, sessions, users, stores CASCADE`,
    );
  });

  afterAll(async () => {
    await conn.close();
  });

  it('enforces partial unique (store_id, username) WHERE deleted_at IS NULL', async () => {
    const [store] = await conn.db
      .insert(stores)
      .values({ nameAr: 'سوبر ماركت النور', nameEn: 'Al Nour Market' })
      .returning();
    if (!store) throw new Error('Expected store row');

    const [firstUser] = await conn.db
      .insert(users)
      .values({
        storeId: store.id,
        username: 'cashier1',
        fullName: 'محمد علي',
        role: 'cashier',
        passwordHash: 'argon2id-placeholder',
      })
      .returning();
    if (!firstUser) throw new Error('Expected first user');

    let duplicateError: unknown;
    try {
      await conn.db.insert(users).values({
        storeId: store.id,
        username: 'cashier1',
        fullName: 'Duplicate User',
        role: 'cashier',
        passwordHash: 'argon2id-placeholder',
      });
    } catch (err) {
      duplicateError = err;
    }
    expect(getPgErrorCode(duplicateError)).toBe('23505');

    await conn.db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(sql`${users.id} = ${firstUser.id}`);

    const [recreated] = await conn.db
      .insert(users)
      .values({
        storeId: store.id,
        username: 'cashier1',
        fullName: 'محمد الجديد',
        role: 'cashier',
        passwordHash: 'argon2id-placeholder',
      })
      .returning();
    expect(recreated?.username).toBe('cashier1');

    const [secondStore] = await conn.db
      .insert(stores)
      .values({ nameAr: 'سوبر ماركت السلام' })
      .returning();
    if (!secondStore) throw new Error('Expected second store');

    const [otherStoreUser] = await conn.db
      .insert(users)
      .values({
        storeId: secondStore.id,
        username: 'cashier1',
        fullName: 'كاشير المتجر الثاني',
        role: 'cashier',
        passwordHash: 'argon2id-placeholder',
      })
      .returning();
    expect(otherStoreUser?.storeId).toBe(secondStore.id);
  });

  it('enforces users.role CHECK constraint and unique session token_hash', async () => {
    const [store] = await conn.db
      .insert(stores)
      .values({ nameAr: 'متجر التجربة' })
      .returning();
    if (!store) throw new Error('Expected store');

    let checkErr: unknown;
    try {
      await conn.db.execute(
        sql`INSERT INTO users (store_id, username, full_name, role, password_hash) VALUES (${store.id}, 'badrole', 'Bad Role', 'superadmin', 'hash')`,
      );
    } catch (err) {
      checkErr = err;
    }
    expect(getPgErrorCode(checkErr)).toBe('23514');

    const [owner] = await conn.db
      .insert(users)
      .values({
        storeId: store.id,
        username: 'owner1',
        fullName: 'المالك',
        role: 'owner',
        passwordHash: 'hash',
      })
      .returning();
    if (!owner) throw new Error('Expected owner');

    await conn.db.insert(sessions).values({
      storeId: store.id,
      userId: owner.id,
      tokenHash: 'sha256-same-hash',
      expiresAt: new Date(Date.now() + 60_000),
    });

    let tokenErr: unknown;
    try {
      await conn.db.insert(sessions).values({
        storeId: store.id,
        userId: owner.id,
        tokenHash: 'sha256-same-hash',
        expiresAt: new Date(Date.now() + 60_000),
      });
    } catch (err) {
      tokenErr = err;
    }
    expect(getPgErrorCode(tokenErr)).toBe('23505');
  });

  it('allows nullable actor_id on audit_logs for unknown-username failed logins', async () => {
    const [store] = await conn.db
      .insert(stores)
      .values({ nameAr: 'متجر المراجعة' })
      .returning();
    if (!store) throw new Error('Expected store');

    const [row] = await conn.db
      .insert(auditLogs)
      .values({
        storeId: store.id,
        actorId: null,
        action: 'auth.login_failed',
        entityType: 'auth',
        entityId: store.id,
        metadata: { username: 'unknown_user' },
        ipAddress: '127.0.0.1',
      })
      .returning();

    expect(row?.actorId).toBeNull();
    expect(row?.action).toBe('auth.login_failed');
  });
});
