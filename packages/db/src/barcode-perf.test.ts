import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import { getTestDatabaseUrl, insertStore, truncateAll } from './test-utils.ts';

interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

function collectPlanNodes(node: PlanNode): PlanNode[] {
  const out: PlanNode[] = [node];
  if (node.Plans) {
    for (const child of node.Plans) {
      out.push(...collectPlanNodes(child));
    }
  }
  return out;
}

describe('barcode lookup EXPLAIN index scan performance (50k products)', () => {
  const databaseUrl = getTestDatabaseUrl();
  let conn: DbConnection;

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    conn = createDb(databaseUrl);
    await truncateAll(conn.db);
  });

  afterAll(async () => {
    await truncateAll(conn.db);
    await conn.close();
  });

  it('uses an index scan on product_barcodes_store_barcode_active_idx across 50,000 products', async () => {
    const store = await insertStore(conn.db, 'متجر الأداء');

    await conn.pool.query(
      `WITH inserted_products AS (
         INSERT INTO products (store_id, sku, slug, name_ar, cost_price_piastres, selling_price_piastres)
         SELECT $1, 'PERF-' || g, 'perf-' || g, 'منتج ' || g, 1000, 1500
         FROM generate_series(1, 50000) AS g
         RETURNING id, sku
       )
       INSERT INTO product_barcodes (store_id, product_id, barcode, is_primary)
       SELECT $1, id, '6229' || lpad(substring(sku FROM 6), 9, '0'), true
       FROM inserted_products`,
      [store.id],
    );

    await conn.pool.query(`ANALYZE products`);
    await conn.pool.query(`ANALYZE product_barcodes`);

    const explainRes = await conn.pool.query<{
      'QUERY PLAN': Array<{ Plan: PlanNode }>;
    }>(
      `EXPLAIN (FORMAT JSON)
       SELECT pb.product_id, pb.pack_quantity
       FROM product_barcodes pb
       WHERE pb.store_id = $1
         AND pb.barcode = $2
         AND pb.deleted_at IS NULL`,
      [store.id, '6229000042123'],
    );

    const rootPlan = explainRes.rows[0]?.['QUERY PLAN']?.[0]?.Plan;
    if (!rootPlan) throw new Error('Expected EXPLAIN JSON plan');

    const nodes = collectPlanNodes(rootPlan);
    const indexNodes = nodes.filter(
      (n) =>
        (n['Node Type'] === 'Index Scan' ||
          n['Node Type'] === 'Index Only Scan') &&
        n['Index Name'] === 'product_barcodes_store_barcode_active_idx',
    );
    const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan');

    expect(indexNodes.length).toBeGreaterThanOrEqual(1);
    expect(seqScans).toHaveLength(0);
  });
});
