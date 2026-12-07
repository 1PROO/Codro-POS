import { describe, expect, it } from 'vitest';
import {
  canonicalizeSalePayload,
  createSaleCashierResponseSchema,
  createSaleItemInputSchema,
  createSaleManagerResponseSchema,
  createSalePaymentInputSchema,
  createSaleRequestSchema,
  getCurrentShiftResponseSchema,
  getSaleCashierResponseSchema,
  getSaleManagerResponseSchema,
  listSalesCashierResponseSchema,
  listSalesManagerResponseSchema,
  listSalesQuerySchema,
  openShiftRequestSchema,
  openShiftResponseSchema,
  positivePiastresSchema,
  saleCashierDtoSchema,
  saleItemCashierDtoSchema,
  saleItemManagerDtoSchema,
  saleManagerDtoSchema,
  salePaymentDtoSchema,
  shiftDtoSchema,
  signedPiastresSchema,
  type CreateSaleRequest,
} from './sales.ts';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';
const ISO_NOW = '2026-06-01T12:00:00.000Z';

describe('piastres schemas', () => {
  it('validates positivePiastresSchema and signedPiastresSchema', () => {
    expect(positivePiastresSchema.safeParse(1).success).toBe(true);
    expect(positivePiastresSchema.safeParse(15000).success).toBe(true);
    expect(positivePiastresSchema.safeParse(0).success).toBe(false);
    expect(positivePiastresSchema.safeParse(-1).success).toBe(false);
    expect(positivePiastresSchema.safeParse(1.5).success).toBe(false);

    expect(signedPiastresSchema.safeParse(0).success).toBe(true);
    expect(signedPiastresSchema.safeParse(-500).success).toBe(true);
    expect(signedPiastresSchema.safeParse(500).success).toBe(true);
    expect(signedPiastresSchema.safeParse(1.25).success).toBe(false);
  });
});

describe('shift contracts', () => {
  const validShift = {
    id: UUID_1,
    storeId: UUID_2,
    terminalId: UUID_3,
    cashierId: UUID_4,
    status: 'open' as const,
    openedAt: ISO_NOW,
    closedAt: null,
    openingCashPiastres: 50000,
    notes: null,
    createdAt: ISO_NOW,
  };

  it('validates shiftDtoSchema and shift request/response envelopes', () => {
    expect(shiftDtoSchema.safeParse(validShift).success).toBe(true);
    expect(
      shiftDtoSchema.safeParse({ ...validShift, terminalId: null }).success,
    ).toBe(true);
    expect(
      openShiftRequestSchema.safeParse({ openingCashPiastres: 0 }).success,
    ).toBe(true);
    expect(
      openShiftRequestSchema.safeParse({
        openingCashPiastres: 25000,
        terminalId: UUID_3,
      }).success,
    ).toBe(true);
    expect(
      openShiftResponseSchema.safeParse({ shift: validShift }).success,
    ).toBe(true);
    expect(
      getCurrentShiftResponseSchema.safeParse({ shift: null }).success,
    ).toBe(true);
    expect(
      getCurrentShiftResponseSchema.safeParse({ shift: validShift }).success,
    ).toBe(true);
  });

  it('rejects unknown fields and invalid shift payloads (.strict)', () => {
    expect(
      openShiftRequestSchema.safeParse({
        openingCashPiastres: 1000,
        storeId: UUID_2,
      }).success,
    ).toBe(false);
    expect(
      openShiftRequestSchema.safeParse({ openingCashPiastres: -1 }).success,
    ).toBe(false);
    expect(
      shiftDtoSchema.safeParse({
        ...validShift,
        expectedCashPiastres: 50000,
      }).success,
    ).toBe(false);
    expect(
      openShiftResponseSchema.safeParse({ shift: validShift, extra: 1 })
        .success,
    ).toBe(false);
    expect(
      getCurrentShiftResponseSchema.safeParse({ shift: null, extra: 1 })
        .success,
    ).toBe(false);
  });
});

