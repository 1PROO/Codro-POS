import { initializeStore, type DbConnection } from '@codro/db';
import { computeEan13CheckDigit } from '@codro/shared';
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

describe('RBAC role matrix across all routes', () => {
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

  it('enforces exact role permissions for every endpoint x every role (+ unauthenticated)', async () => {
    const store = await seedStore(conn.db);
    await initializeStore(conn.db, store.id);
    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
      password: 'Password123!',
    });
    const manager = await seedUser(conn.db, {
      storeId: store.id,
      username: 'manager1',
      fullName: 'Manager',
      role: 'manager',
      password: 'Password123!',
    });
    const cashier = await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier1',
      fullName: 'Cashier',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);

    const ownerCookie = (await loginAs(app, 'owner1', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager1', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;

    const req = async (
      method: string,
      path: string,
      cookie?: string,
      body?: unknown,
    ) =>
      app.request(
        path,
        {
          method,
          headers: {
            ...(cookie ? { Cookie: cookie } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        makeBindings(),
      );

    // GET /api/health (public)
    expect((await req('GET', '/api/health')).status).toBe(200);

    // GET /api/me
    expect((await req('GET', '/api/me')).status).toBe(401);
    expect((await req('GET', '/api/me', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/me', managerCookie)).status).toBe(200);
    expect((await req('GET', '/api/me', cashierCookie)).status).toBe(200);

    // GET /api/users (owner only)
    expect((await req('GET', '/api/users')).status).toBe(401);
    expect((await req('GET', '/api/users', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/users', managerCookie)).status).toBe(403);
    expect((await req('GET', '/api/users', cashierCookie)).status).toBe(403);

    // POST /api/users (owner only)
    const createPayload = {
      username: 'new_cashier',
      fullName: 'New Cashier',
      role: 'cashier',
      password: 'Password123!',
    };
    expect(
      (await req('POST', '/api/users', undefined, createPayload)).status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/users', managerCookie, createPayload)).status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/users', cashierCookie, createPayload)).status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/users', ownerCookie, createPayload)).status,
    ).toBe(201);

    // PATCH /api/users/:id (owner only)
    const patchPayload = { fullName: 'Updated Cashier' };
    expect(
      (await req('PATCH', `/api/users/${cashier.id}`, undefined, patchPayload))
        .status,
    ).toBe(401);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          managerCookie,
          patchPayload,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          cashierCookie,
          patchPayload,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          `/api/users/${cashier.id}`,
          ownerCookie,
          patchPayload,
        )
      ).status,
    ).toBe(200);

    // GET /api/probes/manager-only (owner | manager)
    expect((await req('GET', '/api/probes/manager-only')).status).toBe(401);
    expect(
      (await req('GET', '/api/probes/manager-only', ownerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/probes/manager-only', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/probes/manager-only', cashierCookie)).status,
    ).toBe(403);

    // GET /api/probes/users/:userId/summary (owner | manager | self-cashier)
    expect(
      (await req('GET', `/api/probes/users/${owner.id}/summary`)).status,
    ).toBe(401);
    expect(
      (await req('GET', `/api/probes/users/${cashier.id}/summary`, ownerCookie))
        .status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${cashier.id}/summary`,
          managerCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${cashier.id}/summary`,
          cashierCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await req(
          'GET',
          `/api/probes/users/${manager.id}/summary`,
          cashierCookie,
        )
      ).status,
    ).toBe(404);

    // Phase 3: Store features & settings
    expect((await req('GET', '/api/store/features')).status).toBe(401);
    expect((await req('GET', '/api/store/features', ownerCookie)).status).toBe(
      200,
    );
    expect(
      (await req('GET', '/api/store/features', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/store/features', cashierCookie)).status,
    ).toBe(200);

    expect(
      (
        await req('PATCH', '/api/store/features/weighted_items', undefined, {
          enabled: true,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await req(
          'PATCH',
          '/api/store/features/weighted_items',
          managerCookie,
          { enabled: true },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          '/api/store/features/weighted_items',
          cashierCookie,
          { enabled: true },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req('PATCH', '/api/store/features/weighted_items', ownerCookie, {
          enabled: true,
        })
      ).status,
    ).toBe(200);

    expect((await req('GET', '/api/store/settings')).status).toBe(401);
    expect((await req('GET', '/api/store/settings', ownerCookie)).status).toBe(
      200,
    );
    expect(
      (await req('GET', '/api/store/settings', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/store/settings', cashierCookie)).status,
    ).toBe(200);

    expect(
      (
        await req('PATCH', '/api/store/settings', undefined, {
          allowNegativeStock: false,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await req('PATCH', '/api/store/settings', managerCookie, {
          allowNegativeStock: false,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('PATCH', '/api/store/settings', cashierCookie, {
          allowNegativeStock: false,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('PATCH', '/api/store/settings', ownerCookie, {
          allowNegativeStock: false,
        })
      ).status,
    ).toBe(200);

    // Phase 3: Categories
    expect((await req('GET', '/api/categories')).status).toBe(401);
    expect((await req('GET', '/api/categories', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/categories', managerCookie)).status).toBe(
      200,
    );
    expect((await req('GET', '/api/categories', cashierCookie)).status).toBe(
      200,
    );

    const catPayload = { nameAr: 'ألبان', slug: 'rbac-dairy', sortOrder: 1 };
    expect(
      (await req('POST', '/api/categories', undefined, catPayload)).status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/categories', cashierCookie, catPayload)).status,
    ).toBe(403);
    const createdCatRes = await req(
      'POST',
      '/api/categories',
      managerCookie,
      catPayload,
    );
    expect(createdCatRes.status).toBe(201);
    const createdCatId = (
      (await createdCatRes.json()) as { category: { id: string } }
    ).category.id;

    expect(
      (
        await req('PATCH', `/api/categories/${createdCatId}`, undefined, {
          nameAr: 'ألبان ٢',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await req('PATCH', `/api/categories/${createdCatId}`, cashierCookie, {
          nameAr: 'ألبان ٢',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('PATCH', `/api/categories/${createdCatId}`, ownerCookie, {
          nameAr: 'ألبان ٢',
        })
      ).status,
    ).toBe(200);

    // Phase 3: Products, Barcodes & CSV Import
    expect((await req('GET', '/api/products')).status).toBe(401);
    expect((await req('GET', '/api/products', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/products', managerCookie)).status).toBe(200);
    expect((await req('GET', '/api/products', cashierCookie)).status).toBe(200);

    const prodPayload = {
      categoryId: createdCatId,
      sku: 'RBAC-1',
      nameAr: 'منتج اختبار',
      slug: 'rbac-product-1',
      costPricePiastres: 1000,
      sellingPricePiastres: 1500,
      primaryBarcode: '6221000999001',
    };
    expect(
      (await req('POST', '/api/products', undefined, prodPayload)).status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/products', cashierCookie, prodPayload)).status,
    ).toBe(403);
    const createdProdRes = await req(
      'POST',
      '/api/products',
      managerCookie,
      prodPayload,
    );
    expect(createdProdRes.status).toBe(201);
    const createdProdId = (
      (await createdProdRes.json()) as { product: { id: string } }
    ).product.id;

    expect((await req('GET', `/api/products/${createdProdId}`)).status).toBe(
      401,
    );
    expect(
      (await req('GET', `/api/products/${createdProdId}`, ownerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', `/api/products/${createdProdId}`, managerCookie))
        .status,
    ).toBe(200);
    expect(
      (await req('GET', `/api/products/${createdProdId}`, cashierCookie))
        .status,
    ).toBe(200);

    expect(
      (await req('GET', '/api/products/lookup/6221000999001')).status,
    ).toBe(401);
    expect(
      (await req('GET', '/api/products/lookup/6221000999001', ownerCookie))
        .status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/products/lookup/6221000999001', managerCookie))
        .status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/products/lookup/6221000999001', cashierCookie))
        .status,
    ).toBe(200);

    expect(
      (
        await req('PATCH', `/api/products/${createdProdId}`, undefined, {
          sellingPricePiastres: 1600,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await req('PATCH', `/api/products/${createdProdId}`, cashierCookie, {
          sellingPricePiastres: 1600,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('PATCH', `/api/products/${createdProdId}`, ownerCookie, {
          sellingPricePiastres: 1600,
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await req(
          'POST',
          `/api/products/${createdProdId}/barcodes`,
          undefined,
          { barcode: '6221000999002' },
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await req(
          'POST',
          `/api/products/${createdProdId}/barcodes`,
          cashierCookie,
          { barcode: '6221000999002' },
        )
      ).status,
    ).toBe(403);
    const addedBarcodeRes = await req(
      'POST',
      `/api/products/${createdProdId}/barcodes`,
      managerCookie,
      { barcode: '6221000999002' },
    );
    expect(addedBarcodeRes.status).toBe(201);
    const addedBarcodeId = (
      (await addedBarcodeRes.json()) as { barcode: { id: string } }
    ).barcode.id;

    expect(
      (
        await req(
          'DELETE',
          `/api/products/${createdProdId}/barcodes/${addedBarcodeId}`,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await req(
          'DELETE',
          `/api/products/${createdProdId}/barcodes/${addedBarcodeId}`,
          cashierCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'DELETE',
          `/api/products/${createdProdId}/barcodes/${addedBarcodeId}`,
          ownerCookie,
        )
      ).status,
    ).toBe(200);

    const csvPayload = {
      csvText:
        'sku,name_ar,slug,cost_price_piastres,selling_price_piastres\nRBAC-CSV,منتج سى اس فى,rbac-csv,100,200',
    };
    expect(
      (await req('POST', '/api/products/import-csv', undefined, csvPayload))
        .status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/products/import-csv', cashierCookie, csvPayload))
        .status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/products/import-csv', managerCookie, csvPayload))
        .status,
    ).toBe(200);

    // Phase 3: Scale configs (weighted_items already enabled above)
    expect((await req('GET', '/api/scale-configs/presets')).status).toBe(401);
    expect(
      (await req('GET', '/api/scale-configs/presets', ownerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/scale-configs/presets', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/scale-configs/presets', cashierCookie)).status,
    ).toBe(200);

    expect((await req('GET', '/api/scale-configs')).status).toBe(401);
    expect((await req('GET', '/api/scale-configs', ownerCookie)).status).toBe(
      200,
    );
    expect((await req('GET', '/api/scale-configs', managerCookie)).status).toBe(
      200,
    );
    expect((await req('GET', '/api/scale-configs', cashierCookie)).status).toBe(
      200,
    );

    const inferPayload = {
      sampleBarcode: `201234500350${computeEan13CheckDigit('201234500350')}`,
      knownProductCode: '12345',
      valueType: 'weight',
      knownValueStr: '0.350',
    };
    expect(
      (await req('POST', '/api/scale-configs/infer', undefined, inferPayload))
        .status,
    ).toBe(401);
    expect(
      (
        await req(
          'POST',
          '/api/scale-configs/infer',
          cashierCookie,
          inferPayload,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'POST',
          '/api/scale-configs/infer',
          managerCookie,
          inferPayload,
        )
      ).status,
    ).toBe(200);

    const scaleCfgPayload = {
      name: 'RBAC Scale',
      prefix: '20',
      barcodeLength: 13,
      productCodeLength: 5,
      valueType: 'weight',
      valueLength: 5,
      valueDecimals: 3,
      hasCheckDigit: true,
    };
    expect(
      (await req('POST', '/api/scale-configs', undefined, scaleCfgPayload))
        .status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/scale-configs', cashierCookie, scaleCfgPayload))
        .status,
    ).toBe(403);
    const createdScaleRes = await req(
      'POST',
      '/api/scale-configs',
      managerCookie,
      scaleCfgPayload,
    );
    expect(createdScaleRes.status).toBe(201);
    const createdScaleId = (
      (await createdScaleRes.json()) as { scaleConfig: { id: string } }
    ).scaleConfig.id;

    expect(
      (
        await req('PATCH', `/api/scale-configs/${createdScaleId}`, undefined, {
          name: 'RBAC Scale Updated',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await req(
          'PATCH',
          `/api/scale-configs/${createdScaleId}`,
          cashierCookie,
          { name: 'RBAC Scale Updated' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await req(
          'PATCH',
          `/api/scale-configs/${createdScaleId}`,
          ownerCookie,
          { name: 'RBAC Scale Updated' },
        )
      ).status,
    ).toBe(200);

    expect(
      (await req('DELETE', `/api/scale-configs/${createdScaleId}`)).status,
    ).toBe(401);
    expect(
      (
        await req(
          'DELETE',
          `/api/scale-configs/${createdScaleId}`,
          cashierCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (await req('DELETE', `/api/scale-configs/${createdScaleId}`, ownerCookie))
        .status,
    ).toBe(200);

    // Phase 3: Stock receive & movements
    const stockPayload = { productId: createdProdId, quantity: '5.000' };
    expect(
      (await req('POST', '/api/stock/receive', undefined, stockPayload)).status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/stock/receive', cashierCookie, stockPayload))
        .status,
    ).toBe(403);
    expect(
      (await req('POST', '/api/stock/receive', managerCookie, stockPayload))
        .status,
    ).toBe(200);
    expect(
      (await req('POST', '/api/stock/receive', ownerCookie, stockPayload))
        .status,
    ).toBe(200);

    expect((await req('GET', '/api/stock/movements')).status).toBe(401);
    expect(
      (await req('GET', '/api/stock/movements', cashierCookie)).status,
    ).toBe(403);
    expect(
      (await req('GET', '/api/stock/movements', managerCookie)).status,
    ).toBe(200);
    expect((await req('GET', '/api/stock/movements', ownerCookie)).status).toBe(
      200,
    );

    // Phase 4: Shifts & Sales
    const openShiftPayload = { openingCashPiastres: 10000 };
    expect(
      (await req('POST', '/api/shifts/open', undefined, openShiftPayload))
        .status,
    ).toBe(401);
    expect(
      (await req('POST', '/api/shifts/open', ownerCookie, openShiftPayload))
        .status,
    ).toBe(201);
    expect(
      (await req('POST', '/api/shifts/open', managerCookie, openShiftPayload))
        .status,
    ).toBe(201);
    expect(
      (await req('POST', '/api/shifts/open', cashierCookie, openShiftPayload))
        .status,
    ).toBe(201);

    expect((await req('GET', '/api/shifts/current')).status).toBe(401);
    expect((await req('GET', '/api/shifts/current', ownerCookie)).status).toBe(
      200,
    );
    expect(
      (await req('GET', '/api/shifts/current', managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', '/api/shifts/current', cashierCookie)).status,
    ).toBe(200);

    const makeSalePayload = (key: string) => ({
      idempotencyKey: key,
      items: [{ productId: createdProdId, quantity: '1' }],
      payments: [{ method: 'cash', amountPiastres: 1600 }],
    });
    expect(
      (
        await req(
          'POST',
          '/api/sales',
          undefined,
          makeSalePayload('rbac-unauth'),
        )
      ).status,
    ).toBe(401);
    const ownerSaleRes = await req(
      'POST',
      '/api/sales',
      ownerCookie,
      makeSalePayload('rbac-owner'),
    );
    expect(ownerSaleRes.status).toBe(201);
    const ownerSaleId = (
      (await ownerSaleRes.json()) as { sale: { id: string } }
    ).sale.id;

    const managerSaleRes = await req(
      'POST',
      '/api/sales',
      managerCookie,
      makeSalePayload('rbac-manager'),
    );
    expect(managerSaleRes.status).toBe(201);

    const cashierSaleRes = await req(
      'POST',
      '/api/sales',
      cashierCookie,
      makeSalePayload('rbac-cashier'),
    );
    expect(cashierSaleRes.status).toBe(201);
    const cashierSaleBody = (await cashierSaleRes.json()) as {
      sale: Record<string, unknown> & { id: string };
    };
    expect('totalCostPiastres' in cashierSaleBody.sale).toBe(false);
    expect('grossProfitPiastres' in cashierSaleBody.sale).toBe(false);
    const cashierSaleId = cashierSaleBody.sale.id;

    expect((await req('GET', '/api/sales')).status).toBe(401);
    expect((await req('GET', '/api/sales', ownerCookie)).status).toBe(200);
    expect((await req('GET', '/api/sales', managerCookie)).status).toBe(200);
    expect((await req('GET', '/api/sales', cashierCookie)).status).toBe(200);

    expect((await req('GET', `/api/sales/${cashierSaleId}`)).status).toBe(401);
    expect(
      (await req('GET', `/api/sales/${cashierSaleId}`, ownerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', `/api/sales/${cashierSaleId}`, managerCookie)).status,
    ).toBe(200);
    expect(
      (await req('GET', `/api/sales/${cashierSaleId}`, cashierCookie)).status,
    ).toBe(200);
    // IDOR: cashier cannot read owner's sale
    expect(
      (await req('GET', `/api/sales/${ownerSaleId}`, cashierCookie)).status,
    ).toBe(404);

    // Cleanup DELETE product & category RBAC
    expect((await req('DELETE', `/api/products/${createdProdId}`)).status).toBe(
      401,
    );
    expect(
      (await req('DELETE', `/api/products/${createdProdId}`, cashierCookie))
        .status,
    ).toBe(403);
    expect(
      (await req('DELETE', `/api/products/${createdProdId}`, managerCookie))
        .status,
    ).toBe(200);

    expect(
      (await req('DELETE', `/api/categories/${createdCatId}`)).status,
    ).toBe(401);
    expect(
      (await req('DELETE', `/api/categories/${createdCatId}`, cashierCookie))
        .status,
    ).toBe(403);
    expect(
      (await req('DELETE', `/api/categories/${createdCatId}`, ownerCookie))
        .status,
    ).toBe(200);

    // POST /api/auth/logout
    expect((await req('POST', '/api/auth/logout')).status).toBe(401);
    expect((await req('POST', '/api/auth/logout', cashierCookie)).status).toBe(
      200,
    );
    expect((await req('POST', '/api/auth/logout', managerCookie)).status).toBe(
      200,
    );
    expect((await req('POST', '/api/auth/logout', ownerCookie)).status).toBe(
      200,
    );
  }, 25_000);
});
