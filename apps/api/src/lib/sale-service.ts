import { createHash } from 'node:crypto';
import {
  and,
  asc,
  desc,
  eq,
  getCurrentPrice,
  initializeStore,
  isNull,
  productBarcodes,
  products,
  saleItems,
  salePayments,
  sales,
  scaleBarcodeConfigs,
  shifts,
  sql,
  stockLevels,
  stockMovements,
  storeFeatures,
  storeSequences,
  storeSettings,
  type Database,
  type DbTransaction,
  type SaleItemRow,
  type SalePaymentRow,
  type SaleRow,
  type StoreSettingsRow,
} from '@codro/db';
import {
  bigintToSafeInt,
  calculateLineTotalPiastres,
  canonicalizeSalePayload,
  deriveQuantityMilliFromPricePiastres,
  formatMilli,
  parseQuantityToMilli,
  parseScaleBarcode,
  safeIntToBigInt,
  validateEan13CheckDigit,
  type ApiErrorCode,
  type CreateSaleItemInput,
  type CreateSaleRequest,
  type CreateSaleResponse,
  type ListSalesQuery,
  type SaleCashierDto,
  type SaleDto,
  type SaleItemCashierDto,
  type SaleItemManagerDto,
  type SaleManagerDto,
  type SalePaymentDto,
  type SalePaymentMethod,
  type UserRole,
} from '@codro/shared';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AuthContext } from '../types.ts';

const MAX_DB_QUANTITY_MILLI = 999_999_999_999n;
const DIGITS_ONLY_RE = /^\d+$/;

class SaleServiceError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(
    status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'SaleServiceError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type SaleAuth = Pick<AuthContext, 'storeId' | 'userId' | 'role'>;

export interface CreateSaleParams {
  db: Database;
  auth: SaleAuth;
  body: CreateSaleRequest;
}

export type CreateSaleResult =
  | {
      kind: 'ok';
      status: 200 | 201;
      payload: CreateSaleResponse;
    }
  | {
      kind: 'error';
      status: ContentfulStatusCode;
      code: ApiErrorCode;
      message: string;
      details?: unknown;
    };

interface ResolvedSaleLine {
  productId: string;
  productNameSnapshotAr: string;
  barcodeSnapshot: string | null;
  quantityMilli: bigint;
  unitPricePiastres: bigint;
  unitCostPiastres: bigint;
  discountPiastres: bigint;
  vatRateBps: number;
  vatAmountPiastres: bigint;
  lineTotalPiastres: bigint;
  lineCostPiastres: bigint;
  lineProfitPiastres: bigint;
  trackInventory: boolean;
}

function parseSignedQuantityToMilli(value: string): bigint {
  if (value.startsWith('-')) {
    return -parseQuantityToMilli(value.slice(1));
  }
  return parseQuantityToMilli(value);
}

function toSafeIntChecked(value: bigint, label: string): number {
  try {
    return bigintToSafeInt(value);
  } catch {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      `${label} exceeds safe integer bounds`,
    );
  }
}

function toSalePaymentDto(row: SalePaymentRow): SalePaymentDto {
  return {
    id: row.id,
    saleId: row.saleId,
    method: row.method,
    amountPiastres: bigintToSafeInt(row.amountPiastres),
    reference: row.reference,
    createdAt: row.createdAt.toISOString(),
  };
}

function toSaleItemCashierDto(row: SaleItemRow): SaleItemCashierDto {
  return {
    id: row.id,
    saleId: row.saleId,
    productId: row.productId,
    productNameSnapshotAr: row.productNameSnapshotAr,
    barcodeSnapshot: row.barcodeSnapshot,
    quantity: formatMilli(parseQuantityToMilli(row.quantity)),
    unitPricePiastres: bigintToSafeInt(row.unitPricePiastres),
    discountPiastres: bigintToSafeInt(row.discountPiastres),
    vatRateBps: row.vatRateBps,
    vatAmountPiastres: bigintToSafeInt(row.vatAmountPiastres),
    lineTotalPiastres: bigintToSafeInt(row.lineTotalPiastres),
    createdAt: row.createdAt.toISOString(),
  };
}

function toSaleItemManagerDto(row: SaleItemRow): SaleItemManagerDto {
  return {
    ...toSaleItemCashierDto(row),
    unitCostPiastres: bigintToSafeInt(row.unitCostPiastres),
    lineCostPiastres: bigintToSafeInt(row.lineCostPiastres),
    lineProfitPiastres: bigintToSafeInt(row.lineProfitPiastres),
  };
}

