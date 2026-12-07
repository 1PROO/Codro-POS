import type { DbConnection } from '@codro/db';
import {
  calculateLineTotalPiastres,
  calculateWeightedAverageCostPiastres,
  deriveQuantityMilliFromPricePiastres,
  formatMilli,
  parseQuantityToMilli,
  parseScaleBarcode,
  type ScaleBarcodeConfigLike,
  type ScaleValueType,
  type UserRole,
} from '@codro/shared';

type QueryPool = DbConnection['pool'];

const COST_OR_PROFIT_KEY_RE = /cost|profit/i;

export interface ExpectedAggregateTotals {
  saleCount: number;
  subtotalPiastres: bigint;
  discountPiastres: bigint;
  totalPiastres: bigint;
  totalCostPiastres: bigint;
  grossProfitPiastres: bigint;
}

export interface ExpectedProductTotals {
  quantityMilli: bigint;
  netSalesPiastres: bigint;
  costPiastres: bigint;
  lineProfitPiastres: bigint;
}

export interface ExpectedCategoryTotals {
  netSalesPiastres: bigint;
  costPiastres: bigint;
  lineProfitPiastres: bigint;
}

export interface ExpectedIdempotencyReplay {
  idempotencyKey: string;
  originalSaleId: string;
  originalInvoiceNumber: number;
  replayStatus: number;
  replaySaleId: string;
  replayInvoiceNumber: number;
  replayFlag: boolean;
}

export interface ExpectedIdempotencyConflict {
  idempotencyKey: string;
  status: number;
  errorCode: string;
  hasSaleField: boolean;
}

export interface CollectedCashierResponse {
  label: string;
  body: unknown;
}

export interface ApiSaleItemSnapshot {
  id: string;
  productId: string;
  quantity: string;
  unitPricePiastres: number;
  discountPiastres: number;
  lineTotalPiastres: number;
  unitCostPiastres?: number;
  lineCostPiastres?: number;
  lineProfitPiastres?: number;
}

export interface ApiSalePaymentSnapshot {
  id: string;
  method: string;
  amountPiastres: number;
}

export interface ApiSaleSnapshot {
  id: string;
  cashierId: string;
  shiftId: string;
  invoiceNumber: number;
  subtotalPiastres: number;
  discountPiastres: number;
  totalPiastres: number;
  paidPiastres: number;
  changePiastres: number;
  totalCostPiastres?: number;
  grossProfitPiastres?: number;
  items: readonly ApiSaleItemSnapshot[];
  payments: readonly ApiSalePaymentSnapshot[];
}

export interface ApiSaleSample {
  role: UserRole;
  actorId: string;
  sale: ApiSaleSnapshot;
}

export interface ApiSaleListCheck {
  role: UserRole;
  actorId: string;
  shiftId?: string;
  sales: readonly ApiSaleSnapshot[];
}

export interface FrozenCostSnapshotCheck {
  saleId: string;
  productId: string;
  expectedUnitCostPiastres: bigint;
}

export interface ExpectedOracleContext {
  expectedCommittedSalesCount?: number;
  expectedStoreTotals?: ExpectedAggregateTotals;
  expectedCashierTotals?: ReadonlyMap<string, ExpectedAggregateTotals>;
  expectedProductTotals?: ReadonlyMap<string, ExpectedProductTotals>;
  expectedCategoryTotals?: ReadonlyMap<string, ExpectedCategoryTotals>;
  expectedShiftCash?: ReadonlyMap<string, bigint>;
  expectedProductFinalStockMilli?: ReadonlyMap<string, bigint>;
  expectedProductFinalCostPiastres?: ReadonlyMap<string, bigint>;
  openingStockByProductId?: ReadonlyMap<string, bigint>;
  idempotencyReplays?: readonly ExpectedIdempotencyReplay[];
  idempotencyConflicts?: readonly ExpectedIdempotencyConflict[];
  cashierResponses?: readonly CollectedCashierResponse[];
  apiSaleSamples?: readonly ApiSaleSample[];
  apiSaleListChecks?: readonly ApiSaleListCheck[];
  frozenCostSnapshots?: readonly FrozenCostSnapshotCheck[];
  allowConcurrentCostReads?: boolean;
}

export interface OracleReport {
  committedSalesCount: number;
  storeTotals: ExpectedAggregateTotals;
  cashierTotals: Map<string, ExpectedAggregateTotals>;
  productTotals: Map<string, ExpectedProductTotals>;
  categoryTotals: Map<string | null, ExpectedCategoryTotals>;
  shiftCashById: Map<string, bigint>;
}

interface ProductDbRow {
  id: string;
  sku: string;
  category_id: string | null;
  cost_price_piastres: string;
  selling_price_piastres: string;
}

interface StockLevelDbRow {
  product_id: string;
  quantity: string;
}

interface StockMovementDbRow {
  id: string;
  product_id: string;
  movement_type: string;
  quantity_delta: string;
  quantity_before: string;
  quantity_after: string;
  unit_cost_piastres: string | null;
  reference_type: string;
  reference_id: string;
  ctid_text: string;
  sale_invoice_number: string | null;
}

interface ParsedMovement {
  id: string;
  productId: string;
  movementType: string;
  deltaMilli: bigint;
  beforeMilli: bigint;
  afterMilli: bigint;
  unitCostPiastres: bigint | null;
  referenceType: string;
  referenceId: string;
  ctid: readonly [number, number];
  saleInvoiceNumber: bigint | null;
}

interface ScaleConfigDbRow {
  id: string;
  name: string;
  prefix: string;
  barcode_length: number;
  product_code_length: number;
  value_type: ScaleValueType;
  value_length: number;
  value_decimals: number;
  has_check_digit: boolean;
  is_active: boolean;
}

interface SaleDbRow {
  id: string;
  shift_id: string;
  cashier_id: string;
  invoice_number: string;
  idempotency_key: string;
  status: string;
  payment_method: string;
  subtotal_piastres: string;
  discount_piastres: string;
  total_piastres: string;
  paid_piastres: string;
  change_piastres: string;
  total_cost_piastres: string;
  gross_profit_piastres: string;
  deleted_at: Date | null;
}

interface SaleItemDbRow {
  id: string;
  sale_id: string;
  product_id: string;
  barcode_snapshot: string | null;
  quantity: string;
  unit_price_piastres: string;
  unit_cost_piastres: string;
  discount_piastres: string;
  line_total_piastres: string;
  line_cost_piastres: string;
  line_profit_piastres: string;
}

interface SalePaymentDbRow {
  id: string;
  sale_id: string;
  method: string;
  amount_piastres: string;
}

interface ShiftDbRow {
  id: string;
  cashier_id: string;
  opening_cash_piastres: string;
}

interface AuditLogDbRow {
  id: string;
  action: string;
  entity_id: string;
  metadata: Record<string, unknown>;
}

function oracleFail(message: string): never {
  throw new Error(`[Oracle Invariant Failure] ${message}`);
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    oracleFail(
      `${message}: expected ${String(expected)}, got ${String(actual)}`,
    );
  }
}

function parseSignedQuantityToMilli(value: string): bigint {
  if (value.startsWith('-')) {
    return -parseQuantityToMilli(value.slice(1));
  }
  return parseQuantityToMilli(value);
}

function parseCtid(ctidText: string): readonly [number, number] {
  const trimmed = ctidText.slice(1, -1);
  const parts = trimmed.split(',');
  const block = Number(parts[0]);
  const offset = Number(parts[1]);
  if (!Number.isInteger(block) || !Number.isInteger(offset)) {
    oracleFail(`Invalid PostgreSQL ctid "${ctidText}"`);
  }
  return [block, offset];
}

