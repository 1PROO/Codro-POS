import { eq } from 'drizzle-orm';
import {
  DEFAULT_STORE_FEATURES,
  STORE_FEATURE_KEYS,
  parseQuantityToMilli,
} from '@codro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbConnection } from './client.ts';
import { runMigrations } from './migrate.ts';
import { getCurrentPrice, ProductNotFoundError } from './pricing.ts';
import { storeFeatures, storeSequences, storeSettings } from './schema.ts';
import { initializeStore } from './store-init.ts';
import {
  getTestDatabaseUrl,
  insertProduct,
  insertStore,
  truncateAll,
} from './test-utils.ts';

describe('initializeStore and getCurrentPrice', () => {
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

  it('initializeStore creates default settings, features, and sequences and is idempotent', async () => {
    const store = await insertStore(conn.db, 'متجر التهيئة');

    await initializeStore(conn.db, store.id);

    const settings = await conn.db
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.storeId, store.id));
    expect(settings).toHaveLength(1);
    expect(settings[0]?.allowNegativeStock).toBe(false);
    expect(parseQuantityToMilli(settings[0]!.defaultLowStockThreshold)).toBe(
      5000n,
    );
    expect(settings[0]?.maxCashierDiscountBps).toBe(0);
    expect(settings[0]?.pricesIncludeVat).toBe(false);

    const features = await conn.db
      .select()
      .from(storeFeatures)
      .where(eq(storeFeatures.storeId, store.id));
    expect(features).toHaveLength(STORE_FEATURE_KEYS.length);
    for (const key of STORE_FEATURE_KEYS) {
      const row = features.find((f) => f.featureKey === key);
      expect(row?.enabled).toBe(DEFAULT_STORE_FEATURES[key]);
    }

    const sequences = await conn.db
      .select()
      .from(storeSequences)
      .where(eq(storeSequences.storeId, store.id));
    expect(sequences).toHaveLength(2);
    expect(sequences.find((s) => s.sequenceType === 'invoice')?.lastValue).toBe(
      0n,
    );
    expect(
      sequences.find((s) => s.sequenceType === 'return_invoice')?.lastValue,
    ).toBe(0n);

    // Mutate a setting and sequence, then call initializeStore a second time
    await conn.db
      .update(storeSettings)
      .set({ allowNegativeStock: true })
      .where(eq(storeSettings.storeId, store.id));
    await conn.db
      .update(storeSequences)
      .set({ lastValue: 42n })
      .where(eq(storeSequences.storeId, store.id));

    await initializeStore(conn.db, store.id);

    const settingsAfter = await conn.db
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.storeId, store.id));
    expect(settingsAfter).toHaveLength(1);
    expect(settingsAfter[0]?.allowNegativeStock).toBe(true);

    const sequencesAfter = await conn.db
      .select()
      .from(storeSequences)
      .where(eq(storeSequences.storeId, store.id));
    expect(
      sequencesAfter.find((s) => s.sequenceType === 'invoice')?.lastValue,
    ).toBe(42n);
  });

  it('getCurrentPrice returns bigint sellingPricePiastres scoped by store and excludes soft-deleted products', async () => {
    const storeA = await insertStore(conn.db, 'Store A');
    const storeB = await insertStore(conn.db, 'Store B');

    const active = await insertProduct(conn.db, storeA.id, {
      soldBy: 'weight',
      unitType: 'kg',
      costPricePiastres: 9000n,
      sellingPricePiastres: 12500n,
      vatRateBps: 1400,
    });
    const deleted = await insertProduct(conn.db, storeA.id, {
      deletedAt: new Date(),
    });

    const price = await getCurrentPrice(active.id, storeA.id, conn.db);
    expect(price).toEqual({
      sellingPricePiastres: 12500n,
      vatRateBps: 1400,
      unitType: 'kg',
    });
    expect('costPricePiastres' in price).toBe(false);

    await expect(
      getCurrentPrice(active.id, storeB.id, conn.db),
    ).rejects.toBeInstanceOf(ProductNotFoundError);

    await expect(
      getCurrentPrice(deleted.id, storeA.id, conn.db),
    ).rejects.toBeInstanceOf(ProductNotFoundError);

    await expect(
      getCurrentPrice(
        '00000000-0000-0000-0000-000000000000',
        storeA.id,
        conn.db,
      ),
    ).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
  });
});