/**
 * Maps a persisted sale, its items, and its payments into a strictly role-scoped DTO.
 * Cashiers never receive any cost or profit keys.
 */
export function toSaleDto(
  sale: SaleRow,
  items: readonly SaleItemRow[],
  payments: readonly SalePaymentRow[],
  role: UserRole,
): SaleDto {
  const base = {
    id: sale.id,
    storeId: sale.storeId,
    shiftId: sale.shiftId,
    terminalId: sale.terminalId,
    cashierId: sale.cashierId,
    invoiceNumber: bigintToSafeInt(sale.invoiceNumber),
    idempotencyKey: sale.idempotencyKey,
    status: sale.status,
    paymentMethod: sale.paymentMethod,
    subtotalPiastres: bigintToSafeInt(sale.subtotalPiastres),
    discountPiastres: bigintToSafeInt(sale.discountPiastres),
    vatTotalPiastres: bigintToSafeInt(sale.vatTotalPiastres),
    totalPiastres: bigintToSafeInt(sale.totalPiastres),
    paidPiastres: bigintToSafeInt(sale.paidPiastres),
    changePiastres: bigintToSafeInt(sale.changePiastres),
    voidedBy: sale.voidedBy,
    voidedAt: sale.voidedAt ? sale.voidedAt.toISOString() : null,
    voidReason: sale.voidReason,
    createdAt: sale.createdAt.toISOString(),
    payments: payments.map(toSalePaymentDto),
  };

  if (role === 'cashier') {
    const cashierDto: SaleCashierDto = {
      ...base,
      items: items.map(toSaleItemCashierDto),
    };
    return cashierDto;
  }

  const managerDto: SaleManagerDto = {
    ...base,
    totalCostPiastres: bigintToSafeInt(sale.totalCostPiastres),
    grossProfitPiastres: bigintToSafeInt(sale.grossProfitPiastres),
    items: items.map(toSaleItemManagerDto),
  };
  return managerDto;
}

async function fetchSaleChildren(
  txOrDb: Database | DbTransaction,
  storeId: string,
  saleIds: readonly string[],
): Promise<{
  itemsBySale: Map<string, SaleItemRow[]>;
  paymentsBySale: Map<string, SalePaymentRow[]>;
}> {
  const itemsBySale = new Map<string, SaleItemRow[]>();
  const paymentsBySale = new Map<string, SalePaymentRow[]>();

  if (saleIds.length === 0) {
    return { itemsBySale, paymentsBySale };
  }

  const saleIdListSql = sql.join(
    saleIds.map((id) => sql`${id}`),
    sql`, `,
  );

  const [itemRows, paymentRows] = await Promise.all([
    txOrDb
      .select()
      .from(saleItems)
      .where(
        and(
          eq(saleItems.storeId, storeId),
          sql`${saleItems.saleId} IN (${saleIdListSql})`,
        ),
      )
      .orderBy(asc(saleItems.createdAt), sql`ctid ASC`),
    txOrDb
      .select()
      .from(salePayments)
      .where(
        and(
          eq(salePayments.storeId, storeId),
          sql`${salePayments.saleId} IN (${saleIdListSql})`,
        ),
      )
      .orderBy(asc(salePayments.createdAt), sql`ctid ASC`),
  ]);

  for (const row of itemRows) {
    const bucket = itemsBySale.get(row.saleId);
    if (bucket) {
      bucket.push(row);
    } else {
      itemsBySale.set(row.saleId, [row]);
    }
  }

  for (const row of paymentRows) {
    const bucket = paymentsBySale.get(row.saleId);
    if (bucket) {
      bucket.push(row);
    } else {
      paymentsBySale.set(row.saleId, [row]);
    }
  }

  return { itemsBySale, paymentsBySale };
}

async function loadOrInitStoreSettings(
  tx: DbTransaction,
  storeId: string,
): Promise<StoreSettingsRow> {
  let [settings] = await tx
    .select()
    .from(storeSettings)
    .where(eq(storeSettings.storeId, storeId))
    .limit(1);

  if (!settings) {
    await initializeStore(tx, storeId);
    [settings] = await tx
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.storeId, storeId))
      .limit(1);
  }

  if (!settings) {
    throw new Error('Store settings missing after initialization');
  }

  return settings;
}