describe('sale creation request schemas', () => {
  it('validates standard items and scaleBarcode items', () => {
    expect(
      createSaleItemInputSchema.safeParse({
        productId: UUID_1,
        quantity: '2.000',
        barcode: '6221000000015',
        discountPiastres: 50,
      }).success,
    ).toBe(true);

    expect(
      createSaleItemInputSchema.safeParse({
        scaleBarcode: '2010042005003',
      }).success,
    ).toBe(true);

    expect(
      createSaleItemInputSchema.safeParse({
        scaleBarcode: '2010042005003',
        productId: UUID_1,
        quantity: '1',
      }).success,
    ).toBe(true);

    expect(
      createSaleItemInputSchema.safeParse({
        scaleBarcode: '2010042005003',
        quantity: '1.000',
      }).success,
    ).toBe(true);
  });

  it('rejects invalid item combinations and unknown fields', () => {
    // Missing productId without scaleBarcode
    expect(createSaleItemInputSchema.safeParse({ quantity: '1' }).success).toBe(
      false,
    );

    // Missing quantity without scaleBarcode
    expect(
      createSaleItemInputSchema.safeParse({ productId: UUID_1 }).success,
    ).toBe(false);

    // Invalid quantity alongside scaleBarcode
    expect(
      createSaleItemInputSchema.safeParse({
        scaleBarcode: '2010042005003',
        quantity: '2',
      }).success,
    ).toBe(false);
    expect(
      createSaleItemInputSchema.safeParse({
        scaleBarcode: '2010042005003',
        quantity: '0.500',
      }).success,
    ).toBe(false);

    // Zero quantity or unknown field
    expect(
      createSaleItemInputSchema.safeParse({
        productId: UUID_1,
        quantity: '0',
      }).success,
    ).toBe(false);
    expect(
      createSaleItemInputSchema.safeParse({
        productId: UUID_1,
        quantity: '1',
        unitPricePiastres: 1000,
      }).success,
    ).toBe(false);
  });

  it('validates createSalePaymentInputSchema and createSaleRequestSchema strictly', () => {
    expect(
      createSalePaymentInputSchema.safeParse({
        method: 'cash',
        amountPiastres: 5000,
      }).success,
    ).toBe(true);
    expect(
      createSalePaymentInputSchema.safeParse({
        method: 'card',
        amountPiastres: 2500,
        reference: 'AUTH-9912',
      }).success,
    ).toBe(true);

    // Reject credit method in Phase 4 and zero/negative amounts
    expect(
      createSalePaymentInputSchema.safeParse({
        method: 'credit',
        amountPiastres: 1000,
      }).success,
    ).toBe(false);
    expect(
      createSalePaymentInputSchema.safeParse({
        method: 'cash',
        amountPiastres: 0,
      }).success,
    ).toBe(false);
    expect(
      createSalePaymentInputSchema.safeParse({
        method: 'cash',
        amountPiastres: 1000,
        extra: true,
      }).success,
    ).toBe(false);

    const validSaleReq: CreateSaleRequest = {
      idempotencyKey: 'pos-req-001',
      items: [{ productId: UUID_1, quantity: '1' }],
      payments: [{ method: 'cash', amountPiastres: 1500 }],
    };
    expect(createSaleRequestSchema.safeParse(validSaleReq).success).toBe(true);
    // Allows empty payments array for zero-total sales
    expect(
      createSaleRequestSchema.safeParse({ ...validSaleReq, payments: [] })
        .success,
    ).toBe(true);

    // Rejects empty items, blank idempotencyKey, extra fields
    expect(
      createSaleRequestSchema.safeParse({ ...validSaleReq, items: [] }).success,
    ).toBe(false);
    expect(
      createSaleRequestSchema.safeParse({
        ...validSaleReq,
        idempotencyKey: '   ',
      }).success,
    ).toBe(false);
    expect(
      createSaleRequestSchema.safeParse({
        ...validSaleReq,
        storeId: UUID_2,
      }).success,
    ).toBe(false);
  });
});

