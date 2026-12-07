import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { createDb } from './client.ts';
import { runMigrations } from './migrate.ts';
import { expectPgErrorCode, getTestDatabaseUrl } from './test-utils.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(__dirname, '../drizzle');

const EXPECTED_PHASE_2_TABLES = [
  'stores',
  'users',
  'sessions',
  'audit_logs',
  'store_settings',
  'store_features',
  'scale_barcode_configs',
  'pos_terminals',
  'categories',
  'products',
  'product_barcodes',
  'stock_levels',
  'stock_movements',
  'store_sequences',
  'shifts',
  'sales',
  'sale_items',
  'sale_payments',
];

const FORBIDDEN_FUTURE_TABLES = [
  'sale_returns',
  'sale_return_items',
  'suppliers',
  'purchases',
  'purchase_items',
  'customers',
  'customer_ledger',
  'sync_outbox',
  'store_api_keys',
];

function buildDbUrl(baseUrl: string, dbName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

async function withTempDatabase(
  prefix: string,
  fn: (tempDbUrl: string) => Promise<void>,
): Promise<void> {
  const baseUrl = getTestDatabaseUrl();
  const suffix = crypto.randomBytes(4).toString('hex');
  const tempDbName = `${prefix}_${suffix}`;
  const adminUrl = buildDbUrl(baseUrl, 'postgres');
  const tempUrl = buildDbUrl(baseUrl, tempDbName);

  const adminPool = new Pool({ connectionString: adminUrl });
  try {
    await adminPool.query(`CREATE DATABASE "${tempDbName}"`);
    await fn(tempUrl);
  } finally {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [tempDbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
    await adminPool.end();
  }
}

async function assertSalesIdempotencyPayloadHashColumn(
  pool: Pool,
): Promise<void> {
  const colRes = await pool.query<{
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'sales'
       AND column_name = 'idempotency_payload_hash'`,
  );
  expect(colRes.rows).toEqual([
    {
      column_name: 'idempotency_payload_hash',
      data_type: 'text',
      is_nullable: 'YES',
    },
  ]);
}

async function applyBaselineMigrations(
  pool: Pool,
  tags: readonly string[],
): Promise<void> {
  const journal = JSON.parse(
    fs.readFileSync(path.join(drizzleDir, 'meta/_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string; when: number }> };

  await pool.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
  await pool.query(
    `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )`,
  );

  for (const tag of tags) {
    const entry = journal.entries.find((e) => e.tag === tag);
    if (!entry) throw new Error(`Missing journal entry ${tag}`);

    const sqlContent = fs.readFileSync(
      path.join(drizzleDir, `${tag}.sql`),
      'utf8',
    );
    const hash = crypto.createHash('sha256').update(sqlContent).digest('hex');

    for (const stmt of sqlContent.split('--> statement-breakpoint')) {
      const trimmed = stmt.trim();
      if (trimmed.length > 0) {
        await pool.query(trimmed);
      }
    }

    await pool.query(
      `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)`,
      [hash, entry.when],
    );
  }
}

describe('migrations 0000, 0001, and 0002', () => {
  it('applies cleanly on a completely empty database with all 18 core tables and no future tables', async () => {
    await withTempDatabase('pos_test_empty', async (tempUrl) => {
      await runMigrations(tempUrl);

      const conn = createDb(tempUrl);
      try {
        const res = await conn.pool.query<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
        );
        const tableNames = res.rows.map((r) => r.table_name).sort();
        expect(tableNames).toEqual([...EXPECTED_PHASE_2_TABLES].sort());

        for (const futureTable of FORBIDDEN_FUTURE_TABLES) {
          expect(tableNames).not.toContain(futureTable);
        }

        const migRows = await conn.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"`,
        );
        expect(migRows.rows[0]?.count).toBe('3');

        await assertSalesIdempotencyPayloadHashColumn(conn.pool);
      } finally {
        await conn.close();
      }
    });
  });

  it('upgrades a database that already has migration 0000 and Phase 1 rows without losing data', async () => {
    await withTempDatabase('pos_test_upgrade', async (tempUrl) => {
      const conn = createDb(tempUrl);
      let storeId: string;
      let userId: string;
      let sessionId: string;
      let auditId: string;
      try {
        await applyBaselineMigrations(conn.pool, ['0000_huge_midnight']);

        const storeRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO stores (name_ar) VALUES ('متجر قديم') RETURNING id`,
        );
        storeId = storeRes.rows[0]!.id;

        const userRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO users (store_id, username, full_name, role, password_hash)
           VALUES ($1, 'legacy_owner', 'Legacy Owner', 'owner', 'hash') RETURNING id`,
          [storeId],
        );
        userId = userRes.rows[0]!.id;

        const sessRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO sessions (store_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, 'legacy-token-hash', now() + interval '1 hour') RETURNING id`,
          [storeId, userId],
        );
        sessionId = sessRes.rows[0]!.id;

        const auditRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO audit_logs (store_id, actor_id, action, entity_type, entity_id)
           VALUES ($1, NULL, 'auth.login_failed', 'auth', $1) RETURNING id`,
          [storeId],
        );
        auditId = auditRes.rows[0]!.id;
      } finally {
        await conn.close();
      }

      // Run Drizzle migrator — must skip 0000 and apply 0001 and 0002
      await runMigrations(tempUrl);

      const postConn = createDb(tempUrl);
      try {
        const migRows = await postConn.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"`,
        );
        expect(migRows.rows[0]?.count).toBe('3');

        await assertSalesIdempotencyPayloadHashColumn(postConn.pool);

        const sessCheck = await postConn.pool.query<{ user_id: string }>(
          `SELECT user_id FROM sessions WHERE id = $1`,
          [sessionId],
        );
        expect(sessCheck.rows[0]?.user_id).toBe(userId);

        const auditCheck = await postConn.pool.query<{
          actor_id: string | null;
        }>(`SELECT actor_id FROM audit_logs WHERE id = $1`, [auditId]);
        expect(auditCheck.rows[0]?.actor_id).toBeNull();

        // Upgraded composite FK rejects cross-store session
        const storeB = await postConn.pool.query<{ id: string }>(
          `INSERT INTO stores (name_ar) VALUES ('متجر ب') RETURNING id`,
        );
        await expectPgErrorCode(
          () =>
            postConn.pool.query(
              `INSERT INTO sessions (store_id, user_id, token_hash, expires_at)
               VALUES ($1, $2, 'cross-store-token', now() + interval '1 hour')`,
              [storeB.rows[0]!.id, userId],
            ),
          '23503',
        );

        // Append-only trigger is active on existing audit_logs rows
        await expectPgErrorCode(
          () =>
            postConn.pool.query(
              `UPDATE audit_logs SET action = 'tampered' WHERE id = $1`,
              [auditId],
            ),
          '55000',
        );
      } finally {
        await postConn.close();
      }
    });
  });

  it('upgrades a database from 0001 to 0002 preserving existing sales rows and enforcing payload hash immutability', async () => {
    await withTempDatabase('pos_test_upgrade_0002', async (tempUrl) => {
      const conn = createDb(tempUrl);
      let saleId: string;
      try {
        await applyBaselineMigrations(conn.pool, [
          '0000_huge_midnight',
          '0001_eminent_medusa',
        ]);

        const storeRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO stores (name_ar) VALUES ('متجر مبيعات') RETURNING id`,
        );
        const storeId = storeRes.rows[0]!.id;

        const userRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO users (store_id, username, full_name, role, password_hash)
           VALUES ($1, 'cashier_old', 'Legacy Cashier', 'cashier', 'hash') RETURNING id`,
          [storeId],
        );
        const cashierId = userRes.rows[0]!.id;

        const shiftRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO shifts (store_id, cashier_id, status, opening_cash_piastres)
           VALUES ($1, $2, 'open', 0) RETURNING id`,
          [storeId, cashierId],
        );
        const shiftId = shiftRes.rows[0]!.id;

        const saleRes = await conn.pool.query<{ id: string }>(
          `INSERT INTO sales (
             store_id, shift_id, cashier_id, invoice_number, idempotency_key,
             status, payment_method, subtotal_piastres, total_piastres,
             paid_piastres, total_cost_piastres, gross_profit_piastres
           ) VALUES ($1, $2, $3, 1, 'legacy-sale-1', 'completed', 'cash', 1500, 1500, 1500, 1000, 500)
           RETURNING id`,
          [storeId, shiftId, cashierId],
        );
        saleId = saleRes.rows[0]!.id;
      } finally {
        await conn.close();
      }

      // Run Drizzle migrator — must skip 0000 & 0001 and apply ONLY 0002
      await runMigrations(tempUrl);

      const postConn = createDb(tempUrl);
      try {
        const migRows = await postConn.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"`,
        );
        expect(migRows.rows[0]?.count).toBe('3');

        await assertSalesIdempotencyPayloadHashColumn(postConn.pool);

        const saleCheck = await postConn.pool.query<{
          invoice_number: string;
          idempotency_payload_hash: string | null;
        }>(
          `SELECT invoice_number::text, idempotency_payload_hash FROM sales WHERE id = $1`,
          [saleId],
        );
        expect(saleCheck.rows[0]).toEqual({
          invoice_number: '1',
          idempotency_payload_hash: null,
        });

        await expectPgErrorCode(
          () =>
            postConn.pool.query(
              `UPDATE sales SET idempotency_payload_hash = 'tampered' WHERE id = $1`,
              [saleId],
            ),
          '55000',
        );
      } finally {
        await postConn.close();
      }
    });
  });
});
