import { describe, expect, it } from 'vitest';
import {
  addProductBarcodeRequestSchema,
  barcodeLookupCashierResponseSchema,
  barcodeLookupManagerResponseSchema,
  categoryDtoSchema,
  createCategoryRequestSchema,
  createProductRequestSchema,
  createScaleConfigRequestSchema,
  importCsvRequestSchema,
  importCsvResponseSchema,
  inferScaleConfigRequestSchema,
  inferScaleConfigResponseSchema,
  MAX_CSV_BYTES,
  productCashierDtoSchema,
  productManagerDtoSchema,
  receiveStockRequestSchema,
  receiveStockResponseSchema,
  scaleConfigDtoSchema,
  storeFeatureDtoSchema,
  storeSettingsDtoSchema,
  toParsedScaleBarcodeDto,
  updateCategoryRequestSchema,
  updateProductRequestSchema,
  updateScaleConfigRequestSchema,
  updateStoreFeatureRequestSchema,
  updateStoreSettingsRequestSchema,
} from './catalog.ts';
import {
  computeEan13CheckDigit,
  parseScaleBarcode,
  SCALE_BARCODE_PRESETS,
} from './scale-barcode.ts';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const ISO_NOW = '2026-01-15T10:30:00.000Z';

const validCreateProduct = {
  categoryId: UUID_1,
  sku: 'SKU-1001',
  nameAr: 'لبن كامل الدسم ١ لتر',
  nameEn: 'Full Cream Milk 1L',
  slug: 'full-cream-milk-1l',
  soldBy: 'unit' as const,
  unitType: 'piece' as const,
  costPricePiastres: 3500,
  sellingPricePiastres: 4200,
  lowStockThreshold: '5.000',
  primaryBarcode: '6221000000015',
  packQuantity: '1.000',
  initialStock: '24.000',
};

describe('catalog request schemas (.strict() & validation)', () => {
  it('rejects unknown fields across all request schemas', () => {
    expect(
      updateStoreFeatureRequestSchema.safeParse({ enabled: true, extra: 1 })
        .success,
    ).toBe(false);

    expect(
      updateStoreSettingsRequestSchema.safeParse({
        allowNegativeStock: true,
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      createCategoryRequestSchema.safeParse({
        nameAr: 'مشروبات',
        slug: 'beverages',
        extra: 'bad',
      }).success,
    ).toBe(false);

    expect(
      updateCategoryRequestSchema.safeParse({
        nameAr: 'مشروبات',
        unknownField: 123,
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        unknownField: 'bad',
      }).success,
    ).toBe(false);

    expect(
      updateProductRequestSchema.safeParse({
        sellingPricePiastres: 4500,
        unknownField: 'bad',
      }).success,
    ).toBe(false);

    expect(
      addProductBarcodeRequestSchema.safeParse({
        barcode: '6221000000022',
        packQuantity: '6.000',
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      createScaleConfigRequestSchema.safeParse({
        name: 'Scale A',
        prefix: '20',
        barcodeLength: 13,
        productCodeLength: 5,
        valueType: 'weight',
        valueLength: 5,
        valueDecimals: 3,
        hasCheckDigit: true,
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      updateScaleConfigRequestSchema.safeParse({
        isActive: false,
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      inferScaleConfigRequestSchema.safeParse({
        sampleBarcode: '2012345003507',
        knownProductCode: '12345',
        valueType: 'weight',
        knownValueStr: '0.350',
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      importCsvRequestSchema.safeParse({
        csvText: 'sku,name_ar\n1,test',
        extra: 1,
      }).success,
    ).toBe(false);

    expect(
      receiveStockRequestSchema.safeParse({
        productId: UUID_1,
        quantity: '10.000',
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it('rejects negative, float, and unsafe prices', () => {
    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        costPricePiastres: -1,
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        sellingPricePiastres: -100,
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        sellingPricePiastres: 42.5,
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        costPricePiastres: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);

    expect(
      receiveStockRequestSchema.safeParse({
        productId: UUID_1,
        quantity: '5.000',
        unitCostPiastres: -50,
      }).success,
    ).toBe(false);
  });

  it('rejects quantities with >3 decimal places, negatives, or non-positive pack/receive quantities', () => {
    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        lowStockThreshold: '1.2345',
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        initialStock: '0.0001',
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        packQuantity: '0.000',
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        packQuantity: '1.2345',
      }).success,
    ).toBe(false);

    expect(
      receiveStockRequestSchema.safeParse({
        productId: UUID_1,
        quantity: '0.000',
      }).success,
    ).toBe(false);

    expect(
      receiveStockRequestSchema.safeParse({
        productId: UUID_1,
        quantity: '1.2345',
      }).success,
    ).toBe(false);

    expect(
      updateStoreSettingsRequestSchema.safeParse({
        defaultLowStockThreshold: '2.5005',
      }).success,
    ).toBe(false);
  });

  it('enforces soldBy and unitType consistency on products', () => {
    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        soldBy: 'unit',
        unitType: 'piece',
      }).success,
    ).toBe(true);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        soldBy: 'weight',
        unitType: 'kg',
      }).success,
    ).toBe(true);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        soldBy: 'weight',
        unitType: 'g',
      }).success,
    ).toBe(true);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        soldBy: 'unit',
        unitType: 'kg',
      }).success,
    ).toBe(false);

    expect(
      createProductRequestSchema.safeParse({
        ...validCreateProduct,
        soldBy: 'weight',
        unitType: 'piece',
      }).success,
    ).toBe(false);
  });

  it('validates scale config geometry and CSV payload limits', () => {
    expect(
      createScaleConfigRequestSchema.safeParse({
        name: 'Bad Length',
        prefix: '20',
        barcodeLength: 13,
        productCodeLength: 4,
        valueType: 'weight',
        valueLength: 5,
        valueDecimals: 3,
        hasCheckDigit: true,
      }).success,
    ).toBe(false);

    expect(importCsvRequestSchema.safeParse({ csvText: '' }).success).toBe(
      false,
    );

    const oversized = 'a'.repeat(MAX_CSV_BYTES + 1);
    expect(
      importCsvRequestSchema.safeParse({ csvText: oversized }).success,
    ).toBe(false);

    expect(
      importCsvRequestSchema.safeParse({ csvText: 'sku,name_ar\n1,جبنة' })
        .success,
    ).toBe(true);
  });
});

