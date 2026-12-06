# ADR 0002 — Multi-Tenancy, Store-to-Cloud Sync & Read-Only Public API

**Status:** Accepted (Phase 0 — Built in Phases 2, 11, and 12)  
**Date:** 2026-12-07

---

## 1. Context

While v1 runs locally inside each supermarket, the architecture must support two future features without schema rewrites or data leaks:
1. **In-Store Price Checker (Phase 11):** LAN-only kiosk showing product name, price, and active offer when a customer scans a barcode.
2. **Public Website & Read-Only API (Phase 12):** Cloud catalog showing each store's published products, selling price, and availability band (`in_stock` / `low` / `out_of_stock`).

**Hard Constraints (`AGENTS.md`):**
- `store_id` on every table; every query scoped by `store_id`.
- Public website & price checker **never** connect directly to the store POS database.
- Only `is_published = true` products may ever be exposed externally.
- Cost price, profit, customer data, and exact stock quantities must **never** be exposed.

---

## 2. Decisions

### 2.1 `store_id` Multi-Tenancy From Day One
- Every table in the store PostgreSQL schema carries `store_id UUID NOT NULL REFERENCES stores(id)`.
- Every composite index begins with `store_id` (e.g., `(store_id, barcode)`).
- Every server repository query explicitly requires `storeId` from the authenticated session (or API key) — never trusting a `store_id` passed in a request body/query param.

### 2.2 One-Way Store → Cloud Catalog Sync (Transactional Outbox)

```mermaid
flowchart LR
    subgraph Store["Store Main PC (Read/Write POS DB)"]
        TX["Product / Price / Stock TX"] --> OB[("sync_outbox")]
        W["Cloud Sync Worker"] -->|"HTTPS Batch (event_id)"| ING
    end
    subgraph Cloud["Cloud Infrastructure (Phase 12)"]
        ING["Cloud Ingest API (Write Role)"] --> CDB[("Public Catalog DB\n(No Cost / No Exact Qty)")]
        RO["Read-Only Public API\n(SELECT-Only DB Role)"] --> CDB
        WEB["Public Website / Widget"] -->|"X-Store-Api-Key"| RO
    end
```

1. **Outbox Enqueue:** Any committed mutation to `products`, `categories`, or `stock_levels` (on sale, purchase, return, adjustment) writes an event row into `sync_outbox` **inside the same DB transaction**.
2. **Allowlisted Projection (Data Minimization):** Before writing to `sync_outbox` / sending to cloud, a strict Zod projection strips all private fields. Only these fields may cross the boundary:
   - `store_id`, `product_id`, `slug`, `name_ar`, `name_en`, `description`, `images`, `category_name_ar`, `category_name_en`, `barcodes[]`, `is_published`
   - `selling_price_piastres` (computed exclusively via `getCurrentPrice(productId, storeId)`)
   - `availability_status`: `'in_stock' | 'low' | 'out_of_stock'`
   - `updated_at`, `event_id`
3. **Availability Band Mapping (Computed Inside the Store):**
   - `quantity <= 0` (when `track_inventory = true`) → `'out_of_stock'`
   - `0 < quantity <= threshold` → `'low'` (where `threshold = product.low_stock_threshold ?? store_settings.default_low_stock_threshold`)
   - `quantity > threshold` or `track_inventory = false` → `'in_stock'`
   - Exact numeric `quantity` is **never** included in the sync payload.
4. **Unpublish & Soft-Delete Tombstones:** Setting `is_published = false` or `deleted_at != NULL` emits a tombstone event that deletes/hides the product in the cloud catalog DB.
5. **Idempotency & Conflict Rule:** Cloud ingest deduplicates by `(store_id, event_id)` and rejects stale events via monotonic version/timestamp check. Sync direction is strictly **Store → Cloud** for catalog/availability (one-way; zero merge conflicts).

### 2.3 Isolated Read-Only Public API (Phase 12)
- **Separate Cloud Database:** Physically and network-isolated from every store's local LAN PostgreSQL.
- **Database Role:** Public API connects with a PostgreSQL role granted **`SELECT` only** on public catalog tables. Cost price, profit, users, shifts, sales, and customer tables **do not exist** in the cloud catalog DB.
- **Per-Store API Keys:** Stored as SHA-256 hashes in `store_api_keys (store_id, key_hash, revoked_at)`. Every request passes `X-Store-Api-Key`; the API resolves `store_id` from the key hash and filters `WHERE store_id = $keyStoreId AND is_published = true`. Calling with another store's key returns zero foreign records.
- **Caching & Freshness:** Responses include `last_updated_at` and HTTP `Cache-Control` / `ETag` headers, plus per-IP/per-key rate limiting and strict Zod response serialization.

### 2.4 In-Store Price Checker (Phase 11)
- Runs as a dedicated LAN-only kiosk route/client talking to `GET /api/price-checker/barcode/:barcode` authenticated by an approved device token (`pos_terminals` kiosk role) + rate limiting.
- Reuses `getCurrentPrice(productId, storeId)` and returns **only**: `name_ar`, `name_en`, `selling_price_piastres`, `availability_status` (never `cost_price_piastres` or exact numeric `quantity`).

---

## 3. Consequences

- **Positive:** Structural impossibility of leaking cost price, profit, customer debt, or exact inventory counts from the public API; internet outages only delay cloud freshness (`last_updated_at`) without affecting store sales.
- **Trade-off:** Outbox events require periodic cleanup/archival after confirmed cloud acknowledgement (handled in Phase 12).
