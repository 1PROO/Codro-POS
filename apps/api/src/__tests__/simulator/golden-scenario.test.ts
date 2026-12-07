import { initializeStore, type DbConnection } from '@codro/db';
import {
  computeEan13CheckDigit,
  createSaleCashierResponseSchema,
  getSaleCashierResponseSchema,
  getSaleManagerResponseSchema,
  listSalesCashierResponseSchema,
  listSalesManagerResponseSchema,
  type CreateSaleCashierResponse,
  type GetSaleCashierResponse,
  type GetSaleManagerResponse,
  type ListSalesCashierResponse,
  type ListSalesManagerResponse,
  type ProductManagerDto,
  type ReceiveStockResponse,
} from '@codro/shared';
import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../../types.ts';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
  truncateAllTables,
} from '../test-helpers.ts';
import {
  assertNoCostOrProfitKeys,
  verifyStoreDayInvariants,
  type ApiSaleSample,
  type ApiSaleSnapshot,
} from './oracle.ts';
import { createSeededPrng } from './prng.ts';

async function apiJson<T>(
  app: Hono<AppEnv>,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  cookie: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { Cookie: cookie };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await app.request(
    path,
    {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
    makeBindings('127.0.0.1'),
  );
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function toSnapshot(
  sale: CreateSaleCashierResponse['sale'] | GetSaleManagerResponse['sale'],
): ApiSaleSnapshot {
  const managerFields = sale as Partial<GetSaleManagerResponse['sale']>;
  return {
    id: sale.id,
    cashierId: sale.cashierId,
    shiftId: sale.shiftId,
    invoiceNumber: sale.invoiceNumber,
    subtotalPiastres: sale.subtotalPiastres,
    discountPiastres: sale.discountPiastres,
    totalPiastres: sale.totalPiastres,
    paidPiastres: sale.paidPiastres,
    changePiastres: sale.changePiastres,
    ...(managerFields.totalCostPiastres !== undefined
      ? { totalCostPiastres: managerFields.totalCostPiastres }
      : {}),
    ...(managerFields.grossProfitPiastres !== undefined
      ? { grossProfitPiastres: managerFields.grossProfitPiastres }
      : {}),
    items: sale.items.map((item) => {
      const mItem = item as Partial<
        GetSaleManagerResponse['sale']['items'][number]
      >;
      return {
        id: item.id,
        productId: item.productId,
        quantity: item.quantity,
        unitPricePiastres: item.unitPricePiastres,
        discountPiastres: item.discountPiastres,
        lineTotalPiastres: item.lineTotalPiastres,
        ...(mItem.unitCostPiastres !== undefined
          ? { unitCostPiastres: mItem.unitCostPiastres }
          : {}),
        ...(mItem.lineCostPiastres !== undefined
          ? { lineCostPiastres: mItem.lineCostPiastres }
          : {}),
        ...(mItem.lineProfitPiastres !== undefined
          ? { lineProfitPiastres: mItem.lineProfitPiastres }
          : {}),
      };
    }),
    payments: sale.payments.map((p) => ({
      id: p.id,
      method: p.method,
      amountPiastres: p.amountPiastres,
    })),
  };
}

describe('Phase 4 golden supermarket day & PRNG determinism', () => {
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

  it('produces identical PRNG sequences for identical seeds', () => {
    const a = createSeededPrng(20260401);
    const b = createSeededPrng(20260401);
    const items = ['alpha', 'beta', 'gamma', 'delta'] as const;

    for (let i = 0; i < 50; i += 1) {
      expect(a.next()).toBe(b.next());
      expect(a.nextInt(1, 100)).toBe(b.nextInt(1, 100));
      expect(a.pick(items)).toBe(b.pick(items));
      expect(a.chance(0.37)).toBe(b.chance(0.37));
    }
  });

  it('matches hand-calculated arithmetic across all 10 SQL/TS oracle invariants', async () => {
    const store = await seedStore(
      conn.db,
      'سوبر ماركت الذهبي',
      'Golden Supermarket',
    );
    await initializeStore(conn.db, store.id);

    const owner = await seedUser(conn.db, {
      storeId: store.id,
      username: 'gold_owner',
      fullName: 'Owner Golden',
      role: 'owner',
      password: 'Password123!',
    });
    const cashier1 = await seedUser(conn.db, {
      storeId: store.id,
      username: 'gold_cashier_1',
      fullName: 'Cashier 1',
      role: 'cashier',
      password: 'Password123!',
    });
    const cashier2 = await seedUser(conn.db, {
      storeId: store.id,
      username: 'gold_cashier_2',
      fullName: 'Cashier 2',
      role: 'cashier',
      password: 'Password123!',
    });

    const { app } = createTestApp(conn.db);
    const ownerCookie = (
      await loginAs(app, owner.username, 'Password123!', '10.0.1.1')
    ).cookie;
    const c1Cookie = (
      await loginAs(app, cashier1.username, 'Password123!', '10.0.1.2')
    ).cookie;
    const c2Cookie = (
      await loginAs(app, cashier2.username, 'Password123!', '10.0.1.3')
    ).cookie;

    // Enable weighted_items and allow 10% (1000 bps) max cashier discount
    expect(
      (
        await apiJson(
          app,
          'PATCH',
          '/api/store/features/weighted_items',
          ownerCookie,
          { enabled: true },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await apiJson(app, 'PATCH', '/api/store/settings', ownerCookie, {
          maxCashierDiscountBps: 1000,
        })
      ).status,
    ).toBe(200);

    // Add weight-embedded (prefix 20) & price-embedded (prefix 21) scale barcode configs
    expect(
      (
        await apiJson(app, 'POST', '/api/scale-configs', ownerCookie, {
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
        await apiJson(app, 'POST', '/api/scale-configs', ownerCookie, {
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

    // Create 2 categories
    const catDryRes = await apiJson<{ category: { id: string } }>(
      app,
      'POST',
      '/api/categories',
      ownerCookie,
      { nameAr: 'بقالة', nameEn: 'Dry Goods', slug: 'dry-goods', sortOrder: 1 },
    );
    expect(catDryRes.status).toBe(201);
    const catDryId = catDryRes.data.category.id;

    const catDeliRes = await apiJson<{ category: { id: string } }>(
      app,
      'POST',
      '/api/categories',
      ownerCookie,
      { nameAr: 'أجبان ولحوم', nameEn: 'Deli', slug: 'deli', sortOrder: 2 },
    );
    expect(catDeliRes.status).toBe(201);
    const catDeliId = catDeliRes.data.category.id;

    // Create 4 products:
    // A: Unit item (cost=1200, sell=1500, stock=10.000)
    const prodARes = await apiJson<{ product: ProductManagerDto }>(
      app,
      'POST',
      '/api/products',
      ownerCookie,
      {
        categoryId: catDryId,
        sku: 'UNIT-101',
        nameAr: 'لبن كامل الدسم ١ لتر',
        slug: 'milk-1l',
        soldBy: 'unit',
        unitType: 'piece',
        costPricePiastres: 1200,
        sellingPricePiastres: 1500,
        primaryBarcode: '6221000001011',
        initialStock: '10.000',
      },
    );
    expect(prodARes.status).toBe(201);
    const prodA = prodARes.data.product;

    // B: Pack carton item (cost=400, sell=500, stock=30.000, carton barcode packQuantity=12.000)
    const prodBRes = await apiJson<{ product: ProductManagerDto }>(
      app,
      'POST',
      '/api/products',
      ownerCookie,
      {
        categoryId: catDryId,
        sku: 'PACK-102',
        nameAr: 'علبة عصير',
        slug: 'juice-pack',
        soldBy: 'unit',
        unitType: 'piece',
        costPricePiastres: 400,
        sellingPricePiastres: 500,
        primaryBarcode: '6221000001028',
        initialStock: '30.000',
      },
    );
    expect(prodBRes.status).toBe(201);
    const prodB = prodBRes.data.product;
    const cartonBarcode = '6221000001029';
    expect(
      (
        await apiJson(
          app,
          'POST',
          `/api/products/${prodB.id}/barcodes`,
          ownerCookie,
          { barcode: cartonBarcode, packQuantity: '12.000', isPrimary: false },
        )
      ).status,
    ).toBe(201);

    // C: Weight kg product for weight-embedded label (prefix 20) & manual weight (cost=10000, sell=14000, stock=5.000)
    const prodCRes = await apiJson<{ product: ProductManagerDto }>(
      app,
      'POST',
      '/api/products',
      ownerCookie,
      {
        categoryId: catDeliId,
        sku: '40001',
        nameAr: 'جبنة رومي قديمة',
        slug: 'roumi-cheese-kg',
        soldBy: 'weight',
        unitType: 'kg',
        costPricePiastres: 10000,
        sellingPricePiastres: 14000,
        initialStock: '5.000',
      },
    );
    expect(prodCRes.status).toBe(201);
    const prodC = prodCRes.data.product;

    // D: Weight kg product for price-embedded label (prefix 21) (cost=8000, sell=10000, stock=5.000)
    const prodDRes = await apiJson<{ product: ProductManagerDto }>(
      app,
      'POST',
      '/api/products',
      ownerCookie,
      {
        categoryId: catDeliId,
        sku: '40002',
        nameAr: 'بسطرمة بلدي',
        slug: 'pastrami-kg',
        soldBy: 'weight',
        unitType: 'kg',
        costPricePiastres: 8000,
        sellingPricePiastres: 10000,
        initialStock: '5.000',
      },
    );
    expect(prodDRes.status).toBe(201);
    const prodD = prodDRes.data.product;

    // Open 2 shifts:
    // Shift 1 (Cashier 1): openingCash = 10000
    // Shift 2 (Cashier 2): openingCash = 20000
    const shift1Res = await apiJson<{ shift: { id: string } }>(
      app,
      'POST',
      '/api/shifts/open',
      c1Cookie,
      { openingCashPiastres: 10000 },
    );
    expect(shift1Res.status).toBe(201);
    const shift1Id = shift1Res.data.shift.id;

    const shift2Res = await apiJson<{ shift: { id: string } }>(
      app,
      'POST',
      '/api/shifts/open',
      c2Cookie,
      { openingCashPiastres: 20000 },
    );
    expect(shift2Res.status).toBe(201);
    const shift2Id = shift2Res.data.shift.id;

    const cashierResponses: Array<{ label: string; body: unknown }> = [];

    /*
     * =========================================================================
     * HAND-CALCULATED GOLDEN SCENARIO ARITHMETIC
     * =========================================================================
     *
     * SALE #1 (Cashier 1, Shift 1) -> invoiceNumber = 1
     *   Line 1: Prod A (UNIT-101), qty = 2.000 @ sell 1500, cost 1200
     *     lineTotal = round_half_up(2000 * 1500 / 1000) = 3000
     *     lineDiscount = 0
     *     lineCost = round_half_up(2000 * 1200 / 1000) = 2400
     *     lineProfit = 3000 - 0 - 2400 = 600
     *     Stock A: 10.000 - 2.000 = 8.000
     *   Line 2: Prod B (PACK-102), carton barcode (12.000), qty = 2 cartons -> 24.000 pcs @ sell 500, cost 400
     *     lineTotal = round_half_up(24000 * 500 / 1000) = 12000
     *     lineDiscount = 300
     *     lineCost = round_half_up(24000 * 400 / 1000) = 9600
     *     lineProfit = 12000 - 300 - 9600 = 2100
     *     Stock B: 30.000 - 24.000 = 6.000
     *   Cart discount = 200
     *   Subtotal = 3000 + 12000 = 15000
     *   Discount = 300 + 200 = 500 (500 / 15000 = 3.33% <= 10% cashier cap)
     *   Total = 15000 - 500 = 14500
     *   Total Cost = 2400 + 9600 = 12000
     *   Gross Profit = 14500 - 12000 = 2500
     *   Payment: Cash 20000 -> paid = 20000, change = 5500, drawer delta = +14500
     */
    const sale1Res = await apiJson<CreateSaleCashierResponse>(
      app,
      'POST',
      '/api/sales',
      c1Cookie,
      {
        idempotencyKey: 'gold-sale-1',
        items: [
          { productId: prodA.id, quantity: '2' },
          {
            productId: prodB.id,
            barcode: cartonBarcode,
            quantity: '2',
            discountPiastres: 300,
          },
        ],
        cartDiscountPiastres: 200,
        payments: [{ method: 'cash', amountPiastres: 20000 }],
      },
    );
    expect(sale1Res.status).toBe(201);
    expect(
      createSaleCashierResponseSchema.safeParse(sale1Res.data).success,
    ).toBe(true);
    expect(sale1Res.data.sale.invoiceNumber).toBe(1);
    expect(sale1Res.data.sale.totalPiastres).toBe(14500);
    expect(sale1Res.data.sale.changePiastres).toBe(5500);
    assertNoCostOrProfitKeys(sale1Res.data, 'sale1Res');
    cashierResponses.push({ label: 'sale1', body: sale1Res.data });

    /*
     * FAILED ATTEMPT (Cashier 2, Shift 2): Over-stock on Prod B (requests 7, only 6.000 remaining)
     *   -> 409 INSUFFICIENT_STOCK
     *   -> Stock B stays 6.000, sequence stays 1 (gap-free!)
     */
    const failOverStockRes = await apiJson<{ error: { code: string } }>(
      app,
      'POST',
      '/api/sales',
      c2Cookie,
      {
        idempotencyKey: 'gold-fail-overstock',
        items: [{ productId: prodB.id, quantity: '7' }],
        payments: [{ method: 'cash', amountPiastres: 3500 }],
      },
    );
    expect(failOverStockRes.status).toBe(409);
    expect(failOverStockRes.data.error.code).toBe('INSUFFICIENT_STOCK');

    /*
     * SALE #2 (Cashier 2, Shift 2) -> invoiceNumber = 2
     *   Line 1: Prod C (40001) weight-embedded label 1.375 kg @ sell 14000, cost 10000
     *     Barcode payload = 20 + 40001 + 01375 + EAN13 check digit
     *     lineTotal = (1375 * 14000 + 500) / 1000 = 19250
     *     lineDiscount = 250
     *     lineCost = (1375 * 10000 + 500) / 1000 = 13750
     *     lineProfit = 19250 - 250 - 13750 = 5250
     *     Stock C: 5.000 - 1.375 = 3.625
     *   Line 2: Prod D (40002) price-embedded label 33.33 EGP (3333 piastres) @ sell 10000, cost 8000
     *     Barcode payload = 21 + 40002 + 03333 + EAN13 check digit
     *     qtyMilli = floor((3333 * 1000 * 2 + 10000) / (2 * 10000)) = floor(6676000 / 20000) = 333n (0.333 kg)
     *     lineTotal = 3333 (exact printed scale price, NOT 3330!)
     *     lineDiscount = 0
     *     lineCost = (333 * 8000 + 500) / 1000 = 2664
     *     lineProfit = 3333 - 0 - 2664 = 669
     *     Stock D: 5.000 - 0.333 = 4.667
     *   Cart discount = 0
     *   Subtotal = 19250 + 3333 = 22583
     *   Discount = 250
     *   Total = 22583 - 250 = 22333
     *   Total Cost = 13750 + 2664 = 16414
     *   Gross Profit = 22333 - 16414 = 5919
     *   Payment: Card 22333 -> paid = 22333, change = 0, drawer delta = 0
     */
    const weightPayload = '204000101375';
    const weightScaleBarcode = `${weightPayload}${computeEan13CheckDigit(weightPayload)}`;
    const pricePayload = '214000203333';
    const priceScaleBarcode = `${pricePayload}${computeEan13CheckDigit(pricePayload)}`;

    const sale2Payload = {
      idempotencyKey: 'gold-sale-2',
      items: [
        { scaleBarcode: weightScaleBarcode, discountPiastres: 250 },
        { scaleBarcode: priceScaleBarcode },
      ],
      payments: [
        { method: 'card', amountPiastres: 22333, reference: 'VISA-2002' },
      ],
    };

    const sale2Res = await apiJson<CreateSaleCashierResponse>(
      app,
      'POST',
      '/api/sales',
      c2Cookie,
      sale2Payload,
    );
    expect(sale2Res.status).toBe(201);
    expect(
      createSaleCashierResponseSchema.safeParse(sale2Res.data).success,
    ).toBe(true);
    expect(sale2Res.data.sale.invoiceNumber).toBe(2);
    expect(sale2Res.data.sale.totalPiastres).toBe(22333);
    expect(sale2Res.data.sale.items[1]!.quantity).toBe('0.333');
    expect(sale2Res.data.sale.items[1]!.lineTotalPiastres).toBe(3333);
    assertNoCostOrProfitKeys(sale2Res.data, 'sale2Res');
    cashierResponses.push({ label: 'sale2', body: sale2Res.data });

    // Exact idempotent replay on Sale #2 (reordered keys + explicit default cartDiscountPiastres: 0)
    const sale2ReplayRes = await apiJson<CreateSaleCashierResponse>(
      app,
      'POST',
      '/api/sales',
      c2Cookie,
      {
        payments: [
          { reference: 'VISA-2002', amountPiastres: 22333, method: 'card' },
        ],
        cartDiscountPiastres: 0,
        items: [
          { scaleBarcode: weightScaleBarcode, discountPiastres: 250 },
          { discountPiastres: 0, scaleBarcode: priceScaleBarcode },
        ],
        idempotencyKey: 'gold-sale-2',
      },
    );
    expect(sale2ReplayRes.status).toBe(200);
    expect(sale2ReplayRes.data.idempotentReplay).toBe(true);
    expect(sale2ReplayRes.data.sale.id).toBe(sale2Res.data.sale.id);
    expect(sale2ReplayRes.data.sale.invoiceNumber).toBe(2);
    cashierResponses.push({ label: 'sale2Replay', body: sale2ReplayRes.data });

    // Mutated-payload 409 IDEMPOTENCY_CONFLICT on Sale #2 key
    const sale2ConflictRes = await apiJson<{
      error: { code: string };
      sale?: unknown;
    }>(app, 'POST', '/api/sales', c2Cookie, {
      ...sale2Payload,
      payments: [{ method: 'cash', amountPiastres: 22333 }],
    });
    expect(sale2ConflictRes.status).toBe(409);
    expect(sale2ConflictRes.data.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(sale2ConflictRes.data.sale).toBeUndefined();

    /*
     * MID-DAY STOCK RECEIVE on Prod A (AFTER Sale #1, BEFORE Sale #3):
     *   Before receive: stock = 8.000 (8000n), cost = 1200 piastres
     *   Receive: 4.000 (4000n) @ 1500 piastres
     *   Weighted-average cost:
     *     (8000 * 1200 + 4000 * 1500) / (8000 + 4000)
     *     = (9_600_000 + 6_000_000) / 12000 = 15_600_000 / 12000 = 1300 piastres
     *   Stock A becomes 12.000; Cost A becomes 1300
     *   Sale #1 MUST KEEP old unit_cost_piastres = 1200!
     */
    const recvRes = await apiJson<ReceiveStockResponse>(
      app,
      'POST',
      '/api/stock/receive',
      ownerCookie,
      {
        productId: prodA.id,
        quantity: '4.000',
        unitCostPiastres: 1500,
        reason: 'Mid-day restock',
      },
    );
    expect(recvRes.status).toBe(200);
    expect(recvRes.data.previousCostPricePiastres).toBe(1200);
    expect(recvRes.data.newCostPricePiastres).toBe(1300);
    expect(recvRes.data.quantity).toBe('12.000');

    /*
     * SALE #3 (Cashier 1, Shift 1) -> invoiceNumber = 3
     *   Line 1: Prod A (UNIT-101), qty = 5.000 @ sell 1500, NEW WAC cost = 1300
     *     lineTotal = 5 * 1500 = 7500
     *     lineCost = 5 * 1300 = 6500
     *     lineProfit = 7500 - 0 - 6500 = 1000
     *     Stock A: 12.000 - 5.000 = 7.000
     *   Line 2: Prod B (PACK-102), qty = 3.000 @ sell 500, cost = 400
     *     lineTotal = 3 * 500 = 1500
     *     lineCost = 3 * 400 = 1200
     *     lineProfit = 1500 - 0 - 1200 = 300
     *     Stock B: 6.000 - 3.000 = 3.000
     *   Cart discount = 100
     *   Subtotal = 7500 + 1500 = 9000
     *   Discount = 100
     *   Total = 9000 - 100 = 8900
     *   Total Cost = 6500 + 1200 = 7700
     *   Gross Profit = 8900 - 7700 = 1200
     *   Payment: Mixed (Card 5000 + Cash 5000) -> paid = 10000, change = 1100, drawer delta = 5000 - 1100 = +3900
     */
    const sale3Res = await apiJson<CreateSaleCashierResponse>(
      app,
      'POST',
      '/api/sales',
      c1Cookie,
      {
        idempotencyKey: 'gold-sale-3',
        items: [
          { productId: prodA.id, quantity: '5' },
          { productId: prodB.id, quantity: '3' },
        ],
        cartDiscountPiastres: 100,
        payments: [
          { method: 'card', amountPiastres: 5000, reference: 'CARD-3003' },
          { method: 'cash', amountPiastres: 5000 },
        ],
      },
    );
    expect(sale3Res.status).toBe(201);
    expect(
      createSaleCashierResponseSchema.safeParse(sale3Res.data).success,
    ).toBe(true);
    expect(sale3Res.data.sale.invoiceNumber).toBe(3);
    expect(sale3Res.data.sale.totalPiastres).toBe(8900);
    expect(sale3Res.data.sale.changePiastres).toBe(1100);
    assertNoCostOrProfitKeys(sale3Res.data, 'sale3Res');
    cashierResponses.push({ label: 'sale3', body: sale3Res.data });

    /*
     * SALE #4 (Cashier 2, Shift 2) -> invoiceNumber = 4
     *   Line 1: Prod C (40001), manual weight qty = 0.625 kg @ sell 14000, cost = 10000
     *     lineTotal = (625 * 14000 + 500) / 1000 = 8750
     *     lineCost = (625 * 10000 + 500) / 1000 = 6250
     *     lineProfit = 8750 - 0 - 6250 = 2500
     *     Stock C: 3.625 - 0.625 = 3.000
     *   Subtotal = 8750, Discount = 0, Total = 8750, Cost = 6250, Gross Profit = 2500
     *   Payment: Cash 10000 -> paid = 10000, change = 1250, drawer delta = 10000 - 1250 = +8750
     */
    const sale4Res = await apiJson<CreateSaleCashierResponse>(
      app,
      'POST',
      '/api/sales',
      c2Cookie,
      {
        idempotencyKey: 'gold-sale-4',
        items: [{ productId: prodC.id, quantity: '0.625' }],
        payments: [{ method: 'cash', amountPiastres: 10000 }],
      },
    );
    expect(sale4Res.status).toBe(201);
    expect(
      createSaleCashierResponseSchema.safeParse(sale4Res.data).success,
    ).toBe(true);
    expect(sale4Res.data.sale.invoiceNumber).toBe(4);
    expect(sale4Res.data.sale.totalPiastres).toBe(8750);
    expect(sale4Res.data.sale.changePiastres).toBe(1250);
    assertNoCostOrProfitKeys(sale4Res.data, 'sale4Res');
    cashierResponses.push({ label: 'sale4', body: sale4Res.data });

    // API list & single-sale reads for owner & cashiers + IDOR verification
    const c1ListRes = await apiJson<ListSalesCashierResponse>(
      app,
      'GET',
      '/api/sales?limit=100',
      c1Cookie,
    );
    expect(c1ListRes.status).toBe(200);
    expect(
      listSalesCashierResponseSchema.safeParse(c1ListRes.data).success,
    ).toBe(true);
    expect(c1ListRes.data.sales).toHaveLength(2);
    cashierResponses.push({ label: 'c1List', body: c1ListRes.data });

    const c2GetOwnRes = await apiJson<GetSaleCashierResponse>(
      app,
      'GET',
      `/api/sales/${sale2Res.data.sale.id}`,
      c2Cookie,
    );
    expect(c2GetOwnRes.status).toBe(200);
    expect(
      getSaleCashierResponseSchema.safeParse(c2GetOwnRes.data).success,
    ).toBe(true);
    cashierResponses.push({ label: 'c2GetOwn', body: c2GetOwnRes.data });

    // Cross-cashier IDOR check: cashier 1 cannot access cashier 2's sale
    const c1IdorRes = await apiJson(
      app,
      'GET',
      `/api/sales/${sale2Res.data.sale.id}`,
      c1Cookie,
    );
    expect(c1IdorRes.status).toBe(404);

    const ownerListRes = await apiJson<ListSalesManagerResponse>(
      app,
      'GET',
      '/api/sales?limit=100',
      ownerCookie,
    );
    expect(ownerListRes.status).toBe(200);
    expect(
      listSalesManagerResponseSchema.safeParse(ownerListRes.data).success,
    ).toBe(true);
    expect(ownerListRes.data.sales).toHaveLength(4);

    const ownerSale1Get = await apiJson<GetSaleManagerResponse>(
      app,
      'GET',
      `/api/sales/${sale1Res.data.sale.id}`,
      ownerCookie,
    );
    expect(ownerSale1Get.status).toBe(200);
    expect(
      getSaleManagerResponseSchema.safeParse(ownerSale1Get.data).success,
    ).toBe(true);

    const ownerSale3Get = await apiJson<GetSaleManagerResponse>(
      app,
      'GET',
      `/api/sales/${sale3Res.data.sale.id}`,
      ownerCookie,
    );
    expect(ownerSale3Get.status).toBe(200);

    const apiSaleSamples: ApiSaleSample[] = [
      {
        role: 'owner',
        actorId: owner.id,
        sale: toSnapshot(ownerSale1Get.data.sale),
      },
      {
        role: 'owner',
        actorId: owner.id,
        sale: toSnapshot(ownerSale3Get.data.sale),
      },
      {
        role: 'cashier',
        actorId: cashier2.id,
        sale: toSnapshot(c2GetOwnRes.data.sale),
      },
    ];

    /*
     * =========================================================================
     * HAND-COMPUTED SUMMARY TOTALS VERIFIED BY THE INDEPENDENT ORACLE
     * =========================================================================
     * Shift 1 expected cash: 10000 + (20000 - 5500) + (5000 - 1100) = 28400
     * Shift 2 expected cash: 20000 + 0 + (10000 - 1250) = 28750
     *
     * Cashier 1: count=2, subtotal=24000, discount=600, total=23400, cost=19700, profit=3700
     * Cashier 2: count=2, subtotal=31333, discount=250, total=31083, cost=22664, profit=8419
     * Storewide: count=4, subtotal=55333, discount=850, total=54483, cost=42364, profit=12119
     *
     * Product A: qty=7.000, netSales=10500, cost=8900 (2400+6500), lineProfit=1600
     * Product B: qty=27.000, netSales=13200, cost=10800, lineProfit=2400
     * Product C: qty=2.000, netSales=27750, cost=20000, lineProfit=7750
     * Product D: qty=0.333, netSales=3333, cost=2664, lineProfit=669
     *
     * Cat Dry (A+B): netSales=23700, cost=19700, lineProfit=4000
     * Cat Deli (C+D): netSales=31083, cost=22664, lineProfit=8419
     *
     * Final stocks: A=7.000, B=3.000, C=3.000, D=4.667
     * Final costs: A=1300, B=400, C=10000, D=8000
     */
    const report = await verifyStoreDayInvariants(conn.pool, store.id, {
      expectedCommittedSalesCount: 4,
      expectedStoreTotals: {
        saleCount: 4,
        subtotalPiastres: 55333n,
        discountPiastres: 850n,
        totalPiastres: 54483n,
        totalCostPiastres: 42364n,
        grossProfitPiastres: 12119n,
      },
      expectedCashierTotals: new Map([
        [
          cashier1.id,
          {
            saleCount: 2,
            subtotalPiastres: 24000n,
            discountPiastres: 600n,
            totalPiastres: 23400n,
            totalCostPiastres: 19700n,
            grossProfitPiastres: 3700n,
          },
        ],
        [
          cashier2.id,
          {
            saleCount: 2,
            subtotalPiastres: 31333n,
            discountPiastres: 250n,
            totalPiastres: 31083n,
            totalCostPiastres: 22664n,
            grossProfitPiastres: 8419n,
          },
        ],
      ]),
      expectedProductTotals: new Map([
        [
          prodA.id,
          {
            quantityMilli: 7000n,
            netSalesPiastres: 10500n,
            costPiastres: 8900n,
            lineProfitPiastres: 1600n,
          },
        ],
        [
          prodB.id,
          {
            quantityMilli: 27000n,
            netSalesPiastres: 13200n,
            costPiastres: 10800n,
            lineProfitPiastres: 2400n,
          },
        ],
        [
          prodC.id,
          {
            quantityMilli: 2000n,
            netSalesPiastres: 27750n,
            costPiastres: 20000n,
            lineProfitPiastres: 7750n,
          },
        ],
        [
          prodD.id,
          {
            quantityMilli: 333n,
            netSalesPiastres: 3333n,
            costPiastres: 2664n,
            lineProfitPiastres: 669n,
          },
        ],
      ]),
      expectedCategoryTotals: new Map([
        [
          catDryId,
          {
            netSalesPiastres: 23700n,
            costPiastres: 19700n,
            lineProfitPiastres: 4000n,
          },
        ],
        [
          catDeliId,
          {
            netSalesPiastres: 31083n,
            costPiastres: 22664n,
            lineProfitPiastres: 8419n,
          },
        ],
      ]),
      expectedShiftCash: new Map([
        [shift1Id, 28400n],
        [shift2Id, 28750n],
      ]),
      expectedProductFinalStockMilli: new Map([
        [prodA.id, 7000n],
        [prodB.id, 3000n],
        [prodC.id, 3000n],
        [prodD.id, 4667n],
      ]),
      expectedProductFinalCostPiastres: new Map([
        [prodA.id, 1300n],
        [prodB.id, 400n],
        [prodC.id, 10000n],
        [prodD.id, 8000n],
      ]),
      idempotencyReplays: [
        {
          idempotencyKey: 'gold-sale-2',
          originalSaleId: sale2Res.data.sale.id,
          originalInvoiceNumber: 2,
          replayStatus: sale2ReplayRes.status,
          replaySaleId: sale2ReplayRes.data.sale.id,
          replayInvoiceNumber: sale2ReplayRes.data.sale.invoiceNumber,
          replayFlag: sale2ReplayRes.data.idempotentReplay,
        },
      ],
      idempotencyConflicts: [
        {
          idempotencyKey: 'gold-sale-2',
          status: sale2ConflictRes.status,
          errorCode: sale2ConflictRes.data.error.code,
          hasSaleField: sale2ConflictRes.data.sale !== undefined,
        },
      ],
      cashierResponses,
      apiSaleSamples,
      apiSaleListChecks: [
        {
          role: 'cashier',
          actorId: cashier1.id,
          sales: c1ListRes.data.sales.map(toSnapshot),
        },
        {
          role: 'owner',
          actorId: owner.id,
          sales: ownerListRes.data.sales.map(toSnapshot),
        },
      ],
      frozenCostSnapshots: [
        // Sale #1 used old cost (1200) while Sale #3 used new WAC cost (1300)
        {
          saleId: sale1Res.data.sale.id,
          productId: prodA.id,
          expectedUnitCostPiastres: 1200n,
        },
        {
          saleId: sale3Res.data.sale.id,
          productId: prodA.id,
          expectedUnitCostPiastres: 1300n,
        },
      ],
      allowConcurrentCostReads: false,
    });

    expect(report.committedSalesCount).toBe(4);
    expect(report.storeTotals.grossProfitPiastres).toBe(12119n);
    expect(report.shiftCashById.get(shift1Id)).toBe(28400n);
    expect(report.shiftCashById.get(shift2Id)).toBe(28750n);
  }, 25_000);
});