describe('canonicalizeSalePayload', () => {
  it('produces identical output when optional defaults are omitted vs explicit and regardless of key order', () => {
    const omittedDefaults: CreateSaleRequest = {
      idempotencyKey: 'idem-123',
      items: [
        {
          productId: UUID_1,
          quantity: '2.000',
        },
      ],
      payments: [
        {
          method: 'cash',
          amountPiastres: 5000,
        },
      ],
    };

    const explicitDefaults: CreateSaleRequest = {
      payments: [
        {
          amountPiastres: 5000,
          method: 'cash',
        },
      ],
      cartDiscountPiastres: 0,
      items: [
        {
          discountPiastres: 0,
          quantity: '2.000',
          productId: UUID_1,
        },
      ],
      idempotencyKey: 'idem-123',
    };

    expect(canonicalizeSalePayload(omittedDefaults)).toBe(
      canonicalizeSalePayload(explicitDefaults),
    );
  });

  it('produces a different string when any payload field changes', () => {
    const base: CreateSaleRequest = {
      idempotencyKey: 'idem-123',
      cartDiscountPiastres: 100,
      items: [
        {
          productId: UUID_1,
          quantity: '2.000',
          barcode: '6221000000015',
          discountPiastres: 50,
        },
      ],
      payments: [
        {
          method: 'card',
          amountPiastres: 4900,
          reference: 'TX-1',
        },
      ],
    };
    const baseCanonical = canonicalizeSalePayload(base);

    const mutations: CreateSaleRequest[] = [
      { ...base, idempotencyKey: 'idem-124' },
      { ...base, cartDiscountPiastres: 200 },
      {
        ...base,
        items: [{ ...base.items[0]!, productId: UUID_2 }],
      },
      {
        ...base,
        items: [{ ...base.items[0]!, quantity: '3.000' }],
      },
      {
        ...base,
        items: [{ ...base.items[0]!, barcode: '6221000000022' }],
      },
      {
        ...base,
        items: [{ ...base.items[0]!, discountPiastres: 51 }],
      },
      {
        ...base,
        items: [{ scaleBarcode: '2010042005003' }],
      },
      {
        ...base,
        items: [...base.items, { productId: UUID_2, quantity: '1.000' }],
      },
      {
        ...base,
        payments: [{ ...base.payments[0]!, method: 'cash' }],
      },
      {
        ...base,
        payments: [{ ...base.payments[0]!, amountPiastres: 5000 }],
      },
      {
        ...base,
        payments: [{ ...base.payments[0]!, reference: 'TX-2' }],
      },
    ];

    for (const mutated of mutations) {
      expect(canonicalizeSalePayload(mutated)).not.toBe(baseCanonical);
    }
  });
});

