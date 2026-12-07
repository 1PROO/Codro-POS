import { eq } from 'drizzle-orm';
import { parseQuantityToMilli } from '@codro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import {
  categories,
  productBarcodes,
  products,
  scaleBarcodeConfigs,
  stockLevels,
  stockMovements,
} from './schema.ts';
import { assertSafeSeedEnvironment, seedDevStore } from './seed.ts';
import {
  getTestDatabaseUrl,
  insertStore,
  insertUser,
  truncateAll,
} from './test-utils.ts';

describe('dev seed idempotency and production safety guard', () => {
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

  it('refuses NODE_ENV=production or non-_dev/_test database names', () => {
    expect(() =>
      assertSafeSeedEnvironment(
        'postgres://pos:pos@localhost:5432/pos_dev',
        'production',
      ),
    ).toThrow(/production/i);

    expect(() =>
      assertSafeSeedEnvironment(
        'postgres://pos:pos@localhost:5432/pos_prod',
        'development',
      ),
    ).toThrow(/_dev.*_test/);

    expect(() =>
      assertSafeSeedEnvironment(
        'postgres://pos:pos@localhost:5432/postgres',
        'development',
      ),
    ).toThrow(/_dev.*_test/);

    expect(() =>
      assertSafeSeedEnvironment(
        'postgres://pos:pos@localhost:5432/pos_dev',
        'development',
      ),
    ).not.toThrow();

    expect(() =>
      assertSafeSeedEnvironment(
        'postgres://pos:pos@localhost:5432/pos_test',
        'test',
      ),
    ).not.toThrow();
  });

  it('seeds expected Egyptian supermarket demo data idempotently', async () => {
    const store = await insertStore(conn.db, 'سوبر ماركت التجربة');
    const owner = await insertUser(conn.db, store.id, 'owner1', 'owner');

    const first = await seedDevStore(conn.db, store.id, owner.id);
    expect(first.categoriesTotal).toBe(6);
    expect(first.productsTotal).toBe(40);
    expect(first.barcodesTotal).toBe(43);
    expect(first.stockLevelsTotal).toBe(40);
    expect(first.stockMovementsAdded).toBe(40);
    expect(first.scaleConfigsTotal).toBe(1);

    const allProducts = await conn.db
      .select()
      .from(products)
      .where(eq(products.storeId, store.id));
    expect(allProducts.filter((p) => p.soldBy === 'unit')).toHaveLength(34);
    expect(
      allProducts.filter((p) => p.soldBy === 'weight' && p.unitType === 'kg'),
    ).toHaveLength(6);
    expect(allProducts.filter((p) => !p.isPublished)).toHaveLength(4);

    const allBarcodes = await conn.db
      .select()
      .from(productBarcodes)
      .where(eq(productBarcodes.storeId, store.id));
    expect(
      allBarcodes.some((b) => parseQuantityToMilli(b.packQuantity) > 1000n),
    ).toBe(true);

    const scales = await conn.db
      .select()
      .from(scaleBarcodeConfigs)
      .where(eq(scaleBarcodeConfigs.storeId, store.id));
    expect(scales).toHaveLength(1);
    expect(scales[0]?.prefix).toBe('20');
    expect(scales[0]?.name).toContain('DEMO');

    // Run seed a second time — counts must stay identical with 0 new movements
    const second = await seedDevStore(conn.db, store.id, owner.id);
    expect(second.categoriesTotal).toBe(6);
    expect(second.productsTotal).toBe(40);
    expect(second.barcodesTotal).toBe(43);
    expect(second.stockLevelsTotal).toBe(40);
    expect(second.stockMovementsAdded).toBe(0);
    expect(second.scaleConfigsTotal).toBe(1);

    const [cats, prods, bcs, levels, moves] = await Promise.all([
      conn.db.select().from(categories).where(eq(categories.storeId, store.id)),
      conn.db.select().from(products).where(eq(products.storeId, store.id)),
      conn.db
        .select()
        .from(productBarcodes)
        .where(eq(productBarcodes.storeId, store.id)),
      conn.db
        .select()
        .from(stockLevels)
        .where(eq(stockLevels.storeId, store.id)),
      conn.db
        .select()
        .from(stockMovements)
        .where(eq(stockMovements.storeId, store.id)),
    ]);

    expect(cats).toHaveLength(6);
    expect(prods).toHaveLength(40);
    expect(bcs).toHaveLength(43);
    expect(levels).toHaveLength(40);
    expect(moves).toHaveLength(40);
  });
});