function compareCtid(
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  return a[1] - b[1];
}

/**
 * Recursively inspects every object/array key in JSON responses for `/cost|profit/i`
 * so cashier-role payloads are verified never to expose cost or profit fields.
 */
export function assertNoCostOrProfitKeys(obj: unknown, path = 'root'): void {
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      assertNoCostOrProfitKeys(obj[i], `${path}[${i}]`);
    }
    return;
  }

  if (typeof obj === 'object' && obj !== null) {
    for (const [key, child] of Object.entries(obj)) {
      if (COST_OR_PROFIT_KEY_RE.test(key)) {
        oracleFail(
          `Forbidden cost/profit key "${key}" found in cashier payload at ${path}`,
        );
      }
      assertNoCostOrProfitKeys(child, `${path}.${key}`);
    }
  }
}

/**
 * Reconstructs the unique committed movement chain for a single product:
 * `initial_stock` goes first; `sale` movements stay in strict
 * `(invoice_number ASC, ctid ASC)` commit order; positive `purchase` movements
 * fill exact `before -> after` gaps via deterministic DFS.
 */
function reconstructProductMovementChain(
  productId: string,
  openingStockMilli: bigint,
  finalLevelMilli: bigint,
  movements: readonly ParsedMovement[],
): ParsedMovement[] {
  const initMovements = movements.filter(
    (m) => m.referenceType === 'initial_stock',
  );
  if (initMovements.length > 1) {
    oracleFail(
      `Product ${productId} has ${initMovements.length} initial_stock movements`,
    );
  }

  const saleMovements = movements
    .filter((m) => m.movementType === 'sale')
    .sort((a, b) => {
      if (a.saleInvoiceNumber === null || b.saleInvoiceNumber === null) {
        oracleFail(`Sale movement missing invoice_number for ${productId}`);
      }
      if (a.saleInvoiceNumber !== b.saleInvoiceNumber) {
        return a.saleInvoiceNumber < b.saleInvoiceNumber ? -1 : 1;
      }
      return compareCtid(a.ctid, b.ctid);
    });

  const purchaseMovements = movements.filter(
    (m) => m.movementType === 'purchase',
  );
  const otherMovements = movements.filter(
    (m) =>
      m.referenceType !== 'initial_stock' &&
      m.movementType !== 'sale' &&
      m.movementType !== 'purchase',
  );
  if (otherMovements.length > 0) {
    oracleFail(
      `Unexpected movement type "${otherMovements[0]!.movementType}" for ${productId}`,
    );
  }

  const chain: ParsedMovement[] = [];
  let cursor = openingStockMilli;

  const init = initMovements[0];
  if (init) {
    assertEqual(
      init.beforeMilli,
      openingStockMilli,
      `Product ${productId} initial_stock quantityBefore`,
    );
    assertEqual(
      init.afterMilli,
      init.beforeMilli + init.deltaMilli,
      `Product ${productId} initial_stock quantityAfter`,
    );
    chain.push(init);
    cursor = init.afterMilli;
  }

  const usedPurchaseIds = new Set<string>();

  const findPurchasePath = (
    startQty: bigint,
    targetQty: bigint | null,
    requireAllRemaining: boolean,
  ): ParsedMovement[] | null => {
    if (targetQty !== null && startQty === targetQty) {
      if (
        !requireAllRemaining ||
        usedPurchaseIds.size === purchaseMovements.length
      ) {
        return [];
      }
      return null;
    }

    if (targetQty !== null && startQty > targetQty) {
      return null;
    }

    for (const candidate of purchaseMovements) {
      if (usedPurchaseIds.has(candidate.id)) continue;
      if (candidate.beforeMilli !== startQty) continue;
      if (candidate.deltaMilli <= 0n) {
        oracleFail(
          `Purchase movement ${candidate.id} has non-positive delta ${candidate.deltaMilli}`,
        );
      }
      if (targetQty !== null && candidate.afterMilli > targetQty) {
        continue;
      }

      usedPurchaseIds.add(candidate.id);
      const rest = findPurchasePath(
        candidate.afterMilli,
        targetQty,
        requireAllRemaining,
      );
      if (rest !== null) {
        return [candidate, ...rest];
      }
      usedPurchaseIds.delete(candidate.id);
    }

    if (
      targetQty === null &&
      usedPurchaseIds.size === purchaseMovements.length
    ) {
      return [];
    }
    return null;
  };

  for (const saleMov of saleMovements) {
    const gapPurchases = findPurchasePath(cursor, saleMov.beforeMilli, false);
    if (gapPurchases === null) {
      oracleFail(
        `Product ${productId} movement chain broken before sale movement ${saleMov.id} (cursor=${formatMilli(cursor)}, expected before=${formatMilli(saleMov.beforeMilli)})`,
      );
    }
    for (const p of gapPurchases) {
      chain.push(p);
      cursor = p.afterMilli;
    }

    assertEqual(
      saleMov.beforeMilli,
      cursor,
      `Product ${productId} sale movement ${saleMov.id} quantityBefore`,
    );
    assertEqual(
      saleMov.afterMilli,
      saleMov.beforeMilli + saleMov.deltaMilli,
      `Product ${productId} sale movement ${saleMov.id} quantityAfter`,
    );
    chain.push(saleMov);
    cursor = saleMov.afterMilli;
  }

  const trailingPurchases = findPurchasePath(cursor, finalLevelMilli, true);
  if (trailingPurchases === null) {
    oracleFail(
      `Product ${productId} trailing purchase chain failed to match stock_level ${formatMilli(finalLevelMilli)} from cursor ${formatMilli(cursor)}`,
    );
  }
  for (const p of trailingPurchases) {
    chain.push(p);
    cursor = p.afterMilli;
  }

  assertEqual(
    usedPurchaseIds.size,
    purchaseMovements.length,
    `Product ${productId} unlinked purchase movements`,
  );
  assertEqual(
    cursor,
    finalLevelMilli,
    `Product ${productId} final chain quantity vs stock_levels`,
  );

  for (let i = 0; i < chain.length; i += 1) {
    const mov = chain[i]!;
    assertEqual(
      mov.afterMilli,
      mov.beforeMilli + mov.deltaMilli,
      `Product ${productId} movement ${mov.id} after == before + delta`,
    );
    if (i > 0) {
      const prev = chain[i - 1]!;
      assertEqual(
        mov.beforeMilli,
        prev.afterMilli,
        `Product ${productId} contiguous chain at index ${i}`,
      );
    }
  }

  return chain;
}