describe('role-scoped sale DTOs & query/response schemas', () => {
  const basePayment = {
    id: UUID_5,
    saleId: UUID_1,
    method: 'cash' as const,
    amountPiastres: 3000,
    reference: null,
    createdAt: ISO_NOW,
  };

  const baseCashierItem = {
    id: UUID_4,
    saleId: UUID_1,
    productId: UUID_3,
    productNameSnapshotAr: 'لبن كامل الدسم',
    barcodeSnapshot: '6221000000015',
    quantity: '2.000',
    unitPricePiastres: 1500,
    discountPiastres: 0,
    vatRateBps: 0,
    vatAmountPiastres: 0,
    lineTotalPiastres: 3000,
    createdAt: ISO_NOW,
  };

  const baseManagerItem = {
    ...baseCashierItem,
    unitCostPiastres: 1100,
    lineCostPiastres: 2200,
    lineProfitPiastres: 800,
  };

  const baseCashierSale = {
    id: UUID_1,
    storeId: UUID_2,
    shiftId: UUID_3,
    terminalId: null,
    cashierId: UUID_4,
    invoiceNumber: 1,
    idempotencyKey: 'idem-1',
    status: 'completed' as const,
    paymentMethod: 'cash' as const,
    subtotalPiastres: 3000,
    discountPiastres: 0,
    vatTotalPiastres: 0,
    totalPiastres: 3000,
    paidPiastres: 3000,
    changePiastres: 0,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
    createdAt: ISO_NOW,
    payments: [basePayment],
    items: [baseCashierItem],
  };

  const baseManagerSale = {
    ...baseCashierSale,
    totalCostPiastres: 2200,
    grossProfitPiastres: 800,
    items: [baseManagerItem],
  };

  it('validates cashier vs manager sale DTOs and supports negative profit for loss sales', () => {
    expect(salePaymentDtoSchema.safeParse(basePayment).success).toBe(true);
    expect(saleItemCashierDtoSchema.safeParse(baseCashierItem).success).toBe(
      true,
    );
    expect(saleItemManagerDtoSchema.safeParse(baseManagerItem).success).toBe(
      true,
    );
    expect(saleCashierDtoSchema.safeParse(baseCashierSale).success).toBe(true);
    expect(saleManagerDtoSchema.safeParse(baseManagerSale).success).toBe(true);

    // Negative profit allowed for manager DTOs
    expect(
      saleManagerDtoSchema.safeParse({
        ...baseManagerSale,
        grossProfitPiastres: -500,
        items: [{ ...baseManagerItem, lineProfitPiastres: -500 }],
      }).success,
    ).toBe(true);
  });

  it('rejects any leaked cost or profit fields on cashier DTOs and responses', () => {
    expect(
      saleItemCashierDtoSchema.safeParse({
        ...baseCashierItem,
        unitCostPiastres: 1100,
      }).success,
    ).toBe(false);
    expect(
      saleItemCashierDtoSchema.safeParse({
        ...baseCashierItem,
        lineCostPiastres: 2200,
      }).success,
    ).toBe(false);
    expect(
      saleItemCashierDtoSchema.safeParse({
        ...baseCashierItem,
        lineProfitPiastres: 800,
      }).success,
    ).toBe(false);

    expect(
      saleCashierDtoSchema.safeParse({
        ...baseCashierSale,
        totalCostPiastres: 2200,
      }).success,
    ).toBe(false);
    expect(
      saleCashierDtoSchema.safeParse({
        ...baseCashierSale,
        grossProfitPiastres: 800,
      }).success,
    ).toBe(false);
    expect(saleCashierDtoSchema.safeParse(baseManagerSale).success).toBe(false);
    expect(
      createSaleCashierResponseSchema.safeParse({
        sale: baseManagerSale,
        idempotentReplay: false,
      }).success,
    ).toBe(false);
    expect(
      listSalesCashierResponseSchema.safeParse({
        sales: [baseManagerSale],
      }).success,
    ).toBe(false);
    expect(
      getSaleCashierResponseSchema.safeParse({
        sale: baseManagerSale,
      }).success,
    ).toBe(false);
  });

  it('requires cost and profit fields on manager DTOs and validates response envelopes & query schema', () => {
    expect(saleItemManagerDtoSchema.safeParse(baseCashierItem).success).toBe(
      false,
    );
    expect(saleManagerDtoSchema.safeParse(baseCashierSale).success).toBe(false);

    expect(
      createSaleCashierResponseSchema.safeParse({
        sale: baseCashierSale,
        idempotentReplay: false,
      }).success,
    ).toBe(true);
    expect(
      createSaleManagerResponseSchema.safeParse({
        sale: baseManagerSale,
        idempotentReplay: true,
      }).success,
    ).toBe(true);
    expect(
      listSalesCashierResponseSchema.safeParse({ sales: [baseCashierSale] })
        .success,
    ).toBe(true);
    expect(
      listSalesManagerResponseSchema.safeParse({ sales: [baseManagerSale] })
        .success,
    ).toBe(true);
    expect(
      getSaleCashierResponseSchema.safeParse({ sale: baseCashierSale }).success,
    ).toBe(true);
    expect(
      getSaleManagerResponseSchema.safeParse({ sale: baseManagerSale }).success,
    ).toBe(true);

    // listSalesQuerySchema
    expect(listSalesQuerySchema.parse({})).toEqual({});
    expect(
      listSalesQuerySchema.parse({ shiftId: UUID_3, limit: '25' }),
    ).toEqual({
      shiftId: UUID_3,
      limit: 25,
    });
    expect(listSalesQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(listSalesQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(
      listSalesQuerySchema.safeParse({ shiftId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(listSalesQuerySchema.safeParse({ extra: 'bad' }).success).toBe(
      false,
    );
  });
});
