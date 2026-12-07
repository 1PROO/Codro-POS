import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type {
  PaymentMethod,
  ProductSoldBy,
  ProductUnitType,
  SalePaymentMethod,
  SaleStatus,
  ScaleValueType,
  ShiftStatus,
  StockMovementType,
  StoreFeatureKey,
  StoreSequenceType,
  UserRole,
} from '@codro/shared';

function qtyScaleSql(col: AnyPgColumn): SQL {
  return sql`${col} = round(${col}, 3) AND abs(${col}) < 1000000000`;
}

export const stores = pgTable('stores', {
  id: uuid('id').defaultRandom().primaryKey(),
  nameAr: text('name_ar').notNull(),
  nameEn: text('name_en'),
  phone: text('phone'),
  address: text('address'),
  logoUrl: text('logo_url'),
  currency: text('currency').notNull().default('EGP'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    username: text('username').notNull(),
    fullName: text('full_name').notNull(),
    role: text('role').$type<UserRole>().notNull(),
    passwordHash: text('password_hash').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('users_store_id_id_unique').on(table.storeId, table.id),
    check(
      'users_role_check',
      sql`${table.role} IN ('owner', 'manager', 'cashier')`,
    ),
    uniqueIndex('users_store_username_active_idx')
      .on(table.storeId, table.username)
      .where(sql`${table.deletedAt} IS NULL`),
    index('users_store_active_idx').on(table.storeId, table.isActive),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    userId: uuid('user_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sessions_store_user_fk',
      columns: [table.storeId, table.userId],
      foreignColumns: [users.storeId, users.id],
    }),
    index('sessions_store_user_idx').on(table.storeId, table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    actorId: uuid('actor_id'),
    approverId: uuid('approver_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'audit_logs_store_actor_fk',
      columns: [table.storeId, table.actorId],
      foreignColumns: [users.storeId, users.id],
    }),
    foreignKey({
      name: 'audit_logs_store_approver_fk',
      columns: [table.storeId, table.approverId],
      foreignColumns: [users.storeId, users.id],
    }),
    index('audit_logs_store_created_at_idx').on(
      table.storeId,
      table.createdAt.desc(),
    ),
    index('audit_logs_store_entity_idx').on(
      table.storeId,
      table.entityType,
      table.entityId,
    ),
  ],
);

export const storeSettings = pgTable(
  'store_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .unique()
      .references(() => stores.id),
    allowNegativeStock: boolean('allow_negative_stock')
      .notNull()
      .default(false),
    defaultLowStockThreshold: numeric('default_low_stock_threshold')
      .notNull()
      .default('5.000'),
    maxCashierDiscountBps: integer('max_cashier_discount_bps')
      .notNull()
      .default(0),
    pricesIncludeVat: boolean('prices_include_vat').notNull().default(false),
    taxRegistrationNumber: text('tax_registration_number'),
    receiptHeaderAr: text('receipt_header_ar'),
    receiptFooterAr: text('receipt_footer_ar'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'store_settings_default_low_stock_threshold_check',
      sql`${table.defaultLowStockThreshold} >= 0 AND ${qtyScaleSql(table.defaultLowStockThreshold)}`,
    ),
    check(
      'store_settings_max_cashier_discount_bps_check',
      sql`${table.maxCashierDiscountBps} >= 0 AND ${table.maxCashierDiscountBps} <= 10000`,
    ),
  ],
);

export const storeFeatures = pgTable(
  'store_features',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    featureKey: text('feature_key').$type<StoreFeatureKey>().notNull(),
    enabled: boolean('enabled').notNull().default(false),
    enabledAt: timestamp('enabled_at', { withTimezone: true }),
    enabledBy: uuid('enabled_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'store_features_store_enabled_by_fk',
      columns: [table.storeId, table.enabledBy],
      foreignColumns: [users.storeId, users.id],
    }),
    unique('store_features_store_feature_key_unique').on(
      table.storeId,
      table.featureKey,
    ),
    check(
      'store_features_feature_key_check',
      sql`${table.featureKey} IN ('weighted_items','credit_sales','returns','suppliers_purchases','stocktake','price_checker','public_catalog','eta_receipt')`,
    ),
  ],
);