function verifyApiSaleMatchesDb(
  apiSale: ApiSaleSnapshot,
  dbSale: SaleDbRow,
  dbItems: readonly SaleItemDbRow[],
  dbPayments: readonly SalePaymentDbRow[],
  role: UserRole,
  label: string,
): void {
  assertEqual(apiSale.id, dbSale.id, `${label} sale.id`);
  assertEqual(apiSale.cashierId, dbSale.cashier_id, `${label} cashierId`);
  assertEqual(apiSale.shiftId, dbSale.shift_id, `${label} shiftId`);
  assertEqual(
    apiSale.invoiceNumber,
    Number(dbSale.invoice_number),
    `${label} invoiceNumber`,
  );
  assertEqual(
    apiSale.subtotalPiastres,
    Number(dbSale.subtotal_piastres),
    `${label} subtotalPiastres`,
  );
  assertEqual(
    apiSale.discountPiastres,
    Number(dbSale.discount_piastres),
    `${label} discountPiastres`,
  );
  assertEqual(
    apiSale.totalPiastres,
    Number(dbSale.total_piastres),
    `${label} totalPiastres`,
  );
  assertEqual(
    apiSale.paidPiastres,
    Number(dbSale.paid_piastres),
    `${label} paidPiastres`,
  );
  assertEqual(
    apiSale.changePiastres,
    Number(dbSale.change_piastres),
    `${label} changePiastres`,
  );

  if (role === 'cashier') {
    assertNoCostOrProfitKeys(apiSale, label);
  } else {
    assertEqual(
      apiSale.totalCostPiastres,
      Number(dbSale.total_cost_piastres),
      `${label} totalCostPiastres`,
    );
    assertEqual(
      apiSale.grossProfitPiastres,
      Number(dbSale.gross_profit_piastres),
      `${label} grossProfitPiastres`,
    );
  }

  assertEqual(apiSale.items.length, dbItems.length, `${label} items length`);
  const dbItemById = new Map(dbItems.map((it) => [it.id, it]));
  for (const apiItem of apiSale.items) {
    const dbItem = dbItemById.get(apiItem.id);
    if (!dbItem) {
      oracleFail(`${label} item ${apiItem.id} not found in DB`);
    }
    assertEqual(
      apiItem.productId,
      dbItem.product_id,
      `${label} item productId`,
    );
    assertEqual(
      parseQuantityToMilli(apiItem.quantity),
      parseQuantityToMilli(dbItem.quantity),
      `${label} item quantity`,
    );
    assertEqual(
      apiItem.unitPricePiastres,
      Number(dbItem.unit_price_piastres),
      `${label} item unitPricePiastres`,
    );
    assertEqual(
      apiItem.discountPiastres,
      Number(dbItem.discount_piastres),
      `${label} item discountPiastres`,
    );
    assertEqual(
      apiItem.lineTotalPiastres,
      Number(dbItem.line_total_piastres),
      `${label} item lineTotalPiastres`,
    );
    if (role !== 'cashier') {
      assertEqual(
        apiItem.unitCostPiastres,
        Number(dbItem.unit_cost_piastres),
        `${label} item unitCostPiastres`,
      );
      assertEqual(
        apiItem.lineCostPiastres,
        Number(dbItem.line_cost_piastres),
        `${label} item lineCostPiastres`,
      );
      assertEqual(
        apiItem.lineProfitPiastres,
        Number(dbItem.line_profit_piastres),
        `${label} item lineProfitPiastres`,
      );
    }
  }

  assertEqual(
    apiSale.payments.length,
    dbPayments.length,
    `${label} payments length`,
  );
  const dbPayById = new Map(dbPayments.map((p) => [p.id, p]));
  for (const apiPay of apiSale.payments) {
    const dbPay = dbPayById.get(apiPay.id);
    if (!dbPay) {
      oracleFail(`${label} payment ${apiPay.id} not found in DB`);
    }
    assertEqual(apiPay.method, dbPay.method, `${label} payment method`);
    assertEqual(
      apiPay.amountPiastres,
      Number(dbPay.amount_piastres),
      `${label} payment amountPiastres`,
    );
  }
}

/**
 * Independent raw-SQL + `@codro/shared` oracle verifying all 10 store-day
 * invariants without importing any API service or route helper.
 */