async function resolveScaleBarcodeItem(
  tx: DbTransaction,
  storeId: string,
  item: CreateSaleItemInput,
  weightedItemsEnabled: boolean,
  activeConfigsCache: {
    rows?: Array<typeof scaleBarcodeConfigs.$inferSelect>;
  },
): Promise<ResolvedSaleLine> {
  if (!weightedItemsEnabled) {
    throw new SaleServiceError(
      403,
      'FEATURE_DISABLED',
      'Feature "weighted_items" is disabled for this store',
    );
  }

  const scaleBarcode = item.scaleBarcode!;
  if (!activeConfigsCache.rows) {
    activeConfigsCache.rows = await tx
      .select()
      .from(scaleBarcodeConfigs)
      .where(
        and(
          eq(scaleBarcodeConfigs.storeId, storeId),
          eq(scaleBarcodeConfigs.isActive, true),
        ),
      );
  }
  const activeConfigs = activeConfigsCache.rows;

  const parsed = parseScaleBarcode(scaleBarcode, activeConfigs);
  if (!parsed) {
    const matchedGeometry = DIGITS_ONLY_RE.test(scaleBarcode)
      ? activeConfigs
          .filter(
            (cfg) =>
              scaleBarcode.length === cfg.barcodeLength &&
              scaleBarcode.startsWith(cfg.prefix),
          )
          .sort((a, b) => b.prefix.length - a.prefix.length)[0]
      : undefined;

    if (
      matchedGeometry &&
      matchedGeometry.hasCheckDigit &&
      matchedGeometry.barcodeLength === 13 &&
      !validateEan13CheckDigit(scaleBarcode)
    ) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Invalid scale barcode check digit',
      );
    }

    throw new SaleServiceError(
      400,
      'SCALE_CONFIG_NOT_FOUND',
      'No active scale barcode configuration matches this barcode',
    );
  }

  const [product] = await tx
    .select()
    .from(products)
    .where(
      and(
        eq(products.storeId, storeId),
        eq(products.sku, parsed.productCode),
        isNull(products.deletedAt),
      ),
    )
    .limit(1);

  if (!product) {
    throw new SaleServiceError(
      404,
      'PRODUCT_NOT_FOUND',
      'Product not found for scale barcode',
    );
  }

  if (
    item.productId !== undefined &&
    item.productId.toLowerCase() !== product.id.toLowerCase()
  ) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Scale barcode product does not match provided productId',
    );
  }

  if (product.soldBy !== 'weight') {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Scale barcode product must be sold by weight',
    );
  }

  const price = await getCurrentPrice(product.id, storeId, tx);

  let quantityMilli: bigint;
  let lineTotalPiastres: bigint;

  if (parsed.valueType === 'price') {
    const printedPricePiastres = BigInt(parsed.pricePiastres);
    if (printedPricePiastres <= 0n || price.sellingPricePiastres <= 0n) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Printed scale price and unit selling price must be positive',
      );
    }
    quantityMilli = deriveQuantityMilliFromPricePiastres(
      printedPricePiastres,
      price.sellingPricePiastres,
    );
    lineTotalPiastres = printedPricePiastres;
  } else {
    quantityMilli = BigInt(parsed.quantityMilli);
    if (quantityMilli <= 0n || quantityMilli > MAX_DB_QUANTITY_MILLI) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Scale barcode weight must be positive and within allowed bounds',
      );
    }
    lineTotalPiastres = calculateLineTotalPiastres(
      quantityMilli,
      price.sellingPricePiastres,
    );
  }

  if (quantityMilli <= 0n || quantityMilli > MAX_DB_QUANTITY_MILLI) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Resolved quantity is out of allowed bounds',
    );
  }

  const lineDiscount = safeIntToBigInt(item.discountPiastres ?? 0);
  if (lineDiscount < 0n || lineDiscount > lineTotalPiastres) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Line discount must be between 0 and line total',
    );
  }

  const lineCostPiastres = calculateLineTotalPiastres(
    quantityMilli,
    product.costPricePiastres,
  );
  const lineProfitPiastres =
    lineTotalPiastres - lineDiscount - lineCostPiastres;

  toSafeIntChecked(lineTotalPiastres, 'lineTotalPiastres');
  toSafeIntChecked(lineCostPiastres, 'lineCostPiastres');
  toSafeIntChecked(lineProfitPiastres, 'lineProfitPiastres');

  return {
    productId: product.id,
    productNameSnapshotAr: product.nameAr,
    barcodeSnapshot: scaleBarcode,
    quantityMilli,
    unitPricePiastres: price.sellingPricePiastres,
    unitCostPiastres: product.costPricePiastres,
    discountPiastres: lineDiscount,
    vatRateBps: price.vatRateBps,
    vatAmountPiastres: 0n,
    lineTotalPiastres,
    lineCostPiastres,
    lineProfitPiastres,
    trackInventory: product.trackInventory,
  };
}

