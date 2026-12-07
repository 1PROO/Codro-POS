import { initializeStore, type DbConnection } from '@codro/db';
import {
  calculateLineTotalPiastres,
  calculateWeightedAverageCostPiastres,
  computeEan13CheckDigit,
  deriveQuantityMilliFromPricePiastres,
  formatMilli,
  parseQuantityToMilli,
  type CreateSaleItemInput,
  type CreateSalePaymentInput,
  type CreateSaleRequest,
  type ProductManagerDto,
  type ReceiveStockResponse,
  type SaleDto,
  type UserRole,
} from '@codro/shared';
import type { Hono } from 'hono';
import type { AppEnv } from '../../types.ts';
import {
  createTestApp,
  createTestDbConnection,
  loginAs,
  makeBindings,
  seedStore,
  seedUser,
} from '../test-helpers.ts';
import {
  verifyStoreDayInvariants,
  type ApiSaleListCheck,
  type ApiSaleSample,
  type ApiSaleSnapshot,
  type CollectedCashierResponse,
  type ExpectedAggregateTotals,
  type ExpectedCategoryTotals,
  type ExpectedIdempotencyConflict,
  type ExpectedIdempotencyReplay,
  type ExpectedOracleContext,
  type ExpectedProductTotals,
  type FrozenCostSnapshotCheck,
  type OracleReport,
} from './oracle.ts';
import { createSeededPrng, type SeededPrng } from './prng.ts';

export interface SimulatorPresetConfig {
  seed: number;
  targetSalesCount: number;
  concurrentBatchSize?: number;
  stockReceiveIntervalSales?: number;
  allowCostEditMidDay?: boolean;
}

export interface SimulatorRunResult {
  storeId: string;
  committedSalesCount: number;
  failedAttemptCount: number;
  idempotentReplayCount: number;
  idempotencyConflictCount: number;
  stockReceiveCount: number;
  durationMs: number;
  oracleReport: OracleReport;
}

interface ActorSession {
  userId: string;
  username: string;
  role: UserRole;
  cookie: string;
  app: Hono<AppEnv>;
  shiftId: string;
  openingCashPiastres: bigint;
}

interface SimPackBarcode {
  barcode: string;
  packQuantityMilli: bigint;
}

interface SimProductState {
  id: string;
  sku: string;
  categoryId: string;
  soldBy: 'unit' | 'weight';
  primaryBarcode: string;
  packBarcodes: SimPackBarcode[];
  sellingPricePiastres: bigint;
  costPricePiastres: bigint;
  stockMilli: bigint;
  isContentionOnly: boolean;
}

interface PlannedLineExpectation {
  product: SimProductState;
  itemInput: CreateSaleItemInput;
  quantityMilli: bigint;
  lineTotalPiastres: bigint;
  discountPiastres: bigint;
  lineCostPiastres: bigint;
  lineProfitPiastres: bigint;
}

interface PlannedSale {
  actor: ActorSession;
  payload: CreateSaleRequest;
  lines: PlannedLineExpectation[];
  subtotalPiastres: bigint;
  discountPiastres: bigint;
  totalPiastres: bigint;
  totalCostPiastres: bigint;
  grossProfitPiastres: bigint;
  cashDrawerDeltaPiastres: bigint;
}