export const scaleBarcodeConfigs = pgTable(
  'scale_barcode_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    barcodeLength: integer('barcode_length').notNull().default(13),
    productCodeLength: integer('product_code_length').notNull(),
    valueType: text('value_type').$type<ScaleValueType>().notNull(),
    valueLength: integer('value_length').notNull(),
    valueDecimals: integer('value_decimals').notNull(),
    hasCheckDigit: boolean('has_check_digit').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'scale_barcode_configs_barcode_length_check',
      sql`${table.barcodeLength} >= 8`,
    ),
    check(
      'scale_barcode_configs_product_code_length_check',
      sql`${table.productCodeLength} > 0`,
    ),
    check(
      'scale_barcode_configs_value_type_check',
      sql`${table.valueType} IN ('weight', 'price')`,
    ),
    check(
      'scale_barcode_configs_value_length_check',
      sql`${table.valueLength} > 0`,
    ),
    check(
      'scale_barcode_configs_value_decimals_check',
      sql`${table.valueDecimals} >= 0 AND ${table.valueDecimals} <= 4`,
    ),
    uniqueIndex('scale_barcode_configs_store_prefix_active_idx')
      .on(table.storeId, table.prefix)
      .where(sql`${table.isActive} = true`),
  ],
);

export const posTerminals = pgTable(
  'pos_terminals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    name: text('name').notNull(),
    deviceCode: text('device_code').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('pos_terminals_store_id_id_unique').on(table.storeId, table.id),
    uniqueIndex('pos_terminals_store_device_code_active_idx')
      .on(table.storeId, table.deviceCode)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    nameAr: text('name_ar').notNull(),
    nameEn: text('name_en'),
    slug: text('slug').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('categories_store_id_id_unique').on(table.storeId, table.id),
    uniqueIndex('categories_store_slug_active_idx')
      .on(table.storeId, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    categoryId: uuid('category_id'),
    sku: text('sku').notNull(),
    nameAr: text('name_ar').notNull(),
    nameEn: text('name_en'),
    description: text('description'),
    images: jsonb('images').$type<string[]>().notNull().default([]),
    slug: text('slug').notNull(),
    isPublished: boolean('is_published').notNull().default(false),
    soldBy: text('sold_by').$type<ProductSoldBy>().notNull().default('unit'),
    unitType: text('unit_type')
      .$type<ProductUnitType>()
      .notNull()
      .default('piece'),
    costPricePiastres: bigint('cost_price_piastres', {
      mode: 'bigint',
    }).notNull(),
    sellingPricePiastres: bigint('selling_price_piastres', {
      mode: 'bigint',
    }).notNull(),
    trackInventory: boolean('track_inventory').notNull().default(true),
    lowStockThreshold: numeric('low_stock_threshold'),
    vatRateBps: integer('vat_rate_bps').notNull().default(0),
    itemCode: text('item_code'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'products_store_category_fk',
      columns: [table.storeId, table.categoryId],
      foreignColumns: [categories.storeId, categories.id],
    }),
    unique('products_store_id_id_unique').on(table.storeId, table.id),
    check('products_sold_by_check', sql`${table.soldBy} IN ('unit', 'weight')`),
    check(
      'products_unit_type_check',
      sql`${table.unitType} IN ('piece', 'kg', 'g')`,
    ),
    check(
      'products_cost_price_piastres_check',
      sql`${table.costPricePiastres} >= 0`,
    ),
    check(
      'products_selling_price_piastres_check',
      sql`${table.sellingPricePiastres} >= 0`,
    ),
    check(
      'products_low_stock_threshold_check',
      sql`${table.lowStockThreshold} IS NULL OR (${table.lowStockThreshold} >= 0 AND ${qtyScaleSql(table.lowStockThreshold)})`,
    ),
    check('products_vat_rate_bps_check', sql`${table.vatRateBps} >= 0`),
    uniqueIndex('products_store_sku_active_idx')
      .on(table.storeId, table.sku)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex('products_store_slug_active_idx')
      .on(table.storeId, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    index('products_store_published_active_idx')
      .on(table.storeId, table.isPublished)
      .where(sql`${table.deletedAt} IS NULL`),
    index('products_store_category_idx').on(table.storeId, table.categoryId),
  ],
);

export const productBarcodes = pgTable(
  'product_barcodes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    productId: uuid('product_id').notNull(),
    barcode: text('barcode').notNull(),
    packQuantity: numeric('pack_quantity').notNull().default('1.000'),
    isPrimary: boolean('is_primary').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'product_barcodes_store_product_fk',
      columns: [table.storeId, table.productId],
      foreignColumns: [products.storeId, products.id],
    }),
    check(
      'product_barcodes_pack_quantity_check',
      sql`${table.packQuantity} > 0 AND ${qtyScaleSql(table.packQuantity)}`,
    ),
    uniqueIndex('product_barcodes_store_barcode_active_idx')
      .on(table.storeId, table.barcode)
      .where(sql`${table.deletedAt} IS NULL`),
    index('product_barcodes_store_product_idx').on(
      table.storeId,
      table.productId,
    ),
  ],
);

