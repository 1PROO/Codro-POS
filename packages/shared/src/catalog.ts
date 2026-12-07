import { z } from 'zod';
import { API_ERROR_CODES } from './auth.ts';
import {
  PRODUCT_SOLD_BY,
  PRODUCT_UNIT_TYPES,
  SCALE_VALUE_TYPES,
  STOCK_MOVEMENT_TYPES,
  STORE_FEATURE_KEYS,
} from './domain.ts';
import {
  bigintToSafeInt,
  isValidQuantityString,
  parseQuantityToMilli,
  quantityStringSchema,
} from './money-quantity.ts';
import type { ParsedScaleBarcode } from './scale-barcode.ts';

const MAX_DB_QUANTITY_MILLI = 999_999_999_999n;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;

const utf8Encoder = new TextEncoder();

export const nonNegativePiastresSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .refine(Number.isSafeInteger, {
    message: 'Amount in piastres must be a safe integer',
  });

export const dbQuantityStringSchema = quantityStringSchema.refine(
  (value) =>
    !isValidQuantityString(value) ||
    parseQuantityToMilli(value) <= MAX_DB_QUANTITY_MILLI,
  {
    message: 'Quantity must be less than 1,000,000,000',
  },
);

export const positiveDbQuantityStringSchema = dbQuantityStringSchema.refine(
  (value) => !isValidQuantityString(value) || parseQuantityToMilli(value) > 0n,
  {
    message: 'Quantity must be greater than zero',
  },
);

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'Slug must contain lowercase ASCII letters, digits, and single hyphens only',
  });

export const skuSchema = z.string().trim().min(1).max(64);

export const barcodeSchema = z.string().trim().min(1).max(64).regex(/^\S+$/, {
  message: 'Barcode cannot contain whitespace',
});

// --- Store Features & Store Settings ---

export const storeFeatureKeyParamSchema = z.enum(STORE_FEATURE_KEYS);

