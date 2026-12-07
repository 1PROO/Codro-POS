import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import {
  auditLogs,
  productBarcodes,
  products,
  saleItems,
  salePayments,
  sales,
  sessions,
  shifts,
  stockLevels,
  stockMovements,
  storeFeatures,
} from './schema.ts';
import {
  expectPgErrorCode,
  getTestDatabaseUrl,
  insertCategory,
  insertProduct,
  insertSale,
  insertShift,
  insertStore,
  insertTerminal,
  insertUser,
  truncateAll,
} from './test-utils.ts';

describe('cross-store composite FKs and append-only triggers', () => {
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

  it('rejects every cross-store parent-child link via composite FKs (23503)', async () => {
    const storeA = await insertStore(conn.db, 'Store A');
    const storeB = await insertStore(conn.db, 'Store B');

    const userA = await insertUser(conn.db, storeA.id, 'u_a', 'owner');
    const userB = await insertUser(conn.db, storeB.id, 'u_b', 'owner');

    const catB = await insertCategory(conn.db, storeB.id, 'cat-b');
    const prodA = await insertProduct(conn.db, storeA.id, {
      sku: 'A1',
      slug: 'a1',
    });
    const prodB = await insertProduct(conn.db, storeB.id, {
      sku: 'B1',
      slug: 'b1',
    });
    const termB = await insertTerminal(conn.db, storeB.id, 'TB-1');
    const shiftA = await insertShift(conn.db, storeA.id, userA.id);
    const shiftB = await insertShift(conn.db, storeB.id, userB.id);
    const saleB = await insertSale(conn.db, storeB.id, shiftB.id, userB.id);

    // sessions -> users
    await expectPgErrorCode(
      () =>
        conn.db.insert(sessions).values({
          storeId: storeA.id,
          userId: userB.id,
          tokenHash: 'tok-cross',
          expiresAt: new Date(Date.now() + 60_000),
        }),
      '23503',
    );

    // audit_logs -> users (actor & approver)
    await expectPgErrorCode(
      () =>
        conn.db.insert(auditLogs).values({
          storeId: storeA.id,
          actorId: userB.id,
          action: 'test',
          entityType: 'test',
          entityId: storeA.id,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(auditLogs).values({
          storeId: storeA.id,
          actorId: userA.id,
          approverId: userB.id,
          action: 'test',
          entityType: 'test',
          entityId: storeA.id,
        }),
      '23503',
    );

    // store_features -> users
    await expectPgErrorCode(
      () =>
        conn.db.insert(storeFeatures).values({
          storeId: storeA.id,
          featureKey: 'weighted_items',
          enabled: true,
          enabledBy: userB.id,
        }),
      '23503',
    );

    // products -> categories
    await expectPgErrorCode(
      () =>
        conn.db.insert(products).values({
          storeId: storeA.id,
          categoryId: catB.id,
          sku: 'CROSS-CAT',
          slug: 'cross-cat',
          nameAr: 'منتج',
          costPricePiastres: 100n,
          sellingPricePiastres: 200n,
        }),
      '23503',
    );

    // product_barcodes -> products
    await expectPgErrorCode(
      () =>
        conn.db.insert(productBarcodes).values({
          storeId: storeA.id,
          productId: prodB.id,
          barcode: '99999999',
        }),
      '23503',
    );

    // stock_levels -> products
    await expectPgErrorCode(
      () =>
        conn.db.insert(stockLevels).values({
          storeId: storeA.id,
          productId: prodB.id,
          quantity: '1.000',
        }),
      '23503',
    );

    // stock_movements -> products & users
    await expectPgErrorCode(
      () =>
        conn.db.insert(stockMovements).values({
          storeId: storeA.id,
          productId: prodB.id,
          movementType: 'adjustment',
          quantityDelta: '1.000',
          quantityBefore: '0.000',
          quantityAfter: '1.000',
          referenceType: 'test',
          referenceId: prodB.id,
          createdBy: userA.id,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(stockMovements).values({
          storeId: storeA.id,
          productId: prodA.id,
          movementType: 'adjustment',
          quantityDelta: '1.000',
          quantityBefore: '0.000',
          quantityAfter: '1.000',
          referenceType: 'test',
          referenceId: prodA.id,
          createdBy: userB.id,
        }),
      '23503',
    );

    // shifts -> pos_terminals & users
    await expectPgErrorCode(
      () =>
        conn.db.insert(shifts).values({
          storeId: storeA.id,
          terminalId: termB.id,
          cashierId: userA.id,
          status: 'closed',
          openingCashPiastres: 0n,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(shifts).values({
          storeId: storeA.id,
          cashierId: userB.id,
          status: 'closed',
          openingCashPiastres: 0n,
        }),
      '23503',
    );

    // sales -> shifts, pos_terminals, users (cashier & voided_by)
    await expectPgErrorCode(
      () =>
        conn.db.insert(sales).values({
          storeId: storeA.id,
          shiftId: shiftB.id,
          cashierId: userA.id,
          invoiceNumber: 1n,
          idempotencyKey: 'cross-shift',
          status: 'completed',
          paymentMethod: 'cash',
          subtotalPiastres: 100n,
          totalPiastres: 100n,
          paidPiastres: 100n,
          totalCostPiastres: 50n,
          grossProfitPiastres: 50n,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(sales).values({
          storeId: storeA.id,
          shiftId: shiftA.id,
          terminalId: termB.id,
          cashierId: userA.id,
          invoiceNumber: 2n,
          idempotencyKey: 'cross-term',
          status: 'completed',
          paymentMethod: 'cash',
          subtotalPiastres: 100n,
          totalPiastres: 100n,
          paidPiastres: 100n,
          totalCostPiastres: 50n,
          grossProfitPiastres: 50n,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(sales).values({
          storeId: storeA.id,
          shiftId: shiftA.id,
          cashierId: userB.id,
          invoiceNumber: 3n,
          idempotencyKey: 'cross-cashier',
          status: 'completed',
          paymentMethod: 'cash',
          subtotalPiastres: 100n,
          totalPiastres: 100n,
          paidPiastres: 100n,
          totalCostPiastres: 50n,
          grossProfitPiastres: 50n,
        }),
      '23503',
    );
    await expectPgErrorCode(
      () =>
        conn.db.insert(sales).values({
          storeId: storeA.id,
          shiftId: shiftA.id,
          cashierId: userA.id,
          voidedBy: userB.id,
          invoiceNumber: 4n,
          idempotencyKey: 'cross-voided-by',
          status: 'voided',
          paymentMethod: 'cash',
          subtotalPiastres: 100n,
          totalPiastres: 100n,
          paidPiastres: 100n,
          totalCostPiastres: 50n,
          grossProfitPiastres: 50n,
        }),
      '23503',
    );

    // sale_items -> sales & products
    await expectPgErrorCode(
      () =>
        conn.db.insert(saleItems).values({
          storeId: storeA.id,
          saleId: saleB.id,
          productId: prodA.id,
          productNameSnapshotAr: 'منتج',
          quantity: '1.000',
          unitPricePiastres: 100n,
          unitCostPiastres: 50n,
          lineTotalPiastres: 100n,
          lineCostPiastres: 50n,
          lineProfitPiastres: 50n,
        }),
      '23503',
    );
    const saleA = await insertSale(conn.db, storeA.id, shiftA.id, userA.id, {
      invoiceNumber: 10n,
    });
    await expectPgErrorCode(
      () =>
        conn.db.insert(saleItems).values({
          storeId: storeA.id,
          saleId: saleA.id,
          productId: prodB.id,
          productNameSnapshotAr: 'منتج',
          quantity: '1.000',
          unitPricePiastres: 100n,
          unitCostPiastres: 50n,
          lineTotalPiastres: 100n,
          lineCostPiastres: 50n,
          lineProfitPiastres: 50n,
        }),
      '23503',
    );

    // sale_payments -> sales
    await expectPgErrorCode(
      () =>
        conn.db.insert(salePayments).values({
          storeId: storeA.id,
          saleId: saleB.id,
          method: 'cash',
          amountPiastres: 100n,
        }),
      '23503',
    );
  });

  it('enforces append-only triggers on audit_logs, stock_movements, sale_items, sale_payments and restricts sales updates', async () => {
    const store = await insertStore(conn.db);
    const owner = await insertUser(conn.db, store.id, 'owner1', 'owner');
    const product = await insertProduct(conn.db, store.id);
    const shift = await insertShift(conn.db, store.id, owner.id);
    const sale = await insertSale(conn.db, store.id, shift.id, owner.id);

    const [audit] = await conn.db
      .insert(auditLogs)
      .values({
        storeId: store.id,
        actorId: owner.id,
        action: 'sale.created',
        entityType: 'sale',
        entityId: sale.id,
      })
      .returning();

    const [movement] = await conn.db
      .insert(stockMovements)
      .values({
        storeId: store.id,
        productId: product.id,
        movementType: 'sale',
        quantityDelta: '-1.000',
        quantityBefore: '5.000',
        quantityAfter: '4.000',
        referenceType: 'sale',
        referenceId: sale.id,
        createdBy: owner.id,
      })
      .returning();

    const [item] = await conn.db
      .insert(saleItems)
      .values({
        storeId: store.id,
        saleId: sale.id,
        productId: product.id,
        productNameSnapshotAr: 'منتج',
        quantity: '1.000',
        unitPricePiastres: 1500n,
        unitCostPiastres: 1000n,
        lineTotalPiastres: 1500n,
        lineCostPiastres: 1000n,
        lineProfitPiastres: 500n,
      })
      .returning();

    const [payment] = await conn.db
      .insert(salePayments)
      .values({
        storeId: store.id,
        saleId: sale.id,
        method: 'cash',
        amountPiastres: 1500n,
      })
      .returning();

    // audit_logs: no UPDATE / DELETE
    await expectPgErrorCode(
      () =>
        conn.db
          .update(auditLogs)
          .set({ action: 'tampered' })
          .where(sql`${auditLogs.id} = ${audit!.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db.delete(auditLogs).where(sql`${auditLogs.id} = ${audit!.id}`),
      '55000',
    );

    // stock_movements: no UPDATE / DELETE
    await expectPgErrorCode(
      () =>
        conn.db
          .update(stockMovements)
          .set({ quantityDelta: '-2.000' })
          .where(sql`${stockMovements.id} = ${movement!.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .delete(stockMovements)
          .where(sql`${stockMovements.id} = ${movement!.id}`),
      '55000',
    );

    // sale_items: no UPDATE / DELETE
    await expectPgErrorCode(
      () =>
        conn.db
          .update(saleItems)
          .set({ unitPricePiastres: 1n })
          .where(sql`${saleItems.id} = ${item!.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () => conn.db.delete(saleItems).where(sql`${saleItems.id} = ${item!.id}`),
      '55000',
    );

    // sale_payments: no UPDATE / DELETE
    await expectPgErrorCode(
      () =>
        conn.db
          .update(salePayments)
          .set({ amountPiastres: 1n })
          .where(sql`${salePayments.id} = ${payment!.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .delete(salePayments)
          .where(sql`${salePayments.id} = ${payment!.id}`),
      '55000',
    );

    // sales: DELETE rejected, financial/identity UPDATE rejected, status/void UPDATE allowed
    await expectPgErrorCode(
      () => conn.db.delete(sales).where(sql`${sales.id} = ${sale.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .update(sales)
          .set({ totalPiastres: 9999n })
          .where(sql`${sales.id} = ${sale.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .update(sales)
          .set({ invoiceNumber: 99n })
          .where(sql`${sales.id} = ${sale.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .update(sales)
          .set({ idempotencyPayloadHash: 'tampered-hash' })
          .where(sql`${sales.id} = ${sale.id}`),
      '55000',
    );

    const [hashedSale] = await conn.db
      .insert(sales)
      .values({
        storeId: store.id,
        shiftId: shift.id,
        cashierId: owner.id,
        invoiceNumber: 2n,
        idempotencyKey: 'hashed-sale-key',
        idempotencyPayloadHash: 'sha256-initial-hash',
        status: 'completed',
        paymentMethod: 'cash',
        subtotalPiastres: 1500n,
        totalPiastres: 1500n,
        paidPiastres: 1500n,
        totalCostPiastres: 1000n,
        grossProfitPiastres: 500n,
      })
      .returning();
    expect(hashedSale?.idempotencyPayloadHash).toBe('sha256-initial-hash');

    await expectPgErrorCode(
      () =>
        conn.db
          .update(sales)
          .set({ idempotencyPayloadHash: 'sha256-different-hash' })
          .where(sql`${sales.id} = ${hashedSale!.id}`),
      '55000',
    );
    await expectPgErrorCode(
      () =>
        conn.db
          .update(sales)
          .set({ idempotencyPayloadHash: null })
          .where(sql`${sales.id} = ${hashedSale!.id}`),
      '55000',
    );

    const [voided] = await conn.db
      .update(sales)
      .set({
        status: 'voided',
        voidedBy: owner.id,
        voidedAt: new Date(),
        voidReason: 'Customer cancelled',
      })
      .where(sql`${sales.id} = ${sale.id}`)
      .returning();
    expect(voided?.status).toBe('voided');
    expect(voided?.voidReason).toBe('Customer cancelled');
  });
});