async function resolveStandardItem(
  tx: DbTransaction,
  storeId: string,
  item: CreateSaleItemInput,
  weightedItemsEnabled: boolean,
): Promise<ResolvedSaleLine> {
  const [product] = await tx
    .select()
    .from(products)
    .where(
      and(
        eq(products.storeId, storeId),
        eq(products.id, item.productId!),
        isNull(products.deletedAt),
      ),
    )
    .limit(1);

  if (!product) {
    throw new SaleServiceError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
  }

  if (
    (product.soldBy === 'weight' || product.unitType !== 'piece') &&
    !weightedItemsEnabled
  ) {
    throw new SaleServiceError(
      403,
      'FEATURE_DISABLED',
      'Feature "weighted_items" is disabled for this store',
    );
  }

  const inputQtyMilli = parseQuantityToMilli(item.quantity!);
  if (product.soldBy === 'unit' && inputQtyMilli % 1000n !== 0n) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Quantity must be a whole number for unit products',
    );
  }

  let quantityMilli = inputQtyMilli;
  if (item.barcode !== undefined) {
    const [matchedBarcode] = await tx
      .select({ packQuantity: productBarcodes.packQuantity })
      .from(productBarcodes)
      .where(
        and(
          eq(productBarcodes.storeId, storeId),
          eq(productBarcodes.productId, product.id),
          eq(productBarcodes.barcode, item.barcode),
          isNull(productBarcodes.deletedAt),
        ),
      )
      .limit(1);

    if (!matchedBarcode) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Barcode does not match the specified product',
      );
    }

    const packMilli = parseQuantityToMilli(matchedBarcode.packQuantity);
    const scaled = inputQtyMilli * packMilli;
    if (scaled % 1000n !== 0n) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Packed quantity must resolve to at most 3 decimal places',
      );
    }

    quantityMilli = scaled / 1000n;
    if (product.soldBy === 'unit' && quantityMilli % 1000n !== 0n) {
      throw new SaleServiceError(
        400,
        'VALIDATION_ERROR',
        'Packed quantity must resolve to a whole number for unit products',
      );
    }
  }

  if (quantityMilli <= 0n || quantityMilli > MAX_DB_QUANTITY_MILLI) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Resolved quantity is out of allowed bounds',
    );
  }

  const price = await getCurrentPrice(product.id, storeId, tx);
  const lineTotalPiastres = calculateLineTotalPiastres(
    quantityMilli,
    price.sellingPricePiastres,
  );
  const lineDiscount = safeIntToBigInt(item.discountPiastres ?? 0);
  if (lineDiscount < 0n || lineDiscount > lineTotalPiastres) {
    throw new SaleServiceError(
      400,
      'VALIDATION_ERROR',
      'Line discount must be between 0 and line total',
    );
  }

  const lineCostPiastres = calculateLineTotalPiastres(
    quantityMilli,
    product.costPricePiastres,
  );
  const lineProfitPiastres =
    lineTotalPiastres - lineDiscount - lineCostPiastres;

  toSafeIntChecked(lineTotalPiastres, 'lineTotalPiastres');
  toSafeIntChecked(lineCostPiastres, 'lineCostPiastres');
  toSafeIntChecked(lineProfitPiastres, 'lineProfitPiastres');

  return {
    productId: product.id,
    productNameSnapshotAr: product.nameAr,
    barcodeSnapshot: item.barcode ?? null,
    quantityMilli,
    unitPricePiastres: price.sellingPricePiastres,
    unitCostPiastres: product.costPricePiastres,
    discountPiastres: lineDiscount,
    vatRateBps: price.vatRateBps,
    vatAmountPiastres: 0n,
    lineTotalPiastres,
    lineCostPiastres,
    lineProfitPiastres,
    trackInventory: product.trackInventory,
  };
}