async function apiRequestJson<T>(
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

function assertStatus(
  status: number,
  expected: number,
  context: string,
  payload?: unknown,
): void {
  if (status !== expected) {
    throw new Error(
      `[Simulator] ${context}: expected HTTP ${expected}, got ${status} (${JSON.stringify(payload)})`,
    );
  }
}

function makeScaleWeightBarcode(sku: string, weightMilli: number): string {
  const payload = `20${sku}${String(weightMilli).padStart(5, '0')}`;
  return `${payload}${computeEan13CheckDigit(payload)}`;
}

function makeScalePriceBarcode(sku: string, pricePiastres: number): string {
  const payload = `21${sku}${String(pricePiastres).padStart(5, '0')}`;
  return `${payload}${computeEan13CheckDigit(payload)}`;
}

function makeEan13(prefix12: string): string {
  return `${prefix12}${computeEan13CheckDigit(prefix12)}`;
}

function toApiSaleSnapshot(sale: SaleDto): ApiSaleSnapshot {
  const managerSale = sale as SaleDto & {
    totalCostPiastres?: number;
    grossProfitPiastres?: number;
  };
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
    ...(managerSale.totalCostPiastres !== undefined
      ? { totalCostPiastres: managerSale.totalCostPiastres }
      : {}),
    ...(managerSale.grossProfitPiastres !== undefined
      ? { grossProfitPiastres: managerSale.grossProfitPiastres }
      : {}),
    items: sale.items.map((item) => {
      const mItem = item as (typeof sale.items)[number] & {
        unitCostPiastres?: number;
        lineCostPiastres?: number;
        lineProfitPiastres?: number;
      };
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

class ExpectedDayTracker {
  committedSalesCount = 0;
  readonly committedSaleIds = new Set<string>();
  readonly storeTotals: ExpectedAggregateTotals = {
    saleCount: 0,
    subtotalPiastres: 0n,
    discountPiastres: 0n,
    totalPiastres: 0n,
    totalCostPiastres: 0n,
    grossProfitPiastres: 0n,
  };
  readonly cashierTotals = new Map<string, ExpectedAggregateTotals>();
  readonly productTotals = new Map<string, ExpectedProductTotals>();
  readonly categoryTotals = new Map<string, ExpectedCategoryTotals>();
  readonly shiftCash = new Map<string, bigint>();
  readonly idempotencyReplays: ExpectedIdempotencyReplay[] = [];
  readonly idempotencyConflicts: ExpectedIdempotencyConflict[] = [];
  readonly cashierResponses: CollectedCashierResponse[] = [];
  readonly apiSaleSamples: ApiSaleSample[] = [];
  readonly apiSaleListChecks: ApiSaleListCheck[] = [];
  readonly frozenCostSnapshots: FrozenCostSnapshotCheck[] = [];
  readonly recentSaleByProduct = new Map<
    string,
    { saleId: string; unitCostPiastres: bigint }
  >();
  readonly recentSaleByCashier = new Map<string, string>();

  initShift(shiftId: string, openingCashPiastres: bigint): void {
    this.shiftCash.set(shiftId, openingCashPiastres);
  }

  recordCommittedSale(planned: PlannedSale, returnedSale: SaleDto): void {
    if (this.committedSaleIds.has(returnedSale.id)) {
      return;
    }
    this.committedSaleIds.add(returnedSale.id);
    this.committedSalesCount += 1;

    this.storeTotals.saleCount += 1;
    this.storeTotals.subtotalPiastres += planned.subtotalPiastres;
    this.storeTotals.discountPiastres += planned.discountPiastres;
    this.storeTotals.totalPiastres += planned.totalPiastres;
    this.storeTotals.totalCostPiastres += planned.totalCostPiastres;
    this.storeTotals.grossProfitPiastres += planned.grossProfitPiastres;

    const prevCashier = this.cashierTotals.get(planned.actor.userId) ?? {
      saleCount: 0,
      subtotalPiastres: 0n,
      discountPiastres: 0n,
      totalPiastres: 0n,
      totalCostPiastres: 0n,
      grossProfitPiastres: 0n,
    };
    prevCashier.saleCount += 1;
    prevCashier.subtotalPiastres += planned.subtotalPiastres;
    prevCashier.discountPiastres += planned.discountPiastres;
    prevCashier.totalPiastres += planned.totalPiastres;
    prevCashier.totalCostPiastres += planned.totalCostPiastres;
    prevCashier.grossProfitPiastres += planned.grossProfitPiastres;
    this.cashierTotals.set(planned.actor.userId, prevCashier);

    for (const line of planned.lines) {
      line.product.stockMilli -= line.quantityMilli;

      const netSales = line.lineTotalPiastres - line.discountPiastres;
      const prevProd = this.productTotals.get(line.product.id) ?? {
        quantityMilli: 0n,
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      prevProd.quantityMilli += line.quantityMilli;
      prevProd.netSalesPiastres += netSales;
      prevProd.costPiastres += line.lineCostPiastres;
      prevProd.lineProfitPiastres += line.lineProfitPiastres;
      this.productTotals.set(line.product.id, prevProd);

      const prevCat = this.categoryTotals.get(line.product.categoryId) ?? {
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      prevCat.netSalesPiastres += netSales;
      prevCat.costPiastres += line.lineCostPiastres;
      prevCat.lineProfitPiastres += line.lineProfitPiastres;
      this.categoryTotals.set(line.product.categoryId, prevCat);

      this.recentSaleByProduct.set(line.product.id, {
        saleId: returnedSale.id,
        unitCostPiastres: line.product.costPricePiastres,
      });
    }

    const prevShiftCash = this.shiftCash.get(planned.actor.shiftId) ?? 0n;
    this.shiftCash.set(
      planned.actor.shiftId,
      prevShiftCash + planned.cashDrawerDeltaPiastres,
    );

    this.recentSaleByCashier.set(planned.actor.userId, returnedSale.id);

    if (planned.actor.role === 'cashier') {
      this.cashierResponses.push({
        label: `POST /api/sales (${planned.payload.idempotencyKey})`,
        body: { sale: returnedSale, idempotentReplay: false },
      });
    }
  }
}

function buildPlannedSale(
  prng: SeededPrng,
  actor: ActorSession,
  products: readonly SimProductState[],
  reservedMilliByProduct: Map<string, bigint>,
  idempotencyKey: string,
  maxCashierDiscountBps: number,
  options: {
    forceDiscount?: boolean;
    forcePaymentMethod?: 'cash' | 'card' | 'mixed';
    itemCountOverride?: number;
  } = {},
): PlannedSale {
  const itemCount = options.itemCountOverride ?? prng.nextInt(1, 4);
  const lines: PlannedLineExpectation[] = [];
  let subtotalPiastres = 0n;
  let lineDiscountsTotal = 0n;
  let totalCostPiastres = 0n;

  for (let idx = 0; idx < itemCount; idx += 1) {
    const unitProducts = products.filter(
      (p) =>
        !p.isContentionOnly &&
        p.soldBy === 'unit' &&
        p.stockMilli - (reservedMilliByProduct.get(p.id) ?? 0n) >= 30_000n,
    );
    const weightProducts = products.filter(
      (p) =>
        !p.isContentionOnly &&
        p.soldBy === 'weight' &&
        p.stockMilli - (reservedMilliByProduct.get(p.id) ?? 0n) >= 5_000n,
    );

    const useWeighted =
      weightProducts.length > 0 &&
      (unitProducts.length === 0 || prng.chance(0.38));
    const pool = useWeighted ? weightProducts : unitProducts;
    if (pool.length === 0) {
      throw new Error('[Simulator] Insufficient pool stock to build sale line');
    }

    const product = prng.pick(pool);
    const alreadyReserved = reservedMilliByProduct.get(product.id) ?? 0n;
    const available = product.stockMilli - alreadyReserved;

    let itemInput: CreateSaleItemInput;
    let quantityMilli: bigint;
    let lineTotalPiastres: bigint;

    if (product.soldBy === 'unit') {
      const usePack =
        product.packBarcodes.length > 0 &&
        available >= 24_000n &&
        prng.chance(0.25);

      if (usePack) {
        const pack = prng.pick(product.packBarcodes);
        const packCount = prng.nextInt(1, 2);
        quantityMilli = pack.packQuantityMilli * BigInt(packCount);
        itemInput = {
          productId: product.id,
          barcode: pack.barcode,
          quantity: String(packCount),
        };
      } else {
        const qtyUnits = prng.nextInt(1, 4);
        quantityMilli = BigInt(qtyUnits) * 1000n;
        itemInput = {
          productId: product.id,
          ...(prng.chance(0.5) ? { barcode: product.primaryBarcode } : {}),
          quantity: String(qtyUnits),
        };
      }
      lineTotalPiastres = calculateLineTotalPiastres(
        quantityMilli,
        product.sellingPricePiastres,
      );
    } else {
      const modeRoll = prng.next();
      if (modeRoll < 0.35) {
        // Weight-embedded scale barcode (prefix 20)
        const weightMilli = prng.nextInt(250, 2250);
        quantityMilli = BigInt(weightMilli);
        itemInput = {
          scaleBarcode: makeScaleWeightBarcode(product.sku, weightMilli),
        };
        lineTotalPiastres = calculateLineTotalPiastres(
          quantityMilli,
          product.sellingPricePiastres,
        );
      } else if (modeRoll < 0.7) {
        // Price-embedded scale barcode (prefix 21), including odd non-divisible piastres
        const minPrice = 500;
        const maxPrice = Number(
          (available * product.sellingPricePiastres) / 2000n,
        );
        const cappedMax = Math.max(minPrice + 100, Math.min(25000, maxPrice));
        const printedPrice = prng.nextInt(minPrice, cappedMax);
        const printedPriceBig = BigInt(printedPrice);
        quantityMilli = deriveQuantityMilliFromPricePiastres(
          printedPriceBig,
          product.sellingPricePiastres,
        );
        itemInput = {
          scaleBarcode: makeScalePriceBarcode(product.sku, printedPrice),
        };
        lineTotalPiastres = printedPriceBig;
      } else {
        // Manual fractional kg quantity
        const weightMilli = prng.nextInt(200, 2500);
        quantityMilli = BigInt(weightMilli);
        itemInput = {
          productId: product.id,
          quantity: formatMilli(quantityMilli),
        };
        lineTotalPiastres = calculateLineTotalPiastres(
          quantityMilli,
          product.sellingPricePiastres,
        );
      }
    }

    reservedMilliByProduct.set(product.id, alreadyReserved + quantityMilli);

    const lineCostPiastres = calculateLineTotalPiastres(
      quantityMilli,
      product.costPricePiastres,
    );

    // Line discount: zero most of the time, small if enabled
    let lineDiscount = 0n;
    const applyLineDiscount =
      (options.forceDiscount || prng.chance(0.18)) && lineTotalPiastres >= 400n;
    if (applyLineDiscount) {
      const capBps =
        actor.role === 'cashier' ? Math.floor(maxCashierDiscountBps / 2) : 1200;
      const maxDisc = (lineTotalPiastres * BigInt(capBps)) / 10000n;
      if (maxDisc >= 10n) {
        lineDiscount = BigInt(prng.nextInt(10, Number(maxDisc)));
        itemInput.discountPiastres = Number(lineDiscount);
      }
    }

    const lineProfitPiastres =
      lineTotalPiastres - lineDiscount - lineCostPiastres;

    subtotalPiastres += lineTotalPiastres;
    lineDiscountsTotal += lineDiscount;
    totalCostPiastres += lineCostPiastres;

    lines.push({
      product,
      itemInput,
      quantityMilli,
      lineTotalPiastres,
      discountPiastres: lineDiscount,
      lineCostPiastres,
      lineProfitPiastres,
    });
  }

  let cartDiscountPiastres = 0n;
  if (
    (options.forceDiscount || prng.chance(0.12)) &&
    subtotalPiastres >= 500n
  ) {
    const allowedTotalDiscount =
      actor.role === 'cashier'
        ? (subtotalPiastres * BigInt(maxCashierDiscountBps)) / 10000n
        : (subtotalPiastres * 1800n) / 10000n;
    const remainingBudget = allowedTotalDiscount - lineDiscountsTotal;
    if (remainingBudget >= 10n) {
      cartDiscountPiastres = BigInt(
        prng.nextInt(10, Math.min(Number(remainingBudget), 5000)),
      );
    }
  }

  const totalDiscounts = lineDiscountsTotal + cartDiscountPiastres;
  const totalPiastres = subtotalPiastres - totalDiscounts;
  const grossProfitPiastres = totalPiastres - totalCostPiastres;

  // Build payments (always > 0 since max discount <= 18% of subtotal >= 100)
  const methodChoice =
    options.forcePaymentMethod ??
    (prng.chance(0.55) ? 'cash' : prng.chance(0.55) ? 'card' : 'mixed');

  const payments: CreateSalePaymentInput[] = [];
  let cashPaid = 0n;

  if (methodChoice === 'card' || totalPiastres < 200n) {
    if (methodChoice === 'card') {
      payments.push({
        method: 'card',
        amountPiastres: Number(totalPiastres),
        reference: `POS-${idempotencyKey}`,
      });
    } else {
      const overpay = BigInt(prng.nextInt(0, 500));
      cashPaid = totalPiastres + overpay;
      payments.push({
        method: 'cash',
        amountPiastres: Number(cashPaid),
      });
    }
  } else if (methodChoice === 'cash') {
    const overpay = prng.chance(0.4) ? BigInt(prng.nextInt(100, 2000)) : 0n;
    cashPaid = totalPiastres + overpay;
    payments.push({
      method: 'cash',
      amountPiastres: Number(cashPaid),
    });
  } else {
    const cardPortion = BigInt(
      Math.max(100, Math.floor(Number(totalPiastres) * 0.45)),
    );
    const remainder = totalPiastres - cardPortion;
    const cashOverpay = prng.chance(0.5) ? BigInt(prng.nextInt(0, 1000)) : 0n;
    cashPaid = remainder + cashOverpay;
    payments.push({
      method: 'card',
      amountPiastres: Number(cardPortion),
      reference: `MIX-${idempotencyKey}`,
    });
    payments.push({
      method: 'cash',
      amountPiastres: Number(cashPaid),
    });
  }

  const paidPiastres = payments.reduce(
    (sum, p) => sum + BigInt(p.amountPiastres),
    0n,
  );
  const changePiastres = paidPiastres - totalPiastres;
  const cashDrawerDeltaPiastres = cashPaid - changePiastres;

  const payload: CreateSaleRequest = {
    idempotencyKey,
    items: lines.map((l) => l.itemInput),
    ...(cartDiscountPiastres > 0n
      ? { cartDiscountPiastres: Number(cartDiscountPiastres) }
      : {}),
    payments,
  };

  return {
    actor,
    payload,
    lines,
    subtotalPiastres,
    discountPiastres: totalDiscounts,
    totalPiastres,
    totalCostPiastres,
    grossProfitPiastres,
    cashDrawerDeltaPiastres,
  };
}

/**
 * Runs a full deterministic supermarket day through real HTTP requests on
 * multiple independent DB connections and verifies all 10 SQL/TS oracle invariants.
 */
export async function runStoreDaySimulation(
  conn: DbConnection,
  config: SimulatorPresetConfig,
): Promise<SimulatorRunResult> {
  const startedAt = Date.now();
  const prng = createSeededPrng(config.seed);
  const maxCashierDiscountBps = 500;
  const stockReceiveInterval = config.stockReceiveIntervalSales ?? 40;
  const batchSize = config.concurrentBatchSize ?? 3;

  const conn2 = createTestDbConnection();
  const conn3 = createTestDbConnection();

  try {
    const store = await seedStore(
      conn.db,
      'سوبر ماركت المحاكاة',
      'Simulator Market',
    );
    await initializeStore(conn.db, store.id);

    const password = 'SimPassword123!';
    const [ownerUser, managerUser, cashier1User, cashier2User, cashier3User] =
      await Promise.all([
        seedUser(conn.db, {
          storeId: store.id,
          username: 'sim_owner',
          fullName: 'Sim Owner',
          role: 'owner',
          password,
        }),
        seedUser(conn.db, {
          storeId: store.id,
          username: 'sim_manager',
          fullName: 'Sim Manager',
          role: 'manager',
          password,
        }),
        seedUser(conn.db, {
          storeId: store.id,
          username: 'sim_cashier_1',
          fullName: 'Sim Cashier 1',
          role: 'cashier',
          password,
        }),
        seedUser(conn.db, {
          storeId: store.id,
          username: 'sim_cashier_2',
          fullName: 'Sim Cashier 2',
          role: 'cashier',
          password,
        }),
        seedUser(conn.db, {
          storeId: store.id,
          username: 'sim_cashier_3',
          fullName: 'Sim Cashier 3',
          role: 'cashier',
          password,
        }),
      ]);

    const { app: app1 } = createTestApp(conn.db);
    const { app: app2 } = createTestApp(conn2.db);
    const { app: app3 } = createTestApp(conn3.db);

    const [ownerLogin, managerLogin, c1Login, c2Login, c3Login] =
      await Promise.all([
        loginAs(app1, ownerUser.username, password, '10.2.0.1'),
        loginAs(app1, managerUser.username, password, '10.2.0.2'),
        loginAs(app1, cashier1User.username, password, '10.2.0.3'),
        loginAs(app2, cashier2User.username, password, '10.2.0.4'),
        loginAs(app3, cashier3User.username, password, '10.2.0.5'),
      ]);

    // Enable weighted_items & set cashier discount cap
    assertStatus(
      (
        await apiRequestJson(
          app1,
          'PATCH',
          '/api/store/features/weighted_items',
          ownerLogin.cookie,
          { enabled: true },
        )
      ).status,
      200,
      'enable weighted_items',
    );
    assertStatus(
      (
        await apiRequestJson(
          app1,
          'PATCH',
          '/api/store/settings',
          ownerLogin.cookie,
          { maxCashierDiscountBps },
        )
      ).status,
      200,
      'update maxCashierDiscountBps',
    );

    // Add 2 scale configs: prefix 20 (weight) and prefix 21 (price)
    assertStatus(
      (
        await apiRequestJson(
          app1,
          'POST',
          '/api/scale-configs',
          ownerLogin.cookie,
          {
            name: 'Scale Weight 20',
            prefix: '20',
            barcodeLength: 13,
            productCodeLength: 5,
            valueType: 'weight',
            valueLength: 5,
            valueDecimals: 3,
            hasCheckDigit: true,
          },
        )
      ).status,
      201,
      'create scale config 20',
    );
    assertStatus(
      (
        await apiRequestJson(
          app1,
          'POST',
          '/api/scale-configs',
          ownerLogin.cookie,
          {
            name: 'Scale Price 21',
            prefix: '21',
            barcodeLength: 13,
            productCodeLength: 5,
            valueType: 'price',
            valueLength: 5,
            valueDecimals: 2,
            hasCheckDigit: true,
          },
        )
      ).status,
      201,
      'create scale config 21',
    );

    // Create 6 categories
    const categorySeeds = [
      { slug: 'dairy', nameAr: 'ألبان', nameEn: 'Dairy', sortOrder: 1 },
      {
        slug: 'beverages',
        nameAr: 'مشروبات',
        nameEn: 'Beverages',
        sortOrder: 2,
      },
      { slug: 'snacks', nameAr: 'سناكس', nameEn: 'Snacks', sortOrder: 3 },
      { slug: 'pantry', nameAr: 'مواد غذائية', nameEn: 'Pantry', sortOrder: 4 },
      { slug: 'deli', nameAr: 'أجبان ولحوم', nameEn: 'Deli', sortOrder: 5 },
      {
        slug: 'produce',
        nameAr: 'خضار وفاكهة',
        nameEn: 'Produce',
        sortOrder: 6,
      },
    ];
    const categoryIds: string[] = [];
    for (const cat of categorySeeds) {
      const res = await apiRequestJson<{ category: { id: string } }>(
        app1,
        'POST',
        '/api/categories',
        ownerLogin.cookie,
        cat,
      );
      assertStatus(res.status, 201, `create category ${cat.slug}`, res.data);
      categoryIds.push(res.data.category.id);
    }

    // Create 60 products: 42 unit products (12 with pack barcodes) + 18 weighted kg products
    const unitCategoryIds = categoryIds.slice(0, 4);
    const weightCategoryIds = categoryIds.slice(4, 6);
    const baseUnitStock = Math.max(
      600,
      Math.ceil(config.targetSalesCount * 1.2),
    );
    const baseWeightStock = Math.max(
      150,
      Math.ceil(config.targetSalesCount * 0.35),
    );

    const simProducts: SimProductState[] = [];

    for (let i = 1; i <= 42; i += 1) {
      const isContention = i === 42;
      const costPiastres = 400 + i * 55;
      const sellingPiastres = Math.round(costPiastres * 1.35);
      const initialStockStr = isContention ? '2.000' : `${baseUnitStock}.000`;
      const primaryBarcode = makeEan13(
        `622100000${String(i).padStart(3, '0')}`,
      );
      const categoryId = unitCategoryIds[(i - 1) % unitCategoryIds.length]!;

      const res = await apiRequestJson<{ product: ProductManagerDto }>(
        app1,
        'POST',
        '/api/products',
        ownerLogin.cookie,
        {
          categoryId,
          sku: `UNIT-${String(i).padStart(3, '0')}`,
          nameAr: `منتج وحدة ${i}`,
          nameEn: `Unit Item ${i}`,
          slug: `sim-unit-${i}`,
          soldBy: 'unit',
          unitType: 'piece',
          costPricePiastres: costPiastres,
          sellingPricePiastres: sellingPiastres,
          primaryBarcode,
          initialStock: initialStockStr,
        },
      );
      assertStatus(res.status, 201, `create unit product ${i}`, res.data);

      const packBarcodes: SimPackBarcode[] = [];
      if (i <= 12) {
        const packQty = i % 2 === 0 ? '12.000' : '6.000';
        const packBarcode = makeEan13(`622200000${String(i).padStart(3, '0')}`);
        const packRes = await apiRequestJson(
          app1,
          'POST',
          `/api/products/${res.data.product.id}/barcodes`,
          ownerLogin.cookie,
          {
            barcode: packBarcode,
            packQuantity: packQty,
            isPrimary: false,
          },
        );
        assertStatus(
          packRes.status,
          201,
          `add pack barcode ${i}`,
          packRes.data,
        );
        packBarcodes.push({
          barcode: packBarcode,
          packQuantityMilli: parseQuantityToMilli(packQty),
        });
      }

      simProducts.push({
        id: res.data.product.id,
        sku: res.data.product.sku,
        categoryId,
        soldBy: 'unit',
        primaryBarcode,
        packBarcodes,
        sellingPricePiastres: BigInt(sellingPiastres),
        costPricePiastres: BigInt(costPiastres),
        stockMilli: parseQuantityToMilli(initialStockStr),
        isContentionOnly: isContention,
      });
    }

    for (let i = 1; i <= 18; i += 1) {
      const isContention = i === 18;
      const sku = `300${String(i).padStart(2, '0')}`;
      const costPiastres = 5500 + i * 750;
      const sellingPiastres = Math.round(costPiastres * 1.32);
      const initialStockStr = isContention ? '1.000' : `${baseWeightStock}.000`;
      const primaryBarcode = makeEan13(
        `622300000${String(i).padStart(3, '0')}`,
      );
      const categoryId = weightCategoryIds[(i - 1) % weightCategoryIds.length]!;

      const res = await apiRequestJson<{ product: ProductManagerDto }>(
        app1,
        'POST',
        '/api/products',
        ownerLogin.cookie,
        {
          categoryId,
          sku,
          nameAr: `منتج وزن ${i}`,
          nameEn: `Weight Item ${i}`,
          slug: `sim-weight-${i}`,
          soldBy: 'weight',
          unitType: 'kg',
          costPricePiastres: costPiastres,
          sellingPricePiastres: sellingPiastres,
          primaryBarcode,
          initialStock: initialStockStr,
        },
      );
      assertStatus(res.status, 201, `create weight product ${i}`, res.data);

      simProducts.push({
        id: res.data.product.id,
        sku,
        categoryId,
        soldBy: 'weight',
        primaryBarcode,
        packBarcodes: [],
        sellingPricePiastres: BigInt(sellingPiastres),
        costPricePiastres: BigInt(costPiastres),
        stockMilli: parseQuantityToMilli(initialStockStr),
        isContentionOnly: isContention,
      });
    }

    // Open shifts for all 3 cashiers + manager + owner
    const openActorShift = async (
      user: { id: string; username: string; role: UserRole },
      cookie: string,
      app: Hono<AppEnv>,
      openingCash: bigint,
    ): Promise<ActorSession> => {
      const shiftRes = await apiRequestJson<{ shift: { id: string } }>(
        app,
        'POST',
        '/api/shifts/open',
        cookie,
        { openingCashPiastres: Number(openingCash) },
      );
      assertStatus(shiftRes.status, 201, `open shift for ${user.username}`);
      return {
        userId: user.id,
        username: user.username,
        role: user.role,
        cookie,
        app,
        shiftId: shiftRes.data.shift.id,
        openingCashPiastres: openingCash,
      };
    };

    const [ownerActor, managerActor, cashier1, cashier2, cashier3] =
      await Promise.all([
        openActorShift(ownerUser, ownerLogin.cookie, app1, 0n),
        openActorShift(managerUser, managerLogin.cookie, app1, 5000n),
        openActorShift(cashier1User, c1Login.cookie, app1, 10000n),
        openActorShift(cashier2User, c2Login.cookie, app2, 15000n),
        openActorShift(cashier3User, c3Login.cookie, app3, 20000n),
      ]);

    const cashiers = [cashier1, cashier2, cashier3];
    const tracker = new ExpectedDayTracker();
    for (const actor of [
      ownerActor,
      managerActor,
      cashier1,
      cashier2,
      cashier3,
    ]) {
      tracker.initShift(actor.shiftId, actor.openingCashPiastres);
    }

    let failedAttemptCount = 0;
    let stockReceiveCount = 0;
    let keySeq = 0;
    let nextReceiveAt = stockReceiveInterval;
    let didMidDayEdit = false;
    let probeIndex = 0;

    const contentionUnit = simProducts.find(
      (p) => p.isContentionOnly && p.soldBy === 'unit',
    )!;
    const contentionWeight = simProducts.find(
      (p) => p.isContentionOnly && p.soldBy === 'weight',
    )!;

    const nextKey = (prefix: string): string => {
      keySeq += 1;
      return `${prefix}-${config.seed}-${keySeq}`;
    };

    const runStockReceive = async (
      product: SimProductState,
      qtyStr: string,
      unitCostPiastres: number | undefined,
    ): Promise<void> => {
      const priorSale = tracker.recentSaleByProduct.get(product.id);
      if (priorSale) {
        tracker.frozenCostSnapshots.push({
          saleId: priorSale.saleId,
          productId: product.id,
          expectedUnitCostPiastres: priorSale.unitCostPiastres,
        });
      }

      const res = await apiRequestJson<ReceiveStockResponse>(
        app1,
        'POST',
        '/api/stock/receive',
        ownerLogin.cookie,
        {
          productId: product.id,
          quantity: qtyStr,
          ...(unitCostPiastres !== undefined ? { unitCostPiastres } : {}),
          reason: `Sim restock ${stockReceiveCount + 1}`,
        },
      );
      assertStatus(res.status, 200, `stock receive ${product.sku}`, res.data);

      const deltaMilli = parseQuantityToMilli(qtyStr);
      if (unitCostPiastres !== undefined) {
        product.costPricePiastres = calculateWeightedAverageCostPiastres(
          product.stockMilli,
          product.costPricePiastres,
          deltaMilli,
          BigInt(unitCostPiastres),
        );
      }
      product.stockMilli += deltaMilli;
      stockReceiveCount += 1;
    };

    const runIntentionalFailures = async (): Promise<void> => {
      // 1. Over-stock failure (409 INSUFFICIENT_STOCK)
      const overQty = Number(contentionUnit.stockMilli / 1000n) + 5;
      const overRes = await apiRequestJson<{ error: { code: string } }>(
        cashier1.app,
        'POST',
        '/api/sales',
        cashier1.cookie,
        {
          idempotencyKey: nextKey('fail-stock'),
          items: [{ productId: contentionUnit.id, quantity: String(overQty) }],
          payments: [
            {
              method: 'cash',
              amountPiastres:
                overQty * Number(contentionUnit.sellingPricePiastres),
            },
          ],
        },
      );
      assertStatus(overRes.status, 409, 'intentional over-stock fail');
      if (overRes.data.error.code !== 'INSUFFICIENT_STOCK') {
        throw new Error(
          `Expected INSUFFICIENT_STOCK, got ${overRes.data.error.code}`,
        );
      }
      failedAttemptCount += 1;

      // 2. Cashier discount limit exceeded (403 DISCOUNT_LIMIT_EXCEEDED)
      const targetProd = simProducts[0]!;
      const lineTotal = Number(targetProd.sellingPricePiastres);
      const excessDisc = Math.max(100, Math.floor(lineTotal * 0.25));
      const discRes = await apiRequestJson<{ error: { code: string } }>(
        cashier2.app,
        'POST',
        '/api/sales',
        cashier2.cookie,
        {
          idempotencyKey: nextKey('fail-disc'),
          items: [
            {
              productId: targetProd.id,
              quantity: '1',
              discountPiastres: excessDisc,
            },
          ],
          payments: [
            { method: 'cash', amountPiastres: lineTotal - excessDisc },
          ],
        },
      );
      assertStatus(discRes.status, 403, 'intentional cashier discount fail');
      if (discRes.data.error.code !== 'DISCOUNT_LIMIT_EXCEEDED') {
        throw new Error(
          `Expected DISCOUNT_LIMIT_EXCEEDED, got ${discRes.data.error.code}`,
        );
      }
      failedAttemptCount += 1;

      // 3. Payment insufficient (400 PAYMENT_INSUFFICIENT)
      const payRes = await apiRequestJson<{ error: { code: string } }>(
        cashier3.app,
        'POST',
        '/api/sales',
        cashier3.cookie,
        {
          idempotencyKey: nextKey('fail-pay'),
          items: [{ productId: targetProd.id, quantity: '1' }],
          payments: [{ method: 'cash', amountPiastres: lineTotal - 1 }],
        },
      );
      assertStatus(payRes.status, 400, 'intentional payment insufficient fail');
      if (payRes.data.error.code !== 'PAYMENT_INSUFFICIENT') {
        throw new Error(
          `Expected PAYMENT_INSUFFICIENT, got ${payRes.data.error.code}`,
        );
      }
      failedAttemptCount += 1;
    };

    const runIdempotencyProbes = async (): Promise<void> => {
      // Simultaneous double-click replay across 2 independent connections
      const reserved = new Map<string, bigint>();
      const doubleClickKey = nextKey('idem-dc');
      const actor = prng.pick(cashiers);
      const planned = buildPlannedSale(
        prng,
        actor,
        simProducts,
        reserved,
        doubleClickKey,
        maxCashierDiscountBps,
      );

      // Reordered payload with explicit defaults (must canonicalize identically!)
      const reorderedPayload = {
        payments: planned.payload.payments.map((p) => ({
          ...(p.reference !== undefined ? { reference: p.reference } : {}),
          amountPiastres: p.amountPiastres,
          method: p.method,
        })),
        cartDiscountPiastres: planned.payload.cartDiscountPiastres ?? 0,
        items: planned.payload.items.map((it) => ({
          discountPiastres: it.discountPiastres ?? 0,
          ...(it.barcode !== undefined ? { barcode: it.barcode } : {}),
          ...(it.scaleBarcode !== undefined
            ? { scaleBarcode: it.scaleBarcode }
            : {}),
          ...(it.quantity !== undefined ? { quantity: it.quantity } : {}),
          ...(it.productId !== undefined ? { productId: it.productId } : {}),
        })),
        idempotencyKey: planned.payload.idempotencyKey,
      };

      const [r1, r2] = await Promise.all([
        apiRequestJson<{ sale: SaleDto; idempotentReplay: boolean }>(
          app1,
          'POST',
          '/api/sales',
          actor.cookie,
          planned.payload,
        ),
        apiRequestJson<{ sale: SaleDto; idempotentReplay: boolean }>(
          app2,
          'POST',
          '/api/sales',
          actor.cookie,
          reorderedPayload,
        ),
      ]);

      const sorted = [r1, r2].sort((a, b) => a.status - b.status);
      const replayResp = sorted[0]!;
      const createdResp = sorted[1]!;
      assertStatus(replayResp.status, 200, 'concurrent idempotent replay');
      assertStatus(createdResp.status, 201, 'concurrent idempotent initial');

      tracker.recordCommittedSale(planned, createdResp.data.sale);
      tracker.idempotencyReplays.push({
        idempotencyKey: doubleClickKey,
        originalSaleId: createdResp.data.sale.id,
        originalInvoiceNumber: createdResp.data.sale.invoiceNumber,
        replayStatus: replayResp.status,
        replaySaleId: replayResp.data.sale.id,
        replayInvoiceNumber: replayResp.data.sale.invoiceNumber,
        replayFlag: replayResp.data.idempotentReplay,
      });
      tracker.cashierResponses.push({
        label: `POST /api/sales replay (${doubleClickKey})`,
        body: replayResp.data,
      });

      // Mutated payload probe against same idempotencyKey -> 409 IDEMPOTENCY_CONFLICT
      const conflictRes = await apiRequestJson<{
        error: { code: string };
        sale?: unknown;
      }>(app3, 'POST', '/api/sales', actor.cookie, {
        ...planned.payload,
        payments: [
          {
            method: 'cash',
            amountPiastres: Number(planned.totalPiastres) + 500,
          },
        ],
      });
      tracker.idempotencyConflicts.push({
        idempotencyKey: doubleClickKey,
        status: conflictRes.status,
        errorCode: conflictRes.data.error?.code ?? 'UNKNOWN',
        hasSaleField: conflictRes.data.sale !== undefined,
      });
    };

    const runContentionRace = async (): Promise<void> => {
      // Ensure contention unit product has 1.000 stock before race
      if (contentionUnit.stockMilli !== 1000n) {
        if (contentionUnit.stockMilli > 1000n) {
          const drainQty = (contentionUnit.stockMilli - 1000n) / 1000n;
          const drainKey = nextKey('drain-cont');
          const drainCost = calculateLineTotalPiastres(
            drainQty * 1000n,
            contentionUnit.costPricePiastres,
          );
          const drainTotal = calculateLineTotalPiastres(
            drainQty * 1000n,
            contentionUnit.sellingPricePiastres,
          );
          const drainPlanned: PlannedSale = {
            actor: cashier1,
            payload: {
              idempotencyKey: drainKey,
              items: [
                { productId: contentionUnit.id, quantity: String(drainQty) },
              ],
              payments: [
                { method: 'cash', amountPiastres: Number(drainTotal) },
              ],
            },
            lines: [
              {
                product: contentionUnit,
                itemInput: {
                  productId: contentionUnit.id,
                  quantity: String(drainQty),
                },
                quantityMilli: drainQty * 1000n,
                lineTotalPiastres: drainTotal,
                discountPiastres: 0n,
                lineCostPiastres: drainCost,
                lineProfitPiastres: drainTotal - drainCost,
              },
            ],
            subtotalPiastres: drainTotal,
            discountPiastres: 0n,
            totalPiastres: drainTotal,
            totalCostPiastres: drainCost,
            grossProfitPiastres: drainTotal - drainCost,
            cashDrawerDeltaPiastres: drainTotal,
          };
          const drainRes = await apiRequestJson<{ sale: SaleDto }>(
            cashier1.app,
            'POST',
            '/api/sales',
            cashier1.cookie,
            drainPlanned.payload,
          );
          assertStatus(drainRes.status, 201, 'drain contention unit');
          tracker.recordCommittedSale(drainPlanned, drainRes.data.sale);
        } else {
          await runStockReceive(contentionUnit, '1.000', 550);
        }
      }

      const makeRaceSale = (actor: ActorSession, key: string): PlannedSale => {
        const lineTotal = contentionUnit.sellingPricePiastres;
        const lineCost = contentionUnit.costPricePiastres;
        return {
          actor,
          payload: {
            idempotencyKey: key,
            items: [{ productId: contentionUnit.id, quantity: '1' }],
            payments: [{ method: 'cash', amountPiastres: Number(lineTotal) }],
          },
          lines: [
            {
              product: contentionUnit,
              itemInput: { productId: contentionUnit.id, quantity: '1' },
              quantityMilli: 1000n,
              lineTotalPiastres: lineTotal,
              discountPiastres: 0n,
              lineCostPiastres: lineCost,
              lineProfitPiastres: lineTotal - lineCost,
            },
          ],
          subtotalPiastres: lineTotal,
          discountPiastres: 0n,
          totalPiastres: lineTotal,
          totalCostPiastres: lineCost,
          grossProfitPiastres: lineTotal - lineCost,
          cashDrawerDeltaPiastres: lineTotal,
        };
      };

      const raceA = makeRaceSale(cashier1, nextKey('race-u-a'));
      const raceB = makeRaceSale(cashier2, nextKey('race-u-b'));

      const [resA, resB] = await Promise.all([
        apiRequestJson<{ sale?: SaleDto; error?: { code: string } }>(
          cashier1.app,
          'POST',
          '/api/sales',
          cashier1.cookie,
          raceA.payload,
        ),
        apiRequestJson<{ sale?: SaleDto; error?: { code: string } }>(
          cashier2.app,
          'POST',
          '/api/sales',
          cashier2.cookie,
          raceB.payload,
        ),
      ]);

      const pairs: Array<[PlannedSale, typeof resA]> = [
        [raceA, resA],
        [raceB, resB],
      ];
      const winners = pairs.filter(([, r]) => r.status === 201);
      const losers = pairs.filter(([, r]) => r.status === 409);
      if (winners.length !== 1 || losers.length !== 1) {
        throw new Error(
          `Expected 1x201 and 1x409 in contention race, got statuses [${resA.status}, ${resB.status}]`,
        );
      }
      if (losers[0]![1].data.error?.code !== 'INSUFFICIENT_STOCK') {
        throw new Error(
          `Expected INSUFFICIENT_STOCK in contention race, got ${losers[0]![1].data.error?.code}`,
        );
      }
      tracker.recordCommittedSale(winners[0]![0], winners[0]![1].data.sale!);
      failedAttemptCount += 1;

      // Also exercise fractional kg contention on contentionWeight at exact 1.000 kg
      if (contentionWeight.stockMilli < 1000n) {
        await runStockReceive(
          contentionWeight,
          formatMilli(1000n - contentionWeight.stockMilli),
          7000,
        );
      } else if (contentionWeight.stockMilli > 1000n) {
        const excessMilli = contentionWeight.stockMilli - 1000n;
        const drainTotal = calculateLineTotalPiastres(
          excessMilli,
          contentionWeight.sellingPricePiastres,
        );
        const drainCost = calculateLineTotalPiastres(
          excessMilli,
          contentionWeight.costPricePiastres,
        );
        const drainWeight: PlannedSale = {
          actor: cashier1,
          payload: {
            idempotencyKey: nextKey('drain-cont-w'),
            items: [
              {
                productId: contentionWeight.id,
                quantity: formatMilli(excessMilli),
              },
            ],
            payments: [{ method: 'cash', amountPiastres: Number(drainTotal) }],
          },
          lines: [
            {
              product: contentionWeight,
              itemInput: {
                productId: contentionWeight.id,
                quantity: formatMilli(excessMilli),
              },
              quantityMilli: excessMilli,
              lineTotalPiastres: drainTotal,
              discountPiastres: 0n,
              lineCostPiastres: drainCost,
              lineProfitPiastres: drainTotal - drainCost,
            },
          ],
          subtotalPiastres: drainTotal,
          discountPiastres: 0n,
          totalPiastres: drainTotal,
          totalCostPiastres: drainCost,
          grossProfitPiastres: drainTotal - drainCost,
          cashDrawerDeltaPiastres: drainTotal,
        };
        const drainRes = await apiRequestJson<{ sale: SaleDto }>(
          cashier1.app,
          'POST',
          '/api/sales',
          cashier1.cookie,
          drainWeight.payload,
        );
        assertStatus(drainRes.status, 201, 'drain contention weight');
        tracker.recordCommittedSale(drainWeight, drainRes.data.sale);
      }

      if (contentionWeight.stockMilli === 1000n) {
        const lineTotal = calculateLineTotalPiastres(
          600n,
          contentionWeight.sellingPricePiastres,
        );
        const lineCost = calculateLineTotalPiastres(
          600n,
          contentionWeight.costPricePiastres,
        );
        const makeWeightRace = (
          actor: ActorSession,
          key: string,
        ): PlannedSale => ({
          actor,
          payload: {
            idempotencyKey: key,
            items: [{ productId: contentionWeight.id, quantity: '0.600' }],
            payments: [{ method: 'cash', amountPiastres: Number(lineTotal) }],
          },
          lines: [
            {
              product: contentionWeight,
              itemInput: { productId: contentionWeight.id, quantity: '0.600' },
              quantityMilli: 600n,
              lineTotalPiastres: lineTotal,
              discountPiastres: 0n,
              lineCostPiastres: lineCost,
              lineProfitPiastres: lineTotal - lineCost,
            },
          ],
          subtotalPiastres: lineTotal,
          discountPiastres: 0n,
          totalPiastres: lineTotal,
          totalCostPiastres: lineCost,
          grossProfitPiastres: lineTotal - lineCost,
          cashDrawerDeltaPiastres: lineTotal,
        });
        const wRaceA = makeWeightRace(cashier2, nextKey('race-w-a'));
        const wRaceB = makeWeightRace(cashier3, nextKey('race-w-b'));
        const [wResA, wResB] = await Promise.all([
          apiRequestJson<{ sale?: SaleDto; error?: { code: string } }>(
            cashier2.app,
            'POST',
            '/api/sales',
            cashier2.cookie,
            wRaceA.payload,
          ),
          apiRequestJson<{ sale?: SaleDto; error?: { code: string } }>(
            cashier3.app,
            'POST',
            '/api/sales',
            cashier3.cookie,
            wRaceB.payload,
          ),
        ]);
        const wPairs: Array<[PlannedSale, typeof wResA]> = [
          [wRaceA, wResA],
          [wRaceB, wResB],
        ];
        const wWinners = wPairs.filter(([, r]) => r.status === 201);
        const wLosers = wPairs.filter(([, r]) => r.status === 409);
        if (wWinners.length !== 1 || wLosers.length !== 1) {
          throw new Error(
            `Expected 1x201 and 1x409 in weight contention race, got [${wResA.status}, ${wResB.status}]`,
          );
        }
        tracker.recordCommittedSale(
          wWinners[0]![0],
          wWinners[0]![1].data.sale!,
        );
        failedAttemptCount += 1;
      }
    };

    // Main simulation loop
    while (tracker.committedSalesCount < config.targetSalesCount) {
      // 1. Concurrent multi-connection batch across app1, app2, app3
      const remainingToTarget =
        config.targetSalesCount - tracker.committedSalesCount;
      const currentBatchSize = Math.min(batchSize, remainingToTarget);
      const reserved = new Map<string, bigint>();
      const batchActors =
        currentBatchSize === 3
          ? [cashier1, cashier2, cashier3]
          : Array.from(
              { length: currentBatchSize },
              (_, i) => cashiers[i % cashiers.length]!,
            );

      const plannedBatch = batchActors.map((actor) =>
        buildPlannedSale(
          prng,
          actor,
          simProducts,
          reserved,
          nextKey('sale'),
          maxCashierDiscountBps,
        ),
      );

      const responses = await Promise.all(
        plannedBatch.map((planned) =>
          apiRequestJson<{ sale: SaleDto; idempotentReplay: boolean }>(
            planned.actor.app,
            'POST',
            '/api/sales',
            planned.actor.cookie,
            planned.payload,
          ),
        ),
      );

      for (let i = 0; i < plannedBatch.length; i += 1) {
        const res = responses[i]!;
        assertStatus(
          res.status,
          201,
          `batch sale ${plannedBatch[i]!.payload.idempotencyKey}`,
          res.data,
        );
        tracker.recordCommittedSale(plannedBatch[i]!, res.data.sale);
      }

      // 2. Periodic manager/owner sale with >5% discount (exercising higher cap)
      if (
        tracker.committedSalesCount < config.targetSalesCount &&
        prng.chance(0.18)
      ) {
        const mgrReserved = new Map<string, bigint>();
        const actor = prng.chance(0.5) ? managerActor : ownerActor;
        const mgrSale = buildPlannedSale(
          prng,
          actor,
          simProducts,
          mgrReserved,
          nextKey('mgr-sale'),
          maxCashierDiscountBps,
          { forceDiscount: true },
        );
        const mgrRes = await apiRequestJson<{ sale: SaleDto }>(
          actor.app,
          'POST',
          '/api/sales',
          actor.cookie,
          mgrSale.payload,
        );
        assertStatus(mgrRes.status, 201, 'manager/owner discounted sale');
        tracker.recordCommittedSale(mgrSale, mgrRes.data.sale);
      }

      // 3. Periodic stock receives, mid-day cost/price edits, contention & idempotency probes
      if (tracker.committedSalesCount >= nextReceiveAt) {
        nextReceiveAt += stockReceiveInterval;
        probeIndex += 1;

        const targetUnit = simProducts[(probeIndex * 3) % 40]!;
        const targetWeight = simProducts[42 + ((probeIndex * 2) % 16)]!;

        await runStockReceive(
          targetUnit,
          '25.000',
          Number(targetUnit.costPricePiastres) + 120,
        );
        await runStockReceive(
          targetWeight,
          '15.000',
          Number(targetWeight.costPricePiastres) + 450,
        );
        // Also test stock receive with omitted unitCostPiastres (keeps previous WAC)
        const omitCostProduct = simProducts[(probeIndex * 5 + 1) % 40]!;
        await runStockReceive(omitCostProduct, '10.000', undefined);

        // Ensure all active products have plenty of stock
        for (const p of simProducts) {
          if (!p.isContentionOnly && p.stockMilli < 60_000n) {
            await runStockReceive(
              p,
              p.soldBy === 'unit' ? '300.000' : '100.000',
              Number(p.costPricePiastres) + 50,
            );
          }
        }

        // Mid-day manual cost & selling price edit (on 2 products once)
        if (config.allowCostEditMidDay && !didMidDayEdit) {
          didMidDayEdit = true;
          const editUnit = simProducts[5]!;
          const editWeight = simProducts[45]!;
          for (const target of [editUnit, editWeight]) {
            const priorSale = tracker.recentSaleByProduct.get(target.id);
            if (priorSale) {
              tracker.frozenCostSnapshots.push({
                saleId: priorSale.saleId,
                productId: target.id,
                expectedUnitCostPiastres: priorSale.unitCostPiastres,
              });
            }
            const newCost = target.costPricePiastres + 75n;
            const newSell = target.sellingPricePiastres + 100n;
            const patchRes = await apiRequestJson<{
              product: ProductManagerDto;
            }>(app1, 'PATCH', `/api/products/${target.id}`, ownerLogin.cookie, {
              costPricePiastres: Number(newCost),
              sellingPricePiastres: Number(newSell),
            });
            assertStatus(patchRes.status, 200, `mid-day edit ${target.sku}`);
            target.costPricePiastres = newCost;
            target.sellingPricePiastres = newSell;
          }
        }

        await runIntentionalFailures();
        if (tracker.committedSalesCount < config.targetSalesCount - 2) {
          await runIdempotencyProbes();
          await runContentionRace();
        }
      }
    }

    // Ensure at least one set of idempotency/failure probes even if target was small
    if (tracker.idempotencyReplays.length === 0) {
      await runIntentionalFailures();
      await runIdempotencyProbes();
      await runContentionRace();
    }

    // Cashier GET /api/sales + IDOR verification + Owner GET /api/sales
    for (const cashier of cashiers) {
      const listRes = await apiRequestJson<{ sales: SaleDto[] }>(
        cashier.app,
        'GET',
        '/api/sales?limit=100',
        cashier.cookie,
      );
      assertStatus(
        listRes.status,
        200,
        `cashier ${cashier.username} GET /api/sales`,
      );
      tracker.cashierResponses.push({
        label: `GET /api/sales (${cashier.username})`,
        body: listRes.data,
      });
      tracker.apiSaleListChecks.push({
        role: 'cashier',
        actorId: cashier.userId,
        sales: listRes.data.sales.map(toApiSaleSnapshot),
      });

      const ownSaleId = tracker.recentSaleByCashier.get(cashier.userId);
      if (ownSaleId) {
        const getRes = await apiRequestJson<{ sale: SaleDto }>(
          cashier.app,
          'GET',
          `/api/sales/${ownSaleId}`,
          cashier.cookie,
        );
        assertStatus(getRes.status, 200, `cashier GET /api/sales/${ownSaleId}`);
        tracker.cashierResponses.push({
          label: `GET /api/sales/${ownSaleId} (${cashier.username})`,
          body: getRes.data,
        });
        tracker.apiSaleSamples.push({
          role: 'cashier',
          actorId: cashier.userId,
          sale: toApiSaleSnapshot(getRes.data.sale),
        });
      }
    }

    // Cross-cashier IDOR check: cashier1 tries to read cashier2's sale -> 404
    const c2SaleId = tracker.recentSaleByCashier.get(cashier2.userId);
    if (c2SaleId) {
      const idorRes = await apiRequestJson<{ error: { code: string } }>(
        cashier1.app,
        'GET',
        `/api/sales/${c2SaleId}`,
        cashier1.cookie,
      );
      assertStatus(idorRes.status, 404, 'cashier cross-cashier IDOR check');
    }

    // Owner GET /api/sales + GET /api/sales/:id sample
    const ownerListRes = await apiRequestJson<{ sales: SaleDto[] }>(
      app1,
      'GET',
      '/api/sales?limit=100',
      ownerLogin.cookie,
    );
    assertStatus(ownerListRes.status, 200, 'owner GET /api/sales');
    tracker.apiSaleListChecks.push({
      role: 'owner',
      actorId: ownerUser.id,
      sales: ownerListRes.data.sales.map(toApiSaleSnapshot),
    });

    if (c2SaleId) {
      const ownerGetRes = await apiRequestJson<{ sale: SaleDto }>(
        app1,
        'GET',
        `/api/sales/${c2SaleId}`,
        ownerLogin.cookie,
      );
      assertStatus(ownerGetRes.status, 200, `owner GET /api/sales/${c2SaleId}`);
      tracker.apiSaleSamples.push({
        role: 'owner',
        actorId: ownerUser.id,
        sale: toApiSaleSnapshot(ownerGetRes.data.sale),
      });
    }

    const expectedContext: ExpectedOracleContext = {
      expectedCommittedSalesCount: tracker.committedSalesCount,
      expectedStoreTotals: tracker.storeTotals,
      expectedCashierTotals: tracker.cashierTotals,
      expectedProductTotals: tracker.productTotals,
      expectedCategoryTotals: tracker.categoryTotals,
      expectedShiftCash: tracker.shiftCash,
      expectedProductFinalStockMilli: new Map(
        simProducts.map((p) => [p.id, p.stockMilli]),
      ),
      expectedProductFinalCostPiastres: new Map(
        simProducts.map((p) => [p.id, p.costPricePiastres]),
      ),
      idempotencyReplays: tracker.idempotencyReplays,
      idempotencyConflicts: tracker.idempotencyConflicts,
      cashierResponses: tracker.cashierResponses,
      apiSaleSamples: tracker.apiSaleSamples,
      apiSaleListChecks: tracker.apiSaleListChecks,
      frozenCostSnapshots: tracker.frozenCostSnapshots,
      allowConcurrentCostReads: false,
    };

    const oracleReport = await verifyStoreDayInvariants(
      conn.pool,
      store.id,
      expectedContext,
    );

    return {
      storeId: store.id,
      committedSalesCount: tracker.committedSalesCount,
      failedAttemptCount,
      idempotentReplayCount: tracker.idempotencyReplays.length,
      idempotencyConflictCount: tracker.idempotencyConflicts.length,
      stockReceiveCount,
      durationMs: Date.now() - startedAt,
      oracleReport,
    };
  } finally {
    await Promise.all([conn2.close(), conn3.close()]);
  }
}
