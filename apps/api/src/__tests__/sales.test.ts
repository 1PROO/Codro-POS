import {
  and,
  asc,
  auditLogs,
  eq,
  initializeStore,
  posTerminals,
  sales,
  shifts,
  stockLevels,
  stockMovements,
  storeSequences,
  type DbConnection,
} from '@codro/db';
import {
  computeEan13CheckDigit,
  createSaleCashierResponseSchema,
  createSaleManagerResponseSchema,
  formatMilli,
  getCurrentShiftResponseSchema,
  getSaleCashierResponseSchema,
  getSaleManagerResponseSchema,
  listSalesCashierResponseSchema,
  listSalesManagerResponseSchema,
  openShiftResponseSchema,
  parseQuantityToMilli,
  type CreateSaleCashierResponse,
  type CreateSaleManagerResponse,
  type GetCurrentShiftResponse,
  type GetSaleCashierResponse,
  type GetSaleManagerResponse,
  type ListSalesCashierResponse,
  type ListSalesManagerResponse,
  type OpenShiftResponse,
  type ProductManagerDto,
} from '@codro/shared';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../types.ts';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from './test-helpers.ts';

function assertNoCostOrProfitKeys(value: unknown, path = 'root'): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoCostOrProfitKeys(item, `${path}[${idx}]`),
    );
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase();
      expect(
        lower.includes('cost') || lower.includes('profit'),
        `Unexpected cost/profit key "${key}" at ${path}`,
      ).toBe(false);
      assertNoCostOrProfitKeys(child, `${path}.${key}`);
    }
  }
}

async function apiPost(
  app: Hono<AppEnv>,
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    makeBindings(),
  );
}

async function apiPatch(
  app: Hono<AppEnv>,
  path: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'PATCH',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    makeBindings(),
  );
}

async function apiGet(
  app: Hono<AppEnv>,
  path: string,
  cookie: string,
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'GET',
      headers: { Cookie: cookie },
    },
    makeBindings(),
  );
}