/**
 * Executes an atomic, idempotent, deadlock-free sale checkout following
 * the exact PostgreSQL lock order specified in `docs/data-model.md` §5.1.
 */
export async function createSale(
  params: CreateSaleParams,
): Promise<CreateSaleResult> {
  const { db, auth, body } = params;
  const requestHash = createHash('sha256')
    .update(canonicalizeSalePayload(body))
    .digest('hex');

  try {
    return await db.transaction(async (tx) => {
      // 1. Advisory transaction lock FIRST (serializes duplicate idempotencyKey per store)
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${auth.storeId}:${body.idempotencyKey}`}, 0))`,
      );

      // 2. Idempotency check SECOND
      const [existingSale] = await tx
        .select()
        .from(sales)
        .where(
          and(
            eq(sales.storeId, auth.storeId),
            eq(sales.idempotencyKey, body.idempotencyKey),
          ),
        )
        .limit(1);

      if (existingSale) {
        if (existingSale.idempotencyPayloadHash !== requestHash) {
          throw new SaleServiceError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with a different sale payload',
          );
        }

        if (auth.role === 'cashier' && existingSale.cashierId !== auth.userId) {
          throw new SaleServiceError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key belongs to another cashier',
          );
        }

        const { itemsBySale, paymentsBySale } = await fetchSaleChildren(
          tx,
          auth.storeId,
          [existingSale.id],
        );

        return {
          kind: 'ok' as const,
          status: 200 as const,
          payload: {
            sale: toSaleDto(
              existingSale,
              itemsBySale.get(existingSale.id) ?? [],
              paymentsBySale.get(existingSale.id) ?? [],
              auth.role,
            ),
            idempotentReplay: true,
          },
        };
      }

      // 3. Validate open shift for authenticated user
      const [openShift] = await tx
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.storeId, auth.storeId),
            eq(shifts.cashierId, auth.userId),
            eq(shifts.status, 'open'),
          ),
        )
        .limit(1);

      if (!openShift) {
        throw new SaleServiceError(
          409,
          'SHIFT_NOT_OPEN',
          'Cashier does not have an open shift',
        );
      }

      // 4. Load store_settings, feature flags, and resolve basket items
      const settings = await loadOrInitStoreSettings(tx, auth.storeId);

      const [weightedFeature] = await tx
        .select({ enabled: storeFeatures.enabled })
        .from(storeFeatures)
        .where(
          and(
            eq(storeFeatures.storeId, auth.storeId),
            eq(storeFeatures.featureKey, 'weighted_items'),
          ),
        )
        .limit(1);
      const weightedItemsEnabled = Boolean(weightedFeature?.enabled);

      const resolvedLines: ResolvedSaleLine[] = [];
      const activeConfigsCache: {
        rows?: Array<typeof scaleBarcodeConfigs.$inferSelect>;
      } = {};

      for (const item of body.items) {
        if (item.scaleBarcode !== undefined) {
          resolvedLines.push(
            await resolveScaleBarcodeItem(
              tx,
              auth.storeId,
              item,
              weightedItemsEnabled,
              activeConfigsCache,
            ),
          );
        } else {
          resolvedLines.push(
            await resolveStandardItem(
              tx,
              auth.storeId,
              item,
              weightedItemsEnabled,
            ),
          );
        }
      }

      // 5. Discounts & Payments validation
      let subtotalPiastres = 0n;
      let lineDiscountsTotal = 0n;
      let totalCostPiastres = 0n;

      for (const line of resolvedLines) {
        subtotalPiastres += line.lineTotalPiastres;
        lineDiscountsTotal += line.discountPiastres;
        totalCostPiastres += line.lineCostPiastres;
      }

      const cartDiscount = safeIntToBigInt(body.cartDiscountPiastres ?? 0);
      const totalDiscounts = lineDiscountsTotal + cartDiscount;

      if (totalDiscounts > subtotalPiastres) {
        throw new SaleServiceError(
          400,
          'VALIDATION_ERROR',
          'Total discounts cannot exceed sale subtotal',
        );
      }

      const totalPiastres = subtotalPiastres - totalDiscounts;
      const grossProfitPiastres = totalPiastres - totalCostPiastres;

      toSafeIntChecked(subtotalPiastres, 'subtotalPiastres');
      toSafeIntChecked(totalDiscounts, 'discountPiastres');
      toSafeIntChecked(totalPiastres, 'totalPiastres');
      toSafeIntChecked(totalCostPiastres, 'totalCostPiastres');
      toSafeIntChecked(grossProfitPiastres, 'grossProfitPiastres');

      if (
        auth.role === 'cashier' &&
        totalDiscounts * 10000n >
          subtotalPiastres * BigInt(settings.maxCashierDiscountBps)
      ) {
        throw new SaleServiceError(
          403,
          'DISCOUNT_LIMIT_EXCEEDED',
          'Discount exceeds maximum allowed cashier discount',
        );
      }

      let paidPiastres = 0n;
      let cardTotal = 0n;
      let hasCash = false;
      let hasCard = false;

      for (const payment of body.payments) {
        const amount = safeIntToBigInt(payment.amountPiastres);
        paidPiastres += amount;
        if (payment.method === 'card') {
          cardTotal += amount;
          hasCard = true;
        } else {
          hasCash = true;
        }
      }

      if (
        totalPiastres > 0n &&
        (body.payments.length === 0 || paidPiastres < totalPiastres)
      ) {
        throw new SaleServiceError(
          400,
          'PAYMENT_INSUFFICIENT',
          'Paid amount is less than the sale total',
        );
      }

      if (cardTotal > totalPiastres) {
        throw new SaleServiceError(
          400,
          'VALIDATION_ERROR',
          'Card payment total cannot exceed the sale total',
        );
      }

      const changePiastres = paidPiastres - totalPiastres;
      toSafeIntChecked(paidPiastres, 'paidPiastres');
      toSafeIntChecked(changePiastres, 'changePiastres');

      const paymentMethod: SalePaymentMethod =
        hasCash && hasCard ? 'mixed' : hasCard ? 'card' : 'cash';

      // 6. Lock stock_levels THIRD in sorted productId ASC order
      const requestedByProduct = new Map<
        string,
        { totalRequestedMilli: bigint; trackInventory: boolean }
      >();

      for (const line of resolvedLines) {
        const current = requestedByProduct.get(line.productId);
        if (current) {
          current.totalRequestedMilli += line.quantityMilli;
        } else {
          requestedByProduct.set(line.productId, {
            totalRequestedMilli: line.quantityMilli,
            trackInventory: line.trackInventory,
          });
        }
      }

      const sortedProductIds = [...requestedByProduct.keys()].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );

      const lockStockRows = async () =>
        tx
          .select({
            id: stockLevels.id,
            productId: stockLevels.productId,
            quantity: stockLevels.quantity,
          })
          .from(stockLevels)
          .where(
            and(
              eq(stockLevels.storeId, auth.storeId),
              sql`${stockLevels.productId} IN (${sql.join(
                sortedProductIds.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            ),
          )
          .orderBy(asc(stockLevels.productId))
          .for('update');

      let lockedStockRows = await lockStockRows();

      if (lockedStockRows.length < sortedProductIds.length) {
        const existingIds = new Set(lockedStockRows.map((r) => r.productId));
        const missingIds = sortedProductIds.filter(
          (id) => !existingIds.has(id),
        );
        if (missingIds.length > 0) {
          await tx
            .insert(stockLevels)
            .values(
              missingIds.map((productId) => ({
                storeId: auth.storeId,
                productId,
                quantity: '0.000',
              })),
            )
            .onConflictDoNothing({
              target: [stockLevels.storeId, stockLevels.productId],
            });
          lockedStockRows = await lockStockRows();
        }
      }

      if (lockedStockRows.length !== sortedProductIds.length) {
        throw new Error('Failed to lock stock_levels rows for all sale items');
      }

      const stockRowByProduct = new Map(
        lockedStockRows.map((row) => [
          row.productId,
          {
            id: row.id,
            beforeMilli: parseSignedQuantityToMilli(row.quantity),
          },
        ]),
      );

      for (const productId of sortedProductIds) {
        const req = requestedByProduct.get(productId)!;
        const stockInfo = stockRowByProduct.get(productId)!;
        if (
          req.trackInventory &&
          !settings.allowNegativeStock &&
          stockInfo.beforeMilli < req.totalRequestedMilli
        ) {
          throw new SaleServiceError(
            409,
            'INSUFFICIENT_STOCK',
            'Insufficient stock for one or more items',
            {
              productId,
              availableQuantity: formatMilli(stockInfo.beforeMilli),
              requestedQuantity: formatMilli(req.totalRequestedMilli),
            },
          );
        }

        const afterMilli = stockInfo.beforeMilli - req.totalRequestedMilli;
        if (afterMilli < -MAX_DB_QUANTITY_MILLI) {
          throw new SaleServiceError(
            400,
            'VALIDATION_ERROR',
            'Resulting stock quantity exceeds database bounds',
          );
        }
      }

      // 7. Lock store_sequences FOURTH (sequence_type = 'invoice')
      let [seqRow] = await tx
        .select({ lastValue: storeSequences.lastValue })
        .from(storeSequences)
        .where(
          and(
            eq(storeSequences.storeId, auth.storeId),
            eq(storeSequences.sequenceType, 'invoice'),
          ),
        )
        .for('update')
        .limit(1);

      if (!seqRow) {
        await tx
          .insert(storeSequences)
          .values({
            storeId: auth.storeId,
            sequenceType: 'invoice',
            lastValue: 0n,
          })
          .onConflictDoNothing({
            target: [storeSequences.storeId, storeSequences.sequenceType],
          });

        [seqRow] = await tx
          .select({ lastValue: storeSequences.lastValue })
          .from(storeSequences)
          .where(
            and(
              eq(storeSequences.storeId, auth.storeId),
              eq(storeSequences.sequenceType, 'invoice'),
            ),
          )
          .for('update')
          .limit(1);
      }

      if (!seqRow) {
        throw new Error('Failed to lock store_sequences row');
      }

      const nextInvoiceNumber = seqRow.lastValue + 1n;
      toSafeIntChecked(nextInvoiceNumber, 'invoiceNumber');
      const now = new Date();

      await tx
        .update(storeSequences)
        .set({
          lastValue: nextInvoiceNumber,
          updatedAt: now,
        })
        .where(
          and(
            eq(storeSequences.storeId, auth.storeId),
            eq(storeSequences.sequenceType, 'invoice'),
          ),
        );

      // 8. Write & Commit: sales, sale_items, sale_payments, stock_levels, stock_movements
      const [insertedSale] = await tx
        .insert(sales)
        .values({
          storeId: auth.storeId,
          shiftId: openShift.id,
          terminalId: openShift.terminalId,
          cashierId: auth.userId,
          invoiceNumber: nextInvoiceNumber,
          idempotencyKey: body.idempotencyKey,
          idempotencyPayloadHash: requestHash,
          status: 'completed',
          paymentMethod,
          subtotalPiastres,
          discountPiastres: totalDiscounts,
          vatTotalPiastres: 0n,
          totalPiastres,
          paidPiastres,
          changePiastres,
          totalCostPiastres,
          grossProfitPiastres,
        })
        .returning();

      if (!insertedSale) {
        throw new Error('Sale insert returned no row');
      }

      const insertedItems = await tx
        .insert(saleItems)
        .values(
          resolvedLines.map((line) => ({
            storeId: auth.storeId,
            saleId: insertedSale.id,
            productId: line.productId,
            productNameSnapshotAr: line.productNameSnapshotAr,
            barcodeSnapshot: line.barcodeSnapshot,
            quantity: formatMilli(line.quantityMilli),
            unitPricePiastres: line.unitPricePiastres,
            unitCostPiastres: line.unitCostPiastres,
            discountPiastres: line.discountPiastres,
            vatRateBps: line.vatRateBps,
            vatAmountPiastres: line.vatAmountPiastres,
            lineTotalPiastres: line.lineTotalPiastres,
            lineCostPiastres: line.lineCostPiastres,
            lineProfitPiastres: line.lineProfitPiastres,
          })),
        )
        .returning();

      const insertedPayments =
        body.payments.length > 0
          ? await tx
              .insert(salePayments)
              .values(
                body.payments.map((payment) => ({
                  storeId: auth.storeId,
                  saleId: insertedSale.id,
                  method: payment.method,
                  amountPiastres: safeIntToBigInt(payment.amountPiastres),
                  reference: payment.reference ?? null,
                })),
              )
              .returning()
          : [];

      // Update stock_levels once per unique productId in sorted order
      for (const productId of sortedProductIds) {
        const req = requestedByProduct.get(productId)!;
        const stockInfo = stockRowByProduct.get(productId)!;
        const afterMilli = stockInfo.beforeMilli - req.totalRequestedMilli;

        await tx
          .update(stockLevels)
          .set({
            quantity: formatMilli(afterMilli),
            updatedAt: now,
          })
          .where(
            and(
              eq(stockLevels.storeId, auth.storeId),
              eq(stockLevels.id, stockInfo.id),
            ),
          );
      }

      // Insert stock_movements sequentially per line with strictly contiguous before -> after
      const runningStockByProduct = new Map<string, bigint>(
        sortedProductIds.map((id) => [
          id,
          stockRowByProduct.get(id)!.beforeMilli,
        ]),
      );

      await tx.insert(stockMovements).values(
        resolvedLines.map((line) => {
          const beforeMilli = runningStockByProduct.get(line.productId)!;
          const afterMilli = beforeMilli - line.quantityMilli;
          runningStockByProduct.set(line.productId, afterMilli);

          return {
            storeId: auth.storeId,
            productId: line.productId,
            movementType: 'sale' as const,
            quantityDelta: `-${formatMilli(line.quantityMilli)}`,
            quantityBefore: formatMilli(beforeMilli),
            quantityAfter: formatMilli(afterMilli),
            unitCostPiastres: line.unitCostPiastres,
            referenceType: 'sale',
            referenceId: insertedSale.id,
            reason: null,
            createdBy: auth.userId,
          };
        }),
      );

      return {
        kind: 'ok' as const,
        status: 201 as const,
        payload: {
          sale: toSaleDto(
            insertedSale,
            insertedItems,
            insertedPayments,
            auth.role,
          ),
          idempotentReplay: false,
        },
      };
    });
  } catch (err) {
    if (err instanceof SaleServiceError) {
      return {
        kind: 'error',
        status: err.status,
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      };
    }
    throw err;
  }
}

/**
 * Lists sales scoped strictly by `auth.storeId` and enforcing IDOR (`cashier_id = auth.userId`)
 * for cashier role.
 */
export async function listSalesForAuth(
  db: Database,
  auth: SaleAuth,
  query: ListSalesQuery,
): Promise<SaleDto[]> {
  const conditions = [eq(sales.storeId, auth.storeId), isNull(sales.deletedAt)];

  if (auth.role === 'cashier') {
    conditions.push(eq(sales.cashierId, auth.userId));
  }

  if (query.shiftId !== undefined) {
    conditions.push(eq(sales.shiftId, query.shiftId));
  }

  const limit = query.limit ?? 50;

  const saleRows = await db
    .select()
    .from(sales)
    .where(and(...conditions))
    .orderBy(desc(sales.createdAt), desc(sales.invoiceNumber))
    .limit(limit);

  if (saleRows.length === 0) {
    return [];
  }

  const { itemsBySale, paymentsBySale } = await fetchSaleChildren(
    db,
    auth.storeId,
    saleRows.map((s) => s.id),
  );

  return saleRows.map((sale) =>
    toSaleDto(
      sale,
      itemsBySale.get(sale.id) ?? [],
      paymentsBySale.get(sale.id) ?? [],
      auth.role,
    ),
  );
}

/**
 * Fetches a single sale by ID scoped strictly by `auth.storeId`, enforcing IDOR
 * (`cashier_id = auth.userId`) for cashier role.
 */
export async function getSaleForAuth(
  db: Database,
  auth: SaleAuth,
  saleId: string,
): Promise<SaleDto | null> {
  const conditions = [
    eq(sales.storeId, auth.storeId),
    eq(sales.id, saleId),
    isNull(sales.deletedAt),
  ];

  if (auth.role === 'cashier') {
    conditions.push(eq(sales.cashierId, auth.userId));
  }

  const [saleRow] = await db
    .select()
    .from(sales)
    .where(and(...conditions))
    .limit(1);

  if (!saleRow) {
    return null;
  }

  const { itemsBySale, paymentsBySale } = await fetchSaleChildren(
    db,
    auth.storeId,
    [saleRow.id],
  );

  return toSaleDto(
    saleRow,
    itemsBySale.get(saleRow.id) ?? [],
    paymentsBySale.get(saleRow.id) ?? [],
    auth.role,
  );
}