describe('catalog DTO schemas', () => {
  const baseProductDto = {
    id: UUID_1,
    storeId: UUID_2,
    categoryId: UUID_3,
    sku: '10042',
    nameAr: 'جبنة رومي قديمة',
    nameEn: 'Aged Roumy Cheese',
    description: null,
    images: [],
    slug: 'aged-roumy-cheese',
    isPublished: true,
    soldBy: 'weight' as const,
    unitType: 'kg' as const,
    sellingPricePiastres: 32000,
    trackInventory: true,
    lowStockThreshold: '2.000',
    vatRateBps: 0,
    itemCode: null,
    stockQuantity: '15.500',
    barcodes: [
      {
        id: UUID_3,
        productId: UUID_1,
        barcode: '2010042000000',
        packQuantity: '1.000',
        isPrimary: true,
        createdAt: ISO_NOW,
      },
    ],
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
  };

  it('validates StoreFeatureDto, StoreSettingsDto, and CategoryDto', () => {
    expect(
      storeFeatureDtoSchema.safeParse({
        featureKey: 'weighted_items',
        enabled: true,
        enabledAt: ISO_NOW,
        enabledBy: UUID_1,
        updatedAt: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      storeSettingsDtoSchema.safeParse({
        id: UUID_1,
        storeId: UUID_2,
        allowNegativeStock: false,
        defaultLowStockThreshold: '5.000',
        maxCashierDiscountBps: 500,
        pricesIncludeVat: false,
        taxRegistrationNumber: null,
        receiptHeaderAr: 'أهلاً بكم',
        receiptFooterAr: 'شكراً لتسوقكم',
        updatedAt: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      categoryDtoSchema.safeParse({
        id: UUID_1,
        storeId: UUID_2,
        nameAr: 'أجبان',
        nameEn: 'Cheese',
        slug: 'cheese',
        sortOrder: 1,
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
      }).success,
    ).toBe(true);
  });

  it('enforces costPricePiastres presence for managers and strict omission for cashiers', () => {
    expect(productCashierDtoSchema.safeParse(baseProductDto).success).toBe(
      true,
    );

    // Cashier DTO MUST reject costPricePiastres if accidentally leaked
    expect(
      productCashierDtoSchema.safeParse({
        ...baseProductDto,
        costPricePiastres: 24000,
      }).success,
    ).toBe(false);

    // Manager DTO requires costPricePiastres
    expect(productManagerDtoSchema.safeParse(baseProductDto).success).toBe(
      false,
    );
    expect(
      productManagerDtoSchema.safeParse({
        ...baseProductDto,
        costPricePiastres: 24000,
      }).success,
    ).toBe(true);
  });

  it('validates BarcodeLookupResponse (product + scale), ScaleConfigDto, CSV, and StockMovementDto', () => {
    const scaleConfig = {
      id: UUID_3,
      storeId: UUID_2,
      name: SCALE_BARCODE_PRESETS[0]!.name,
      prefix: '20',
      barcodeLength: 13,
      productCodeLength: 5,
      valueType: 'weight' as const,
      valueLength: 5,
      valueDecimals: 3,
      hasCheckDigit: true,
      isActive: true,
      createdAt: ISO_NOW,
      updatedAt: ISO_NOW,
    };
    expect(scaleConfigDtoSchema.safeParse(scaleConfig).success).toBe(true);

    const payload12 = '201004200350';
    const barcode = `${payload12}${computeEan13CheckDigit(payload12)}`;
    const parsed = parseScaleBarcode(barcode, [scaleConfig]);
    expect(parsed).not.toBeNull();
    const parsedDto = toParsedScaleBarcodeDto(parsed!);

    expect(
      barcodeLookupCashierResponseSchema.safeParse({
        kind: 'scale',
        product: baseProductDto,
        scaleConfig,
        parsed: parsedDto,
      }).success,
    ).toBe(true);

    expect(
      barcodeLookupCashierResponseSchema.safeParse({
        kind: 'scale',
        product: { ...baseProductDto, costPricePiastres: 24000 },
        scaleConfig,
        parsed: parsedDto,
      }).success,
    ).toBe(false);

    expect(
      barcodeLookupManagerResponseSchema.safeParse({
        kind: 'product',
        product: { ...baseProductDto, costPricePiastres: 24000 },
        matchedBarcode: baseProductDto.barcodes[0]!,
        packQuantity: '1.000',
      }).success,
    ).toBe(true);

    expect(
      inferScaleConfigResponseSchema.safeParse({
        config: {
          name: 'Scale 20',
          prefix: '20',
          barcodeLength: 13,
          productCodeLength: 5,
          valueType: 'weight',
          valueLength: 5,
          valueDecimals: 3,
          hasCheckDigit: true,
          isActive: true,
        },
        preview: parsedDto,
      }).success,
    ).toBe(true);

    expect(
      importCsvResponseSchema.safeParse({
        totalRows: 2,
        createdCount: 1,
        updatedCount: 0,
        skippedCount: 1,
        errors: [
          {
            rowNumber: 2,
            sku: 'SKU-2',
            field: 'slug',
            code: 'DUPLICATE_SLUG',
            message: 'Slug already exists',
          },
        ],
      }).success,
    ).toBe(true);

    const validReceiveResponse = {
      productId: UUID_1,
      quantity: '25.500',
      previousCostPricePiastres: 22000,
      newCostPricePiastres: 22784,
      movement: {
        id: UUID_3,
        storeId: UUID_2,
        productId: UUID_1,
        movementType: 'purchase',
        quantityDelta: '10.000',
        quantityBefore: '15.500',
        quantityAfter: '25.500',
        unitCostPiastres: 24000,
        referenceType: 'manual_receive',
        referenceId: UUID_1,
        reason: 'Morning delivery',
        createdBy: UUID_2,
        createdAt: ISO_NOW,
      },
    };
    expect(
      receiveStockResponseSchema.safeParse(validReceiveResponse).success,
    ).toBe(true);

    const { previousCostPricePiastres: _prev, ...missingPrev } =
      validReceiveResponse;
    expect(receiveStockResponseSchema.safeParse(missingPrev).success).toBe(
      false,
    );

    const { newCostPricePiastres: _next, ...missingNew } = validReceiveResponse;
    expect(receiveStockResponseSchema.safeParse(missingNew).success).toBe(
      false,
    );

    expect(
      receiveStockResponseSchema.safeParse({
        ...validReceiveResponse,
        newCostPricePiastres: -1,
      }).success,
    ).toBe(false);

    expect(
      receiveStockResponseSchema.safeParse({
        ...validReceiveResponse,
        extra: 1,
      }).success,
    ).toBe(false);
  });
});
