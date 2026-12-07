# Codro POS — Data Model & Concurrency Guarantees

**Database:** PostgreSQL 16+ with Drizzle ORM  
**Money Rule:** All monetary amounts in integer piastres (`BIGINT`, `100 piastres = 1 EGP`), currency `EGP`. Never floats.  
**Quantity Rule:** All stock quantities, movement deltas, sale line quantities, and low-stock thresholds use `NUMERIC` (without a scale typmod) + `CHECK (col = round(col, 3) AND abs(col) < 1000000000)` (exact fixed-point, up to 3 decimal places; PostgreSQL rejects 4+ decimal inputs with check violation instead of silently rounding). Compute in TypeScript using exact milli-units (`bigint`) — never floats. Because PostgreSQL returns canonical numeric text (e.g., `"1"` instead of `"1.000"`), code and tests must compare quantities via `parseQuantityToMilli` / `formatMilli`.  
**Multi-Tenancy Rule:** Every child table includes `store_id UUID NOT NULL REFERENCES stores(id)`. Parent store-scoped tables (`users`, `pos_terminals`, `categories`, `products`, `shifts`, `sales`, `sale_items`) declare `UNIQUE (store_id, id)`, and child tables enforce composite foreign keys `(store_id, parent_id)` so cross-store links are structurally impossible. All composite indexes start with `store_id`.  
**Deletion & Immutability Rule:** Soft delete only (`deleted_at TIMESTAMPTZ NULL`) on business entities (`users`, `pos_terminals`, `categories`, `products`, `product_barcodes`, `sales`, `customers`, `suppliers`). Database `BEFORE UPDATE OR DELETE` triggers enforce append-only immutability on `audit_logs`, `stock_movements`, `sale_items`, and `sale_payments`; `sales` rejects `DELETE` and restricts `UPDATE` strictly to `status`, `voided_by`, `voided_at`, `void_reason`, and `deleted_at`.

---

## 1. Entity-Relationship Overview

```mermaid
erDiagram
    stores ||--|| store_settings : "has"
    stores ||--o{ store_features : "configures"
    stores ||--o{ scale_barcode_configs : "parses_scales"
    stores ||--o{ users : "employs"
    stores ||--o{ pos_terminals : "operates"
    stores ||--o{ categories : "organizes"
    stores ||--o{ products : "stocks"
    stores ||--o{ store_sequences : "numbers"
    users ||--o{ sessions : "authenticates"
    users ||--o{ shifts : "works"
    pos_terminals ||--o{ shifts : "hosts"
    categories ||--o{ products : "contains"
    products ||--o{ product_barcodes : "scanned_by"
    products ||--|| stock_levels : "tracks"
    products ||--o{ stock_movements : "logs"
    shifts ||--o{ sales : "records"
    sales ||--|{ sale_items : "contains"
    sales ||--|{ sale_payments : "paid_by"
    products ||--o{ sale_items : "referenced_in"
    stores ||--o{ audit_logs : "audits"
```

---

## 2. Core Tables (Phases 1–6)

### 2.1 `stores`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK, `DEFAULT gen_random_uuid()` |
| `name_ar` | `TEXT` | `NOT NULL` |
| `name_en` | `TEXT` | `NULL` |
| `phone` | `TEXT` | `NULL` |
| `address` | `TEXT` | `NULL` |
| `logo_url` | `TEXT` | `NULL` (local asset path for receipt bitmap) |
| `currency` | `TEXT` | `NOT NULL DEFAULT 'EGP'` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