export const stockLevels = pgTable(
  'stock_levels',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    productId: uuid('product_id').notNull(),
    quantity: numeric('quantity').notNull().default('0.000'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'stock_levels_store_product_fk',
      columns: [table.storeId, table.productId],
      foreignColumns: [products.storeId, products.id],
    }),
    unique('stock_levels_store_product_unique').on(
      table.storeId,
      table.productId,
    ),
    check('stock_levels_quantity_check', qtyScaleSql(table.quantity)),
  ],
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    productId: uuid('product_id').notNull(),
    movementType: text('movement_type').$type<StockMovementType>().notNull(),
    quantityDelta: numeric('quantity_delta').notNull(),
    quantityBefore: numeric('quantity_before').notNull(),
    quantityAfter: numeric('quantity_after').notNull(),
    unitCostPiastres: bigint('unit_cost_piastres', { mode: 'bigint' }),
    referenceType: text('reference_type').notNull(),
    referenceId: uuid('reference_id').notNull(),
    reason: text('reason'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'stock_movements_store_product_fk',
      columns: [table.storeId, table.productId],
      foreignColumns: [products.storeId, products.id],
    }),
    foreignKey({
      name: 'stock_movements_store_created_by_fk',
      columns: [table.storeId, table.createdBy],
      foreignColumns: [users.storeId, users.id],
    }),
    check(
      'stock_movements_movement_type_check',
      sql`${table.movementType} IN ('sale','purchase','return','adjustment','void','stocktake')`,
    ),
    check(
      'stock_movements_quantity_delta_check',
      qtyScaleSql(table.quantityDelta),
    ),
    check(
      'stock_movements_quantity_before_check',
      qtyScaleSql(table.quantityBefore),
    ),
    check(
      'stock_movements_quantity_after_check',
      qtyScaleSql(table.quantityAfter),
    ),
    check(
      'stock_movements_unit_cost_piastres_check',
      sql`${table.unitCostPiastres} IS NULL OR ${table.unitCostPiastres} >= 0`,
    ),
    index('stock_movements_store_product_created_at_idx').on(
      table.storeId,
      table.productId,
      table.createdAt.desc(),
    ),
    index('stock_movements_store_reference_idx').on(
      table.storeId,
      table.referenceType,
      table.referenceId,
    ),
  ],
);

export const storeSequences = pgTable(
  'store_sequences',
  {
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    sequenceType: text('sequence_type').$type<StoreSequenceType>().notNull(),
    lastValue: bigint('last_value', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.storeId, table.sequenceType] }),
    check(
      'store_sequences_sequence_type_check',
      sql`${table.sequenceType} IN ('invoice', 'return_invoice')`,
    ),
    check('store_sequences_last_value_check', sql`${table.lastValue} >= 0`),
  ],
);

export const shifts = pgTable(
  'shifts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    terminalId: uuid('terminal_id'),
    cashierId: uuid('cashier_id').notNull(),
    status: text('status').$type<ShiftStatus>().notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    openingCashPiastres: bigint('opening_cash_piastres', {
      mode: 'bigint',
    }).notNull(),
    expectedCashPiastres: bigint('expected_cash_piastres', { mode: 'bigint' }),
    countedCashPiastres: bigint('counted_cash_piastres', { mode: 'bigint' }),
    cashDifferencePiastres: bigint('cash_difference_piastres', {
      mode: 'bigint',
    }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'shifts_store_terminal_fk',
      columns: [table.storeId, table.terminalId],
      foreignColumns: [posTerminals.storeId, posTerminals.id],
    }),
    foreignKey({
      name: 'shifts_store_cashier_fk',
      columns: [table.storeId, table.cashierId],
      foreignColumns: [users.storeId, users.id],
    }),
    unique('shifts_store_id_id_unique').on(table.storeId, table.id),
    check('shifts_status_check', sql`${table.status} IN ('open', 'closed')`),
    check(
      'shifts_opening_cash_piastres_check',
      sql`${table.openingCashPiastres} >= 0`,
    ),
    check(
      'shifts_counted_cash_piastres_check',
      sql`${table.countedCashPiastres} IS NULL OR ${table.countedCashPiastres} >= 0`,
    ),
    uniqueIndex('shifts_store_cashier_open_idx')
      .on(table.storeId, table.cashierId)
      .where(sql`${table.status} = 'open'`),
    index('shifts_store_opened_at_idx').on(
      table.storeId,
      table.openedAt.desc(),
    ),
  ],
);

