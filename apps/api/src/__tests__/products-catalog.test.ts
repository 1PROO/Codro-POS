import {
  and,
  auditLogs,
  desc,
  eq,
  initializeStore,
  type DbConnection,
} from '@codro/db';
import {
  barcodeLookupCashierResponseSchema,
  barcodeLookupManagerResponseSchema,
  categoryDtoSchema,
  productCashierDtoSchema,
  productManagerDtoSchema,
  type BarcodeLookupResponse,
  type CategoryDto,
  type ProductCashierDto,
  type ProductManagerDto,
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

describe('categories, products, barcodes, lookup & cost hiding API', () => {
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

  it('handles category and product CRUD, omits costPricePiastres for cashier, enforces weighted toggle, uniqueness, soft delete, and audit logs', async () => {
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
    const ownerACookie = (await loginAs(app, 'owner_a', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager_a', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_a', 'Password123!'))
      .cookie;
    const ownerBCookie = (await loginAs(app, 'owner_b', 'Password123!')).cookie;

    // 1. Category CRUD + duplicate slug + soft delete + reuse
    const createCatRes = await app.request(
      '/api/categories',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          nameAr: 'منتجات ألبان',
          nameEn: 'Dairy',
          slug: 'dairy',
          sortOrder: 1,
        }),
      },
      makeBindings(),
    );
    expect(createCatRes.status).toBe(201);
    const catBody = (await createCatRes.json()) as { category: CategoryDto };
    expect(categoryDtoSchema.safeParse(catBody.category).success).toBe(true);
    const catId = catBody.category.id;

    // Duplicate category slug -> 409 DUPLICATE_SLUG
    const dupCatRes = await app.request(
      '/api/categories',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          nameAr: 'ألبان مكرر',
          slug: 'dairy',
          sortOrder: 2,
        }),
      },
      makeBindings(),
    );
    expect(dupCatRes.status).toBe(409);
    expect(
      ((await dupCatRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DUPLICATE_SLUG');

    // Store B cannot update Store A category -> 404 CATEGORY_NOT_FOUND
    const foreignCatPatch = await app.request(
      `/api/categories/${catId}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerBCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ nameAr: 'تعديل أجنبي' }),
      },
      makeBindings(),
    );
    expect(foreignCatPatch.status).toBe(404);

    // 2. Weighted product rejected when weighted_items=false -> 403 FEATURE_DISABLED
    const weightedDenied = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          categoryId: catId,
          sku: '10042',
          nameAr: 'جبنة رومي قديمة',
          slug: 'old-roomy-cheese',
          soldBy: 'weight',
          unitType: 'kg',
          costPricePiastres: 18000,
          sellingPricePiastres: 24000,
        }),
      },
      makeBindings(),
    );
    expect(weightedDenied.status).toBe(403);
    expect(
      ((await weightedDenied.json()) as { error: { code: string } }).error.code,
    ).toBe('FEATURE_DISABLED');

    // 3. Create unit product with primary barcode and initial stock
    const createProdRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          categoryId: catId,
          sku: 'MILK-1L',
          nameAr: 'لبن جهينة كامل الدسم ١ لتر',
          nameEn: 'Juhayna Milk 1L',
          slug: 'juhayna-milk-1l',
          isPublished: true,
          soldBy: 'unit',
          unitType: 'piece',
          costPricePiastres: 3500,
          sellingPricePiastres: 4200,
          lowStockThreshold: '5.000',
          primaryBarcode: '6221000000015',
          packQuantity: '1.000',
          initialStock: '24.000',
        }),
      },
      makeBindings(),
    );
    expect(createProdRes.status).toBe(201);
    const createdProdBody = (await createProdRes.json()) as {
      product: ProductManagerDto;
    };
    expect(
      productManagerDtoSchema.safeParse(createdProdBody.product).success,
    ).toBe(true);
    expect(createdProdBody.product.costPricePiastres).toBe(3500);
    expect(createdProdBody.product.stockQuantity).toBe('24.000');
    const prodId = createdProdBody.product.id;

    // 4. Add pack barcode (packQuantity = 6.000)
    const addPackRes = await app.request(
      `/api/products/${prodId}/barcodes`,
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          barcode: '6221000000060',
          packQuantity: '6',
          isPrimary: false,
        }),
      },
      makeBindings(),
    );
    expect(addPackRes.status).toBe(201);
    const packBody = (await addPackRes.json()) as {
      barcode: { id: string; packQuantity: string };
    };
    expect(packBody.barcode.packQuantity).toBe('6.000');

    // 5. Duplicate SKU / Slug / Barcode -> 409
    const dupSkuRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'MILK-1L',
          nameAr: 'منتج آخر',
          slug: 'other-product',
          costPricePiastres: 100,
          sellingPricePiastres: 200,
        }),
      },
      makeBindings(),
    );
    expect(dupSkuRes.status).toBe(409);
    expect(
      ((await dupSkuRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DUPLICATE_SKU');

    const dupSlugRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'OTHER-SKU',
          nameAr: 'منتج آخر',
          slug: 'juhayna-milk-1l',
          costPricePiastres: 100,
          sellingPricePiastres: 200,
        }),
      },
      makeBindings(),
    );
    expect(dupSlugRes.status).toBe(409);
    expect(
      ((await dupSlugRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DUPLICATE_SLUG');

    const dupBarcodeRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sku: 'OTHER-SKU-2',
          nameAr: 'منتج آخر ٢',
          slug: 'other-product-2',
          costPricePiastres: 100,
          sellingPricePiastres: 200,
          primaryBarcode: '6221000000015',
        }),
      },
      makeBindings(),
    );
    expect(dupBarcodeRes.status).toBe(409);
    expect(
      ((await dupBarcodeRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DUPLICATE_BARCODE');

    // 6. Cashier receives ZERO costPricePiastres keys on list, get, and lookup
    const cashierListRes = await app.request(
      '/api/products?q=جهينة&publishedOnly=true',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierListRes.status).toBe(200);
    const cashierListBody = (await cashierListRes.json()) as {
      products: ProductCashierDto[];
    };
    expect(cashierListBody.products).toHaveLength(1);
    const listedProduct = cashierListBody.products[0]!;
    expect('costPricePiastres' in listedProduct).toBe(false);
    expect(productCashierDtoSchema.safeParse(listedProduct).success).toBe(true);

    const cashierGetRes = await app.request(
      `/api/products/${prodId}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierGetRes.status).toBe(200);
    const cashierGetBody = (await cashierGetRes.json()) as {
      product: ProductCashierDto;
    };
    expect('costPricePiastres' in cashierGetBody.product).toBe(false);
    expect(
      productCashierDtoSchema.safeParse(cashierGetBody.product).success,
    ).toBe(true);

    const cashierLookupRes = await app.request(
      '/api/products/lookup/6221000000060',
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierLookupRes.status).toBe(200);
    const cashierLookupBody =
      (await cashierLookupRes.json()) as BarcodeLookupResponse;
    expect(
      barcodeLookupCashierResponseSchema.safeParse(cashierLookupBody).success,
    ).toBe(true);
    expect(cashierLookupBody.kind).toBe('product');
    if (cashierLookupBody.kind === 'product') {
      expect(cashierLookupBody.packQuantity).toBe('6.000');
      expect('costPricePiastres' in cashierLookupBody.product).toBe(false);
    }

    // Manager lookup includes costPricePiastres
    const managerLookupRes = await app.request(
      '/api/products/lookup/6221000000015',
      { headers: { Cookie: managerCookie } },
      makeBindings(),
    );
    expect(managerLookupRes.status).toBe(200);
    const managerLookupBody =
      (await managerLookupRes.json()) as BarcodeLookupResponse;
    expect(
      barcodeLookupManagerResponseSchema.safeParse(managerLookupBody).success,
    ).toBe(true);

    // 7. Edit price -> writes audit log with old/new prices
    const patchProdRes = await app.request(
      `/api/products/${prodId}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          costPricePiastres: 3600,
          sellingPricePiastres: 4500,
        }),
      },
      makeBindings(),
    );
    expect(patchProdRes.status).toBe(200);

    const prodAuditLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, storeA.id),
          eq(auditLogs.entityId, prodId),
          eq(auditLogs.action, 'product.updated'),
        ),
      )
      .orderBy(desc(auditLogs.createdAt));
    expect(prodAuditLogs).toHaveLength(1);
    expect(prodAuditLogs[0]?.metadata).toMatchObject({
      previousSellingPricePiastres: 4200,
      newSellingPricePiastres: 4500,
      previousCostPricePiastres: 3500,
      newCostPricePiastres: 3600,
    });

    // Owner manual cost-only edit -> writes audit log with previous/new cost
    const ownerCostPatchRes = await app.request(
      `/api/products/${prodId}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: ownerACookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          costPricePiastres: 3800,
        }),
      },
      makeBindings(),
    );
    expect(ownerCostPatchRes.status).toBe(200);
    const ownerPatchBody = (await ownerCostPatchRes.json()) as {
      product: ProductManagerDto;
    };
    expect(ownerPatchBody.product.costPricePiastres).toBe(3800);

    const ownerCostLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, storeA.id),
          eq(auditLogs.entityId, prodId),
          eq(auditLogs.action, 'product.updated'),
        ),
      )
      .orderBy(desc(auditLogs.createdAt));
    expect(ownerCostLogs).toHaveLength(2);
    expect(ownerCostLogs[0]?.metadata).toMatchObject({
      changedFields: ['costPricePiastres'],
      previousCostPricePiastres: 3600,
      newCostPricePiastres: 3800,
    });

    // Cashier cannot edit costPricePiastres (403 FORBIDDEN) and cannot read it via GET
    const cashierPatchRes = await app.request(
      `/api/products/${prodId}`,
      {
        method: 'PATCH',
        headers: {
          Cookie: cashierCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          costPricePiastres: 100,
        }),
      },
      makeBindings(),
    );
    expect(cashierPatchRes.status).toBe(403);
    expect(
      ((await cashierPatchRes.json()) as { error: { code: string } }).error
        .code,
    ).toBe('FORBIDDEN');

    const cashierGetAfterPatch = await app.request(
      `/api/products/${prodId}`,
      { headers: { Cookie: cashierCookie } },
      makeBindings(),
    );
    expect(cashierGetAfterPatch.status).toBe(200);
    const cashierAfterBody = (await cashierGetAfterPatch.json()) as {
      product: ProductCashierDto;
    };
    expect('costPricePiastres' in cashierAfterBody.product).toBe(false);
    expect(
      productCashierDtoSchema.safeParse(cashierAfterBody.product).success,
    ).toBe(true);

    // 8. Cross-store isolation: Store B gets 404 on Store A product/lookup/barcodes
    expect(
      (
        await app.request(
          `/api/products/${prodId}`,
          { headers: { Cookie: ownerBCookie } },
          makeBindings(),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          '/api/products/lookup/6221000000015',
          { headers: { Cookie: ownerBCookie } },
          makeBindings(),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          `/api/products/${prodId}`,
          {
            method: 'DELETE',
            headers: { Cookie: ownerBCookie },
          },
          makeBindings(),
        )
      ).status,
    ).toBe(404);

    // Creating product with foreign categoryId -> 404 CATEGORY_NOT_FOUND
    const foreignCatCreate = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: ownerBCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          categoryId: catId,
          sku: 'B-ITEM',
          nameAr: 'صنف ب',
          slug: 'b-item',
          costPricePiastres: 100,
          sellingPricePiastres: 200,
        }),
      },
      makeBindings(),
    );
    expect(foreignCatCreate.status).toBe(404);

    // 9. Delete pack barcode, then soft-delete product -> primary barcode can be reused
    const delBarcodeRes = await app.request(
      `/api/products/${prodId}/barcodes/${packBody.barcode.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: managerCookie },
      },
      makeBindings(),
    );
    expect(delBarcodeRes.status).toBe(200);

    const delProdRes = await app.request(
      `/api/products/${prodId}`,
      {
        method: 'DELETE',
        headers: { Cookie: managerCookie },
      },
      makeBindings(),
    );
    expect(delProdRes.status).toBe(200);

    // Lookup returns 404 after soft delete
    expect(
      (
        await app.request(
          '/api/products/lookup/6221000000015',
          { headers: { Cookie: cashierCookie } },
          makeBindings(),
        )
      ).status,
    ).toBe(404);

    // Reuse SKU, slug, and barcode on new product -> 201
    const reuseRes = await app.request(
      '/api/products',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          categoryId: catId,
          sku: 'MILK-1L',
          nameAr: 'لبن جديد ١ لتر',
          slug: 'juhayna-milk-1l',
          costPricePiastres: 3600,
          sellingPricePiastres: 4500,
          primaryBarcode: '6221000000015',
        }),
      },
      makeBindings(),
    );
    expect(reuseRes.status).toBe(201);

    // Soft-delete category -> slug can be reused
    const delCatRes = await app.request(
      `/api/categories/${catId}`,
      {
        method: 'DELETE',
        headers: { Cookie: managerCookie },
      },
      makeBindings(),
    );
    expect(delCatRes.status).toBe(200);

    const reuseCatRes = await app.request(
      '/api/categories',
      {
        method: 'POST',
        headers: {
          Cookie: managerCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          nameAr: 'ألبان جديدة',
          slug: 'dairy',
          sortOrder: 1,
        }),
      },
      makeBindings(),
    );
    expect(reuseCatRes.status).toBe(201);
  }, 25_000);
});
