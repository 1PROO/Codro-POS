import { initializeStore, type DbConnection } from '@codro/db';
import {
  barcodeLookupCashierResponseSchema,
  computeEan13CheckDigit,
  inferScaleConfigResponseSchema,
  SCALE_BARCODE_PRESETS,
  scaleConfigDtoSchema,
  type BarcodeLookupResponse,
  type InferScaleConfigResponse,
  type ScaleConfigDto,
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

describe('scale barcode configs & weighted barcode lookup API', () => {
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

  it('enforces 403 FEATURE_DISABLED when weighted_items=false and supports create, infer, weight/price lookup, and cashier restrictions when enabled', async () => {
    const storeA = await seedStore(conn.db, 'متجر أ', 'Store A');
    const storeB = await seedStore(conn.db, 'متجر ب', 'Store B');
    await initializeStore(conn.db, storeA.id);
    await initializeStore(conn.db, storeB.id);

    await seedUser(conn.db, {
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
    const ownerCookie = (await loginAs(app, 'owner_a', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager_a', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_a', 'Password123!'))
      .cookie;
    const ownerBCookie = (await loginAs(app, 'owner_b', 'Password123!')).cookie;

    // Presets endpoint works without store state leak
    const presetsRes = await app.request(
      '/api/scale-configs/presets',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(presetsRes.status).toBe(200);
    const presetsBody = (await presetsRes.json()) as {
      presets: typeof SCALE_BARCODE_PRESETS;
    };
    expect(presetsBody.presets).toEqual(SCALE_BARCODE_PRESETS);

    // ALL CRUD & infer scale-config endpoints return 403 FEATURE_DISABLED when weighted_items=false
    const dummyId = '11111111-1111-4111-8111-111111111111';
    const disabledCalls = [
      app.request(
        '/api/scale-configs',
        { headers: { Cookie: managerCookie } },
        makeBindings(),
      ),
      app.request(
        '/api/scale-configs',
        {
          method: 'POST',
          headers: {
            Cookie: managerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: 'Deli Scale',
            prefix: '20',
            barcodeLength: 13,
            productCodeLength: 5,
            valueType: 'weight',
            valueLength: 5,
            valueDecimals: 3,
            hasCheckDigit: true,
          }),
        },
        makeBindings(),
      ),
      app.request(
        '/api/scale-configs/infer',
        {
          method: 'POST',
          headers: {
            Cookie: managerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sampleBarcode: `201234500350${computeEan13CheckDigit('201234500350')}`,
            knownProductCode: '12345',
            valueType: 'weight',
            knownValueStr: '0.350',
          }),
        },
        makeBindings(),
      ),
      app.request(
        `/api/scale-configs/${dummyId}`,
        {
          method: 'PATCH',
          headers: {
            Cookie: managerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ name: 'Updated' }),
        },
        makeBindings(),
      ),
      app.request(
        `/api/scale-configs/${dummyId}`,
        {
          method: 'DELETE',
          headers: { Cookie: managerCookie },
        },
        makeBindings(),
      ),
    ];

    for (const promise of disabledCalls) {
      const res = await promise;
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('FEATURE_DISABLED');
    }

    // Enable weighted_items for Store A
    const enableRes = await app.request(
      '/api/store/features/weighted_items',
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ enabled: true }),
      },
      makeBindings(),
    );
    expect(enableRes.status).toBe(200);

    // Infer weight scale config from sample label
    const weightSample = `201234500350${computeEan13CheckDigit('201234500350')}`;
    const inferWeightRes = await app.request(
      '/api/scale-configs/infer',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sampleBarcode: weightSample,
          knownProductCode: '12345',
          valueType: 'weight',
          knownValueStr: '0.350',
          name: 'ميزان الأجبان',
        }),
      },
      makeBindings(),
    );
    expect(inferWeightRes.status).toBe(200);
    const inferWeightBody =
      (await inferWeightRes.json()) as InferScaleConfigResponse;
    expect(
      inferScaleConfigResponseSchema.safeParse(inferWeightBody).success,
    ).toBe(true);
    expect(inferWeightBody.config.prefix).toBe('20');
    expect(inferWeightBody.preview.valueType).toBe('weight');
    if (inferWeightBody.preview.valueType === 'weight') {
      expect(inferWeightBody.preview.quantity).toBe('0.350');
    }

    // Infer price scale config from sample label
    const priceSample = `215432104550${computeEan13CheckDigit('215432104550')}`;
    const inferPriceRes = await app.request(
      '/api/scale-configs/infer',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sampleBarcode: priceSample,
          knownProductCode: '54321',
          valueType: 'price',
          knownValueStr: '45.50',
          name: 'ميزان اللحوم',
        }),
      },
      makeBindings(),
    );
    expect(inferPriceRes.status).toBe(200);
    const inferPriceBody =
      (await inferPriceRes.json()) as InferScaleConfigResponse;
    expect(inferPriceBody.config.prefix).toBe('21');
    expect(inferPriceBody.preview.valueType).toBe('price');
    if (inferPriceBody.preview.valueType === 'price') {
      expect(inferPriceBody.preview.pricePiastres).toBe(4550);
    }

    // Create both configs in DB
    const createWeightCfgRes = await app.request(
      '/api/scale-configs',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(inferWeightBody.config),
      },
      makeBindings(),
    );
    expect(createWeightCfgRes.status).toBe(201);
    const weightCfgBody = (await createWeightCfgRes.json()) as {
      scaleConfig: ScaleConfigDto;
    };
    expect(
      scaleConfigDtoSchema.safeParse(weightCfgBody.scaleConfig).success,
    ).toBe(true);

    const createPriceCfgRes = await app.request(
      '/api/scale-configs',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(inferPriceBody.config),
      },
      makeBindings(),
    );
    expect(createPriceCfgRes.status).toBe(201);
    const priceCfgBody = (await createPriceCfgRes.json()) as {
      scaleConfig: ScaleConfigDto;
    };

    // Duplicate prefix -> 409 DUPLICATE_PREFIX
    const dupPrefixRes = await app.request(
      '/api/scale-configs',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(inferWeightBody.config),
      },
      makeBindings(),
    );
    expect(dupPrefixRes.status).toBe(409);
    expect(
      ((await dupPrefixRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DUPLICATE_PREFIX');

    // Cashier mutations rejected with 403
    expect(
      (
        await app.request(
          '/api/scale-configs',
          {
            method: 'POST',
            headers: {
              Cookie: cashierCookie,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(inferWeightBody.config),
          },
          makeBindings(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          '/api/scale-configs/infer',
          {
            method: 'POST',
            headers: {
              Cookie: cashierCookie,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              sampleBarcode: weightSample,
              knownProductCode: '12345',
              valueType: 'weight',
              knownValueStr: '0.350',
            }),
          },
          makeBindings(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/scale-configs/${weightCfgBody.scaleConfig.id}`,
          {
            method: 'PATCH',
            headers: {
              Cookie: cashierCookie,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: 'Hack' }),
          },
          makeBindings(),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/scale-configs/${weightCfgBody.scaleConfig.id}`,
          {
            method: 'DELETE',
            headers: { Cookie: cashierCookie },
          },
          makeBindings(),
        )
      ).status,
    ).toBe(403);

    // Create weighted products matching SKUs 12345 and 54321
    const prod1Res = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: '12345',
          nameAr: 'جبنة رومي',
          slug: 'roomy-cheese',
          soldBy: 'weight',
          unitType: 'kg',
          costPricePiastres: 18000,
          sellingPricePiastres: 24000,
          initialStock: '10.000',
        }),
      },
      makeBindings(),
    );
    expect(prod1Res.status).toBe(201);

    const prod2Res = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: '54321',
          nameAr: 'لحم مفروم',
          slug: 'minced-beef',
          soldBy: 'weight',
          unitType: 'kg',
          costPricePiastres: 30000,
          sellingPricePiastres: 38000,
          initialStock: '5.000',
        }),
      },
      makeBindings(),
    );
    expect(prod2Res.status).toBe(201);

    // Lookup weight scale barcode as cashier
    const weightLookupRes = await app.request(
      `/api/products/lookup/${weightSample}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(weightLookupRes.status).toBe(200);
    const weightLookupBody =
      (await weightLookupRes.json()) as BarcodeLookupResponse;
    expect(
      barcodeLookupCashierResponseSchema.safeParse(weightLookupBody).success,
    ).toBe(true);
    expect(weightLookupBody.kind).toBe('scale');
    if (weightLookupBody.kind === 'scale') {
      expect(weightLookupBody.product.sku).toBe('12345');
      expect('costPricePiastres' in weightLookupBody.product).toBe(false);
      expect(weightLookupBody.parsed.valueType).toBe('weight');
      if (weightLookupBody.parsed.valueType === 'weight') {
        expect(weightLookupBody.parsed.quantity).toBe('0.350');
      }
    }

    // Lookup price scale barcode as cashier
    const priceLookupRes = await app.request(
      `/api/products/lookup/${priceSample}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(priceLookupRes.status).toBe(200);
    const priceLookupBody =
      (await priceLookupRes.json()) as BarcodeLookupResponse;
    expect(
      barcodeLookupCashierResponseSchema.safeParse(priceLookupBody).success,
    ).toBe(true);
    expect(priceLookupBody.kind).toBe('scale');
    if (priceLookupBody.kind === 'scale') {
      expect(priceLookupBody.product.sku).toBe('54321');
      expect(priceLookupBody.parsed.valueType).toBe('price');
      if (priceLookupBody.parsed.valueType === 'price') {
        expect(priceLookupBody.parsed.pricePiastres).toBe(4550);
      }
    }

    // PATCH invalid geometry rejected
    const badGeometryRes = await app.request(
      `/api/scale-configs/${priceCfgBody.scaleConfig.id}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ productCodeLength: 6 }),
      },
      makeBindings(),
    );
    expect(badGeometryRes.status).toBe(400);

    // Store B still has weighted_items=false -> 403 FEATURE_DISABLED even if targeting Store A config ID
    const foreignDeleteRes = await app.request(
      `/api/scale-configs/${priceCfgBody.scaleConfig.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: ownerBCookie },
      },
      makeBindings(),
    );
    expect(foreignDeleteRes.status).toBe(403);

    // Delete price scale config -> prefix '21' can be recreated
    const delCfgRes = await app.request(
      `/api/scale-configs/${priceCfgBody.scaleConfig.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: managerCookie },
      },
      makeBindings(),
    );
    expect(delCfgRes.status).toBe(200);

    const recreateRes = await app.request(
      '/api/scale-configs',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(inferPriceBody.config),
      },
      makeBindings(),
    );
    expect(recreateRes.status).toBe(201);
  }, 25_000);
});