export const storeFeatureDtoSchema = z
  .object({
    featureKey: z.enum(STORE_FEATURE_KEYS),
    enabled: z.boolean(),
    enabledAt: z.iso.datetime().nullable(),
    enabledBy: z.uuid().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type StoreFeatureDto = z.infer<typeof storeFeatureDtoSchema>;

export const updateStoreFeatureRequestSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export type UpdateStoreFeatureRequest = z.infer<
  typeof updateStoreFeatureRequestSchema
>;

export const storeSettingsDtoSchema = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    allowNegativeStock: z.boolean(),
    defaultLowStockThreshold: dbQuantityStringSchema,
    maxCashierDiscountBps: z.number().int().min(0).max(10000),
    pricesIncludeVat: z.boolean(),
    taxRegistrationNumber: z.string().nullable(),
    receiptHeaderAr: z.string().nullable(),
    receiptFooterAr: z.string().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type StoreSettingsDto = z.infer<typeof storeSettingsDtoSchema>;

export const updateStoreSettingsRequestSchema = z
  .object({
    allowNegativeStock: z.boolean().optional(),
    defaultLowStockThreshold: dbQuantityStringSchema.optional(),
    maxCashierDiscountBps: z.number().int().min(0).max(10000).optional(),
    pricesIncludeVat: z.boolean().optional(),
    taxRegistrationNumber: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .nullable()
      .optional(),
    receiptHeaderAr: z.string().trim().min(1).max(500).nullable().optional(),
    receiptFooterAr: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  });

export type UpdateStoreSettingsRequest = z.infer<
  typeof updateStoreSettingsRequestSchema
>;

// --- Categories ---

export const categoryDtoSchema = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    nameAr: z.string(),
    nameEn: z.string().nullable(),
    slug: z.string(),
    sortOrder: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type CategoryDto = z.infer<typeof categoryDtoSchema>;

export const createCategoryRequestSchema = z
  .object({
    nameAr: z.string().trim().min(1).max(120),
    nameEn: z.string().trim().min(1).max(120).nullable().optional(),
    slug: slugSchema,
    sortOrder: z.number().int().min(0).max(100000).default(0),
  })
  .strict();

export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

export const updateCategoryRequestSchema = z
  .object({
    nameAr: z.string().trim().min(1).max(120).optional(),
    nameEn: z.string().trim().min(1).max(120).nullable().optional(),
    slug: slugSchema.optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  });

export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

// --- Products & Barcodes ---

export const productBarcodeDtoSchema = z
  .object({
    id: z.uuid(),
    productId: z.uuid(),
    barcode: z.string(),
    packQuantity: positiveDbQuantityStringSchema,
    isPrimary: z.boolean(),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type ProductBarcodeDto = z.infer<typeof productBarcodeDtoSchema>;

const productBaseDtoShape = {
  id: z.uuid(),
  storeId: z.uuid(),
  categoryId: z.uuid().nullable(),
  sku: z.string(),
  nameAr: z.string(),
  nameEn: z.string().nullable(),
  description: z.string().nullable(),
  images: z.array(z.string()),
  slug: z.string(),
  isPublished: z.boolean(),
  soldBy: z.enum(PRODUCT_SOLD_BY),
  unitType: z.enum(PRODUCT_UNIT_TYPES),
  sellingPricePiastres: nonNegativePiastresSchema,
  trackInventory: z.boolean(),
  lowStockThreshold: dbQuantityStringSchema.nullable(),
  vatRateBps: z.number().int().min(0).max(10000),
  itemCode: z.string().nullable(),
  stockQuantity: z.string(),
  barcodes: z.array(productBarcodeDtoSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/**
 * Cashier-safe product DTO: strictly omits `costPricePiastres`.
 */
export const productCashierDtoSchema = z.object(productBaseDtoShape).strict();

export type ProductCashierDto = z.infer<typeof productCashierDtoSchema>;

/**
 * Owner/manager product DTO: includes `costPricePiastres`.
 */
export const productManagerDtoSchema = z
  .object({
    ...productBaseDtoShape,
    costPricePiastres: nonNegativePiastresSchema,
  })
  .strict();

export type ProductManagerDto = z.infer<typeof productManagerDtoSchema>;

export const createProductRequestSchema = z
  .object({
    categoryId: z.uuid().nullable().optional(),
    sku: skuSchema,
    nameAr: z.string().trim().min(1).max(200),
    nameEn: z.string().trim().min(1).max(200).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    images: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
    slug: slugSchema,
    isPublished: z.boolean().default(false),
    soldBy: z.enum(PRODUCT_SOLD_BY).default('unit'),
    unitType: z.enum(PRODUCT_UNIT_TYPES).default('piece'),
    costPricePiastres: nonNegativePiastresSchema,
    sellingPricePiastres: nonNegativePiastresSchema,
    trackInventory: z.boolean().default(true),
    lowStockThreshold: dbQuantityStringSchema.nullable().optional(),
    vatRateBps: z.number().int().min(0).max(10000).default(0),
    itemCode: z.string().trim().min(1).max(64).nullable().optional(),
    primaryBarcode: barcodeSchema.optional(),
    packQuantity: positiveDbQuantityStringSchema.default('1.000'),
    initialStock: dbQuantityStringSchema.default('0.000'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.soldBy === 'unit' && data.unitType !== 'piece') {
      ctx.addIssue({
        code: 'custom',
        path: ['unitType'],
        message: 'Products sold by unit must use unitType "piece"',
      });
    }
    if (data.soldBy === 'weight' && data.unitType === 'piece') {
      ctx.addIssue({
        code: 'custom',
        path: ['unitType'],
        message: 'Products sold by weight must use unitType "kg" or "g"',
      });
    }
  });

export type CreateProductRequest = z.infer<typeof createProductRequestSchema>;

export const updateProductRequestSchema = z
  .object({
    categoryId: z.uuid().nullable().optional(),
    sku: skuSchema.optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    nameEn: z.string().trim().min(1).max(200).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    images: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
    slug: slugSchema.optional(),
    isPublished: z.boolean().optional(),
    soldBy: z.enum(PRODUCT_SOLD_BY).optional(),
    unitType: z.enum(PRODUCT_UNIT_TYPES).optional(),
    costPricePiastres: nonNegativePiastresSchema.optional(),
    sellingPricePiastres: nonNegativePiastresSchema.optional(),
    trackInventory: z.boolean().optional(),
    lowStockThreshold: dbQuantityStringSchema.nullable().optional(),
    vatRateBps: z.number().int().min(0).max(10000).optional(),
    itemCode: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  })
  .superRefine((data, ctx) => {
    if (data.soldBy !== undefined && data.unitType !== undefined) {
      if (data.soldBy === 'unit' && data.unitType !== 'piece') {
        ctx.addIssue({
          code: 'custom',
          path: ['unitType'],
          message: 'Products sold by unit must use unitType "piece"',
        });
      }
      if (data.soldBy === 'weight' && data.unitType === 'piece') {
        ctx.addIssue({
          code: 'custom',
          path: ['unitType'],
          message: 'Products sold by weight must use unitType "kg" or "g"',
        });
      }
    }
  });

export type UpdateProductRequest = z.infer<typeof updateProductRequestSchema>;

export const addProductBarcodeRequestSchema = z
  .object({
    barcode: barcodeSchema,
    packQuantity: positiveDbQuantityStringSchema.default('1.000'),
    isPrimary: z.boolean().default(false),
  })
  .strict();

export type AddProductBarcodeRequest = z.infer<
  typeof addProductBarcodeRequestSchema
>;

// --- Scale Configs ---

export const scaleConfigDtoSchema = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    barcodeLength: z.number().int().min(8),
    productCodeLength: z.number().int().min(1),
    valueType: z.enum(SCALE_VALUE_TYPES),
    valueLength: z.number().int().min(1),
    valueDecimals: z.number().int().min(0).max(4),
    hasCheckDigit: z.boolean(),
    isActive: z.boolean(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type ScaleConfigDto = z.infer<typeof scaleConfigDtoSchema>;

export const createScaleConfigRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    prefix: z
      .string()
      .trim()
      .regex(/^\d{1,6}$/, 'Prefix must be 1 to 6 digits'),
    barcodeLength: z.number().int().min(8).max(18).default(13),
    productCodeLength: z.number().int().min(1).max(12),
    valueType: z.enum(SCALE_VALUE_TYPES),
    valueLength: z.number().int().min(1).max(12),
    valueDecimals: z.number().int().min(0).max(4),
    hasCheckDigit: z.boolean().default(true),
    isActive: z.boolean().default(true),
  })
  .strict()
  .superRefine((data, ctx) => {
    const total =
      data.prefix.length +
      data.productCodeLength +
      data.valueLength +
      (data.hasCheckDigit ? 1 : 0);
    if (total !== data.barcodeLength) {
      ctx.addIssue({
        code: 'custom',
        path: ['barcodeLength'],
        message:
          'prefix.length + productCodeLength + valueLength + checkDigit must equal barcodeLength',
      });
    }
  });

export type CreateScaleConfigRequest = z.infer<
  typeof createScaleConfigRequestSchema
>;

export const updateScaleConfigRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    prefix: z
      .string()
      .trim()
      .regex(/^\d{1,6}$/, 'Prefix must be 1 to 6 digits')
      .optional(),
    barcodeLength: z.number().int().min(8).max(18).optional(),
    productCodeLength: z.number().int().min(1).max(12).optional(),
    valueType: z.enum(SCALE_VALUE_TYPES).optional(),
    valueLength: z.number().int().min(1).max(12).optional(),
    valueDecimals: z.number().int().min(0).max(4).optional(),
    hasCheckDigit: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  });

export type UpdateScaleConfigRequest = z.infer<
  typeof updateScaleConfigRequestSchema
>;

export const inferScaleConfigRequestSchema = z
  .object({
    sampleBarcode: z
      .string()
      .trim()
      .regex(/^\d{8,18}$/, 'Sample barcode must be 8 to 18 digits'),
    knownProductCode: z
      .string()
      .trim()
      .regex(/^\d{1,12}$/, 'Known product code must be 1 to 12 digits'),
    valueType: z.enum(SCALE_VALUE_TYPES),
    knownValueStr: z
      .string()
      .trim()
      .regex(
        /^\d+(?:\.\d{1,4})?$/,
        'Known value must be a non-negative decimal with at most 4 decimal places',
      ),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type InferScaleConfigRequest = z.infer<
  typeof inferScaleConfigRequestSchema
>;

const parsedScaleBarcodeBaseDtoShape = {
  barcode: z.string(),
  configId: z.string().optional(),
  configName: z.string(),
  prefix: z.string(),
  productCode: z.string(),
  rawValue: z.string(),
  valueDecimals: z.number().int().min(0).max(4),
};

export const parsedScaleWeightBarcodeDtoSchema = z
  .object({
    ...parsedScaleBarcodeBaseDtoShape,
    valueType: z.literal('weight'),
    quantityMilli: nonNegativePiastresSchema,
    quantity: dbQuantityStringSchema,
  })
  .strict();

export const parsedScalePriceBarcodeDtoSchema = z
  .object({
    ...parsedScaleBarcodeBaseDtoShape,
    valueType: z.literal('price'),
    pricePiastres: nonNegativePiastresSchema,
  })
  .strict();

export const parsedScaleBarcodeDtoSchema = z.discriminatedUnion('valueType', [
  parsedScaleWeightBarcodeDtoSchema,
  parsedScalePriceBarcodeDtoSchema,
]);

export type ParsedScaleBarcodeDto = z.infer<typeof parsedScaleBarcodeDtoSchema>;

/**
 * Converts a `ParsedScaleBarcode` (with `bigint` fields) into a JSON-safe DTO
 * using checked safe integers.
 */
export function toParsedScaleBarcodeDto(
  parsed: ParsedScaleBarcode,
): ParsedScaleBarcodeDto {
  const base = {
    barcode: parsed.barcode,
    ...(parsed.configId !== undefined ? { configId: parsed.configId } : {}),
    configName: parsed.configName,
    prefix: parsed.prefix,
    productCode: parsed.productCode,
    rawValue: parsed.rawValue.toString(),
    valueDecimals: parsed.valueDecimals,
  };

  if (parsed.valueType === 'weight') {
    return {
      ...base,
      valueType: 'weight',
      quantityMilli: bigintToSafeInt(parsed.quantityMilli),
      quantity: parsed.quantity,
    };
  }

  return {
    ...base,
    valueType: 'price',
    pricePiastres: bigintToSafeInt(parsed.pricePiastres),
  };
}

export const inferScaleConfigResponseSchema = z
  .object({
    config: createScaleConfigRequestSchema,
    preview: parsedScaleBarcodeDtoSchema,
  })
  .strict();

export type InferScaleConfigResponse = z.infer<
  typeof inferScaleConfigResponseSchema
>;

// --- Barcode Lookup ---

export const barcodeLookupProductCashierSchema = z
  .object({
    kind: z.literal('product'),
    product: productCashierDtoSchema,
    matchedBarcode: productBarcodeDtoSchema,
    packQuantity: positiveDbQuantityStringSchema,
  })
  .strict();

export const barcodeLookupScaleCashierSchema = z
  .object({
    kind: z.literal('scale'),
    product: productCashierDtoSchema,
    scaleConfig: scaleConfigDtoSchema,
    parsed: parsedScaleBarcodeDtoSchema,
  })
  .strict();

export const barcodeLookupCashierResponseSchema = z.discriminatedUnion('kind', [
  barcodeLookupProductCashierSchema,
  barcodeLookupScaleCashierSchema,
]);

export type BarcodeLookupCashierResponse = z.infer<
  typeof barcodeLookupCashierResponseSchema
>;

export const barcodeLookupProductManagerSchema = z
  .object({
    kind: z.literal('product'),
    product: productManagerDtoSchema,
    matchedBarcode: productBarcodeDtoSchema,
    packQuantity: positiveDbQuantityStringSchema,
  })
  .strict();

export const barcodeLookupScaleManagerSchema = z
  .object({
    kind: z.literal('scale'),
    product: productManagerDtoSchema,
    scaleConfig: scaleConfigDtoSchema,
    parsed: parsedScaleBarcodeDtoSchema,
  })
  .strict();

export const barcodeLookupManagerResponseSchema = z.discriminatedUnion('kind', [
  barcodeLookupProductManagerSchema,
  barcodeLookupScaleManagerSchema,
]);

export type BarcodeLookupManagerResponse = z.infer<
  typeof barcodeLookupManagerResponseSchema
>;

export type BarcodeLookupResponse =
  BarcodeLookupCashierResponse | BarcodeLookupManagerResponse;

// --- CSV Import ---

export const importCsvRequestSchema = z
  .object({
    csvText: z
      .string()
      .min(1, 'CSV text cannot be empty')
      .max(MAX_CSV_BYTES, 'CSV text exceeds 2MB limit')
      .refine((value) => utf8Encoder.encode(value).length <= MAX_CSV_BYTES, {
        message: 'CSV payload exceeds 2MB limit',
      }),
  })
  .strict();

export type ImportCsvRequest = z.infer<typeof importCsvRequestSchema>;

export const importCsvRowErrorSchema = z
  .object({
    rowNumber: z.number().int().min(1),
    sku: z.string().optional(),
    field: z.string().optional(),
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
  })
  .strict();

export type ImportCsvRowError = z.infer<typeof importCsvRowErrorSchema>;

export const importCsvResponseSchema = z
  .object({
    totalRows: z.number().int().min(0),
    createdCount: z.number().int().min(0),
    updatedCount: z.number().int().min(0),
    skippedCount: z.number().int().min(0),
    errors: z.array(importCsvRowErrorSchema),
  })
  .strict();

export type ImportCsvResponse = z.infer<typeof importCsvResponseSchema>;

// --- Stock Receiving ---

export const receiveStockRequestSchema = z
  .object({
    productId: z.uuid(),
    quantity: positiveDbQuantityStringSchema,
    unitCostPiastres: nonNegativePiastresSchema.optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    reference: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type ReceiveStockRequest = z.infer<typeof receiveStockRequestSchema>;

export const stockMovementDtoSchema = z
  .object({
    id: z.uuid(),
    storeId: z.uuid(),
    productId: z.uuid(),
    movementType: z.enum(STOCK_MOVEMENT_TYPES),
    quantityDelta: z.string(),
    quantityBefore: z.string(),
    quantityAfter: z.string(),
    unitCostPiastres: nonNegativePiastresSchema.nullable(),
    referenceType: z.string(),
    referenceId: z.uuid(),
    reason: z.string().nullable(),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
  })
  .strict();

export type StockMovementDto = z.infer<typeof stockMovementDtoSchema>;

export const receiveStockResponseSchema = z
  .object({
    productId: z.uuid(),
    quantity: dbQuantityStringSchema,
    previousCostPricePiastres: nonNegativePiastresSchema,
    newCostPricePiastres: nonNegativePiastresSchema,
    movement: stockMovementDtoSchema,
  })
  .strict();

export type ReceiveStockResponse = z.infer<typeof receiveStockResponseSchema>;