### 2.2 `store_settings`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK |
| `store_id` | `UUID` | `NOT NULL UNIQUE REFERENCES stores(id)` |
| `allow_negative_stock` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `default_low_stock_threshold` | `NUMERIC` | `NOT NULL DEFAULT 5.000 CHECK (>= 0 AND col = round(col, 3) AND abs(col) < 1000000000)` |
| `max_cashier_discount_bps` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK >= 0 AND <= 10000` |
| `prices_include_vat` | `BOOLEAN` | `NOT NULL DEFAULT false` *(v1 hook)* |
| `tax_registration_number` | `TEXT` | `NULL` *(optional v1 hook)* |
| `receipt_header_ar` | `TEXT` | `NULL` |
| `receipt_footer_ar` | `TEXT` | `NULL` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

*(Note: `eta_enabled` lives solely in `store_features` under `feature_key = 'eta_receipt'` so there is one source of truth for feature toggles.)*

### 2.3 `store_features` (Per-Store Feature Toggles)
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK |
| `store_id` | `UUID` | `NOT NULL REFERENCES stores(id)` |
| `feature_key` | `TEXT` | `NOT NULL CHECK IN ('weighted_items','credit_sales','returns','suppliers_purchases','stocktake','price_checker','public_catalog','eta_receipt')` |
| `enabled` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `enabled_at` | `TIMESTAMPTZ` | `NULL` |
| `enabled_by` | `UUID` | `NULL`, composite FK `(store_id, enabled_by) REFERENCES users(store_id, id)` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

- **Constraint:** `UNIQUE (store_id, feature_key)`.
- **Core features (never toggled, always ON):** `sales`, `shifts`, `products`, `stock`, `reports`, `receipts`.
- **Default values for a new store:**
  - `false` (off until owner enables): `weighted_items`, `credit_sales`, `price_checker`, `public_catalog`, `eta_receipt`.
  - `true` (on when feature ships, owner can disable): `returns`, `suppliers_purchases`, `stocktake`.
- **Governance:** Only `owner` may mutate `store_features`; every change writes an `audit_logs` row. Phase 10 licensing may also lock paid features server-side. Data model tables for all features always exist; toggles control server-side behavior (`403 FEATURE_DISABLED` when off).

### 2.4 `scale_barcode_configs` (Per-Store Weighted Scale Formats)
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK |
| `store_id` | `UUID` | `NOT NULL REFERENCES stores(id)` |
| `name` | `TEXT` | `NOT NULL` (e.g., `"Deli Scale A"`) |
| `prefix` | `TEXT` | `NOT NULL` (e.g., `"20"`, `"21"`) |
| `barcode_length` | `INTEGER` | `NOT NULL DEFAULT 13 CHECK >= 8` |
| `product_code_length` | `INTEGER` | `NOT NULL CHECK > 0` |
| `value_type` | `TEXT` | `NOT NULL CHECK IN ('weight','price')` |
| `value_length` | `INTEGER` | `NOT NULL CHECK > 0` |
| `value_decimals` | `INTEGER` | `NOT NULL CHECK >= 0 AND <= 4` |
| `has_check_digit` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

- **Index:** `UNIQUE (store_id, prefix) WHERE is_active = true`.
- **Supported weighted entry modes (when `weighted_items` toggle is enabled):**
  - **(a) Scan scale-printed label:** POS matches barcode prefix against active `scale_barcode_configs`, extracts `product_code` + encoded weight (or encoded price -> derived quantity or exact line price), and applies check-digit validation when `has_check_digit = true`.
  - **(b) Manual weight entry:** Cashier scans/selects a `sold_by = 'weight'` product and types the decimal weight (up to 3 decimals, e.g., `0.350` kg).

### 2.5 `users` & `sessions`
- **`users`**: `id (PK)`, `store_id (FK)`, `username (TEXT NOT NULL)`, `full_name (TEXT NOT NULL)`, `role (TEXT CHECK IN ('owner','manager','cashier'))`, `password_hash (TEXT NOT NULL)`, `is_active (BOOLEAN DEFAULT true)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
  - **Constraints & Indexes:** `UNIQUE (store_id, id)`, `UNIQUE (store_id, username) WHERE deleted_at IS NULL`, `INDEX (store_id, is_active)`.
