import { z } from 'zod';
import {
  barcodeSchema,
  nonNegativePiastresSchema,
  positiveDbQuantityStringSchema,
} from './catalog.ts';
import {
  PAYMENT_METHODS,
  SALE_PAYMENT_METHODS,
  SALE_STATUSES,
  SHIFT_STATUSES,
} from './domain.ts';

/**
 * Positive integer piastres schema (>= 1 and safe integer).
 */
export const positivePiastresSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)
  .refine(Number.isSafeInteger, {
    message: 'Amount in piastres must be a positive safe integer',
  });

/**
 * Signed integer piastres schema (safe integer; allows negative profit values).
 */
export const signedPiastresSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER)
  .refine(Number.isSafeInteger, {
    message: 'Amount in piastres must be a safe integer',
  });

// --- Minimal Shift Contracts (Phase 4) ---

export const shiftDtoSchema = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    terminalId: z.uuid().nullable(),
    cashierId: z.uuid(),
    status: z.enum(SHIFT_STATUSES),
    openedAt: z.iso.datetime(),
    closedAt: z.iso.datetime().nullable(),
    openingCashPiastres: nonNegativePiastresSchema,
    notes: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type ShiftDto = z.infer<typeof shiftDtoSchema>;

export const openShiftRequestSchema = z
  .object({
    openingCashPiastres: nonNegativePiastresSchema,
    terminalId: z.uuid().optional(),
  })
  .strict();

export type OpenShiftRequest = z.infer<typeof openShiftRequestSchema>;

export const openShiftResponseSchema = z
  .object({
    shift: shiftDtoSchema,
  })
  .strict();

export type OpenShiftResponse = z.infer<typeof openShiftResponseSchema>;

export const getCurrentShiftResponseSchema = z
  .object({
    shift: shiftDtoSchema.nullable(),
  })
  .strict();

export type GetCurrentShiftResponse = z.infer<
  typeof getCurrentShiftResponseSchema
>;

// --- Sale Creation Contracts ---

export const createSaleItemInputSchema = z
  .object({
    productId: z.uuid().optional(),
    quantity: positiveDbQuantityStringSchema.optional(),
    barcode: barcodeSchema.optional(),
    scaleBarcode: barcodeSchema.optional(),
    discountPiastres: nonNegativePiastresSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.scaleBarcode === undefined) {
      if (data.productId === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['productId'],
          message: 'productId is required when scaleBarcode is not provided',
        });
      }
      if (data.quantity === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['quantity'],
          message: 'quantity is required when scaleBarcode is not provided',
        });
      }
      return;
    }

    if (
      data.quantity !== undefined &&
      data.quantity !== '1' &&
      data.quantity !== '1.000'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message:
          'When scaleBarcode is provided, quantity must be omitted or equal to "1" or "1.000"',
      });
    }
  });

export type CreateSaleItemInput = z.infer<typeof createSaleItemInputSchema>;

export const createSalePaymentInputSchema = z
  .object({
    method: z.enum(['cash', 'card']),
    amountPiastres: positivePiastresSchema,
    reference: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type CreateSalePaymentInput = z.infer<
  typeof createSalePaymentInputSchema
>;

export const createSaleRequestSchema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(128),
    items: z.array(createSaleItemInputSchema).min(1).max(200),
    cartDiscountPiastres: nonNegativePiastresSchema.optional(),
    payments: z.array(createSalePaymentInputSchema).max(10),
  })
  .strict();

export type CreateSaleRequest = z.infer<typeof createSaleRequestSchema>;

/**
 * Produces a deterministic canonical JSON string for `CreateSaleRequest`,
 * normalizing omitted optional defaults and fixing key order so SHA-256
 * idempotency payload comparisons are insensitive to property order or omitted defaults.
 */
export function canonicalizeSalePayload(payload: CreateSaleRequest): string {
  const normalized = {
    cartDiscountPiastres: payload.cartDiscountPiastres ?? 0,
    idempotencyKey: payload.idempotencyKey,
    items: payload.items.map((item) => ({
      barcode: item.barcode ?? null,
      discountPiastres: item.discountPiastres ?? 0,
      productId: item.productId ?? null,
      quantity: item.quantity ?? null,
      scaleBarcode: item.scaleBarcode ?? null,
    })),
    payments: payload.payments.map((payment) => ({
      amountPiastres: payment.amountPiastres,
      method: payment.method,
      reference: payment.reference ?? null,
    })),
  };

  return JSON.stringify(normalized);
}

// --- Role-Scoped Sale DTOs & Response Envelopes ---

