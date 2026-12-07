import {
  and,
  auditLogs,
  categories,
  eq,
  initializeStore,
  products,
  stockLevels,
  stockMovements,
  type DbConnection,
} from '@codro/db';
import { importCsvResponseSchema, type ImportCsvResponse } from '@codro/shared';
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

describe('CSV product bulk import API', () => {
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

  it('imports valid RFC-4180 CSV with quoted Arabic names and pack_quantity, isolates bad rows, and enforces weighted_items toggle', async () => {
    const store = await seedStore(conn.db, 'متجر الاستيراد', 'Import Store');
    await initializeStore(conn.db, store.id);

    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'manager1',
      fullName: 'Manager',
      role: 'manager',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier1',
      fullName: 'Cashier',
      role: 'cashier',
      password: 'Password123!',
    });

    await conn.db.insert(categories).values({
      storeId: store.id,
      nameAr: 'مشروبات',
      nameEn: 'Beverages',
      slug: 'beverages',
      sortOrder: 1,
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner1', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager1', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;

    // Cashier forbidden
    const cashierRes = await app.request(
      '/api/products/import-csv',
      {
        method: 'POST',
        headers: {
          Cookie: cashierCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          csvText:
            'sku,name_ar,slug,cost_price_piastres,selling_price_piastres\nS1,ماء,water,200,300',
        }),
      },
      makeBindings(),
    );
    expect(cashierRes.status).toBe(403);

    // Malformed CSV (unclosed quote) -> 400 INVALID_CSV
    const badCsvRes = await app.request(
      '/api/products/import-csv',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          csvText:
            'sku,name_ar,slug,cost_price_piastres,selling_price_piastres\nS1,"unclosed,water,200,300',
        }),
      },
      makeBindings(),
    );
    expect(badCsvRes.status).toBe(400);
    expect(
      ((await badCsvRes.json()) as { error: { code: string } }).error.code,
    ).toBe('INVALID_CSV');

    // Valid CSV with BOM, CRLF, quoted Arabic name with comma + doubled quotes, pack_quantity, initial_stock
    const validCsv =
      '\uFEFFsku,name_ar,name_en,slug,category_slug,sold_by,unit_type,cost_price_piastres,selling_price_piastres,barcode,pack_quantity,initial_stock,is_published\r\n' +
      'BEV-001,"عصير برتقال, ""طبيعي"" ١ لتر",Orange Juice 1L,orange-juice-1l,beverages,unit,piece,1800,2500,6221000001012,6.000,12.000,true\r\n' +
      'BEV-002,"مياه معدنية ١.٥ لتر",Mineral Water,mineral-water-15l,beverages,unit,piece,500,800,6221000001029,1.000,0.000,false\r\n';

    const validRes = await app.request(
      '/api/products/import-csv',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ csvText: validCsv }),
      },
      makeBindings(),
    );
    expect(validRes.status).toBe(200);
    const validBody = (await validRes.json()) as ImportCsvResponse;
    expect(importCsvResponseSchema.safeParse(validBody).success).toBe(true);
    expect(validBody).toEqual({
      totalRows: 2,
      createdCount: 2,
      updatedCount: 0,
      skippedCount: 0,
      errors: [],
    });

    // Verify initial stock & stock movement created for BEV-001
    const [bev1] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.sku, 'BEV-001')));
    expect(bev1?.nameAr).toBe('عصير برتقال, "طبيعي" ١ لتر');
    expect(bev1?.isPublished).toBe(true);

    const [bev1Stock] = await conn.db
      .select()
      .from(stockLevels)
      .where(
        and(
          eq(stockLevels.storeId, store.id),
          eq(stockLevels.productId, bev1!.id),
        ),
      );
    expect(Number(bev1Stock?.quantity)).toBe(12);

    const bev1Movements = await conn.db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.storeId, store.id),
          eq(stockMovements.productId, bev1!.id),
        ),
      );
    expect(bev1Movements).toHaveLength(1);
    expect(bev1Movements[0]?.referenceType).toBe('csv_import');

    // Mixed CSV: 1 valid unit row, 1 duplicate SKU, 1 bad slug, 1 missing category, 1 weighted row while weighted_items=false
    const mixedCsv = [
      'sku,name_ar,name_en,slug,category_slug,sold_by,unit_type,cost_price_piastres,selling_price_piastres,barcode,pack_quantity,initial_stock,is_published',
      'BEV-003,شاي أخضر,Green Tea,green-tea,beverages,unit,piece,2000,2800,6221000001036,1.000,5.000,true',
      'BEV-001,مكرر كود,,dup-sku,beverages,unit,piece,100,200,6221000001043,1.000,0.000,false',
      'BEV-004,سلاج خاطئ,,INVALID SLUG,beverages,unit,piece,100,200,,1.000,0.000,false',
      'BEV-005,تصنيف غير موجود,,missing-cat,non-existent-cat,unit,piece,100,200,,1.000,0.000,false',
      'WGT-100,جبنة بيضاء بالوزن,White Cheese,white-cheese,,weight,kg,12000,16000,,1.000,2.500,false',
    ].join('\n');

    const mixedRes = await app.request(
      '/api/products/import-csv',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ csvText: mixedCsv }),
      },
      makeBindings(),
    );
    expect(mixedRes.status).toBe(200);
    const mixedBody = (await mixedRes.json()) as ImportCsvResponse;
    expect(importCsvResponseSchema.safeParse(mixedBody).success).toBe(true);
    expect(mixedBody.totalRows).toBe(5);
    expect(mixedBody.createdCount).toBe(1);
    expect(mixedBody.updatedCount).toBe(0);
    expect(mixedBody.skippedCount).toBe(4);
    expect(mixedBody.errors).toHaveLength(4);

    expect(mixedBody.errors.map((e) => e.code)).toEqual([
      'DUPLICATE_SKU',
      'VALIDATION_ERROR',
      'CATEGORY_NOT_FOUND',
      'FEATURE_DISABLED',
    ]);
    expect(mixedBody.errors.map((e) => e.rowNumber)).toEqual([3, 4, 5, 6]);

    // Valid row BEV-003 was still persisted
    const [bev3] = await conn.db
      .select()
      .from(products)
      .where(and(eq(products.storeId, store.id), eq(products.sku, 'BEV-003')));
    expect(bev3).toBeDefined();

    // Enable weighted_items and re-import the weighted row -> succeeds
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

    const weightedCsv =
      'sku,name_ar,name_en,slug,category_slug,sold_by,unit_type,cost_price_piastres,selling_price_piastres,barcode,pack_quantity,initial_stock,is_published\n' +
      'WGT-100,جبنة بيضاء بالوزن,White Cheese,white-cheese,,weight,kg,12000,16000,,1.000,2.500,true\n';

    const weightedRes = await app.request(
      '/api/products/import-csv',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ csvText: weightedCsv }),
      },
      makeBindings(),
    );
    expect(weightedRes.status).toBe(200);
    const weightedBody = (await weightedRes.json()) as ImportCsvResponse;
    expect(weightedBody.createdCount).toBe(1);
    expect(weightedBody.errors).toHaveLength(0);

    // Audit log written
    const importLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, store.id),
          eq(auditLogs.action, 'products.csv_imported'),
        ),
      );
    expect(importLogs).toHaveLength(3);
  }, 25_000);
});