- **`sessions`**: `id (PK)`, `store_id (FK)`, `user_id (UUID NOT NULL)`, `token_hash (TEXT NOT NULL UNIQUE)`, `expires_at (TIMESTAMPTZ NOT NULL)`, `revoked_at (TIMESTAMPTZ NULL)`, `ip_address (TEXT)`, `user_agent (TEXT)`, `created_at`.
  - **Constraints & Indexes:** Composite FK `(store_id, user_id) REFERENCES users(store_id, id)`, `INDEX (store_id, user_id)`, `INDEX (expires_at)`.

### 2.6 `pos_terminals`
- `id (PK)`, `store_id (FK)`, `name (TEXT NOT NULL)`, `device_code (TEXT NOT NULL)`, `is_active (BOOLEAN DEFAULT true)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
- **Constraints & Indexes:** `UNIQUE (store_id, id)`, `UNIQUE (store_id, device_code) WHERE deleted_at IS NULL`.

### 2.7 `categories`
- `id (PK)`, `store_id (FK)`, `name_ar (TEXT NOT NULL)`, `name_en (TEXT NULL)`, `slug (TEXT NOT NULL)`, `sort_order (INTEGER DEFAULT 0)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
- **Constraints & Indexes:** `UNIQUE (store_id, id)`, `UNIQUE (store_id, slug) WHERE deleted_at IS NULL`.