export const sales = pgTable(
  'sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    shiftId: uuid('shift_id').notNull(),
    terminalId: uuid('terminal_id'),
    cashierId: uuid('cashier_id').notNull(),
    invoiceNumber: bigint('invoice_number', { mode: 'bigint' }).notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    idempotencyPayloadHash: text('idempotency_payload_hash'),
    status: text('status').$type<SaleStatus>().notNull(),
    paymentMethod: text('payment_method').$type<SalePaymentMethod>().notNull(),
    subtotalPiastres: bigint('subtotal_piastres', { mode: 'bigint' }).notNull(),
    discountPiastres: bigint('discount_piastres', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    vatTotalPiastres: bigint('vat_total_piastres', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    totalPiastres: bigint('total_piastres', { mode: 'bigint' }).notNull(),
    paidPiastres: bigint('paid_piastres', { mode: 'bigint' }).notNull(),
    changePiastres: bigint('change_piastres', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    totalCostPiastres: bigint('total_cost_piastres', {
      mode: 'bigint',
    }).notNull(),
    grossProfitPiastres: bigint('gross_profit_piastres', {
      mode: 'bigint',
    }).notNull(),
    voidedBy: uuid('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sales_store_shift_fk',
      columns: [table.storeId, table.shiftId],
      foreignColumns: [shifts.storeId, shifts.id],
    }),
    foreignKey({
      name: 'sales_store_terminal_fk',
      columns: [table.storeId, table.terminalId],
      foreignColumns: [posTerminals.storeId, posTerminals.id],
    }),
    foreignKey({
      name: 'sales_store_cashier_fk',
      columns: [table.storeId, table.cashierId],
      foreignColumns: [users.storeId, users.id],
    }),
    foreignKey({
      name: 'sales_store_voided_by_fk',
      columns: [table.storeId, table.voidedBy],
      foreignColumns: [users.storeId, users.id],
    }),
    unique('sales_store_id_id_unique').on(table.storeId, table.id),
    check('sales_invoice_number_check', sql`${table.invoiceNumber} > 0`),
    check(
      'sales_status_check',
      sql`${table.status} IN ('completed','voided','partially_refunded','refunded')`,
    ),
    check(
      'sales_payment_method_check',
      sql`${table.paymentMethod} IN ('cash','card','mixed','credit')`,
    ),
    check('sales_subtotal_piastres_check', sql`${table.subtotalPiastres} >= 0`),
    check('sales_discount_piastres_check', sql`${table.discountPiastres} >= 0`),
    check(
      'sales_vat_total_piastres_check',
      sql`${table.vatTotalPiastres} >= 0`,
    ),
    check('sales_total_piastres_check', sql`${table.totalPiastres} >= 0`),
    check('sales_paid_piastres_check', sql`${table.paidPiastres} >= 0`),
    check('sales_change_piastres_check', sql`${table.changePiastres} >= 0`),
    check(
      'sales_total_cost_piastres_check',
      sql`${table.totalCostPiastres} >= 0`,
    ),
    uniqueIndex('sales_store_invoice_number_idx').on(
      table.storeId,
      table.invoiceNumber,
    ),
    uniqueIndex('sales_store_idempotency_key_idx').on(
      table.storeId,
      table.idempotencyKey,
    ),
    index('sales_store_cashier_created_at_idx').on(
      table.storeId,
      table.cashierId,
      table.createdAt.desc(),
    ),
    index('sales_store_shift_idx').on(table.storeId, table.shiftId),
  ],
);

export const saleItems = pgTable(
  'sale_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    saleId: uuid('sale_id').notNull(),
    productId: uuid('product_id').notNull(),
    productNameSnapshotAr: text('product_name_snapshot_ar').notNull(),
    barcodeSnapshot: text('barcode_snapshot'),
    quantity: numeric('quantity').notNull(),
    unitPricePiastres: bigint('unit_price_piastres', {
      mode: 'bigint',
    }).notNull(),
    unitCostPiastres: bigint('unit_cost_piastres', {
      mode: 'bigint',
    }).notNull(),
    discountPiastres: bigint('discount_piastres', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    vatRateBps: integer('vat_rate_bps').notNull().default(0),
    vatAmountPiastres: bigint('vat_amount_piastres', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    lineTotalPiastres: bigint('line_total_piastres', {
      mode: 'bigint',
    }).notNull(),
    lineCostPiastres: bigint('line_cost_piastres', {
      mode: 'bigint',
    }).notNull(),
    lineProfitPiastres: bigint('line_profit_piastres', {
      mode: 'bigint',
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sale_items_store_sale_fk',
      columns: [table.storeId, table.saleId],
      foreignColumns: [sales.storeId, sales.id],
    }),
    foreignKey({
      name: 'sale_items_store_product_fk',
      columns: [table.storeId, table.productId],
      foreignColumns: [products.storeId, products.id],
    }),
    unique('sale_items_store_id_id_unique').on(table.storeId, table.id),
    check(
      'sale_items_quantity_check',
      sql`${table.quantity} > 0 AND ${qtyScaleSql(table.quantity)}`,
    ),
    check(
      'sale_items_unit_price_piastres_check',
      sql`${table.unitPricePiastres} >= 0`,
    ),
    check(
      'sale_items_unit_cost_piastres_check',
      sql`${table.unitCostPiastres} >= 0`,
    ),
    check(
      'sale_items_discount_piastres_check',
      sql`${table.discountPiastres} >= 0`,
    ),
    check('sale_items_vat_rate_bps_check', sql`${table.vatRateBps} >= 0`),
    check(
      'sale_items_vat_amount_piastres_check',
      sql`${table.vatAmountPiastres} >= 0`,
    ),
    check(
      'sale_items_line_total_piastres_check',
      sql`${table.lineTotalPiastres} >= 0`,
    ),
    check(
      'sale_items_line_cost_piastres_check',
      sql`${table.lineCostPiastres} >= 0`,
    ),
    index('sale_items_store_sale_idx').on(table.storeId, table.saleId),
  ],
);

export const salePayments = pgTable(
  'sale_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id),
    saleId: uuid('sale_id').notNull(),
    method: text('method').$type<PaymentMethod>().notNull(),
    amountPiastres: bigint('amount_piastres', { mode: 'bigint' }).notNull(),
    reference: text('reference'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'sale_payments_store_sale_fk',
      columns: [table.storeId, table.saleId],
      foreignColumns: [sales.storeId, sales.id],
    }),
    check(
      'sale_payments_method_check',
      sql`${table.method} IN ('cash', 'card', 'credit')`,
    ),
    check(
      'sale_payments_amount_piastres_check',
      sql`${table.amountPiastres} > 0`,
    ),
    index('sale_payments_store_sale_idx').on(table.storeId, table.saleId),
  ],
);

