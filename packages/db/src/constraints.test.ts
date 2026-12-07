import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import {
  categories,
  posTerminals,
  productBarcodes,
  products,
  scaleBarcodeConfigs,
  shifts,
  users,
} from './schema.ts';
import {
  expectPgErrorCode,
  getTestDatabaseUrl,
  insertCategory,
  insertProduct,
  insertSale,
  insertShift,
  insertStore,
  insertUser,
  truncateAll,
} from './test-utils.ts';

describe('schema CHECK constraints and partial unique indexes', () => {
  const databaseUrl = getTestDatabaseUrl();
  let conn: DbConnection;

  beforeAll(async () => {
    await runMigrations(databaseUrl);
    conn = createDb(databaseUrl);
  });

  beforeEach(async () => {
    await truncateAll(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('rejects bad values across every table CHECK constraint (23514)', async () => {
    const store = await insertStore(conn.db);
    const cashier = await insertUser(conn.db, store.id, 'cashier1', 'cashier');
    const product = await insertProduct(conn.db, store.id);
    const shift = await insertShift(conn.db, store.id, cashier.id);
    const sale = await insertSale(conn.db, store.id, shift.id, cashier.id);

    // store_settings
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_settings (store_id, default_low_stock_threshold) VALUES (${store.id}, -1)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_settings (store_id, default_low_stock_threshold) VALUES (${store.id}, 5.1234)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_settings (store_id, max_cashier_discount_bps) VALUES (${store.id}, -1)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_settings (store_id, max_cashier_discount_bps) VALUES (${store.id}, 10001)`,
        ),
      '23514',
    );

    // store_features
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_features (store_id, feature_key, enabled) VALUES (${store.id}, 'unknown_flag', true)`,
        ),
      '23514',
    );

    // scale_barcode_configs
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO scale_barcode_configs (store_id, name, prefix, barcode_length, product_code_length, value_type, value_length, value_decimals)
              VALUES (${store.id}, 's', '20', 7, 5, 'weight', 5, 3)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO scale_barcode_configs (store_id, name, prefix, barcode_length, product_code_length, value_type, value_length, value_decimals)
              VALUES (${store.id}, 's', '20', 13, 0, 'weight', 5, 3)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO scale_barcode_configs (store_id, name, prefix, barcode_length, product_code_length, value_type, value_length, value_decimals)
              VALUES (${store.id}, 's', '20', 13, 5, 'count', 5, 3)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO scale_barcode_configs (store_id, name, prefix, barcode_length, product_code_length, value_type, value_length, value_decimals)
              VALUES (${store.id}, 's', '20', 13, 5, 'weight', 0, 3)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO scale_barcode_configs (store_id, name, prefix, barcode_length, product_code_length, value_type, value_length, value_decimals)
              VALUES (${store.id}, 's', '20', 13, 5, 'weight', 5, 5)`,
        ),
      '23514',
    );

    // products
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, sold_by, cost_price_piastres, selling_price_piastres)
              VALUES (${store.id}, 'BAD-1', 'منتج', 'bad-1', 'box', 100, 200)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, unit_type, cost_price_piastres, selling_price_piastres)
              VALUES (${store.id}, 'BAD-2', 'منتج', 'bad-2', 'liter', 100, 200)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, cost_price_piastres, selling_price_piastres)
              VALUES (${store.id}, 'BAD-3', 'منتج', 'bad-3', -1, 200)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, cost_price_piastres, selling_price_piastres)
              VALUES (${store.id}, 'BAD-4', 'منتج', 'bad-4', 100, -1)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, cost_price_piastres, selling_price_piastres, low_stock_threshold)
              VALUES (${store.id}, 'BAD-5', 'منتج', 'bad-5', 100, 200, -0.5)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, cost_price_piastres, selling_price_piastres, low_stock_threshold)
              VALUES (${store.id}, 'BAD-6', 'منتج', 'bad-6', 100, 200, 1.2345)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO products (store_id, sku, name_ar, slug, cost_price_piastres, selling_price_piastres, vat_rate_bps)
              VALUES (${store.id}, 'BAD-7', 'منتج', 'bad-7', 100, 200, -1)`,
        ),
      '23514',
    );

    // product_barcodes
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO product_barcodes (store_id, product_id, barcode, pack_quantity)
              VALUES (${store.id}, ${product.id}, '111111', 0)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO product_barcodes (store_id, product_id, barcode, pack_quantity)
              VALUES (${store.id}, ${product.id}, '111112', 1.2345)`,
        ),
      '23514',
    );

    // stock_levels (4-decimal & overflow)
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO stock_levels (store_id, product_id, quantity) VALUES (${store.id}, ${product.id}, 1.2345)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO stock_levels (store_id, product_id, quantity) VALUES (${store.id}, ${product.id}, 1000000000)`,
        ),
      '23514',
    );

    // stock_movements
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO stock_movements (store_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after, reference_type, reference_id, created_by)
              VALUES (${store.id}, ${product.id}, 'gift', 1, 0, 1, 'adj', ${product.id}, ${cashier.id})`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO stock_movements (store_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after, reference_type, reference_id, created_by)
              VALUES (${store.id}, ${product.id}, 'adjustment', 1.2345, 0, 1.235, 'adj', ${product.id}, ${cashier.id})`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO stock_movements (store_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after, unit_cost_piastres, reference_type, reference_id, created_by)
              VALUES (${store.id}, ${product.id}, 'adjustment', 1, 0, 1, -5, 'adj', ${product.id}, ${cashier.id})`,
        ),
      '23514',
    );

    // store_sequences
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_sequences (store_id, sequence_type, last_value) VALUES (${store.id}, 'quote', 0)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO store_sequences (store_id, sequence_type, last_value) VALUES (${store.id}, 'invoice', -1)`,
        ),
      '23514',
    );

    // shifts
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO shifts (store_id, cashier_id, status, opening_cash_piastres) VALUES (${store.id}, ${cashier.id}, 'paused', 0)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO shifts (store_id, cashier_id, status, opening_cash_piastres) VALUES (${store.id}, ${cashier.id}, 'closed', -1)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO shifts (store_id, cashier_id, status, opening_cash_piastres, counted_cash_piastres) VALUES (${store.id}, ${cashier.id}, 'closed', 0, -1)`,
        ),
      '23514',
    );

    // sales
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
              VALUES (${store.id}, ${shift.id}, ${cashier.id}, 0, 'k1', 'completed', 'cash', 100, 100, 100, 50, 50)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
              VALUES (${store.id}, ${shift.id}, ${cashier.id}, 2, 'k2', 'draft', 'cash', 100, 100, 100, 50, 50)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
              VALUES (${store.id}, ${shift.id}, ${cashier.id}, 3, 'k3', 'completed', 'crypto', 100, 100, 100, 50, 50)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
              VALUES (${store.id}, ${shift.id}, ${cashier.id}, 4, 'k4', 'completed', 'cash', -1, 100, 100, 50, 50)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
              VALUES (${store.id}, ${shift.id}, ${cashier.id}, 5, 'k5', 'completed', 'cash', 100, -1, 100, 50, 50)`,
        ),
      '23514',
    );

    // Negative gross_profit_piastres (loss) IS allowed on sales
    await conn.db.execute(
      sql`INSERT INTO sales (store_id, shift_id, cashier_id, invoice_number, idempotency_key, status, payment_method, subtotal_piastres, total_piastres, paid_piastres, total_cost_piastres, gross_profit_piastres)
          VALUES (${store.id}, ${shift.id}, ${cashier.id}, 6, 'k6', 'completed', 'cash', 100, 100, 100, 150, -50)`,
    );

    // sale_items
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sale_items (store_id, sale_id, product_id, product_name_snapshot_ar, quantity, unit_price_piastres, unit_cost_piastres, line_total_piastres, line_cost_piastres, line_profit_piastres)
              VALUES (${store.id}, ${sale.id}, ${product.id}, 'منتج', 0, 100, 50, 0, 0, 0)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sale_items (store_id, sale_id, product_id, product_name_snapshot_ar, quantity, unit_price_piastres, unit_cost_piastres, line_total_piastres, line_cost_piastres, line_profit_piastres)
              VALUES (${store.id}, ${sale.id}, ${product.id}, 'منتج', 0.3355, 100, 50, 34, 17, 17)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sale_items (store_id, sale_id, product_id, product_name_snapshot_ar, quantity, unit_price_piastres, unit_cost_piastres, line_total_piastres, line_cost_piastres, line_profit_piastres)
              VALUES (${store.id}, ${sale.id}, ${product.id}, 'منتج', 1, -1, 50, 100, 50, 50)`,
        ),
      '23514',
    );

    // Negative line_profit_piastres (selling below cost) IS allowed
    await conn.db.execute(
      sql`INSERT INTO sale_items (store_id, sale_id, product_id, product_name_snapshot_ar, quantity, unit_price_piastres, unit_cost_piastres, line_total_piastres, line_cost_piastres, line_profit_piastres)
          VALUES (${store.id}, ${sale.id}, ${product.id}, 'منتج', 1, 100, 150, 100, 150, -50)`,
    );

    // sale_payments
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sale_payments (store_id, sale_id, method, amount_piastres)
              VALUES (${store.id}, ${sale.id}, 'mixed', 100)`,
        ),
      '23514',
    );
    await expectPgErrorCode(
      () =>
        conn.db.execute(
          sql`INSERT INTO sale_payments (store_id, sale_id, method, amount_piastres)
              VALUES (${store.id}, ${sale.id}, 'cash', 0)`,
        ),
      '23514',
    );
  });

  it('enforces all partial unique indexes with soft-delete/close reuse and cross-store isolation', async () => {
    const storeA = await insertStore(conn.db, 'Store A');
    const storeB = await insertStore(conn.db, 'Store B');

    // 1. users (store_id, username) WHERE deleted_at IS NULL
    const uA = await insertUser(conn.db, storeA.id, 'ahmed', 'cashier');
    await expectPgErrorCode(
      () => insertUser(conn.db, storeA.id, 'ahmed', 'cashier'),
      '23505',
    );
    await conn.db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(sql`${users.id} = ${uA.id}`);
    const uA2 = await insertUser(conn.db, storeA.id, 'ahmed', 'cashier');
    const uB = await insertUser(conn.db, storeB.id, 'ahmed', 'cashier');
    expect(uA2.username).toBe('ahmed');
    expect(uB.storeId).toBe(storeB.id);

    // 2. pos_terminals (store_id, device_code) WHERE deleted_at IS NULL
    const [termA] = await conn.db
      .insert(posTerminals)
      .values({ storeId: storeA.id, name: 'T1', deviceCode: 'POS-01' })
      .returning();
    await expectPgErrorCode(
      () =>
        conn.db
          .insert(posTerminals)
          .values({ storeId: storeA.id, name: 'T1 dup', deviceCode: 'POS-01' }),
      '23505',
    );
    await conn.db
      .update(posTerminals)
      .set({ deletedAt: new Date() })
      .where(sql`${posTerminals.id} = ${termA!.id}`);
    await conn.db
      .insert(posTerminals)
      .values({ storeId: storeA.id, name: 'T1 new', deviceCode: 'POS-01' });
    await conn.db
      .insert(posTerminals)
      .values({ storeId: storeB.id, name: 'T1 B', deviceCode: 'POS-01' });

    // 3. categories (store_id, slug) WHERE deleted_at IS NULL
    const catA = await insertCategory(conn.db, storeA.id, 'dairy');
    await expectPgErrorCode(
      () => insertCategory(conn.db, storeA.id, 'dairy'),
      '23505',
    );
    await conn.db
      .update(categories)
      .set({ deletedAt: new Date() })
      .where(sql`${categories.id} = ${catA.id}`);
    await insertCategory(conn.db, storeA.id, 'dairy');
    await insertCategory(conn.db, storeB.id, 'dairy');

    // 4 & 5. products (store_id, sku) & (store_id, slug) WHERE deleted_at IS NULL
    const prodA = await insertProduct(conn.db, storeA.id, {
      sku: 'SKU-1',
      slug: 'milk-1l',
    });
    await expectPgErrorCode(
      () =>
        insertProduct(conn.db, storeA.id, { sku: 'SKU-1', slug: 'other-slug' }),
      '23505',
    );
    await expectPgErrorCode(
      () =>
        insertProduct(conn.db, storeA.id, { sku: 'SKU-2', slug: 'milk-1l' }),
      '23505',
    );
    await conn.db
      .update(products)
      .set({ deletedAt: new Date() })
      .where(sql`${products.id} = ${prodA.id}`);
    const prodA2 = await insertProduct(conn.db, storeA.id, {
      sku: 'SKU-1',
      slug: 'milk-1l',
    });
    const prodB = await insertProduct(conn.db, storeB.id, {
      sku: 'SKU-1',
      slug: 'milk-1l',
    });

    // 6. product_barcodes (store_id, barcode) WHERE deleted_at IS NULL
    const [bcA] = await conn.db
      .insert(productBarcodes)
      .values({ storeId: storeA.id, productId: prodA2.id, barcode: '6220001' })
      .returning();
    await expectPgErrorCode(
      () =>
        conn.db.insert(productBarcodes).values({
          storeId: storeA.id,
          productId: prodA2.id,
          barcode: '6220001',
        }),
      '23505',
    );
    await conn.db
      .update(productBarcodes)
      .set({ deletedAt: new Date() })
      .where(sql`${productBarcodes.id} = ${bcA!.id}`);
    await conn.db
      .insert(productBarcodes)
      .values({ storeId: storeA.id, productId: prodA2.id, barcode: '6220001' });
    await conn.db
      .insert(productBarcodes)
      .values({ storeId: storeB.id, productId: prodB.id, barcode: '6220001' });

    // 7. scale_barcode_configs (store_id, prefix) WHERE is_active = true
    const [scA] = await conn.db
      .insert(scaleBarcodeConfigs)
      .values({
        storeId: storeA.id,
        name: 'Scale 1',
        prefix: '20',
        productCodeLength: 5,
        valueType: 'weight',
        valueLength: 5,
        valueDecimals: 3,
      })
      .returning();
    await expectPgErrorCode(
      () =>
        conn.db.insert(scaleBarcodeConfigs).values({
          storeId: storeA.id,
          name: 'Scale 1 dup',
          prefix: '20',
          productCodeLength: 5,
          valueType: 'weight',
          valueLength: 5,
          valueDecimals: 3,
        }),
      '23505',
    );
    await conn.db
      .update(scaleBarcodeConfigs)
      .set({ isActive: false })
      .where(sql`${scaleBarcodeConfigs.id} = ${scA!.id}`);
    await conn.db.insert(scaleBarcodeConfigs).values({
      storeId: storeA.id,
      name: 'Scale 1 replacement',
      prefix: '20',
      productCodeLength: 5,
      valueType: 'weight',
      valueLength: 5,
      valueDecimals: 3,
    });
    await conn.db.insert(scaleBarcodeConfigs).values({
      storeId: storeB.id,
      name: 'Scale B',
      prefix: '20',
      productCodeLength: 5,
      valueType: 'weight',
      valueLength: 5,
      valueDecimals: 3,
    });

    // 8. shifts (store_id, cashier_id) WHERE status = 'open'
    const shA = await insertShift(conn.db, storeA.id, uA2.id, {
      status: 'open',
    });
    await expectPgErrorCode(
      () => insertShift(conn.db, storeA.id, uA2.id, { status: 'open' }),
      '23505',
    );
    await conn.db
      .update(shifts)
      .set({ status: 'closed', closedAt: new Date() })
      .where(sql`${shifts.id} = ${shA.id}`);
    await insertShift(conn.db, storeA.id, uA2.id, { status: 'open' });
    await insertShift(conn.db, storeB.id, uB.id, { status: 'open' });
  });
});