### 2.8 `products`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK |
| `store_id` | `UUID` | `NOT NULL REFERENCES stores(id)` |
| `category_id` | `UUID` | `NULL`, composite FK `(store_id, category_id) REFERENCES categories(store_id, id)` |
| `sku` | `TEXT` | `NOT NULL` *(also matched by scale `product_code`)* |
| `name_ar` | `TEXT` | `NOT NULL` |
| `name_en` | `TEXT` | `NULL` |
| `description` | `TEXT` | `NULL` *(public catalog field)* |
| `images` | `JSONB` | `NOT NULL DEFAULT '[]'` *(public catalog URLs)* |
| `slug` | `TEXT` | `NOT NULL` *(public catalog field)* |
| `is_published` | `BOOLEAN` | `NOT NULL DEFAULT false` *(public catalog gate)* |
| `sold_by` | `TEXT` | `NOT NULL DEFAULT 'unit' CHECK IN ('unit','weight')` |
| `unit_type` | `TEXT` | `NOT NULL DEFAULT 'piece' CHECK IN ('piece','kg','g')` |
| `cost_price_piastres` | `BIGINT` | `NOT NULL CHECK >= 0` *(per `unit_type`; owner/manager only)* |
| `selling_price_piastres` | `BIGINT` | `NOT NULL CHECK >= 0` *(per `unit_type`)* |
| `track_inventory` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `low_stock_threshold` | `NUMERIC` | `NULL CHECK (IS NULL OR (>= 0 AND col = round(col, 3) AND abs(col) < 1000000000))` |
| `vat_rate_bps` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK >= 0` *(future tax hook, 0 in v1)* |
| `item_code` | `TEXT` | `NULL` *(optional future GS1/EGS hook)* |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

- **Constraints & Indexes:** `UNIQUE (store_id, id)`, `UNIQUE (store_id, sku) WHERE deleted_at IS NULL`, `UNIQUE (store_id, slug) WHERE deleted_at IS NULL`, `INDEX (store_id, is_published) WHERE deleted_at IS NULL`, `INDEX (store_id, category_id)`.

### 2.9 `product_barcodes`
- `id (PK)`, `store_id (FK)`, `product_id (UUID NOT NULL)`, `barcode (TEXT NOT NULL)`, `pack_quantity (NUMERIC NOT NULL DEFAULT 1.000 CHECK > 0 AND 3-decimal scale)`, `is_primary (BOOLEAN DEFAULT false)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`.
- **Constraints & Indexes:** Composite FK `(store_id, product_id) REFERENCES products(store_id, id)`, B-tree `UNIQUE (store_id, barcode) WHERE deleted_at IS NULL`, `INDEX (store_id, product_id)`.

### 2.10 `stock_levels` & `stock_movements`
- **`stock_levels`**: `id (PK)`, `store_id (FK)`, `product_id (UUID NOT NULL)`, `quantity (NUMERIC NOT NULL DEFAULT 0.000 CHECK 3-decimal scale)`, `updated_at`.
  - **Constraints & Index:** Composite FK `(store_id, product_id) REFERENCES products(store_id, id)`, `UNIQUE (store_id, product_id)`.
- **`stock_movements`**: `id (PK)`, `store_id (FK)`, `product_id (UUID NOT NULL)`, `movement_type (TEXT CHECK IN ('sale','purchase','return','adjustment','void','stocktake'))`, `quantity_delta (NUMERIC NOT NULL CHECK 3-decimal scale)`, `quantity_before (NUMERIC NOT NULL CHECK 3-decimal scale)`, `quantity_after (NUMERIC NOT NULL CHECK 3-decimal scale)`, `unit_cost_piastres (BIGINT NULL CHECK >= 0)`, `reference_type (TEXT NOT NULL)`, `reference_id (UUID NOT NULL)`, `reason (TEXT NULL)`, `created_by (UUID NOT NULL)`, `created_at`.
  - **Constraints, Indexes & Trigger:** Composite FKs `(store_id, product_id) REFERENCES products(store_id, id)` and `(store_id, created_by) REFERENCES users(store_id, id)`; `INDEX (store_id, product_id, created_at DESC)`, `INDEX (store_id, reference_type, reference_id)`; append-only trigger rejects `UPDATE` and `DELETE`.

### 2.11 `store_sequences` (Gap-Free Invoice Numbering)
- `store_id (UUID NOT NULL REFERENCES stores(id))`, `sequence_type (TEXT NOT NULL CHECK IN ('invoice','return_invoice'))`, `last_value (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `updated_at`.
- **PK:** `(store_id, sequence_type)`.

### 2.12 `shifts`
- `id (PK)`, `store_id (FK)`, `terminal_id (UUID NULL)`, `cashier_id (UUID NOT NULL)`, `status (TEXT CHECK IN ('open','closed'))`, `opened_at`, `closed_at (NULL)`, `opening_cash_piastres (BIGINT >= 0)`, `expected_cash_piastres (BIGINT NULL)`, `counted_cash_piastres (BIGINT NULL CHECK >= 0)`, `cash_difference_piastres (BIGINT NULL)`, `notes (TEXT NULL)`, `created_at`.
- **Constraints & Indexes:** `UNIQUE (store_id, id)`, composite FKs `(store_id, terminal_id) REFERENCES pos_terminals(store_id, id)` and `(store_id, cashier_id) REFERENCES users(store_id, id)`, `UNIQUE (store_id, cashier_id) WHERE status = 'open'`, `INDEX (store_id, opened_at DESC)`.

### 2.13 `sales`, `sale_items`, `sale_payments`
- **`sales`**: `id (PK)`, `store_id (FK)`, `shift_id (UUID NOT NULL)`, `terminal_id (UUID NULL)`, `cashier_id (UUID NOT NULL)`, `invoice_number (BIGINT NOT NULL CHECK > 0)`, `idempotency_key (TEXT NOT NULL)`, `status (TEXT CHECK IN ('completed','voided','partially_refunded','refunded'))`, `payment_method (TEXT CHECK IN ('cash','card','mixed','credit'))`, `subtotal_piastres (BIGINT >= 0)`, `discount_piastres (BIGINT >= 0)`, `vat_total_piastres (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `total_piastres (BIGINT >= 0)`, `paid_piastres (BIGINT >= 0)`, `change_piastres (BIGINT >= 0)`, `total_cost_piastres (BIGINT >= 0)`, `gross_profit_piastres (BIGINT NOT NULL)`, `voided_by (UUID NULL)`, `voided_at (TIMESTAMPTZ NULL)`, `void_reason (TEXT NULL)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`.
  - **Constraints, Indexes & Trigger:** `UNIQUE (store_id, id)`, composite FKs `(store_id, shift_id)`, `(store_id, terminal_id)`, `(store_id, cashier_id)`, `(store_id, voided_by)`, `UNIQUE (store_id, invoice_number)`, `UNIQUE (store_id, idempotency_key)`, `INDEX (store_id, cashier_id, created_at DESC)`, `INDEX (store_id, shift_id)`; trigger rejects `DELETE` and allows `UPDATE` only on `status`, `voided_by`, `voided_at`, `void_reason`, `deleted_at`.
- **`sale_items`**: `id (PK)`, `store_id (FK)`, `sale_id (UUID NOT NULL)`, `product_id (UUID NOT NULL)`, `product_name_snapshot_ar (TEXT NOT NULL)`, `barcode_snapshot (TEXT NULL)`, `quantity (NUMERIC NOT NULL CHECK > 0 AND 3-decimal scale)`, `unit_price_piastres (BIGINT NOT NULL CHECK >= 0)`, `unit_cost_piastres (BIGINT NOT NULL CHECK >= 0)`, `discount_piastres (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `vat_rate_bps (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `vat_amount_piastres (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `line_total_piastres (BIGINT NOT NULL CHECK >= 0)`, `line_cost_piastres (BIGINT NOT NULL CHECK >= 0)`, `line_profit_piastres (BIGINT NOT NULL)`, `created_at`.
  - **Constraints, Index & Trigger:** `UNIQUE (store_id, id)`, composite FKs `(store_id, sale_id) REFERENCES sales(store_id, id)` and `(store_id, product_id) REFERENCES products(store_id, id)`, `INDEX (store_id, sale_id)`; append-only trigger rejects `UPDATE` and `DELETE`. *(Server Zod enforces integer quantity when `product.sold_by = 'unit'`.)*
- **`sale_payments`**: `id (PK)`, `store_id (FK)`, `sale_id (UUID NOT NULL)`, `method (TEXT CHECK IN ('cash','card','credit'))`, `amount_piastres (BIGINT NOT NULL CHECK > 0)`, `reference (TEXT NULL)`, `created_at`.
  - **Constraints, Index & Trigger:** Composite FK `(store_id, sale_id) REFERENCES sales(store_id, id)`, `INDEX (store_id, sale_id)`; append-only trigger rejects `UPDATE` and `DELETE`.

### 2.14 `audit_logs`
- `id (PK)`, `store_id (FK)`, `actor_id (UUID NULL)`, `approver_id (UUID NULL)`, `action (TEXT NOT NULL)`, `entity_type (TEXT NOT NULL)`, `entity_id (UUID NOT NULL)`, `metadata (JSONB NOT NULL DEFAULT '{}')`, `ip_address (TEXT NULL)`, `created_at`.
  - *(Note: `actor_id` is nullable so unauthenticated events such as failed logins for unknown usernames can still be audited.)*
- **Constraints, Indexes & Trigger:** Composite FKs `(store_id, actor_id)` and `(store_id, approver_id)` referencing `users(store_id, id)`; `INDEX (store_id, created_at DESC)`, `INDEX (store_id, entity_type, entity_id)`; append-only trigger rejects `UPDATE` and `DELETE`.

---

## 3. Future-Phase Tables (Built in Phases 7, 8, and 12)

*(Note: No ETA chaining columns or ETA queue tables are included in this model.)*

- **Phase 7 (`returns` toggle):** `sale_returns` (`store_id`, `original_sale_id`, `return_invoice_number`, `idempotency_key`, `approved_by`, `total_refund_piastres`), `sale_return_items` (`store_id`, `sale_return_id`, `sale_item_id`, `quantity NUMERIC` with 3-decimal `CHECK`, `refund_amount_piastres`).
- **Phase 8 (`suppliers_purchases`, `credit_sales`, `stocktake` toggles):** `suppliers`, `purchases`, `purchase_items`, `customers` (`credit_limit_piastres`), `customer_ledger` (credit `آجل` balance entries inside locked transactions).
- **Phase 12 (`public_catalog` toggle):** `sync_outbox` (`store_id`, `event_id`, `entity_type`, `entity_id`, `payload`, `synced_at`), `store_api_keys` (`store_id`, `key_hash`, `revoked_at`).

---

## 4. Shared Price & Line-Total Rounding Functions

### 4.1 Single Selling-Price Function
All price lookups (POS cart, Phase 11 Price Checker, Phase 12 Cloud Sync) call one shared server function:
```ts
getCurrentPrice(productId: string, storeId: string, db: DbOrTx): Promise<{
  sellingPricePiastres: bigint;
  vatRateBps: number;
  unitType: 'piece' | 'kg' | 'g';
}>
```
*(API boundary rule: converting `bigint` monetary fields to JSON must go through ONE checked helper that throws if the value exceeds `Number.MAX_SAFE_INTEGER`. Exact JSON money format is decided in Phase 3.)*

### 4.2 Single Line-Total Rounding Rule (Half-Up to Whole Piastres)
Every line total and line cost calculation (POS checkout, weighted items, returns, EOD checks) uses **one shared pure function** in `packages/shared` using integer `bigint` milli-units (`quantityMilli = round(qty * 1000)` parsed strictly from decimal string, zero floats):

```ts
export function calculateLineTotalPiastres(
  quantityMilli: bigint,
  unitPricePiastres: bigint
): bigint {
  // Half-up rounding to whole piastres: floor((qty_milli * price + 500) / 1000)
  return (quantityMilli * unitPricePiastres + 500n) / 1000n;
}
```
- **Example:** `0.335` kg (`335n` milli-kg) × `12500n` piastres/kg (`125.00 EGP`) = `(4_187_500n + 500n) / 1000n = 4188n` piastres (`41.88 EGP`).
- **Line cost:** Uses the exact same formula with `unitCostPiastres`, and `line_profit_piastres = line_total_piastres - line_discount_piastres - line_cost_piastres`.

---

## 5. Hard-Requirement Mechanisms, Lock Order & Test Specifications

### 5.1 Exact Lock Order & Concurrent Stock Locking (`createSale`)
Inside a single PostgreSQL `BEGIN` transaction, `createSale()` acquires locks strictly in this order:
1. **Advisory transaction lock FIRST (Idempotency):**
   ```sql
   SELECT pg_advisory_xact_lock(hashtextextended($storeId::text || ':' || $idempotencyKey, 0));
   ```
   *(Automatically released on `COMMIT`/`ROLLBACK`. Serializes duplicate requests carrying the same `(store_id, idempotency_key)` before any stock or sequence lock is taken.)*
2. **Idempotency lookup SECOND:**
   ```sql
   SELECT * FROM sales WHERE store_id = $1 AND idempotency_key = $2;
   ```
   If found, `COMMIT` immediately and return the existing sale + items without touching stock or `store_sequences`.
3. **Stock row lock THIRD (deterministic order prevents deadlocks):**
   Deduplicate and sort `product_id`s ascending (`ORDER BY product_id ASC`), then lock:
   ```sql
   SELECT product_id, quantity
   FROM stock_levels
   WHERE store_id = $1 AND product_id = ANY($2)
   ORDER BY product_id ASC
   FOR UPDATE;
   ```
   Verify `quantity >= requestedQty` for every `track_inventory = true` item (unless `store_settings.allow_negative_stock = true`). If insufficient, `ROLLBACK` and return `409 INSUFFICIENT_STOCK`.
4. **Sequence lock FOURTH (gap-free invoice number):**
   ```sql
   SELECT last_value FROM store_sequences
   WHERE store_id = $1 AND sequence_type = 'invoice'
   FOR UPDATE;
   ```
   Increment `last_value` by `1` and update `store_sequences`.
5. **Write & Commit:** Insert `sales`, `sale_items`, `sale_payments`, update `stock_levels`, insert `stock_movements`, and `COMMIT`.

**Required Concurrency Tests (Vitest — two independent DB connections):**
- **Unit last-item race:** Seed `quantity = '1.000'`. Fire `Promise.allSettled([saleA, saleB])` with distinct `idempotency_key`s each buying `1`. Assert: **1 fulfilled (`201`), 1 rejected (`409 INSUFFICIENT_STOCK`)**, final `formatMilli(parseQuantityToMilli(stock_levels.quantity)) === '0.000'` (i.e. `parseQuantityToMilli(...) === 0n`), `COUNT(sales) === 1`, `COUNT(stock_movements) === 1`.
- **Fractional stock race:** Seed weighted product (`sold_by = 'weight'`, `unit_type = 'kg'`) with `quantity = '1.000'`. Fire `Promise.allSettled([saleA, saleB])` with distinct `idempotency_key`s each selling `0.600` kg. Assert: **1 fulfilled (`201`, final stock `formatMilli(parseQuantityToMilli(qty)) === '0.400'`, i.e. `400n`), 1 rejected (`409 INSUFFICIENT_STOCK`)**, stock never goes negative, `COUNT(sales) === 1`, `COUNT(stock_movements) === 1`.

### 5.2 Race-Free Idempotency Key (Double-Click / Retry Protection)
**Mechanism:** Because Step 1 takes `pg_advisory_xact_lock(hashtextextended(store_id || ':' || idempotency_key, 0))` at the **start** of the transaction, the second concurrent request waits until the first commits, then reads the committed sale row in Step 2 and returns it cleanly. `UNIQUE (store_id, idempotency_key)` on `sales` acts as an additional DB integrity backstop.

**Required Concurrency Test (Vitest):**
- Seed product with `stock_levels.quantity = '1.000'`.
- Fire two simultaneous `createSale` calls on separate DB connections with the **same** `idempotency_key`.
- Assert: **both return `201`/`200` with the exact same `sale.id` and `invoice_number`, NEITHER returns `409`**, stock is deducted **once** (`parseQuantityToMilli(stock_levels.quantity) === 0n` / `formatMilli(...) === '0.000'`), `COUNT(sales) === 1`, `COUNT(stock_movements) === 1`.

### 5.3 Gap-Free Sequential Invoice Numbers
**Mechanism:** Step 4 locks `store_sequences` inside the transaction (never PostgreSQL `SEQUENCE`, which leaves gaps on rollback). Any validation/stock failure rolls back `last_value` cleanly.

**Required Concurrency Test (Vitest):**
- Run 10 concurrent `createSale` calls where 3 fail validation or stock checks.
- Assert: the 7 committed sales have contiguous `invoice_number`s `1..7` with zero gaps.

### 5.4 Server-Side RBAC, IDOR & Feature Toggle Enforcement
**Mechanism:**
- Auth/role middleware checks session & role on the server.
- Feature-toggle middleware checks `store_features` on the server for gated routes and returns `403 FEATURE_DISABLED` when disabled.
- Cashier DTO mapper omits `cost_price_piastres`, `total_cost_piastres`, `gross_profit_piastres`.
- Cashier shift/sale endpoints hardcode `AND cashier_id = session.userId`.

**Required Security Tests (Vitest):**
- Cashier requesting `/api/reports/eod`, `POST /api/products`, or `/api/shifts/:otherCashierShiftId` receives `403`/`404`; product/sale payloads contain zero cost/profit keys.
- Calling a weighted/credit/etc. endpoint when its `store_features.enabled = false` returns `403 FEATURE_DISABLED`; non-owner calling `PATCH /api/store/features/:key` returns `403`; owner toggle creates an `audit_logs` entry.
