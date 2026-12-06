# Codro POS — Product Requirements Document (PRD)

**Status:** Draft (Phase 0 Planning)  
**Target Market:** Egyptian supermarkets & grocery stores  
**Primary Language / Direction:** Arabic-first UI (`RTL`), English secondary `[ASSUMPTION]`  
**Currency:** EGP (stored strictly as integer piastres / قروش — never floats)  
**First Real Pilot Milestone:** After **Phase 7 (Returns/Refunds)**

---

## 1. Product Vision & Operating Context

Codro POS is a desktop-first Point of Sale system built for Egyptian supermarkets operating 1 Main PC and 1+ Cashier PCs on a local store network (LAN).

- **Initial setup:** Store adds products once using a USB HID barcode scanner (`keyboard + Enter`) or CSV import, recording cost price, selling price (per `piece`, `kg`, or `g`), and stock quantity (`NUMERIC(12,3)`).
- **Concurrent selling:** Multiple cashier stations scan unit or weighted barcodes and sell simultaneously against **one shared store database**.
- **Offline resilience:** Selling and shared stock locking must continue uninterrupted when the internet drops.
- **End-of-day clarity:** Owner sees sales per cashier, total store sales, and gross profit/loss computed from cost snapshots at sale time.
- **Receipts:** Every completed sale prints a thermal receipt (`58mm`/`80mm` Arabic RTL, or A4 fallback) featuring the store logo.
- **Future readiness (built later):** Data model supports a future LAN Price Checker screen (Phase 11) and one-way cloud sync for a read-only public store website (Phase 12) without exposing cost, profit, or exact stock counts.

---

## 2. User Roles & Server-Side Permissions Matrix

Authorization is enforced **on the server** for every API endpoint using authenticated session cookies (`httpOnly + Secure + SameSite`). Hiding UI buttons is never treated as security.

| Capability / Resource | `owner` | `manager` | `cashier` | Server-Side Enforcement & IDOR Rule |
|---|---|---|---|---|
| Open / close **own** shift | Yes | Yes | Yes | Scoped to `session.userId` + `session.storeId` |
| View **other** cashiers' shifts | Yes | Yes | **No** | Cashier requests with foreign `cashier_id` / `shift_id` return `403`/`404` |
| POS checkout (unit + weighted items) | Yes | Yes | Yes | Active shift + `idempotency_key`; weighted items gated by `weighted_items` toggle |
| Apply discount within store cap `[ASSUMPTION]` | Yes | Yes | Configurable | Server caps cashier discount at `store_settings.max_cashier_discount_bps` |
| Override item price / void / refund | Yes | Yes | **Approval Req.** | Requires manager/owner override in `audit_logs`; gated by `returns` toggle (Phase 7) |
| Reprint receipt (marked Duplicate) | Yes | Yes | Own shift `[ASSUMPTION]` | Cashier restricted to sales in own shift/store |
| View selling price & stock availability | Yes | Yes | Yes | Cashier payload strips `cost_price_piastres` |
| View **cost price & gross profit/loss** | Yes | Yes | **No** | Omitted from cashier DTOs; report endpoints return `403` |
| Add/edit products, CSV import, stock-in, scale config | Yes | Yes | **No** | Server role check `owner \| manager` |
| Stock adjustments & stocktake | Yes | Yes | **No** | Server role check + `stock_movements` + `audit_logs` |
| EOD & per-cashier profit/loss report | Yes | Yes | **No** (own shift summary only, no profit) | Cashier endpoint scoped by `WHERE cashier_id = session.userId` |
| Manage users, roles, store settings, logo | Yes | **No** `[ASSUMPTION]` | **No** | Server role check `owner` only |
| Enable/disable **`store_features` toggles** | Yes | **No** | **No** | Server role check `owner` only + mandatory `audit_logs` row |
| Soft-delete products / users / void sales | Yes | Products only `[ASSUMPTION]` | **No** | No hard deletes allowed anywhere |