export const salePaymentDtoSchema = z
  .object({
    id: z.uuid(),
    saleId: z.uuid(),
    method: z.enum(PAYMENT_METHODS),
    amountPiastres: positivePiastresSchema,
    reference: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type SalePaymentDto = z.infer<typeof salePaymentDtoSchema>;

const saleItemBaseDtoShape = {
  id: z.uuid(),
  saleId: z.uuid(),
  productId: z.uuid(),
  productNameSnapshotAr: z.string(),
  barcodeSnapshot: z.string().nullable(),
  quantity: positiveDbQuantityStringSchema,
  unitPricePiastres: nonNegativePiastresSchema,
  discountPiastres: nonNegativePiastresSchema,
  vatRateBps: z.number().int().min(0).max(10000),
  vatAmountPiastres: nonNegativePiastresSchema,
  lineTotalPiastres: nonNegativePiastresSchema,
  createdAt: z.iso.datetime(),
};

/**
 * Cashier-safe sale item DTO: strictly omits `unitCostPiastres`,
 * `lineCostPiastres`, and `lineProfitPiastres`.
 */
export const saleItemCashierDtoSchema = z.object(saleItemBaseDtoShape).strict();

export type SaleItemCashierDto = z.infer<typeof saleItemCashierDtoSchema>;

/**
 * Owner/manager sale item DTO: includes cost and profit snapshots.
 */
export const saleItemManagerDtoSchema = z
  .object({
    ...saleItemBaseDtoShape,
    unitCostPiastres: nonNegativePiastresSchema,
    lineCostPiastres: nonNegativePiastresSchema,
    lineProfitPiastres: signedPiastresSchema,
  })
  .strict();

export type SaleItemManagerDto = z.infer<typeof saleItemManagerDtoSchema>;

export type SaleItemDto = SaleItemCashierDto | SaleItemManagerDto;

const saleBaseDtoShape = {
  id: z.uuid(),
  storeId: z.uuid(),
  shiftId: z.uuid(),
  terminalId: z.uuid().nullable(),
  cashierId: z.uuid(),
  invoiceNumber: positivePiastresSchema,
  idempotencyKey: z.string(),
  status: z.enum(SALE_STATUSES),
  paymentMethod: z.enum(SALE_PAYMENT_METHODS),
  subtotalPiastres: nonNegativePiastresSchema,
  discountPiastres: nonNegativePiastresSchema,
  vatTotalPiastres: nonNegativePiastresSchema,
  totalPiastres: nonNegativePiastresSchema,
  paidPiastres: nonNegativePiastresSchema,
  changePiastres: nonNegativePiastresSchema,
  voidedBy: z.uuid().nullable(),
  voidedAt: z.iso.datetime().nullable(),
  voidReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  payments: z.array(salePaymentDtoSchema),
};

/**
 * Cashier-safe sale DTO: strictly omits `totalCostPiastres`,
 * `grossProfitPiastres`, and item-level cost/profit fields.
 */
export const saleCashierDtoSchema = z
  .object({
    ...saleBaseDtoShape,
    items: z.array(saleItemCashierDtoSchema),
  })
  .strict();

export type SaleCashierDto = z.infer<typeof saleCashierDtoSchema>;

/**
 * Owner/manager sale DTO: includes `totalCostPiastres`, `grossProfitPiastres`,
 * and manager-scoped items.
 */
export const saleManagerDtoSchema = z
  .object({
    ...saleBaseDtoShape,
    totalCostPiastres: nonNegativePiastresSchema,
    grossProfitPiastres: signedPiastresSchema,
    items: z.array(saleItemManagerDtoSchema),
  })
  .strict();

export type SaleManagerDto = z.infer<typeof saleManagerDtoSchema>;

export type SaleDto = SaleCashierDto | SaleManagerDto;

export const createSaleCashierResponseSchema = z
  .object({
    sale: saleCashierDtoSchema,
    idempotentReplay: z.boolean(),
  })
  .strict();

export type CreateSaleCashierResponse = z.infer<
  typeof createSaleCashierResponseSchema
>;

export const createSaleManagerResponseSchema = z
  .object({
    sale: saleManagerDtoSchema,
    idempotentReplay: z.boolean(),
  })
  .strict();

export type CreateSaleManagerResponse = z.infer<
  typeof createSaleManagerResponseSchema
>;

export type CreateSaleResponse =
  CreateSaleCashierResponse | CreateSaleManagerResponse;

export const listSalesQuerySchema = z
  .object({
    shiftId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

export type ListSalesQuery = z.infer<typeof listSalesQuerySchema>;

export const listSalesCashierResponseSchema = z
  .object({
    sales: z.array(saleCashierDtoSchema),
  })
  .strict();

export type ListSalesCashierResponse = z.infer<
  typeof listSalesCashierResponseSchema
>;

export const listSalesManagerResponseSchema = z
  .object({
    sales: z.array(saleManagerDtoSchema),
  })
  .strict();

export type ListSalesManagerResponse = z.infer<
  typeof listSalesManagerResponseSchema
>;

export type ListSalesResponse =
  ListSalesCashierResponse | ListSalesManagerResponse;

export const getSaleCashierResponseSchema = z
  .object({
    sale: saleCashierDtoSchema,
  })
  .strict();

export type GetSaleCashierResponse = z.infer<
  typeof getSaleCashierResponseSchema
>;

export const getSaleManagerResponseSchema = z
  .object({
    sale: saleManagerDtoSchema,
  })
  .strict();

export type GetSaleManagerResponse = z.infer<
  typeof getSaleManagerResponseSchema
>;

export type GetSaleResponse = GetSaleCashierResponse | GetSaleManagerResponse;
