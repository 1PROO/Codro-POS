import {
  and,
  auditLogs,
  desc,
  eq,
  initializeStore,
  storeFeatures,
  type DbConnection,
} from '@codro/db';
import {
  storeFeatureDtoSchema,
  storeSettingsDtoSchema,
  type StoreFeatureDto,
  type StoreSettingsDto,
} from '@codro/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

describe('store features & store settings API', () => {
  let conn: DbConnection;

  beforeAll(() => {
    conn = createTestDbConnection();
  });

  beforeEach(async () => {
    await truncateAllTables(conn.db);
  }, 20_000);

  afterAll(async () => {
    await conn.close();
  }, 20_000);

  it('allows owner to toggle weighted_items and writes audit_logs, while rejecting manager/cashier and isolating stores', async () => {
    const storeA = await seedStore(conn.db, 'متجر أ', 'Store A');
    const storeB = await seedStore(conn.db, 'متجر ب', 'Store B');
    await initializeStore(conn.db, storeA.id);
    await initializeStore(conn.db, storeB.id);

    const ownerA = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'owner_a',
      fullName: 'Owner A',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'manager_a',
      fullName: 'Manager A',
      role: 'manager',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a',
      fullName: 'Cashier A',
      role: 'cashier',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeB.id,
      username: 'owner_b',
      fullName: 'Owner B',
      role: 'owner',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerACookie = (await loginAs(app, 'owner_a', 'Password123!')).cookie;
    const managerACookie = (await loginAs(app, 'manager_a', 'Password123!'))
      .cookie;
    const cashierACookie = (await loginAs(app, 'cashier_a', 'Password123!'))
      .cookie;
    const ownerBCookie = (await loginAs(app, 'owner_b', 'Password123!')).cookie;

    // All roles can list features
    for (const cookie of [ownerACookie, managerACookie, cashierACookie]) {
      const listRes = await app.request(
        '/api/store/features',
        { headers: { Cookie: cookie } },
        makeBindings(),
      );
      expect(listRes.status).toBe(200);
      const body = (await listRes.json()) as { features: StoreFeatureDto[] };
      expect(body.features).toHaveLength(8);
      for (const f of body.features) {
        expect(storeFeatureDtoSchema.safeParse(f).success).toBe(true);
      }
      const weighted = body.features.find(
        (f) => f.featureKey === 'weighted_items',
      );
      expect(weighted?.enabled).toBe(false);
    }

    // Manager & cashier cannot toggle features or update settings
    for (const cookie of [managerACookie, cashierACookie]) {
      const featureRes = await app.request(
        '/api/store/features/weighted_items',
        {
          method: 'PATCH',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        },
        makeBindings(),
      );
      expect(featureRes.status).toBe(403);

      const settingsRes = await app.request(
        '/api/store/settings',
        {
          method: 'PATCH',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ allowNegativeStock: true }),
        },
        makeBindings(),
      );
      expect(settingsRes.status).toBe(403);
    }

    // Unknown feature key -> 400 VALIDATION_ERROR
    const badKeyRes = await app.request(
      '/api/store/features/non_existent_feature',
      {
        method: 'PATCH',
        headers: { Cookie: ownerACookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
      makeBindings(),
    );
    expect(badKeyRes.status).toBe(400);

    // Owner enables weighted_items in Store A
    const enableRes = await app.request(
      '/api/store/features/weighted_items',
      {
        method: 'PATCH',
        headers: { Cookie: ownerACookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      },
      makeBindings(),
    );
    expect(enableRes.status).toBe(200);
    const enableBody = (await enableRes.json()) as {
      feature: StoreFeatureDto;
    };
    expect(storeFeatureDtoSchema.safeParse(enableBody.feature).success).toBe(
      true,
    );
    expect(enableBody.feature.featureKey).toBe('weighted_items');
    expect(enableBody.feature.enabled).toBe(true);
    expect(enableBody.feature.enabledBy).toBe(ownerA.id);
    expect(enableBody.feature.enabledAt).not.toBeNull();

    // Verify audit log row
    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, storeA.id),
          eq(auditLogs.action, 'store_feature.updated'),
        ),
      )
      .orderBy(desc(auditLogs.createdAt));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.actorId).toBe(ownerA.id);
    expect(logs[0]?.metadata).toMatchObject({
      featureKey: 'weighted_items',
      previousEnabled: false,
      enabled: true,
    });

    // Store B weighted_items remains false
    const storeBFeaturesRes = await app.request(
      '/api/store/features',
      { headers: { Cookie: ownerBCookie } },
      makeBindings(),
    );
    expect(storeBFeaturesRes.status).toBe(200);
    const storeBFeaturesBody = (await storeBFeaturesRes.json()) as {
      features: StoreFeatureDto[];
    };
    const storeBWeighted = storeBFeaturesBody.features.find(
      (f) => f.featureKey === 'weighted_items',
    );
    expect(storeBWeighted?.enabled).toBe(false);

    // Verify DB state directly
    const [dbStoreBWeighted] = await conn.db
      .select()
      .from(storeFeatures)
      .where(
        and(
          eq(storeFeatures.storeId, storeB.id),
          eq(storeFeatures.featureKey, 'weighted_items'),
        ),
      );
    expect(dbStoreBWeighted?.enabled).toBe(false);

    // Owner updates Store A settings & clears nullable fields
    const getSettingsRes = await app.request(
      '/api/store/settings',
      { headers: { Cookie: cashierACookie } },
      makeBindings(),
    );
    expect(getSettingsRes.status).toBe(200);
    const getSettingsBody = (await getSettingsRes.json()) as {
      settings: StoreSettingsDto;
    };
    expect(
      storeSettingsDtoSchema.safeParse(getSettingsBody.settings).success,
    ).toBe(true);
    expect(getSettingsBody.settings.defaultLowStockThreshold).toBe('5.000');

    const patchSettingsRes = await app.request(
      '/api/store/settings',
      {
        method: 'PATCH',
        headers: { Cookie: ownerACookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          allowNegativeStock: true,
          defaultLowStockThreshold: '2.5',
          maxCashierDiscountBps: 500,
          receiptHeaderAr: 'أهلاً بكم',
        }),
      },
      makeBindings(),
    );
    expect(patchSettingsRes.status).toBe(200);
    const patchSettingsBody = (await patchSettingsRes.json()) as {
      settings: StoreSettingsDto;
    };
    expect(patchSettingsBody.settings.allowNegativeStock).toBe(true);
    expect(patchSettingsBody.settings.defaultLowStockThreshold).toBe('2.500');
    expect(patchSettingsBody.settings.maxCashierDiscountBps).toBe(500);
    expect(patchSettingsBody.settings.receiptHeaderAr).toBe('أهلاً بكم');

    // Clear receiptHeaderAr to null
    const clearSettingsRes = await app.request(
      '/api/store/settings',
      {
        method: 'PATCH',
        headers: { Cookie: ownerACookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ receiptHeaderAr: null }),
      },
      makeBindings(),
    );
    expect(clearSettingsRes.status).toBe(200);
    const clearSettingsBody = (await clearSettingsRes.json()) as {
      settings: StoreSettingsDto;
    };
    expect(clearSettingsBody.settings.receiptHeaderAr).toBeNull();

    // Store B settings remain unaffected
    const storeBSettingsRes = await app.request(
      '/api/store/settings',
      { headers: { Cookie: ownerBCookie } },
      makeBindings(),
    );
    expect(storeBSettingsRes.status).toBe(200);
    const storeBSettingsBody = (await storeBSettingsRes.json()) as {
      settings: StoreSettingsDto;
    };
    expect(storeBSettingsBody.settings.allowNegativeStock).toBe(false);
    expect(storeBSettingsBody.settings.defaultLowStockThreshold).toBe('5.000');
  }, 25_000);
});