---

## 3. Per-Store Feature Toggles (`store_features`)

- **Always-ON Core Features (never toggles):** `sales`, `shifts`, `products`, `stock`, `reports`, `receipts`.
- **Toggled Features (`store_features`):**
  1. `weighted_items` (default **`false`**) — weighted products & scale barcodes (Phases 3–4)
  2. `credit_sales` (default **`false`**) — `آجل` customer credit sales (Phase 8)
  3. `returns` (default **`true`** when shipped) — returns/refunds/voids (Phase 7)
  4. `suppliers_purchases` (default **`true`** when shipped) — suppliers & purchase receiving (Phase 8)
  5. `stocktake` (default **`true`** when shipped) — stocktake workflows (Phase 8)
  6. `price_checker` (default **`false`**) — LAN Price Checker kiosk (Phase 11)
  7. `public_catalog` (default **`false`**) — Cloud catalog sync & Public API (Phase 12)
  8. `eta_receipt` (default **`false`**) — Optional post-delivery ETA e-receipt module
- **Rules:**
  - The **server** enforces toggles on every gated route (`403 FEATURE_DISABLED` when off). Hiding UI alone is forbidden.
  - All database tables/columns always exist; toggles only control behavior.
  - Only `owner` can change toggles; every change writes to `audit_logs`.
  - Phase 10 licensing may lock paid feature toggles server-side.

---

## 4. Weighted Items & Scale Barcodes (IN v1 — Phases 3–4)

Gated by `store_features.weighted_items`:
- **Product model:** `sold_by` (`'unit'` | `'weight'`), `unit_type` (`'piece'` | `'kg'` | `'g'`). `selling_price_piastres` and `cost_price_piastres` are always **per `unit_type`**.
- **Quantities:** Stored as `NUMERIC(12,3)` (3 decimals, e.g., `0.335` kg) across stock levels, movements, and sale lines.
- **Line total rounding:** Single shared pure function `calculateLineTotalPiastres(quantityMilli, unitPricePiastres)` rounds `(quantity × unit_price)` **half-up to whole piastres** using integer `bigint` math (never floats).
- **Scale barcode configuration (`scale_barcode_configs`):** Configurable per store (never hard-coded to one scale brand): `prefix`, `product_code_length`, `value_type` (`'weight'` | `'price'`), `value_length`, `value_decimals`, and `has_check_digit`.
- **Two supported POS entry modes:**
  - **(a) Scan scale-printed label:** POS parses prefix + product code + weight/price automatically.
  - **(b) Manual weight entry:** Cashier selects/scans weighted product and types the decimal weight.

---

## 5. Core Screens (v1)

1. **Login Screen:** Username + password `[ASSUMPTION]`, rate-limited, `httpOnly + Secure + SameSite=Lax` cookie.
2. **Shift Open / Close Screen:** Opening cash float, blind cash count `[ASSUMPTION]`, variance calculation.
3. **Cashier POS Checkout Screen:** Arabic RTL, keyboard-first, USB HID scanner + Enter, unit & weighted items (scale label scan or manual weight), discounts (capped for cashiers), payment (`cash`, `card` recorded manually `[ASSUMPTION]`, `mixed`), change, instant print, online/offline indicator.
4. **Products, Scale Configs & CSV Import (`owner` / `manager`):** Scanner barcode entry, `sold_by`/`unit_type`, cost & selling price, multiple barcodes/`pack_quantity` `[ASSUMPTION]`, scale barcode format settings, public catalog fields, CSV bulk import with row-level Zod error report.
5. **Stock Receiving & Adjustments (`owner` / `manager`):** Atomic `stock_movements` + `audit_logs`.
6. **EOD & Per-Cashier Report (`owner` / `manager`):** Per-cashier sales, cash/card/credit totals, shift variance, COGS & profit/loss from sale snapshots.
7. **Store Settings & Feature Toggles (`owner`):** Store info AR/EN, logo, receipt footer, `allow_negative_stock` (default `false`), `default_low_stock_threshold`, `max_cashier_discount_bps`, `prices_include_vat`, and `store_features` toggles.
8. **Receipt Preview & Reprint Modal:** `58mm`/`80mm` Arabic RTL thermal receipt with store logo, gap-free invoice number, duplicate stamp on reprints, A4 fallback.

