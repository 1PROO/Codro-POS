# Codro POS — Data Model & Concurrency Guarantees

**Database:** PostgreSQL 16+ with Drizzle ORM  
**Money Rule:** All monetary amounts in integer piastres (`BIGINT`, `100 piastres = 1 EGP`), currency `EGP`. Never floats.  
**Multi-Tenancy Rule:** Every child table includes `store_id UUID NOT NULL REFERENCES stores(id)`. All composite indexes start with `store_id`.  
**Deletion Rule:** Soft delete only (`deleted_at TIMESTAMPTZ NULL`) on business entities (`users`, `pos_terminals`, `categories`, `products`, `product_barcodes`, `sales`, `customers`, `suppliers`).

---

## 1. Entity-Relationship Overview

```mermaid
erDiagram
    stores ||--|| store_settings : "has"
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
| `default_low_stock_threshold` | `INTEGER` | `NOT NULL DEFAULT 5 CHECK >= 0` |
| `max_cashier_discount_bps` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK >= 0 AND <= 10000` |
| `prices_include_vat` | `BOOLEAN` | `NOT NULL DEFAULT false` *(v1 hook)* |
| `tax_registration_number` | `TEXT` | `NULL` *(optional v1 hook)* |
| `eta_enabled` | `BOOLEAN` | `NOT NULL DEFAULT false` *(no code behind it in v1)* |
| `receipt_header_ar` | `TEXT` | `NULL` |
| `receipt_footer_ar` | `TEXT` | `NULL` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

### 2.3 `users` & `sessions`
- **`users`**: `id (PK)`, `store_id (FK)`, `username (TEXT NOT NULL)`, `full_name (TEXT NOT NULL)`, `role (TEXT CHECK IN ('owner','manager','cashier'))`, `password_hash (TEXT NOT NULL)`, `is_active (BOOLEAN DEFAULT true)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
  - **Index:** `UNIQUE (store_id, username) WHERE deleted_at IS NULL`.
- **`sessions`**: `id (PK)`, `store_id (FK)`, `user_id (FK users)`, `token_hash (TEXT NOT NULL UNIQUE)`, `expires_at (TIMESTAMPTZ NOT NULL)`, `revoked_at (TIMESTAMPTZ NULL)`, `ip_address (TEXT)`, `user_agent (TEXT)`, `created_at`.
  - **Indexes:** `(store_id, user_id)`, `(expires_at)`.

### 2.4 `pos_terminals`
- `id (PK)`, `store_id (FK)`, `name (TEXT NOT NULL)`, `device_code (TEXT NOT NULL)`, `is_active (BOOLEAN DEFAULT true)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
- **Index:** `UNIQUE (store_id, device_code) WHERE deleted_at IS NULL`.

### 2.5 `categories`
- `id (PK)`, `store_id (FK)`, `name_ar (TEXT NOT NULL)`, `name_en (TEXT NULL)`, `slug (TEXT NOT NULL)`, `sort_order (INTEGER DEFAULT 0)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`, `updated_at`.
- **Index:** `UNIQUE (store_id, slug) WHERE deleted_at IS NULL`.

