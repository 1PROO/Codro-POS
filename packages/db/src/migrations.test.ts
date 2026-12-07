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

describe('migrations 0000 and 0001', () => {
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
      } finally {
        await conn.close();
      }
    });
  });

  it('upgrades a database that already has migration 0000 and Phase 1 rows without losing data', async () => {
    await withTempDatabase('pos_test_upgrade', async (tempUrl) => {
      const sql0000Path = path.join(drizzleDir, '0000_huge_midnight.sql');
      const sql0000 = fs.readFileSync(sql0000Path, 'utf8');
      const hash0000 = crypto
        .createHash('sha256')
        .update(sql0000)
        .digest('hex');

      const journal = JSON.parse(
        fs.readFileSync(path.join(drizzleDir, 'meta/_journal.json'), 'utf8'),
      ) as { entries: Array<{ idx: number; when: number }> };
      const entry0 = journal.entries.find((e) => e.idx === 0);
      if (!entry0) throw new Error('Missing journal entry 0');

      const conn = createDb(tempUrl);
      let storeId: string;
      let userId: string;
      let sessionId: string;
      let auditId: string;
      try {
        for (const stmt of sql0000.split('--> statement-breakpoint')) {
          const trimmed = stmt.trim();
          if (trimmed.length > 0) {
            await conn.pool.query(trimmed);
          }
        }

        await conn.pool.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
        await conn.pool.query(
          `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
            id SERIAL PRIMARY KEY,
            hash text NOT NULL,
            created_at bigint
          )`,
        );
        await conn.pool.query(
          `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)`,
          [hash0000, entry0.when],
        );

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

      // Run Drizzle migrator — must skip 0000 and apply ONLY 0001
      await runMigrations(tempUrl);

      const postConn = createDb(tempUrl);
      try {
        const migRows = await postConn.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"`,
        );
        expect(migRows.rows[0]?.count).toBe('2');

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
});
