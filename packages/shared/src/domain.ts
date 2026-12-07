export const STORE_FEATURE_KEYS = [
  'weighted_items',
  'credit_sales',
  'returns',
  'suppliers_purchases',
  'stocktake',
  'price_checker',
  'public_catalog',
  'eta_receipt',
] as const;

export type StoreFeatureKey = (typeof STORE_FEATURE_KEYS)[number];

export const DEFAULT_STORE_FEATURES: Readonly<
  Record<StoreFeatureKey, boolean>
> = {
  weighted_items: false,
  credit_sales: false,
  returns: true,
  suppliers_purchases: true,
  stocktake: true,
  price_checker: false,
  public_catalog: false,
  eta_receipt: false,
};

export const PRODUCT_SOLD_BY = ['unit', 'weight'] as const;
export type ProductSoldBy = (typeof PRODUCT_SOLD_BY)[number];

export const PRODUCT_UNIT_TYPES = ['piece', 'kg', 'g'] as const;
export type ProductUnitType = (typeof PRODUCT_UNIT_TYPES)[number];

export const SCALE_VALUE_TYPES = ['weight', 'price'] as const;
export type ScaleValueType = (typeof SCALE_VALUE_TYPES)[number];

export const STOCK_MOVEMENT_TYPES = [
  'sale',
  'purchase',
  'return',
  'adjustment',
  'void',
  'stocktake',
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STORE_SEQUENCE_TYPES = ['invoice', 'return_invoice'] as const;
export type StoreSequenceType = (typeof STORE_SEQUENCE_TYPES)[number];

export const SHIFT_STATUSES = ['open', 'closed'] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

export const SALE_STATUSES = [
  'completed',
  'voided',
  'partially_refunded',
  'refunded',
] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

export const SALE_PAYMENT_METHODS = [
  'cash',
  'card',
  'mixed',
  'credit',
] as const;
export type SalePaymentMethod = (typeof SALE_PAYMENT_METHODS)[number];

export const PAYMENT_METHODS = ['cash', 'card', 'credit'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