---

## 6. Critical Business Rules

1. **Integer Money & Fixed-Point Quantities:** Money in `BIGINT` piastres (EGP); quantities in `NUMERIC(12,3)` / integer milli-units. Zero floats.
2. **Immutable Sale Snapshots:** `sale_items` snapshots `unit_price_piastres`, `unit_cost_piastres`, `vat_rate_bps`, `vat_amount_piastres` at checkout time.
3. **Single Price & Rounding Functions:** `getCurrentPrice(productId, storeId)` and `calculateLineTotalPiastres(quantityMilli, unitPricePiastres)` are the sole price/rounding functions.
4. **Exact Transaction Lock Order:** Inside `createSale()` transaction: (1) `pg_advisory_xact_lock` on `(store_id, idempotency_key)`, (2) idempotency lookup, (3) `SELECT ... FOR UPDATE` on `stock_levels` ordered by `product_id ASC`, (4) `SELECT ... FOR UPDATE` on `store_sequences`, (5) write sale + `stock_movements`.
5. **No Negative Stock by Default:** Blocked (`409 INSUFFICIENT_STOCK`) unless `store_settings.allow_negative_stock = true`.
6. **Soft Delete Only & Multi-Store Isolation:** `deleted_at` only; `store_id` on every table and every query.

---

## 7. Scope: IN v1 vs OUT of v1

- **IN v1 (Phases 1–7 up to First Pilot, plus Phases 8–9):** Auth/RBAC, multi-store schema + `store_features`, products (unit + weighted + scale configs + CSV) + stock-in, concurrent unit & weighted checkout, shifts + EOD profit/loss, Tauri v2 thermal Arabic receipts with store logo, returns/refunds/voids (`returns` toggle), suppliers/purchases/credit sales (`credit_sales` toggle)/stocktake, offline outbox + backup/restore.
- **OUT of v1 (Built Later):** Phase 10 licensing + Windows installer/Caddy HTTPS, Phase 11 Price Checker (`price_checker`), Phase 12 Cloud Sync + Public API (`public_catalog`), Post-delivery optional ETA e-receipt module (`eta_receipt`), direct bank/Fawry terminal hardware integration `[ASSUMPTION]`, multi-branch HQ consolidation, loyalty points.

---

## 8. Assumptions Requiring Confirmation

All `[ASSUMPTION]` items are detailed for user decision in [open-questions.md](file:///c:/Users/Portatil/Desktop/Desktop/DEV/codro-pos/docs/open-questions.md):
1. `[ASSUMPTION]` Arabic RTL primary UI with optional English labels.
2. `[ASSUMPTION]` Standard USB HID barcode scanners (`keyboard + Enter`).
3. `[ASSUMPTION]` Multiple barcodes & `pack_quantity` per product supported via `product_barcodes`.
4. `[ASSUMPTION]` Card payments (`Visa`/`Meeza`) recorded manually in v1 (no bank-terminal serial integration).
5. `[ASSUMPTION]` Blind shift closing (cashier enters counted cash before seeing expected cash).
6. `[ASSUMPTION]` Cashiers may reprint receipts only from their own active/recent shift.
7. `[ASSUMPTION]` `manager` manages products/stock/reports/overrides; only `owner` manages users, settings, and `store_features`.
8. `[ASSUMPTION]` `max_cashier_discount_bps` defaults to `0` (manager approval required for discounts).
9. `[ASSUMPTION]` `vat_rate_bps = 0` and `prices_include_vat = false` by default in v1.