describe('shifts & atomic sales API', () => {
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

  it('handles shift open, terminal validation, duplicate open 409, audit log, and sale requires open shift', async () => {
    const storeA = await seedStore(conn.db, 'متجر الشفت أ', 'Shift Store A');
    const storeB = await seedStore(conn.db, 'متجر الشفت ب', 'Shift Store B');
    await initializeStore(conn.db, storeA.id);
    await initializeStore(conn.db, storeB.id);

    const cashierA1 = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_sh1',
      fullName: 'Cashier Sh1',
      role: 'cashier',
      password: 'Password123!',
    });
    const managerA = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'manager_sh1',
      fullName: 'Manager Sh1',
      role: 'manager',
      password: 'Password123!',
    });

    const [activeTermA] = await conn.db
      .insert(posTerminals)
      .values({
        storeId: storeA.id,
        name: 'كاشير ١',
        deviceCode: 'POS-1',
        isActive: true,
      })
      .returning();
    const [inactiveTermA] = await conn.db
      .insert(posTerminals)
      .values({
        storeId: storeA.id,
        name: 'كاشير معطل',
        deviceCode: 'POS-OFF',
        isActive: false,
      })
      .returning();
    const [deletedTermA] = await conn.db
      .insert(posTerminals)
      .values({
        storeId: storeA.id,
        name: 'كاشير محذوف',
        deviceCode: 'POS-DEL',
        isActive: true,
        deletedAt: new Date(),
      })
      .returning();
    const [foreignTermB] = await conn.db
      .insert(posTerminals)
      .values({
        storeId: storeB.id,
        name: 'كاشير ب',
        deviceCode: 'POS-B1',
        isActive: true,
      })
      .returning();

    const { app } = createTestApp(conn.db);
    const cashierCookie = (await loginAs(app, 'cashier_sh1', 'Password123!'))
      .cookie;
    const managerCookie = (await loginAs(app, 'manager_sh1', 'Password123!'))
      .cookie;

    // Create product in Store A
    const prodRes = await apiPost(app, '/api/products', managerCookie, {
      sku: 'SHIFT-PROD-1',
      nameAr: 'منتج وردية',
      slug: 'shift-prod-1',
      costPricePiastres: 500,
      sellingPricePiastres: 800,
      initialStock: '10.000',
    });
    expect(prodRes.status).toBe(201);
    const { product } = (await prodRes.json()) as {
      product: ProductManagerDto;
    };

    // GET /api/shifts/current initially null
    const currentEmptyRes = await apiGet(
      app,
      '/api/shifts/current',
      cashierCookie,
    );
    expect(currentEmptyRes.status).toBe(200);
    const currentEmptyBody =
      (await currentEmptyRes.json()) as GetCurrentShiftResponse;
    expect(
      getCurrentShiftResponseSchema.safeParse(currentEmptyBody).success,
    ).toBe(true);
    expect(currentEmptyBody.shift).toBeNull();

    // Sale before open shift -> 409 SHIFT_NOT_OPEN
    const noShiftSaleRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'no-shift-sale',
      items: [{ productId: product.id, quantity: '1' }],
      payments: [{ method: 'cash', amountPiastres: 800 }],
    });
    expect(noShiftSaleRes.status).toBe(409);
    expect(
      ((await noShiftSaleRes.json()) as { error: { code: string } }).error.code,
    ).toBe('SHIFT_NOT_OPEN');

    // Invalid/inactive/deleted/foreign terminals -> 404 NOT_FOUND
    for (const badTermId of [
      inactiveTermA!.id,
      deletedTermA!.id,
      foreignTermB!.id,
      '99999999-9999-4999-8999-999999999999',
    ]) {
      const badTermRes = await apiPost(app, '/api/shifts/open', cashierCookie, {
        openingCashPiastres: 20000,
        terminalId: badTermId,
      });
      expect(badTermRes.status).toBe(404);
      expect(
        ((await badTermRes.json()) as { error: { code: string } }).error.code,
      ).toBe('NOT_FOUND');
    }

    // Strict Zod rejects unknown field on open shift
    const strictOpenRes = await apiPost(
      app,
      '/api/shifts/open',
      cashierCookie,
      {
        openingCashPiastres: 20000,
        cashierId: managerA.id,
      },
    );
    expect(strictOpenRes.status).toBe(400);

    // Open shift with valid active terminal
    const openRes = await apiPost(app, '/api/shifts/open', cashierCookie, {
      openingCashPiastres: 50000,
      terminalId: activeTermA!.id,
    });
    expect(openRes.status).toBe(201);
    const openBody = (await openRes.json()) as OpenShiftResponse;
    expect(openShiftResponseSchema.safeParse(openBody).success).toBe(true);
    expect(openBody.shift.storeId).toBe(storeA.id);
    expect(openBody.shift.cashierId).toBe(cashierA1.id);
    expect(openBody.shift.terminalId).toBe(activeTermA!.id);
    expect(openBody.shift.openingCashPiastres).toBe(50000);
    expect(openBody.shift.status).toBe('open');

    // Audit log written for shift.opened
    const shiftLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.storeId, storeA.id),
          eq(auditLogs.action, 'shift.opened'),
          eq(auditLogs.entityId, openBody.shift.id),
        ),
      );
    expect(shiftLogs).toHaveLength(1);
    expect(shiftLogs[0]!.actorId).toBe(cashierA1.id);

    // GET /api/shifts/current returns open shift
    const currentRes = await apiGet(app, '/api/shifts/current', cashierCookie);
    expect(currentRes.status).toBe(200);
    const currentBody = (await currentRes.json()) as GetCurrentShiftResponse;
    expect(getCurrentShiftResponseSchema.safeParse(currentBody).success).toBe(
      true,
    );
    expect(currentBody.shift).toEqual(openBody.shift);

    // Duplicate open shift -> 409 SHIFT_ALREADY_OPEN
    const dupOpenRes = await apiPost(app, '/api/shifts/open', cashierCookie, {
      openingCashPiastres: 10000,
    });
    expect(dupOpenRes.status).toBe(409);
    expect(
      ((await dupOpenRes.json()) as { error: { code: string } }).error.code,
    ).toBe('SHIFT_ALREADY_OPEN');

    // Manager can open their own shift simultaneously in the same store
    const mgrOpenRes = await apiPost(app, '/api/shifts/open', managerCookie, {
      openingCashPiastres: 0,
    });
    expect(mgrOpenRes.status).toBe(201);

    // Closed shift does NOT block opening a new shift
    await conn.db
      .update(shifts)
      .set({ status: 'closed', closedAt: new Date() })
      .where(eq(shifts.id, openBody.shift.id));
    const reopenRes = await apiPost(app, '/api/shifts/open', cashierCookie, {
      openingCashPiastres: 15000,
    });
    expect(reopenRes.status).toBe(201);

    // Concurrent shift open race for a fresh cashier -> 1x 201, 1x 409 SHIFT_ALREADY_OPEN
    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_race_sh',
      fullName: 'Cashier Race Sh',
      role: 'cashier',
      password: 'Password123!',
    });
    const conn1 = createTestDbConnection();
    const conn2 = createTestDbConnection();
    try {
      const { app: app1 } = createTestApp(conn1.db);
      const { app: app2 } = createTestApp(conn2.db);
      const raceCookie = (
        await loginAs(app1, 'cashier_race_sh', 'Password123!')
      ).cookie;
      const [shA, shB] = await Promise.all([
        apiPost(app1, '/api/shifts/open', raceCookie, {
          openingCashPiastres: 5000,
        }),
        apiPost(app2, '/api/shifts/open', raceCookie, {
          openingCashPiastres: 5000,
        }),
      ]);
      expect([shA.status, shB.status].sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      const shRejected = shA.status === 409 ? shA : shB;
      expect(
        ((await shRejected.json()) as { error: { code: string } }).error.code,
      ).toBe('SHIFT_ALREADY_OPEN');
    } finally {
      await Promise.all([conn1.close(), conn2.close()]);
    }
  });

  it('handles unit, pack-barcode, manual weight, scale weight, and scale price checkouts, weighted toggle, and price snapshots', async () => {
    const store = await seedStore(conn.db, 'سوبر ماركت الفرح', 'Joy Market');
    await initializeStore(conn.db, store.id);

    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner1',
      fullName: 'Owner 1',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier1',
      fullName: 'Cashier 1',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner1', 'Password123!')).cookie;
    const cashierCookie = (await loginAs(app, 'cashier1', 'Password123!'))
      .cookie;

    expect(
      (
        await apiPost(app, '/api/shifts/open', cashierCookie, {
          openingCashPiastres: 10000,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await apiPost(app, '/api/shifts/open', ownerCookie, {
          openingCashPiastres: 10000,
        })
      ).status,
    ).toBe(201);

    // Unit product with primary barcode (pack=1) and pack barcode (pack=6)
    const unitRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: 'JUICE-1',
      nameAr: 'عصير تفاح',
      slug: 'apple-juice',
      soldBy: 'unit',
      unitType: 'piece',
      costPricePiastres: 700,
      sellingPricePiastres: 1000,
      vatRateBps: 1400,
      primaryBarcode: '6221000000101',
      initialStock: '50.000',
    });
    expect(unitRes.status).toBe(201);
    const unitProd = ((await unitRes.json()) as { product: ProductManagerDto })
      .product;

    const packBarcodeRes = await apiPost(
      app,
      `/api/products/${unitProd.id}/barcodes`,
      ownerCookie,
      { barcode: '6221000000106', packQuantity: '6.000' },
    );
    expect(packBarcodeRes.status).toBe(201);

    // Enable weighted_items temporarily to create weighted products & scale configs
    expect(
      (
        await apiPatch(app, '/api/store/features/weighted_items', ownerCookie, {
          enabled: true,
        })
      ).status,
    ).toBe(200);

    // Scale weight product (SKU 10001) + Scale price product (SKU 20001) + gram product
    const cheeseWeightRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: '10001',
      nameAr: 'جبنة بيضاء',
      slug: 'white-cheese',
      soldBy: 'weight',
      unitType: 'kg',
      costPricePiastres: 9000,
      sellingPricePiastres: 12500, // 125.00 EGP/kg -> 0.335 kg = 4187.5 -> 4188 piastres
      initialStock: '20.000',
    });
    expect(cheeseWeightRes.status).toBe(201);
    const cheeseWeightProd = (
      (await cheeseWeightRes.json()) as { product: ProductManagerDto }
    ).product;

    const meatPriceRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: '20001',
      nameAr: 'لحم بلدي',
      slug: 'local-beef',
      soldBy: 'weight',
      unitType: 'kg',
      costPricePiastres: 8000,
      sellingPricePiastres: 10000, // 100.00 EGP/kg -> printed 33.33 EGP -> 0.333 kg, lineTotal = 3333 exact
      initialStock: '15.000',
    });
    expect(meatPriceRes.status).toBe(201);
    const meatPriceProd = (
      (await meatPriceRes.json()) as { product: ProductManagerDto }
    ).product;

    const spiceGramRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: '30001',
      nameAr: 'بهارات',
      slug: 'spices-g',
      soldBy: 'weight',
      unitType: 'g',
      costPricePiastres: 50,
      sellingPricePiastres: 100,
      initialStock: '500.000',
    });
    expect(spiceGramRes.status).toBe(201);
    const spiceGramProd = (
      (await spiceGramRes.json()) as { product: ProductManagerDto }
    ).product;

    // Create scale configs: prefix 20 (weight 3 decimals) & prefix 21 (price 2 decimals)
    expect(
      (
        await apiPost(app, '/api/scale-configs', ownerCookie, {
          name: 'Scale Weight 20',
          prefix: '20',
          barcodeLength: 13,
          productCodeLength: 5,
          valueType: 'weight',
          valueLength: 5,
          valueDecimals: 3,
          hasCheckDigit: true,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await apiPost(app, '/api/scale-configs', ownerCookie, {
          name: 'Scale Price 21',
          prefix: '21',
          barcodeLength: 13,
          productCodeLength: 5,
          valueType: 'price',
          valueLength: 5,
          valueDecimals: 2,
          hasCheckDigit: true,
        })
      ).status,
    ).toBe(201);

    const scaleWeightPayload = '201000100335'; // 0.335 kg of SKU 10001
    const scaleWeightBarcode = `${scaleWeightPayload}${computeEan13CheckDigit(scaleWeightPayload)}`;
    const scalePricePayload = '212000103333'; // 33.33 EGP (3333 piastres) of SKU 20001
    const scalePriceBarcode = `${scalePricePayload}${computeEan13CheckDigit(scalePricePayload)}`;

    // Disable weighted_items -> ALL weighted / scale sales must return 403 FEATURE_DISABLED
    expect(
      (
        await apiPatch(app, '/api/store/features/weighted_items', ownerCookie, {
          enabled: false,
        })
      ).status,
    ).toBe(200);

    for (const weightedAttempt of [
      { scaleBarcode: scaleWeightBarcode },
      { productId: cheeseWeightProd.id, quantity: '0.500' },
      { productId: spiceGramProd.id, quantity: '50.000' },
    ]) {
      const disabledRes = await apiPost(app, '/api/sales', cashierCookie, {
        idempotencyKey: `disabled-${JSON.stringify(weightedAttempt)}`,
        items: [weightedAttempt],
        payments: [{ method: 'cash', amountPiastres: 50000 }],
      });
      expect(disabledRes.status).toBe(403);
      expect(
        ((await disabledRes.json()) as { error: { code: string } }).error.code,
      ).toBe('FEATURE_DISABLED');
    }

    // Re-enable weighted_items for full checkout tests
    expect(
      (
        await apiPatch(app, '/api/store/features/weighted_items', ownerCookie, {
          enabled: true,
        })
      ).status,
    ).toBe(200);

    // Reject fractional quantity on unit product -> 400 VALIDATION_ERROR
    const fracUnitRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'frac-unit',
      items: [{ productId: unitProd.id, quantity: '1.500' }],
      payments: [{ method: 'cash', amountPiastres: 2000 }],
    });
    expect(fracUnitRes.status).toBe(400);
    expect(
      ((await fracUnitRes.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    // Reject wrong barcode for product -> 400 VALIDATION_ERROR
    const wrongBarcodeRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'wrong-barcode',
      items: [
        {
          productId: unitProd.id,
          quantity: '1',
          barcode: '9999999999999',
        },
      ],
      payments: [{ method: 'cash', amountPiastres: 1000 }],
    });
    expect(wrongBarcodeRes.status).toBe(400);

    // Scale barcode edge errors: unknown config -> 400 SCALE_CONFIG_NOT_FOUND,
    // corrupted check digit -> 400 VALIDATION_ERROR, missing SKU -> 404 PRODUCT_NOT_FOUND,
    // mismatched productId -> 400 VALIDATION_ERROR, unit product SKU on scale -> 400 VALIDATION_ERROR
    const unknownScaleCfgRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'unknown-scale-cfg',
      items: [{ scaleBarcode: '2910001003350' }],
      payments: [{ method: 'cash', amountPiastres: 5000 }],
    });
    expect(unknownScaleCfgRes.status).toBe(400);
    expect(
      ((await unknownScaleCfgRes.json()) as { error: { code: string } }).error
        .code,
    ).toBe('SCALE_CONFIG_NOT_FOUND');

    const badCheckDigitBarcode = `${scaleWeightPayload}${(Number(computeEan13CheckDigit(scaleWeightPayload)) + 1) % 10}`;
    const badCheckRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'bad-scale-check',
      items: [{ scaleBarcode: badCheckDigitBarcode }],
      payments: [{ method: 'cash', amountPiastres: 5000 }],
    });
    expect(badCheckRes.status).toBe(400);
    expect(
      ((await badCheckRes.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    const missingSkuPayload = '209999900500';
    const missingSkuBarcode = `${missingSkuPayload}${computeEan13CheckDigit(missingSkuPayload)}`;
    const missingSkuRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'missing-scale-sku',
      items: [{ scaleBarcode: missingSkuBarcode }],
      payments: [{ method: 'cash', amountPiastres: 5000 }],
    });
    expect(missingSkuRes.status).toBe(404);
    expect(
      ((await missingSkuRes.json()) as { error: { code: string } }).error.code,
    ).toBe('PRODUCT_NOT_FOUND');

    const mismatchProdRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'mismatch-scale-prod',
      items: [
        { scaleBarcode: scaleWeightBarcode, productId: meatPriceProd.id },
      ],
      payments: [{ method: 'cash', amountPiastres: 5000 }],
    });
    expect(mismatchProdRes.status).toBe(400);

    // Combined multi-item checkout:
    // 1. Pack barcode: 2 packs x 6 = 12.000 units @ 1000 -> 12000 lineTotal, cost 12*700 = 8400
    // 2. Scale weight: 0.335 kg @ 12500 -> half-up 4188 lineTotal, cost (335*9000+500)/1000 = 3015
    // 3. Scale price: 3333 printed -> 0.333 kg @ 10000 -> 3333 exact lineTotal, cost (333*8000+500)/1000 = 2664
    // 4. Manual weight: 0.250 kg of cheese @ 12500 -> (250*12500+500)/1000 = 3125 lineTotal, cost (250*9000+500)/1000 = 2250
    // Subtotal = 12000 + 4188 + 3333 + 3125 = 22646
    // Total cost = 8400 + 3015 + 2664 + 2250 = 16329
    // Gross profit = 22646 - 16329 = 6317
    // Mixed payment: card 10000 + cash 15000 = 25000 -> change 2354
    const mixedCheckoutRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'combo-sale-1',
      items: [
        {
          productId: unitProd.id,
          quantity: '2',
          barcode: '6221000000106',
        },
        { scaleBarcode: scaleWeightBarcode },
        { scaleBarcode: scalePriceBarcode },
        { productId: cheeseWeightProd.id, quantity: '0.250' },
      ],
      payments: [
        { method: 'card', amountPiastres: 10000, reference: 'VISA-4411' },
        { method: 'cash', amountPiastres: 15000 },
      ],
    });
    expect(mixedCheckoutRes.status).toBe(201);
    const cashierBody =
      (await mixedCheckoutRes.json()) as CreateSaleCashierResponse;
    expect(createSaleCashierResponseSchema.safeParse(cashierBody).success).toBe(
      true,
    );
    assertNoCostOrProfitKeys(cashierBody);

    expect(cashierBody.idempotentReplay).toBe(false);
    expect(cashierBody.sale.invoiceNumber).toBe(1);
    expect(cashierBody.sale.paymentMethod).toBe('mixed');
    expect(cashierBody.sale.subtotalPiastres).toBe(22646);
    expect(cashierBody.sale.totalPiastres).toBe(22646);
    expect(cashierBody.sale.paidPiastres).toBe(25000);
    expect(cashierBody.sale.changePiastres).toBe(2354);
    expect(cashierBody.sale.items).toHaveLength(4);
    expect(cashierBody.sale.items[0]!.quantity).toBe('12.000');
    expect(cashierBody.sale.items[0]!.vatRateBps).toBe(1400);
    expect(cashierBody.sale.items[0]!.lineTotalPiastres).toBe(12000);
    expect(cashierBody.sale.items[1]!.quantity).toBe('0.335');
    expect(cashierBody.sale.items[1]!.lineTotalPiastres).toBe(4188);
    expect(cashierBody.sale.items[2]!.quantity).toBe('0.333');
    expect(cashierBody.sale.items[2]!.lineTotalPiastres).toBe(3333);
    expect(cashierBody.sale.items[3]!.quantity).toBe('0.250');
    expect(cashierBody.sale.items[3]!.lineTotalPiastres).toBe(3125);

    // Owner reads the same sale -> gets full manager DTO with exact cost & profit snapshots
    const ownerGetRes = await apiGet(
      app,
      `/api/sales/${cashierBody.sale.id}`,
      ownerCookie,
    );
    expect(ownerGetRes.status).toBe(200);
    const ownerGetBody = (await ownerGetRes.json()) as GetSaleManagerResponse;
    expect(getSaleManagerResponseSchema.safeParse(ownerGetBody).success).toBe(
      true,
    );
    expect(ownerGetBody.sale.totalCostPiastres).toBe(16329);
    expect(ownerGetBody.sale.grossProfitPiastres).toBe(6317);

    // Update product prices AFTER sale -> existing sale snapshot MUST NOT change
    expect(
      (
        await apiPatch(app, `/api/products/${unitProd.id}`, ownerCookie, {
          sellingPricePiastres: 2500,
          costPricePiastres: 2000,
        })
      ).status,
    ).toBe(200);
    const afterPriceChangeRes = await apiGet(
      app,
      `/api/sales/${cashierBody.sale.id}`,
      ownerCookie,
    );
    const afterPriceBody =
      (await afterPriceChangeRes.json()) as GetSaleManagerResponse;
    expect(afterPriceBody.sale.totalPiastres).toBe(22646);
    expect(afterPriceBody.sale.totalCostPiastres).toBe(16329);
    expect(afterPriceBody.sale.items[0]!.unitPricePiastres).toBe(1000);
    expect(afterPriceBody.sale.items[0]!.unitCostPiastres).toBe(700);

    // Verify stock levels and contiguous movement chain for duplicated cheeseWeightProd (20.000 -> 19.665 -> 19.415)
    const [unitLevel] = await conn.db
      .select()
      .from(stockLevels)
      .where(eq(stockLevels.productId, unitProd.id));
    expect(formatMilli(parseQuantityToMilli(unitLevel!.quantity))).toBe(
      '38.000',
    );

    const [cheeseLevel] = await conn.db
      .select()
      .from(stockLevels)
      .where(eq(stockLevels.productId, cheeseWeightProd.id));
    expect(formatMilli(parseQuantityToMilli(cheeseLevel!.quantity))).toBe(
      '19.415',
    );

    const cheeseMovements = await conn.db
      .select()
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.storeId, store.id),
          eq(stockMovements.productId, cheeseWeightProd.id),
          eq(stockMovements.movementType, 'sale'),
        ),
      )
      .orderBy(asc(stockMovements.id));
    expect(cheeseMovements).toHaveLength(2);
    const firstCheeseMov = cheeseMovements.find(
      (m) => formatMilli(parseQuantityToMilli(m.quantityBefore)) === '20.000',
    );
    expect(firstCheeseMov).toBeDefined();
    expect(firstCheeseMov!.quantityDelta).toBe('-0.335');
    expect(firstCheeseMov!.quantityAfter).toBe('19.665');
    const secondCheeseMov = cheeseMovements.find(
      (m) => formatMilli(parseQuantityToMilli(m.quantityBefore)) === '19.665',
    );
    expect(secondCheeseMov).toBeDefined();
    expect(secondCheeseMov!.quantityDelta).toBe('-0.250');
    expect(secondCheeseMov!.quantityAfter).toBe('19.415');
  });

  it('enforces cashier discount caps, payment rules, zero-total sales, negative stock & trackInventory settings', async () => {
    const store = await seedStore(conn.db, 'متجر الضبط', 'Settings Store');
    await initializeStore(conn.db, store.id);

    await seedUser(conn.db, {
      storeId: store.id,
      username: 'owner_s',
      fullName: 'Owner S',
      role: 'owner',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'manager_s',
      fullName: 'Manager S',
      role: 'manager',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: store.id,
      username: 'cashier_s',
      fullName: 'Cashier S',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (await loginAs(app, 'owner_s', 'Password123!')).cookie;
    const managerCookie = (await loginAs(app, 'manager_s', 'Password123!'))
      .cookie;
    const cashierCookie = (await loginAs(app, 'cashier_s', 'Password123!'))
      .cookie;

    // Set maxCashierDiscountBps = 500 (5.00%)
    expect(
      (
        await apiPatch(app, '/api/store/settings', ownerCookie, {
          maxCashierDiscountBps: 500,
          allowNegativeStock: false,
        })
      ).status,
    ).toBe(200);

    for (const cookie of [managerCookie, cashierCookie]) {
      expect(
        (
          await apiPost(app, '/api/shifts/open', cookie, {
            openingCashPiastres: 0,
          })
        ).status,
      ).toBe(201);
    }

    const trackedRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: 'CAP-1',
      nameAr: 'صنف مخزون',
      slug: 'cap-1',
      costPricePiastres: 800,
      sellingPricePiastres: 1000,
      trackInventory: true,
      initialStock: '4.000',
    });
    const trackedProd = (
      (await trackedRes.json()) as { product: ProductManagerDto }
    ).product;

    const untrackedRes = await apiPost(app, '/api/products', ownerCookie, {
      sku: 'SVC-1',
      nameAr: 'كيس تغليف',
      slug: 'svc-1',
      costPricePiastres: 50,
      sellingPricePiastres: 100,
      trackInventory: false,
      initialStock: '0.000',
    });
    const untrackedProd = (
      (await untrackedRes.json()) as { product: ProductManagerDto }
    ).product;

    // Cashier exceeding 5% cap (discount 51 on 1000 = 5.1%) -> 403 DISCOUNT_LIMIT_EXCEEDED
    const overCapRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'over-cap',
      items: [
        { productId: trackedProd.id, quantity: '1', discountPiastres: 51 },
      ],
      payments: [{ method: 'cash', amountPiastres: 949 }],
    });
    expect(overCapRes.status).toBe(403);
    expect(
      ((await overCapRes.json()) as { error: { code: string } }).error.code,
    ).toBe('DISCOUNT_LIMIT_EXCEEDED');

    // Cashier at exact 5% cap (50 on 1000) -> 201
    const exactCapRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'exact-cap',
      items: [
        { productId: trackedProd.id, quantity: '1', discountPiastres: 50 },
      ],
      payments: [{ method: 'card', amountPiastres: 950 }],
    });
    expect(exactCapRes.status).toBe(201);
    const exactCapBody =
      (await exactCapRes.json()) as CreateSaleCashierResponse;
    expect(exactCapBody.sale.paymentMethod).toBe('card');
    expect(exactCapBody.sale.totalPiastres).toBe(950);

    // Card payment > total -> 400 VALIDATION_ERROR
    const cardOverRes = await apiPost(app, '/api/sales', managerCookie, {
      idempotencyKey: 'card-over',
      items: [{ productId: trackedProd.id, quantity: '1' }],
      payments: [{ method: 'card', amountPiastres: 1100 }],
    });
    expect(cardOverRes.status).toBe(400);
    expect(
      ((await cardOverRes.json()) as { error: { code: string } }).error.code,
    ).toBe('VALIDATION_ERROR');

    // Insufficient payment -> 400 PAYMENT_INSUFFICIENT
    const underPaidRes = await apiPost(app, '/api/sales', managerCookie, {
      idempotencyKey: 'under-paid',
      items: [{ productId: trackedProd.id, quantity: '1' }],
      payments: [{ method: 'cash', amountPiastres: 999 }],
    });
    expect(underPaidRes.status).toBe(400);
    expect(
      ((await underPaidRes.json()) as { error: { code: string } }).error.code,
    ).toBe('PAYMENT_INSUFFICIENT');

    // Manager 100% discount (totalPiastres = 0) with empty payments [] -> 201, negative grossProfitPiastres allowed
    const zeroTotalRes = await apiPost(app, '/api/sales', managerCookie, {
      idempotencyKey: 'zero-total',
      items: [{ productId: trackedProd.id, quantity: '1' }],
      cartDiscountPiastres: 1000,
      payments: [],
    });
    expect(zeroTotalRes.status).toBe(201);
    const zeroTotalBody =
      (await zeroTotalRes.json()) as CreateSaleManagerResponse;
    expect(
      createSaleManagerResponseSchema.safeParse(zeroTotalBody).success,
    ).toBe(true);
    expect(zeroTotalBody.sale.totalPiastres).toBe(0);
    expect(zeroTotalBody.sale.paidPiastres).toBe(0);
    expect(zeroTotalBody.sale.changePiastres).toBe(0);
    expect(zeroTotalBody.sale.grossProfitPiastres).toBe(-800);
    expect(zeroTotalBody.sale.payments).toHaveLength(0);

    // Stock remaining on trackedProd is 2.000. Duplicate lines [1, 2] = 3 > 2 -> 409 INSUFFICIENT_STOCK & zero writes
    const dupLineOverRes = await apiPost(app, '/api/sales', managerCookie, {
      idempotencyKey: 'dup-line-over',
      items: [
        { productId: trackedProd.id, quantity: '1' },
        { productId: trackedProd.id, quantity: '2' },
      ],
      payments: [{ method: 'cash', amountPiastres: 3000 }],
    });
    expect(dupLineOverRes.status).toBe(409);
    expect(
      ((await dupLineOverRes.json()) as { error: { code: string } }).error.code,
    ).toBe('INSUFFICIENT_STOCK');

    // Verify invoice sequence remained at 2 (zero gaps)
    const [seqAfterFail] = await conn.db
      .select()
      .from(storeSequences)
      .where(
        and(
          eq(storeSequences.storeId, store.id),
          eq(storeSequences.sequenceType, 'invoice'),
        ),
      );
    expect(seqAfterFail!.lastValue).toBe(2n);

    // trackInventory = false sells even at 0.000 stock with allowNegativeStock = false
    const untrackedSaleRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'untracked-sale',
      items: [{ productId: untrackedProd.id, quantity: '3' }],
      payments: [{ method: 'cash', amountPiastres: 300 }],
    });
    expect(untrackedSaleRes.status).toBe(201);

    // Enable allowNegativeStock = true -> trackedProd goes from 2.000 to -3.000
    expect(
      (
        await apiPatch(app, '/api/store/settings', ownerCookie, {
          allowNegativeStock: true,
        })
      ).status,
    ).toBe(200);
    const negSaleRes = await apiPost(app, '/api/sales', cashierCookie, {
      idempotencyKey: 'neg-stock-sale',
      items: [{ productId: trackedProd.id, quantity: '5' }],
      payments: [{ method: 'cash', amountPiastres: 5000 }],
    });
    expect(negSaleRes.status).toBe(201);

    const [negLevel] = await conn.db
      .select()
      .from(stockLevels)
      .where(eq(stockLevels.productId, trackedProd.id));
    expect(negLevel!.quantity).toBe('-3.000');
  });

  it('enforces cashier IDOR, cross-store isolation, strict query validation, and recursive cost/profit stripping', async () => {
    const storeA = await seedStore(conn.db, 'متجر أ', 'Store A');
    const storeB = await seedStore(conn.db, 'متجر ب', 'Store B');
    await initializeStore(conn.db, storeA.id);
    await initializeStore(conn.db, storeB.id);

    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'manager_a',
      fullName: 'Manager A',
      role: 'manager',
      password: 'Password123!',
    });
    const cashierA1 = await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a1',
      fullName: 'Cashier A1',
      role: 'cashier',
      password: 'Password123!',
    });
    await seedUser(conn.db, {
      storeId: storeA.id,
      username: 'cashier_a2',
      fullName: 'Cashier A2',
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
    const managerACookie = (await loginAs(app, 'manager_a', 'Password123!'))
      .cookie;
    const cashierA1Cookie = (await loginAs(app, 'cashier_a1', 'Password123!'))
      .cookie;
    const cashierA2Cookie = (await loginAs(app, 'cashier_a2', 'Password123!'))
      .cookie;
    const ownerBCookie = (await loginAs(app, 'owner_b', 'Password123!')).cookie;

    const prodARes = await apiPost(app, '/api/products', managerACookie, {
      sku: 'ISO-A',
      nameAr: 'صنف أ',
      slug: 'iso-a',
      costPricePiastres: 400,
      sellingPricePiastres: 600,
      initialStock: '20.000',
    });
    const prodA = ((await prodARes.json()) as { product: ProductManagerDto })
      .product;

    const prodBRes = await apiPost(app, '/api/products', ownerBCookie, {
      sku: 'ISO-B',
      nameAr: 'صنف ب',
      slug: 'iso-b',
      costPricePiastres: 400,
      sellingPricePiastres: 600,
      initialStock: '20.000',
    });
    const prodB = ((await prodBRes.json()) as { product: ProductManagerDto })
      .product;

    const shiftA1 = (
      (await (
        await apiPost(app, '/api/shifts/open', cashierA1Cookie, {
          openingCashPiastres: 0,
        })
      ).json()) as OpenShiftResponse
    ).shift;
    const shiftA2 = (
      (await (
        await apiPost(app, '/api/shifts/open', cashierA2Cookie, {
          openingCashPiastres: 0,
        })
      ).json()) as OpenShiftResponse
    ).shift;
    await apiPost(app, '/api/shifts/open', ownerBCookie, {
      openingCashPiastres: 0,
    });

    // Cross-store product sell attempt -> 404 PRODUCT_NOT_FOUND
    const crossSellRes = await apiPost(app, '/api/sales', cashierA1Cookie, {
      idempotencyKey: 'cross-sell-b',
      items: [{ productId: prodB.id, quantity: '1' }],
      payments: [{ method: 'cash', amountPiastres: 600 }],
    });
    expect(crossSellRes.status).toBe(404);

    // Sale by Cashier A1
    const saleA1 = (
      (await (
        await apiPost(app, '/api/sales', cashierA1Cookie, {
          idempotencyKey: 'sale-a1',
          items: [{ productId: prodA.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 600 }],
        })
      ).json()) as CreateSaleCashierResponse
    ).sale;

    // Sale by Cashier A2
    const saleA2 = (
      (await (
        await apiPost(app, '/api/sales', cashierA2Cookie, {
          idempotencyKey: 'sale-a2',
          items: [{ productId: prodA.id, quantity: '2' }],
          payments: [{ method: 'cash', amountPiastres: 1200 }],
        })
      ).json()) as CreateSaleCashierResponse
    ).sale;

    // Sale in Store B starts independently at invoiceNumber = 1
    const saleB = (
      (await (
        await apiPost(app, '/api/sales', ownerBCookie, {
          idempotencyKey: 'sale-b1',
          items: [{ productId: prodB.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: 600 }],
        })
      ).json()) as CreateSaleManagerResponse
    ).sale;
    expect(saleB.invoiceNumber).toBe(1);

    // IDOR: Cashier A1 cannot read Cashier A2's sale -> 404 SALE_NOT_FOUND
    const idorGetRes = await apiGet(
      app,
      `/api/sales/${saleA2.id}`,
      cashierA1Cookie,
    );
    expect(idorGetRes.status).toBe(404);
    expect(
      ((await idorGetRes.json()) as { error: { code: string } }).error.code,
    ).toBe('SALE_NOT_FOUND');

    // Cross-store: Store B owner cannot read Store A's sale -> 404 SALE_NOT_FOUND
    const crossGetRes = await apiGet(
      app,
      `/api/sales/${saleA1.id}`,
      ownerBCookie,
    );
    expect(crossGetRes.status).toBe(404);

    // Cashier A1 list sales returns ONLY A1's sales (even if querying shiftA2) and strips all cost/profit keys
    const listA1Res = await apiGet(app, '/api/sales', cashierA1Cookie);
    expect(listA1Res.status).toBe(200);
    const listA1Body = (await listA1Res.json()) as ListSalesCashierResponse;
    expect(listSalesCashierResponseSchema.safeParse(listA1Body).success).toBe(
      true,
    );
    assertNoCostOrProfitKeys(listA1Body);
    expect(listA1Body.sales).toHaveLength(1);
    expect(listA1Body.sales[0]!.cashierId).toBe(cashierA1.id);

    const listA1ShiftA2Res = await apiGet(
      app,
      `/api/sales?shiftId=${shiftA2.id}`,
      cashierA1Cookie,
    );
    expect(listA1ShiftA2Res.status).toBe(200);
    expect(
      ((await listA1ShiftA2Res.json()) as ListSalesCashierResponse).sales,
    ).toHaveLength(0);

    // Cashier A1 GET own sale strips cost/profit keys
    const getOwnRes = await apiGet(
      app,
      `/api/sales/${saleA1.id}`,
      cashierA1Cookie,
    );
    expect(getOwnRes.status).toBe(200);
    const getOwnBody = (await getOwnRes.json()) as GetSaleCashierResponse;
    expect(getSaleCashierResponseSchema.safeParse(getOwnBody).success).toBe(
      true,
    );
    assertNoCostOrProfitKeys(getOwnBody);

    // Manager A sees both Store A sales (not Store B) with cost/profit, and can filter by shiftId & limit
    const mgrListAllRes = await apiGet(app, '/api/sales', managerACookie);
    expect(mgrListAllRes.status).toBe(200);
    const mgrListAllBody =
      (await mgrListAllRes.json()) as ListSalesManagerResponse;
    expect(
      listSalesManagerResponseSchema.safeParse(mgrListAllBody).success,
    ).toBe(true);
    expect(mgrListAllBody.sales).toHaveLength(2);
    expect(mgrListAllBody.sales.every((s) => s.storeId === storeA.id)).toBe(
      true,
    );

    const mgrFilteredRes = await apiGet(
      app,
      `/api/sales?shiftId=${shiftA1.id}&limit=1`,
      managerACookie,
    );
    expect(mgrFilteredRes.status).toBe(200);
    const mgrFilteredBody =
      (await mgrFilteredRes.json()) as ListSalesManagerResponse;
    expect(mgrFilteredBody.sales).toHaveLength(1);
    expect(mgrFilteredBody.sales[0]!.id).toBe(saleA1.id);

    // Strict query rejection on unknown query params & bad UUID
    expect(
      (await apiGet(app, '/api/sales?cashierId=123', managerACookie)).status,
    ).toBe(400);
    expect(
      (await apiGet(app, '/api/sales/not-a-uuid', managerACookie)).status,
    ).toBe(400);

    // Soft-deleted sale is hidden from GET endpoints
    await conn.db
      .update(sales)
      .set({ deletedAt: new Date() })
      .where(eq(sales.id, saleA1.id));
    expect(
      (await apiGet(app, `/api/sales/${saleA1.id}`, managerACookie)).status,
    ).toBe(404);
  });
});