export async function verifyStoreDayInvariants(
  pool: QueryPool,
  storeId: string,
  expectedContext: ExpectedOracleContext = {},
): Promise<OracleReport> {
  const [
    settingsRes,
    seqRes,
    productsRes,
    stockLevelsRes,
    movementsRes,
    scaleConfigsRes,
    salesRes,
    saleItemsRes,
    salePaymentsRes,
    shiftsRes,
    auditLogsRes,
  ] = await Promise.all([
    pool.query<{ allow_negative_stock: boolean }>(
      `SELECT allow_negative_stock FROM store_settings WHERE store_id = $1`,
      [storeId],
    ),
    pool.query<{ last_value: string }>(
      `SELECT last_value::text FROM store_sequences WHERE store_id = $1 AND sequence_type = 'invoice'`,
      [storeId],
    ),
    pool.query<ProductDbRow>(
      `SELECT id, sku, category_id, cost_price_piastres::text, selling_price_piastres::text
       FROM products
       WHERE store_id = $1 AND deleted_at IS NULL`,
      [storeId],
    ),
    pool.query<StockLevelDbRow>(
      `SELECT product_id, quantity::text FROM stock_levels WHERE store_id = $1`,
      [storeId],
    ),
    pool.query<StockMovementDbRow>(
      `SELECT sm.id,
              sm.product_id,
              sm.movement_type,
              sm.quantity_delta::text,
              sm.quantity_before::text,
              sm.quantity_after::text,
              sm.unit_cost_piastres::text,
              sm.reference_type,
              sm.reference_id,
              sm.ctid::text AS ctid_text,
              s.invoice_number::text AS sale_invoice_number
       FROM stock_movements sm
       LEFT JOIN sales s
         ON sm.reference_type = 'sale'
        AND sm.reference_id = s.id
        AND sm.store_id = s.store_id
       WHERE sm.store_id = $1
       ORDER BY sm.created_at ASC, sm.ctid ASC`,
      [storeId],
    ),
    pool.query<ScaleConfigDbRow>(
      `SELECT id, name, prefix, barcode_length, product_code_length,
              value_type, value_length, value_decimals, has_check_digit, is_active
       FROM scale_barcode_configs
       WHERE store_id = $1 AND is_active = true`,
      [storeId],
    ),
    pool.query<SaleDbRow>(
      `SELECT id, shift_id, cashier_id, invoice_number::text AS invoice_number, idempotency_key,
              status, payment_method, subtotal_piastres::text, discount_piastres::text,
              total_piastres::text, paid_piastres::text, change_piastres::text,
              total_cost_piastres::text, gross_profit_piastres::text, deleted_at
       FROM sales
       WHERE store_id = $1
       ORDER BY sales.invoice_number ASC`,
      [storeId],
    ),
    pool.query<SaleItemDbRow>(
      `SELECT id, sale_id, product_id, barcode_snapshot, quantity::text,
              unit_price_piastres::text, unit_cost_piastres::text,
              discount_piastres::text, line_total_piastres::text,
              line_cost_piastres::text, line_profit_piastres::text
       FROM sale_items
       WHERE store_id = $1
       ORDER BY created_at ASC, ctid ASC`,
      [storeId],
    ),
    pool.query<SalePaymentDbRow>(
      `SELECT id, sale_id, method, amount_piastres::text
       FROM sale_payments
       WHERE store_id = $1
       ORDER BY created_at ASC, ctid ASC`,
      [storeId],
    ),
    pool.query<ShiftDbRow>(
      `SELECT id, cashier_id, opening_cash_piastres::text
       FROM shifts
       WHERE store_id = $1`,
      [storeId],
    ),
    pool.query<AuditLogDbRow>(
      `SELECT id, action, entity_id, metadata
       FROM audit_logs
       WHERE store_id = $1
         AND action IN ('product.created', 'product.updated', 'stock.received')
       ORDER BY created_at ASC, ctid ASC`,
      [storeId],
    ),
  ]);

  const allowNegativeStock = settingsRes.rows[0]?.allow_negative_stock ?? false;
  const productById = new Map(productsRes.rows.map((p) => [p.id, p]));
  const stockLevelByProduct = new Map<string, bigint>(
    stockLevelsRes.rows.map((row) => [
      row.product_id,
      parseSignedQuantityToMilli(row.quantity),
    ]),
  );

  // --- Invariant 1: stock_levels & contiguous movement chains ---
  const movementsByProduct = new Map<string, ParsedMovement[]>();
  for (const row of movementsRes.rows) {
    const parsed: ParsedMovement = {
      id: row.id,
      productId: row.product_id,
      movementType: row.movement_type,
      deltaMilli: parseSignedQuantityToMilli(row.quantity_delta),
      beforeMilli: parseSignedQuantityToMilli(row.quantity_before),
      afterMilli: parseSignedQuantityToMilli(row.quantity_after),
      unitCostPiastres:
        row.unit_cost_piastres !== null ? BigInt(row.unit_cost_piastres) : null,
      referenceType: row.reference_type,
      referenceId: row.reference_id,
      ctid: parseCtid(row.ctid_text),
      saleInvoiceNumber:
        row.sale_invoice_number !== null
          ? BigInt(row.sale_invoice_number)
          : null,
    };
    const bucket = movementsByProduct.get(row.product_id);
    if (bucket) {
      bucket.push(parsed);
    } else {
      movementsByProduct.set(row.product_id, [parsed]);
    }
  }

  const reconstructedChainsByProduct = new Map<string, ParsedMovement[]>();
  for (const product of productsRes.rows) {
    const levelMilli = stockLevelByProduct.get(product.id);
    if (levelMilli === undefined) {
      oracleFail(`Missing stock_levels row for product ${product.id}`);
    }
    if (!allowNegativeStock && levelMilli < 0n) {
      oracleFail(
        `Product ${product.id} has negative stock ${formatMilli(levelMilli)} when allow_negative_stock=false`,
      );
    }

    const openingStockMilli =
      expectedContext.openingStockByProductId?.get(product.id) ?? 0n;
    const prodMovements = movementsByProduct.get(product.id) ?? [];

    const deltaSum = prodMovements.reduce((acc, m) => acc + m.deltaMilli, 0n);
    assertEqual(
      openingStockMilli + deltaSum,
      levelMilli,
      `Product ${product.id} opening + sum(quantity_delta) vs stock_levels.quantity`,
    );

    const chain = reconstructProductMovementChain(
      product.id,
      openingStockMilli,
      levelMilli,
      prodMovements,
    );
    if (!allowNegativeStock) {
      for (const m of chain) {
        if (m.afterMilli < 0n) {
          oracleFail(
            `Product ${product.id} dipped negative (${formatMilli(m.afterMilli)}) at movement ${m.id}`,
          );
        }
      }
    }
    reconstructedChainsByProduct.set(product.id, chain);

    const expectedFinalStock =
      expectedContext.expectedProductFinalStockMilli?.get(product.id);
    if (expectedFinalStock !== undefined) {
      assertEqual(
        levelMilli,
        expectedFinalStock,
        `Product ${product.id} expected final stock`,
      );
    }
  }

  // --- Invariant 2: Gap-free invoice numbers ---
  const saleRows = salesRes.rows;
  const committedSalesCount = saleRows.length;
  if (expectedContext.expectedCommittedSalesCount !== undefined) {
    assertEqual(
      committedSalesCount,
      expectedContext.expectedCommittedSalesCount,
      'Committed sales count',
    );
  }
  for (let i = 0; i < saleRows.length; i += 1) {
    const sale = saleRows[i]!;
    if (sale.deleted_at !== null) {
      oracleFail(`Committed sale ${sale.id} unexpectedly soft-deleted`);
    }
    assertEqual(
      BigInt(sale.invoice_number),
      BigInt(i + 1),
      `Gap-free invoice number at index ${i}`,
    );
  }
  const sequenceLastValue = seqRes.rows[0]?.last_value;
  if (sequenceLastValue === undefined) {
    oracleFail('Missing store_sequences row for invoice');
  }
  assertEqual(
    BigInt(sequenceLastValue),
    BigInt(committedSalesCount),
    'store_sequences.last_value vs committed sales count',
  );

  // --- Group sale items & payments by sale_id ---
  const itemsBySale = new Map<string, SaleItemDbRow[]>();
  const itemBySaleAndProduct = new Map<string, SaleItemDbRow[]>();
  for (const item of saleItemsRes.rows) {
    const saleBucket = itemsBySale.get(item.sale_id);
    if (saleBucket) {
      saleBucket.push(item);
    } else {
      itemsBySale.set(item.sale_id, [item]);
    }

    const spKey = `${item.sale_id}:${item.product_id}`;
    const spBucket = itemBySaleAndProduct.get(spKey);
    if (spBucket) {
      spBucket.push(item);
    } else {
      itemBySaleAndProduct.set(spKey, [item]);
    }
  }

  const paymentsBySale = new Map<string, SalePaymentDbRow[]>();
  for (const payment of salePaymentsRes.rows) {
    const bucket = paymentsBySale.get(payment.sale_id);
    if (bucket) {
      bucket.push(payment);
    } else {
      paymentsBySale.set(payment.sale_id, [payment]);
    }
  }

  const scaleConfigs: ScaleBarcodeConfigLike[] = scaleConfigsRes.rows.map(
    (cfg) => ({
      id: cfg.id,
      name: cfg.name,
      prefix: cfg.prefix,
      barcodeLength: cfg.barcode_length,
      productCodeLength: cfg.product_code_length,
      valueType: cfg.value_type,
      valueLength: cfg.value_length,
      valueDecimals: cfg.value_decimals,
      hasCheckDigit: cfg.has_check_digit,
      isActive: cfg.is_active,
    }),
  );

  // --- Invariants 3, 4, 5 + TS EOD Aggregation ---
  const storeTotals: ExpectedAggregateTotals = {
    saleCount: 0,
    subtotalPiastres: 0n,
    discountPiastres: 0n,
    totalPiastres: 0n,
    totalCostPiastres: 0n,
    grossProfitPiastres: 0n,
  };
  const cashierTotals = new Map<string, ExpectedAggregateTotals>();
  const productTotals = new Map<string, ExpectedProductTotals>();
  const categoryTotals = new Map<string | null, ExpectedCategoryTotals>();
  let totalCartDiscounts = 0n;

  for (const sale of saleRows) {
    const sItems = itemsBySale.get(sale.id) ?? [];
    const sPayments = paymentsBySale.get(sale.id) ?? [];
    if (sItems.length === 0) {
      oracleFail(`Sale ${sale.id} has zero sale_items`);
    }

    let sumLineTotals = 0n;
    let sumLineDiscounts = 0n;
    let sumLineCosts = 0n;

    for (const item of sItems) {
      const qtyMilli = parseQuantityToMilli(item.quantity);
      if (qtyMilli <= 0n) {
        oracleFail(`Sale item ${item.id} has non-positive quantity`);
      }

      const unitPrice = BigInt(item.unit_price_piastres);
      const unitCost = BigInt(item.unit_cost_piastres);
      const lineDiscount = BigInt(item.discount_piastres);
      const lineTotal = BigInt(item.line_total_piastres);
      const lineCost = BigInt(item.line_cost_piastres);
      const lineProfit = BigInt(item.line_profit_piastres);

      // Invariant 3: line total rounding / exact price-type scale barcode
      const parsedScale =
        item.barcode_snapshot !== null
          ? parseScaleBarcode(item.barcode_snapshot, scaleConfigs)
          : null;

      if (parsedScale !== null && parsedScale.valueType === 'price') {
        assertEqual(
          lineTotal,
          parsedScale.pricePiastres,
          `Sale item ${item.id} price-scale lineTotalPiastres`,
        );
        assertEqual(
          qtyMilli,
          deriveQuantityMilliFromPricePiastres(
            parsedScale.pricePiastres,
            unitPrice,
          ),
          `Sale item ${item.id} price-scale derived quantity`,
        );
      } else {
        if (parsedScale !== null && parsedScale.valueType === 'weight') {
          assertEqual(
            qtyMilli,
            parsedScale.quantityMilli,
            `Sale item ${item.id} weight-scale quantity`,
          );
        }
        assertEqual(
          lineTotal,
          calculateLineTotalPiastres(qtyMilli, unitPrice),
          `Sale item ${item.id} lineTotalPiastres`,
        );
      }

      if (lineDiscount < 0n || lineDiscount > lineTotal) {
        oracleFail(
          `Sale item ${item.id} discount ${lineDiscount} out of [0, ${lineTotal}]`,
        );
      }

      // Invariant 5: cost & profit snapshot math
      const expectedLineCost = calculateLineTotalPiastres(qtyMilli, unitCost);
      assertEqual(
        lineCost,
        expectedLineCost,
        `Sale item ${item.id} lineCostPiastres`,
      );
      assertEqual(
        lineProfit,
        lineTotal - lineDiscount - expectedLineCost,
        `Sale item ${item.id} lineProfitPiastres`,
      );

      sumLineTotals += lineTotal;
      sumLineDiscounts += lineDiscount;
      sumLineCosts += expectedLineCost;

      const netLineSales = lineTotal - lineDiscount;
      const prevProd = productTotals.get(item.product_id) ?? {
        quantityMilli: 0n,
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      prevProd.quantityMilli += qtyMilli;
      prevProd.netSalesPiastres += netLineSales;
      prevProd.costPiastres += expectedLineCost;
      prevProd.lineProfitPiastres += lineProfit;
      productTotals.set(item.product_id, prevProd);

      const categoryId = productById.get(item.product_id)?.category_id ?? null;
      const prevCat = categoryTotals.get(categoryId) ?? {
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      prevCat.netSalesPiastres += netLineSales;
      prevCat.costPiastres += expectedLineCost;
      prevCat.lineProfitPiastres += lineProfit;
      categoryTotals.set(categoryId, prevCat);
    }

    const subtotal = BigInt(sale.subtotal_piastres);
    const discount = BigInt(sale.discount_piastres);
    const total = BigInt(sale.total_piastres);
    const paid = BigInt(sale.paid_piastres);
    const change = BigInt(sale.change_piastres);
    const totalCost = BigInt(sale.total_cost_piastres);
    const grossProfit = BigInt(sale.gross_profit_piastres);

    assertEqual(subtotal, sumLineTotals, `Sale ${sale.id} subtotalPiastres`);
    if (discount < sumLineDiscounts || discount > subtotal) {
      oracleFail(
        `Sale ${sale.id} discount ${discount} invalid (sumLineDiscounts=${sumLineDiscounts}, subtotal=${subtotal})`,
      );
    }
    const cartDiscount = discount - sumLineDiscounts;
    totalCartDiscounts += cartDiscount;

    assertEqual(total, subtotal - discount, `Sale ${sale.id} totalPiastres`);
    assertEqual(totalCost, sumLineCosts, `Sale ${sale.id} totalCostPiastres`);
    assertEqual(
      grossProfit,
      total - totalCost,
      `Sale ${sale.id} grossProfitPiastres`,
    );

    // Invariant 4: Payments & change
    let sumPaid = 0n;
    let sumCard = 0n;
    let hasCash = false;
    let hasCard = false;
    for (const pay of sPayments) {
      const amount = BigInt(pay.amount_piastres);
      if (amount <= 0n) {
        oracleFail(`Payment ${pay.id} has non-positive amount ${amount}`);
      }
      sumPaid += amount;
      if (pay.method === 'card') {
        sumCard += amount;
        hasCard = true;
      } else {
        hasCash = true;
      }
    }
    assertEqual(sumPaid, paid, `Sale ${sale.id} paidPiastres vs payments sum`);
    if (total > 0n && (sPayments.length === 0 || paid < total)) {
      oracleFail(
        `Sale ${sale.id} paid ${paid} < total ${total} (payments=${sPayments.length})`,
      );
    }
    if (sumCard > total) {
      oracleFail(`Sale ${sale.id} card total ${sumCard} > total ${total}`);
    }
    assertEqual(change, paid - total, `Sale ${sale.id} changePiastres`);

    const expectedMethod =
      hasCash && hasCard ? 'mixed' : hasCard ? 'card' : 'cash';
    assertEqual(
      sale.payment_method,
      expectedMethod,
      `Sale ${sale.id} payment_method`,
    );

    // Accumulate store & cashier totals
    storeTotals.saleCount += 1;
    storeTotals.subtotalPiastres += subtotal;
    storeTotals.discountPiastres += discount;
    storeTotals.totalPiastres += total;
    storeTotals.totalCostPiastres += totalCost;
    storeTotals.grossProfitPiastres += grossProfit;

    const prevCashier = cashierTotals.get(sale.cashier_id) ?? {
      saleCount: 0,
      subtotalPiastres: 0n,
      discountPiastres: 0n,
      totalPiastres: 0n,
      totalCostPiastres: 0n,
      grossProfitPiastres: 0n,
    };
    prevCashier.saleCount += 1;
    prevCashier.subtotalPiastres += subtotal;
    prevCashier.discountPiastres += discount;
    prevCashier.totalPiastres += total;
    prevCashier.totalCostPiastres += totalCost;
    prevCashier.grossProfitPiastres += grossProfit;
    cashierTotals.set(sale.cashier_id, prevCashier);
  }

  // --- Invariant 6: Independent SQL EOD report totals ---
  const [
    sqlStoreRes,
    sqlCashierRes,
    sqlProductRes,
    sqlCategoryRes,
    sqlShiftRes,
  ] = await Promise.all([
    pool.query<{
      sale_count: number;
      subtotal: string;
      discount: string;
      total: string;
      total_cost: string;
      gross_profit: string;
    }>(
      `SELECT COUNT(*)::int AS sale_count,
                COALESCE(SUM(subtotal_piastres), 0)::text AS subtotal,
                COALESCE(SUM(discount_piastres), 0)::text AS discount,
                COALESCE(SUM(total_piastres), 0)::text AS total,
                COALESCE(SUM(total_cost_piastres), 0)::text AS total_cost,
                COALESCE(SUM(gross_profit_piastres), 0)::text AS gross_profit
         FROM sales
         WHERE store_id = $1 AND deleted_at IS NULL`,
      [storeId],
    ),
    pool.query<{
      cashier_id: string;
      sale_count: number;
      subtotal: string;
      discount: string;
      total: string;
      total_cost: string;
      gross_profit: string;
    }>(
      `SELECT cashier_id,
                COUNT(*)::int AS sale_count,
                COALESCE(SUM(subtotal_piastres), 0)::text AS subtotal,
                COALESCE(SUM(discount_piastres), 0)::text AS discount,
                COALESCE(SUM(total_piastres), 0)::text AS total,
                COALESCE(SUM(total_cost_piastres), 0)::text AS total_cost,
                COALESCE(SUM(gross_profit_piastres), 0)::text AS gross_profit
         FROM sales
         WHERE store_id = $1 AND deleted_at IS NULL
         GROUP BY cashier_id`,
      [storeId],
    ),
    pool.query<{
      product_id: string;
      qty: string;
      net_sales: string;
      cost: string;
      line_profit: string;
    }>(
      `SELECT si.product_id,
                COALESCE(SUM(si.quantity), 0)::text AS qty,
                COALESCE(SUM(si.line_total_piastres - si.discount_piastres), 0)::text AS net_sales,
                COALESCE(SUM(si.line_cost_piastres), 0)::text AS cost,
                COALESCE(SUM(si.line_profit_piastres), 0)::text AS line_profit
         FROM sale_items si
         INNER JOIN sales s ON s.id = si.sale_id AND s.store_id = si.store_id
         WHERE si.store_id = $1 AND s.deleted_at IS NULL
         GROUP BY si.product_id`,
      [storeId],
    ),
    pool.query<{
      category_id: string | null;
      net_sales: string;
      cost: string;
      line_profit: string;
    }>(
      `SELECT p.category_id,
                COALESCE(SUM(si.line_total_piastres - si.discount_piastres), 0)::text AS net_sales,
                COALESCE(SUM(si.line_cost_piastres), 0)::text AS cost,
                COALESCE(SUM(si.line_profit_piastres), 0)::text AS line_profit
         FROM sale_items si
         INNER JOIN sales s ON s.id = si.sale_id AND s.store_id = si.store_id
         INNER JOIN products p ON p.id = si.product_id AND p.store_id = si.store_id
         WHERE si.store_id = $1 AND s.deleted_at IS NULL
         GROUP BY p.category_id`,
      [storeId],
    ),
    pool.query<{ shift_id: string; expected_cash: string }>(
      `SELECT sh.id AS shift_id,
                (sh.opening_cash_piastres
                  + COALESCE(pay.cash_paid, 0)
                  - COALESCE(sal.total_change, 0))::text AS expected_cash
         FROM shifts sh
         LEFT JOIN (
           SELECT s.shift_id, SUM(sp.amount_piastres) AS cash_paid
           FROM sale_payments sp
           INNER JOIN sales s ON s.id = sp.sale_id AND s.store_id = sp.store_id
           WHERE sp.store_id = $1 AND s.deleted_at IS NULL AND sp.method = 'cash'
           GROUP BY s.shift_id
         ) pay ON pay.shift_id = sh.id
         LEFT JOIN (
           SELECT shift_id, SUM(change_piastres) AS total_change
           FROM sales
           WHERE store_id = $1 AND deleted_at IS NULL
           GROUP BY shift_id
         ) sal ON sal.shift_id = sh.id
         WHERE sh.store_id = $1`,
      [storeId],
    ),
  ]);

  const sqlStore = sqlStoreRes.rows[0]!;
  assertEqual(
    sqlStore.sale_count,
    storeTotals.saleCount,
    'SQL store sale_count',
  );
  assertEqual(
    BigInt(sqlStore.subtotal),
    storeTotals.subtotalPiastres,
    'SQL store subtotal',
  );
  assertEqual(
    BigInt(sqlStore.discount),
    storeTotals.discountPiastres,
    'SQL store discount',
  );
  assertEqual(
    BigInt(sqlStore.total),
    storeTotals.totalPiastres,
    'SQL store total',
  );
  assertEqual(
    BigInt(sqlStore.total_cost),
    storeTotals.totalCostPiastres,
    'SQL store total_cost',
  );
  assertEqual(
    BigInt(sqlStore.gross_profit),
    storeTotals.grossProfitPiastres,
    'SQL store gross_profit',
  );

  // Per-cashier SQL vs TS
  assertEqual(
    sqlCashierRes.rows.length,
    cashierTotals.size,
    'Per-cashier group count',
  );
  for (const row of sqlCashierRes.rows) {
    const tsRow = cashierTotals.get(row.cashier_id);
    if (!tsRow) {
      oracleFail(`Missing TS cashier aggregate for ${row.cashier_id}`);
    }
    assertEqual(
      row.sale_count,
      tsRow.saleCount,
      `Cashier ${row.cashier_id} saleCount`,
    );
    assertEqual(
      BigInt(row.total),
      tsRow.totalPiastres,
      `Cashier ${row.cashier_id} total`,
    );
    assertEqual(
      BigInt(row.total_cost),
      tsRow.totalCostPiastres,
      `Cashier ${row.cashier_id} cost`,
    );
    assertEqual(
      BigInt(row.gross_profit),
      tsRow.grossProfitPiastres,
      `Cashier ${row.cashier_id} grossProfit`,
    );
  }

  // Per-product SQL vs TS + cross-check with store totals
  assertEqual(
    sqlProductRes.rows.length,
    productTotals.size,
    'Per-product group count',
  );
  let sumProdNetSales = 0n;
  let sumProdCost = 0n;
  let sumProdProfit = 0n;
  for (const row of sqlProductRes.rows) {
    const tsRow = productTotals.get(row.product_id);
    if (!tsRow) {
      oracleFail(`Missing TS product aggregate for ${row.product_id}`);
    }
    assertEqual(
      parseQuantityToMilli(row.qty),
      tsRow.quantityMilli,
      `Product ${row.product_id} qty`,
    );
    assertEqual(
      BigInt(row.net_sales),
      tsRow.netSalesPiastres,
      `Product ${row.product_id} netSales`,
    );
    assertEqual(
      BigInt(row.cost),
      tsRow.costPiastres,
      `Product ${row.product_id} cost`,
    );
    assertEqual(
      BigInt(row.line_profit),
      tsRow.lineProfitPiastres,
      `Product ${row.product_id} lineProfit`,
    );
    sumProdNetSales += tsRow.netSalesPiastres;
    sumProdCost += tsRow.costPiastres;
    sumProdProfit += tsRow.lineProfitPiastres;
  }
  assertEqual(
    sumProdNetSales - totalCartDiscounts,
    storeTotals.totalPiastres,
    'Per-product net sales minus cart discounts vs store total',
  );
  assertEqual(
    sumProdCost,
    storeTotals.totalCostPiastres,
    'Per-product cost vs store totalCost',
  );
  assertEqual(
    sumProdProfit - totalCartDiscounts,
    storeTotals.grossProfitPiastres,
    'Per-product lineProfit minus cart discounts vs store grossProfit',
  );

  // Per-category SQL vs TS
  assertEqual(
    sqlCategoryRes.rows.length,
    categoryTotals.size,
    'Per-category group count',
  );
  let sumCatNetSales = 0n;
  let sumCatCost = 0n;
  let sumCatProfit = 0n;
  for (const row of sqlCategoryRes.rows) {
    const tsRow = categoryTotals.get(row.category_id);
    if (!tsRow) {
      oracleFail(
        `Missing TS category aggregate for ${String(row.category_id)}`,
      );
    }
    assertEqual(
      BigInt(row.net_sales),
      tsRow.netSalesPiastres,
      `Category ${String(row.category_id)} netSales`,
    );
    assertEqual(
      BigInt(row.cost),
      tsRow.costPiastres,
      `Category ${String(row.category_id)} cost`,
    );
    assertEqual(
      BigInt(row.line_profit),
      tsRow.lineProfitPiastres,
      `Category ${String(row.category_id)} lineProfit`,
    );
    sumCatNetSales += tsRow.netSalesPiastres;
    sumCatCost += tsRow.costPiastres;
    sumCatProfit += tsRow.lineProfitPiastres;
  }
  assertEqual(
    sumCatNetSales - totalCartDiscounts,
    storeTotals.totalPiastres,
    'Per-category net sales minus cart discounts vs store total',
  );
  assertEqual(
    sumCatCost,
    storeTotals.totalCostPiastres,
    'Per-category cost vs store totalCost',
  );
  assertEqual(
    sumCatProfit - totalCartDiscounts,
    storeTotals.grossProfitPiastres,
    'Per-category lineProfit minus cart discounts vs store grossProfit',
  );

  // Compare with ExpectedOracleContext EOD aggregates if supplied
  if (expectedContext.expectedStoreTotals) {
    const exp = expectedContext.expectedStoreTotals;
    assertEqual(
      storeTotals.saleCount,
      exp.saleCount,
      'Expected store saleCount',
    );
    assertEqual(
      storeTotals.subtotalPiastres,
      exp.subtotalPiastres,
      'Expected store subtotalPiastres',
    );
    assertEqual(
      storeTotals.discountPiastres,
      exp.discountPiastres,
      'Expected store discountPiastres',
    );
    assertEqual(
      storeTotals.totalPiastres,
      exp.totalPiastres,
      'Expected store totalPiastres',
    );
    assertEqual(
      storeTotals.totalCostPiastres,
      exp.totalCostPiastres,
      'Expected store totalCostPiastres',
    );
    assertEqual(
      storeTotals.grossProfitPiastres,
      exp.grossProfitPiastres,
      'Expected store grossProfitPiastres',
    );
  }

  if (expectedContext.expectedCashierTotals) {
    for (const [cashierId, exp] of expectedContext.expectedCashierTotals) {
      const actual = cashierTotals.get(cashierId) ?? {
        saleCount: 0,
        subtotalPiastres: 0n,
        discountPiastres: 0n,
        totalPiastres: 0n,
        totalCostPiastres: 0n,
        grossProfitPiastres: 0n,
      };
      assertEqual(
        actual.saleCount,
        exp.saleCount,
        `Expected cashier ${cashierId} saleCount`,
      );
      assertEqual(
        actual.subtotalPiastres,
        exp.subtotalPiastres,
        `Expected cashier ${cashierId} subtotal`,
      );
      assertEqual(
        actual.discountPiastres,
        exp.discountPiastres,
        `Expected cashier ${cashierId} discount`,
      );
      assertEqual(
        actual.totalPiastres,
        exp.totalPiastres,
        `Expected cashier ${cashierId} total`,
      );
      assertEqual(
        actual.totalCostPiastres,
        exp.totalCostPiastres,
        `Expected cashier ${cashierId} cost`,
      );
      assertEqual(
        actual.grossProfitPiastres,
        exp.grossProfitPiastres,
        `Expected cashier ${cashierId} grossProfit`,
      );
    }
  }

  if (expectedContext.expectedProductTotals) {
    for (const [productId, exp] of expectedContext.expectedProductTotals) {
      const actual = productTotals.get(productId) ?? {
        quantityMilli: 0n,
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      assertEqual(
        actual.quantityMilli,
        exp.quantityMilli,
        `Expected product ${productId} quantityMilli`,
      );
      assertEqual(
        actual.netSalesPiastres,
        exp.netSalesPiastres,
        `Expected product ${productId} netSalesPiastres`,
      );
      assertEqual(
        actual.costPiastres,
        exp.costPiastres,
        `Expected product ${productId} costPiastres`,
      );
      assertEqual(
        actual.lineProfitPiastres,
        exp.lineProfitPiastres,
        `Expected product ${productId} lineProfitPiastres`,
      );
    }
  }

  if (expectedContext.expectedCategoryTotals) {
    for (const [categoryId, exp] of expectedContext.expectedCategoryTotals) {
      const actual = categoryTotals.get(categoryId) ?? {
        netSalesPiastres: 0n,
        costPiastres: 0n,
        lineProfitPiastres: 0n,
      };
      assertEqual(
        actual.netSalesPiastres,
        exp.netSalesPiastres,
        `Expected category ${categoryId} netSalesPiastres`,
      );
      assertEqual(
        actual.costPiastres,
        exp.costPiastres,
        `Expected category ${categoryId} costPiastres`,
      );
      assertEqual(
        actual.lineProfitPiastres,
        exp.lineProfitPiastres,
        `Expected category ${categoryId} lineProfitPiastres`,
      );
    }
  }

  // Verify API sale samples & GET /api/sales list snapshots against DB
  const saleById = new Map(saleRows.map((s) => [s.id, s]));
  for (const sample of expectedContext.apiSaleSamples ?? []) {
    const dbSale = saleById.get(sample.sale.id);
    if (!dbSale) {
      oracleFail(`API sample sale ${sample.sale.id} not found in DB`);
    }
    if (sample.role === 'cashier') {
      assertEqual(
        sample.sale.cashierId,
        sample.actorId,
        `Cashier sample IDOR check for ${sample.sale.id}`,
      );
    }
    verifyApiSaleMatchesDb(
      sample.sale,
      dbSale,
      itemsBySale.get(dbSale.id) ?? [],
      paymentsBySale.get(dbSale.id) ?? [],
      sample.role,
      `apiSample(${sample.role},${sample.sale.id})`,
    );
  }

  for (const listCheck of expectedContext.apiSaleListChecks ?? []) {
    let listTotal = 0n;
    let listCost = 0n;
    let listProfit = 0n;

    for (const apiSale of listCheck.sales) {
      const dbSale = saleById.get(apiSale.id);
      if (!dbSale) {
        oracleFail(`API list sale ${apiSale.id} not found in DB`);
      }
      if (listCheck.role === 'cashier') {
        assertEqual(
          apiSale.cashierId,
          listCheck.actorId,
          `Cashier GET /api/sales IDOR check for ${apiSale.id}`,
        );
      }
      if (listCheck.shiftId !== undefined) {
        assertEqual(
          apiSale.shiftId,
          listCheck.shiftId,
          `GET /api/sales shift filter check for ${apiSale.id}`,
        );
      }
      verifyApiSaleMatchesDb(
        apiSale,
        dbSale,
        itemsBySale.get(dbSale.id) ?? [],
        paymentsBySale.get(dbSale.id) ?? [],
        listCheck.role,
        `apiList(${listCheck.role},${apiSale.id})`,
      );
      listTotal += BigInt(dbSale.total_piastres);
      listCost += BigInt(dbSale.total_cost_piastres);
      listProfit += BigInt(dbSale.gross_profit_piastres);
    }

    if (
      listCheck.role !== 'cashier' &&
      listCheck.shiftId === undefined &&
      listCheck.sales.length === committedSalesCount
    ) {
      assertEqual(
        listTotal,
        storeTotals.totalPiastres,
        'Full GET /api/sales total vs SQL store total',
      );
      assertEqual(
        listCost,
        storeTotals.totalCostPiastres,
        'Full GET /api/sales cost vs SQL store totalCost',
      );
      assertEqual(
        listProfit,
        storeTotals.grossProfitPiastres,
        'Full GET /api/sales profit vs SQL store grossProfit',
      );
    }
  }

  // --- Invariant 7: Expected cash per shift ---
  const shiftCashById = new Map<string, bigint>();
  const tsShiftCash = new Map<string, bigint>(
    shiftsRes.rows.map((sh) => [sh.id, BigInt(sh.opening_cash_piastres)]),
  );
  for (const sale of saleRows) {
    const prev = tsShiftCash.get(sale.shift_id);
    if (prev === undefined) {
      oracleFail(`Sale ${sale.id} references unknown shift ${sale.shift_id}`);
    }
    const cashPaid = (paymentsBySale.get(sale.id) ?? [])
      .filter((p) => p.method === 'cash')
      .reduce((acc, p) => acc + BigInt(p.amount_piastres), 0n);
    tsShiftCash.set(
      sale.shift_id,
      prev + cashPaid - BigInt(sale.change_piastres),
    );
  }

  assertEqual(
    sqlShiftRes.rows.length,
    shiftsRes.rows.length,
    'SQL shifts count',
  );
  for (const row of sqlShiftRes.rows) {
    const sqlExpected = BigInt(row.expected_cash);
    const tsExpected = tsShiftCash.get(row.shift_id);
    if (tsExpected === undefined) {
      oracleFail(`Missing TS shift cash for ${row.shift_id}`);
    }
    assertEqual(
      sqlExpected,
      tsExpected,
      `Shift ${row.shift_id} SQL vs TS expected_cash`,
    );
    shiftCashById.set(row.shift_id, sqlExpected);
  }

  if (expectedContext.expectedShiftCash) {
    for (const [shiftId, expectedCash] of expectedContext.expectedShiftCash) {
      const actual = shiftCashById.get(shiftId);
      if (actual === undefined) {
        oracleFail(`Missing shift ${shiftId} in DB`);
      }
      assertEqual(
        actual,
        expectedCash,
        `Shift ${shiftId} expected_cash vs expected context`,
      );
    }
  }

  // --- Invariant 8: Idempotency replay & conflict ---
  for (const replay of expectedContext.idempotencyReplays ?? []) {
    assertEqual(
      replay.replayStatus,
      200,
      `Idempotent replay status for key ${replay.idempotencyKey}`,
    );
    assertEqual(
      replay.replayFlag,
      true,
      `Idempotent replay flag for key ${replay.idempotencyKey}`,
    );
    assertEqual(
      replay.replaySaleId,
      replay.originalSaleId,
      `Idempotent replay sale.id for key ${replay.idempotencyKey}`,
    );
    assertEqual(
      replay.replayInvoiceNumber,
      replay.originalInvoiceNumber,
      `Idempotent replay invoiceNumber for key ${replay.idempotencyKey}`,
    );
    const countRes = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM sales WHERE store_id = $1 AND idempotency_key = $2`,
      [storeId, replay.idempotencyKey],
    );
    assertEqual(
      countRes.rows[0]?.cnt ?? 0,
      1,
      `Duplicate sale check for idempotencyKey ${replay.idempotencyKey}`,
    );
  }

  for (const conflict of expectedContext.idempotencyConflicts ?? []) {
    assertEqual(
      conflict.status,
      409,
      `Idempotency conflict HTTP status for key ${conflict.idempotencyKey}`,
    );
    assertEqual(
      conflict.errorCode,
      'IDEMPOTENCY_CONFLICT',
      `Idempotency conflict code for key ${conflict.idempotencyKey}`,
    );
    assertEqual(
      conflict.hasSaleField,
      false,
      `Idempotency conflict must omit sale field for key ${conflict.idempotencyKey}`,
    );
    const countRes = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM sales WHERE store_id = $1 AND idempotency_key = $2`,
      [storeId, conflict.idempotencyKey],
    );
    assertEqual(
      countRes.rows[0]?.cnt ?? 0,
      1,
      `Original sale count check after conflict for key ${conflict.idempotencyKey}`,
    );
  }

  // --- Invariant 9: Cashier isolation ---
  for (const resp of expectedContext.cashierResponses ?? []) {
    assertNoCostOrProfitKeys(resp.body, resp.label);
  }

  // --- Invariant 10: Weighted-average cost integrity & frozen snapshots ---
  const auditEventsByProduct = new Map<string, AuditLogDbRow[]>();
  for (const log of auditLogsRes.rows) {
    const bucket = auditEventsByProduct.get(log.entity_id);
    if (bucket) {
      bucket.push(log);
    } else {
      auditEventsByProduct.set(log.entity_id, [log]);
    }
  }

  for (const product of productsRes.rows) {
    const chain = reconstructedChainsByProduct.get(product.id) ?? [];
    const logs = auditEventsByProduct.get(product.id) ?? [];
    const createdLog = logs.find((l) => l.action === 'product.created');
    const rawInitCost = createdLog?.metadata['costPricePiastres'];
    if (typeof rawInitCost !== 'number' && typeof rawInitCost !== 'string') {
      oracleFail(
        `Missing product.created costPricePiastres audit metadata for ${product.id}`,
      );
    }
    const initialCost = BigInt(rawInitCost);

    const hasManualCostEdits = logs.some(
      (l) =>
        l.action === 'product.updated' &&
        l.metadata['newCostPricePiastres'] !== undefined,
    );

    let runningCost = initialCost;
    if (!hasManualCostEdits) {
      for (const mov of chain) {
        if (mov.movementType === 'purchase') {
          if (mov.unitCostPiastres === null) {
            oracleFail(
              `Purchase movement ${mov.id} missing unit_cost_piastres`,
            );
          }
          runningCost = calculateWeightedAverageCostPiastres(
            mov.beforeMilli,
            runningCost,
            mov.deltaMilli,
            mov.unitCostPiastres,
          );
        } else if (
          mov.movementType === 'sale' &&
          !expectedContext.allowConcurrentCostReads
        ) {
          const matchedItems =
            itemBySaleAndProduct.get(`${mov.referenceId}:${product.id}`) ?? [];
          for (const si of matchedItems) {
            assertEqual(
              BigInt(si.unit_cost_piastres),
              runningCost,
              `Sale item ${si.id} unit_cost_piastres snapshot at sale ${mov.referenceId}`,
            );
          }
        }
      }
    } else {
      const movById = new Map(chain.map((m) => [m.id, m]));
      const purchaseLogsByMovId = new Set<string>();
      for (const log of logs) {
        if (log.action === 'product.created') {
          runningCost = BigInt(
            log.metadata['costPricePiastres'] as number | string,
          );
        } else if (log.action === 'product.updated') {
          const nextCost = log.metadata['newCostPricePiastres'];
          if (typeof nextCost === 'number' || typeof nextCost === 'string') {
            runningCost = BigInt(nextCost);
          }
        } else if (log.action === 'stock.received') {
          const movementId = String(log.metadata['movementId'] ?? '');
          const mov = movById.get(movementId);
          if (!mov || mov.unitCostPiastres === null) {
            oracleFail(
              `Missing movement ${movementId} for stock.received audit log ${log.id}`,
            );
          }
          purchaseLogsByMovId.add(movementId);
          runningCost = calculateWeightedAverageCostPiastres(
            mov.beforeMilli,
            runningCost,
            mov.deltaMilli,
            mov.unitCostPiastres,
          );
        }
      }
      for (const mov of chain) {
        if (
          mov.movementType === 'purchase' &&
          !purchaseLogsByMovId.has(mov.id)
        ) {
          oracleFail(
            `Purchase movement ${mov.id} had no matching stock.received audit log`,
          );
        }
      }
    }

    assertEqual(
      BigInt(product.cost_price_piastres),
      runningCost,
      `Product ${product.id} final cost_price_piastres vs WAC oracle`,
    );

    const expectedFinalCost =
      expectedContext.expectedProductFinalCostPiastres?.get(product.id);
    if (expectedFinalCost !== undefined) {
      assertEqual(
        BigInt(product.cost_price_piastres),
        expectedFinalCost,
        `Product ${product.id} expected final cost`,
      );
    }
  }

  for (const snap of expectedContext.frozenCostSnapshots ?? []) {
    const matched =
      itemBySaleAndProduct.get(`${snap.saleId}:${snap.productId}`) ?? [];
    if (matched.length === 0) {
      oracleFail(
        `Frozen snapshot check missing sale item (${snap.saleId}, ${snap.productId})`,
      );
    }
    for (const si of matched) {
      assertEqual(
        BigInt(si.unit_cost_piastres),
        snap.expectedUnitCostPiastres,
        `Historical sale item ${si.id} unit_cost_piastres remained frozen`,
      );
    }
  }

  return {
    committedSalesCount,
    storeTotals,
    cashierTotals,
    productTotals,
    categoryTotals,
    shiftCashById,
  };
}