export type StoreRow = typeof stores.$inferSelect;
export type NewStoreRow = typeof stores.$inferInsert;
export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type NewAuditLogRow = typeof auditLogs.$inferInsert;
export type StoreSettingsRow = typeof storeSettings.$inferSelect;
export type NewStoreSettingsRow = typeof storeSettings.$inferInsert;
export type StoreFeatureRow = typeof storeFeatures.$inferSelect;
export type NewStoreFeatureRow = typeof storeFeatures.$inferInsert;
export type ScaleBarcodeConfigRow = typeof scaleBarcodeConfigs.$inferSelect;
export type NewScaleBarcodeConfigRow = typeof scaleBarcodeConfigs.$inferInsert;
export type PosTerminalRow = typeof posTerminals.$inferSelect;
export type NewPosTerminalRow = typeof posTerminals.$inferInsert;
export type CategoryRow = typeof categories.$inferSelect;
export type NewCategoryRow = typeof categories.$inferInsert;
export type ProductRow = typeof products.$inferSelect;
export type NewProductRow = typeof products.$inferInsert;
export type ProductBarcodeRow = typeof productBarcodes.$inferSelect;
export type NewProductBarcodeRow = typeof productBarcodes.$inferInsert;
export type StockLevelRow = typeof stockLevels.$inferSelect;
export type NewStockLevelRow = typeof stockLevels.$inferInsert;
export type StockMovementRow = typeof stockMovements.$inferSelect;
export type NewStockMovementRow = typeof stockMovements.$inferInsert;
export type StoreSequenceRow = typeof storeSequences.$inferSelect;
export type NewStoreSequenceRow = typeof storeSequences.$inferInsert;
export type ShiftRow = typeof shifts.$inferSelect;
export type NewShiftRow = typeof shifts.$inferInsert;
export type SaleRow = typeof sales.$inferSelect;
export type NewSaleRow = typeof sales.$inferInsert;
export type SaleItemRow = typeof saleItems.$inferSelect;
export type NewSaleItemRow = typeof saleItems.$inferInsert;
export type SalePaymentRow = typeof salePayments.$inferSelect;
export type NewSalePaymentRow = typeof salePayments.$inferInsert;