### 2.6 `products`
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `UUID` | PK |
| `store_id` | `UUID` | `NOT NULL REFERENCES stores(id)` |
| `category_id` | `UUID` | `NULL REFERENCES categories(id)` |
| `sku` | `TEXT` | `NOT NULL` |
| `name_ar` | `TEXT` | `NOT NULL` |
| `name_en` | `TEXT` | `NULL` |
| `description` | `TEXT` | `NULL` *(public catalog field)* |
| `images` | `JSONB` | `NOT NULL DEFAULT '[]'` *(public catalog URLs)* |
| `slug` | `TEXT` | `NOT NULL` *(public catalog field)* |
| `is_published` | `BOOLEAN` | `NOT NULL DEFAULT false` *(public catalog gate)* |
| `cost_price_piastres` | `BIGINT` | `NOT NULL CHECK >= 0` *(owner/manager only)* |
| `selling_price_piastres` | `BIGINT` | `NOT NULL CHECK >= 0` |
| `unit_type` | `TEXT` | `NOT NULL DEFAULT 'EA'` |
| `track_inventory` | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `low_stock_threshold` | `INTEGER` | `NULL CHECK >= 0` |
| `vat_rate_bps` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK >= 0` *(future tax hook, 0 in v1)* |
| `item_code` | `TEXT` | `NULL` *(optional future GS1/EGS hook)* |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

- **Indexes:** `UNIQUE (store_id, sku) WHERE deleted_at IS NULL`, `UNIQUE (store_id, slug) WHERE deleted_at IS NULL`, `INDEX (store_id, is_published) WHERE deleted_at IS NULL`, `INDEX (store_id, category_id)`.

### 2.7 `product_barcodes`
- `id (PK)`, `store_id (FK)`, `product_id (FK products)`, `barcode (TEXT NOT NULL)`, `pack_quantity (INTEGER NOT NULL DEFAULT 1 CHECK > 0)`, `is_primary (BOOLEAN DEFAULT false)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`.
- **Indexes:** B-tree `UNIQUE (store_id, barcode) WHERE deleted_at IS NULL`, `INDEX (store_id, product_id)`.

### 2.8 `stock_levels` & `stock_movements`
- **`stock_levels`**: `id (PK)`, `store_id (FK)`, `product_id (FK products)`, `quantity (INTEGER NOT NULL DEFAULT 0)`, `updated_at`.
  - **Index:** `UNIQUE (store_id, product_id)`.
- **`stock_movements`**: `id (PK)`, `store_id (FK)`, `product_id (FK products)`, `movement_type (TEXT CHECK IN ('sale','purchase','return','adjustment','void','stocktake'))`, `quantity_delta (INTEGER NOT NULL)`, `quantity_before (INTEGER NOT NULL)`, `quantity_after (INTEGER NOT NULL)`, `unit_cost_piastres (BIGINT NULL)`, `reference_type (TEXT NOT NULL)`, `reference_id (UUID NOT NULL)`, `reason (TEXT NULL)`, `created_by (UUID NOT NULL REFERENCES users(id))`, `created_at`.
  - **Indexes:** `(store_id, product_id, created_at DESC)`, `(store_id, reference_type, reference_id)`.

### 2.9 `store_sequences` (Gap-Free Invoice Numbering)
- `store_id (UUID NOT NULL REFERENCES stores(id))`, `sequence_type (TEXT NOT NULL CHECK IN ('invoice','return_invoice'))`, `last_value (BIGINT NOT NULL DEFAULT 0)`, `updated_at`.
- **PK:** `(store_id, sequence_type)`.

### 2.10 `shifts`
- `id (PK)`, `store_id (FK)`, `terminal_id (UUID NULL REFERENCES pos_terminals(id))`, `cashier_id (UUID NOT NULL REFERENCES users(id))`, `status (TEXT CHECK IN ('open','closed'))`, `opened_at`, `closed_at (NULL)`, `opening_cash_piastres (BIGINT >= 0)`, `expected_cash_piastres (BIGINT NULL)`, `counted_cash_piastres (BIGINT NULL)`, `cash_difference_piastres (BIGINT NULL)`, `notes (TEXT NULL)`, `created_at`.
- **Indexes:** `UNIQUE (store_id, cashier_id) WHERE status = 'open'`, `INDEX (store_id, opened_at DESC)`.

### 2.11 `sales`, `sale_items`, `sale_payments`
- **`sales`**: `id (PK)`, `store_id (FK)`, `shift_id (FK shifts)`, `terminal_id (UUID NULL REFERENCES pos_terminals(id))`, `cashier_id (FK users)`, `invoice_number (BIGINT NOT NULL)`, `idempotency_key (TEXT NOT NULL)`, `status (TEXT CHECK IN ('completed','voided','partially_refunded','refunded'))`, `payment_method (TEXT CHECK IN ('cash','card','mixed','credit'))`, `subtotal_piastres (BIGINT >= 0)`, `discount_piastres (BIGINT >= 0)`, `vat_total_piastres (BIGINT NOT NULL DEFAULT 0)`, `total_piastres (BIGINT >= 0)`, `paid_piastres (BIGINT >= 0)`, `change_piastres (BIGINT >= 0)`, `total_cost_piastres (BIGINT >= 0)`, `gross_profit_piastres (BIGINT NOT NULL)`, `voided_by (UUID NULL REFERENCES users(id))`, `voided_at (TIMESTAMPTZ NULL)`, `void_reason (TEXT NULL)`, `deleted_at (TIMESTAMPTZ NULL)`, `created_at`.
  - **Indexes:** `UNIQUE (store_id, invoice_number)`, `UNIQUE (store_id, idempotency_key)`, `INDEX (store_id, cashier_id, created_at DESC)`, `INDEX (store_id, shift_id)`.
- **`sale_items`**: `id (PK)`, `store_id (FK)`, `sale_id (FK sales)`, `product_id (FK products)`, `product_name_snapshot_ar (TEXT NOT NULL)`, `barcode_snapshot (TEXT NULL)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `unit_price_piastres (BIGINT NOT NULL CHECK >= 0)`, `unit_cost_piastres (BIGINT NOT NULL CHECK >= 0)`, `discount_piastres (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `vat_rate_bps (INTEGER NOT NULL DEFAULT 0)`, `vat_amount_piastres (BIGINT NOT NULL DEFAULT 0)`, `line_total_piastres (BIGINT NOT NULL CHECK >= 0)`, `line_cost_piastres (BIGINT NOT NULL CHECK >= 0)`, `line_profit_piastres (BIGINT NOT NULL)`, `created_at`.
  - **Index:** `(store_id, sale_id)`.
- **`sale_payments`**: `id (PK)`, `store_id (FK)`, `sale_id (FK sales)`, `method (TEXT CHECK IN ('cash','card','credit'))`, `amount_piastres (BIGINT NOT NULL CHECK > 0)`, `reference (TEXT NULL)`, `created_at`.
  - **Index:** `(store_id, sale_id)`.

### 2.12 `audit_logs`
- `id (PK)`, `store_id (FK)`, `actor_id (FK users)`, `approver_id (UUID NULL REFERENCES users(id))`, `action (TEXT NOT NULL)`, `entity_type (TEXT NOT NULL)`, `entity_id (UUID NOT NULL)`, `metadata (JSONB NOT NULL DEFAULT '{}')`, `ip_address (TEXT NULL)`, `created_at`.
- **Indexes:** `(store_id, created_at DESC)`, `(store_id, entity_type, entity_id)`.

---

## 3. Future-Phase Tables (Built in Phases 7, 8, and 12)

*(Note: No ETA chaining columns or ETA queue tables are included in this model.)*

- **Phase 7 (Returns/Voids):** `sale_returns` (`store_id`, `original_sale_id`, `return_invoice_number`, `idempotency_key`, `approved_by`, `total_refund_piastres`), `sale_return_items` (`store_id`, `sale_return_id`, `sale_item_id`, `quantity`, `refund_amount_piastres`).
- **Phase 8 (Suppliers, Credit, Stocktake):** `suppliers`, `purchases`, `purchase_items`, `customers`, `customer_ledger` (credit `آجل` balance entries inside locked transactions).
- **Phase 12 (Cloud Sync & Public API):** `sync_outbox` (`store_id`, `event_id`, `entity_type`, `entity_id`, `payload`, `synced_at`), `store_api_keys` (`store_id`, `key_hash`, `revoked_at`).

---

## 4. Single Selling-Price Function

All price lookups (POS cart, Phase 11 Price Checker, Phase 12 Cloud Sync) must call one shared server function:

```ts
getCurrentPrice(productId: string, storeId: string, db: DbOrTx): Promise<{
  sellingPricePiastres: number;
  vatRateBps: number;
}>
```

No route or UI component may compute or store an independent selling price rule outside this function.

---

## 5. Hard-Requirement Mechanisms & Test Specifications

### 5.1 Concurrent Last-Unit Sale (`FOR UPDATE` Row Lock)
**Mechanism:** Inside a single PostgreSQL `BEGIN` transaction in `createSale()`:
1. Check `idempotency_key` (see 5.2).
2. Deduplicate and **sort `product_id`s ascending** (`ORDER BY product_id ASC`) to prevent AB-BA deadlocks across concurrent multi-item carts.
3. Lock rows:
   ```sql
   SELECT product_id, quantity
   FROM stock_levels
   WHERE store_id = $1 AND product_id = ANY($2)
   ORDER BY product_id ASC
   FOR UPDATE;
   ```
4. Verify `quantity >= requestedQty` for every `track_inventory = true` item (unless `store_settings.allow_negative_stock = true`). If insufficient, `ROLLBACK` and return `409 INSUFFICIENT_STOCK` naming the product.
5. Lock `store_sequences` (`FOR UPDATE`) and increment `invoice_number`.
6. Insert `sales`, `sale_items` (with `unit_price_piastres` and `unit_cost_piastres` snapshots), `sale_payments`, update `stock_levels`, and insert `stock_movements`. `COMMIT`.

*(Trade-off note: `SELECT ... FOR UPDATE` with deterministic ordering blocks only colliding products without forcing retries on unrelated carts, unlike `SERIALIZABLE` which aborts non-colliding transactions under predicate lock contention.)*

**Required Concurrency Test (Vitest):**
- Seed product with `stock_levels.quantity = 1` and `allow_negative_stock = false`.
- Fire two simultaneous `createSale` calls on separate DB connections via `Promise.allSettled([saleA, saleB])` with distinct `idempotency_key`s.
- Assert: **1 fulfilled (`201`), 1 rejected (`409 INSUFFICIENT_STOCK`)**, final `stock_levels.quantity === 0`, `COUNT(sales) === 1`, `COUNT(stock_movements) === 1`.

### 5.2 Idempotency Key (Double-Click / Retry Protection)
**Mechanism:** `sales` enforces `UNIQUE (store_id, idempotency_key)`. Inside the sale transaction, insert or lookup on `(store_id, idempotency_key)` first (or handle unique conflict / advisory-free pre-check inside TX); if already completed, immediately return the stored sale without deducting stock or incrementing `store_sequences`.

**Required Concurrency Test (Vitest):**
- Fire two simultaneous `createSale` requests with the **same** `idempotency_key`.
- Assert: both return the identical `sale.id` and `invoice_number`, stock decremented only once, `COUNT(sales) === 1`.

### 5.3 Gap-Free Sequential Invoice Numbers
**Mechanism:** `SELECT last_value FROM store_sequences WHERE store_id = $1 AND sequence_type = 'invoice' FOR UPDATE` inside the sale transaction; increment by 1 and update `last_value`. If the transaction rolls back on stock/validation failure, `last_value` rolls back too — zero gaps.

**Required Concurrency Test (Vitest):**
- Run 10 concurrent `createSale` calls where 3 fail validation or stock checks.
- Assert: the 7 committed sales have exact sequential `invoice_number`s `1..7` with zero gaps.

### 5.4 Server-Side RBAC & IDOR Protection
**Mechanism:**
- Role middleware guards every endpoint on the server.
- Cashier DTO mapper explicitly selects only non-cost columns (never `cost_price_piastres`, `total_cost_piastres`, `gross_profit_piastres`).
- Cashier shift/sale list queries hardcode `AND cashier_id = session.userId` when `session.role === 'cashier'`.

**Required Security Tests (Vitest):**
- Cashier requesting `GET /api/reports/eod`, `POST /api/products`, or `GET /api/shifts/:otherCashierShiftId` receives `403`/`404`.
- Cashier product/sale JSON payloads asserted to have zero cost/profit properties (`'costPricePiastres' in body === false`).
