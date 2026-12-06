# Codro POS — Product Requirements Document (PRD)

**Status:** Draft (Phase 0 Planning)  
**Target Market:** Egyptian supermarkets & grocery stores  
**Primary Language / Direction:** Arabic-first UI (`RTL`), English secondary `[ASSUMPTION]`  
**Currency:** EGP (stored strictly as integer piastres / قروش — never floats)

---

## 1. Product Vision & Operating Context

Codro POS is a desktop-first Point of Sale system built for Egyptian supermarkets operating 1 Main PC and 1+ Cashier PCs on a local store network (LAN).

- **Initial setup:** Store adds products once using a USB HID barcode scanner (`keyboard + Enter`), recording purchase (cost) price, selling price, and initial stock quantity (or via CSV import).
- **Concurrent selling:** Multiple cashier stations scan barcodes and sell simultaneously against **one shared store database**.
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
| POS checkout (scan, cart, pay, print) | Yes | Yes | Yes | Requires active shift for user; requires `idempotency_key` |
| Apply discount within store cap `[ASSUMPTION]` | Yes | Yes | Configurable | Server caps cashier discount at `store_settings.max_cashier_discount_bps` |
| Override item price / void / refund | Yes | Yes | **Approval Req.** | Requires manager/owner override recorded in `audit_logs` (Phase 7) |
| Reprint receipt (marked Duplicate) | Yes | Yes | Own shift `[ASSUMPTION]` | Cashier restricted to sales in own shift/store |
| View selling price & stock availability | Yes | Yes | Yes | Cashier payload strips `cost_price_piastres` |
| View **cost price & gross profit/loss** | Yes | Yes | **No** | Omitted from cashier DTOs; report endpoints return `403` |
| Add/edit products, CSV import, stock-in | Yes | Yes | **No** | Server role check `owner \| manager` |
| Stock adjustments & stocktake | Yes | Yes | **No** | Server role check + mandatory `stock_movements` + `audit_logs` |
| EOD & per-cashier profit/loss report | Yes | Yes | **No** (own shift summary only, no profit) | Cashier endpoint scoped by `WHERE cashier_id = session.userId` |
| Manage users, roles, store settings, logo | Yes | **No** `[ASSUMPTION]` | **No** | Server role check `owner` only |
| Soft-delete products / users / void sales | Yes | Products only `[ASSUMPTION]` | **No** | No hard deletes allowed anywhere |

---

## 3. Core Screens (v1)

1. **Login Screen**
   - Username + password login `[ASSUMPTION]`, rate-limited per IP/username, sets `httpOnly + Secure + SameSite=Lax` cookie.
2. **Shift Open / Close Screen**
   - Open shift with opening cash float (piastres).
   - Close shift with cash count entry, expected cash calculation, and variance (`counted - expected`). Blind close `[ASSUMPTION]`.
3. **Cashier POS Checkout Screen**
   - Arabic RTL, keyboard-first (`F`-key shortcuts + USB HID scanner auto-focus).
   - Scan barcode -> lookup product via `getCurrentPrice(productId, storeId)` -> add/increment cart line.
   - Support item/cart discount (capped for cashiers), payment method (`cash`, `card` recorded manually `[ASSUMPTION]`, `mixed`), change calculation, and instant receipt print.
   - Clear LAN/internet status indicator.
4. **Products & Barcodes + CSV Import Screen (`owner` / `manager`)**
   - Fast barcode scan add/edit, `name_ar`, `name_en`, `category`, `cost_price_piastres`, `selling_price_piastres`, `low_stock_threshold`, `is_published` + `slug` + `description` + `images` (public catalog ready).
   - Multiple barcodes / pack quantity per product `[ASSUMPTION]`.
   - CSV bulk import with row-level Zod validation report (reject bad rows clearly without corrupting valid ones).
5. **Stock Receiving (Stock-In) & Adjustment Screen (`owner` / `manager`)**
   - Scan product, enter received quantity & optional unit cost update, write `stock_movements` (`purchase` or `adjustment`) inside a DB transaction.
6. **End-of-Day (EOD) & Per-Cashier Report (`owner` / `manager`)**
   - Filter by date/shift/cashier.
   - Displays per-cashier sales total, cash/card/credit breakdown, shift cash difference, total COGS (from `sale_items` cost snapshot), and gross profit/loss.
7. **Store Settings Screen (`owner`)**
   - Store name (AR/EN), phone, address, store logo upload, receipt header/footer, `allow_negative_stock` toggle (default `false`), `default_low_stock_threshold`, `max_cashier_discount_bps`, `prices_include_vat` flag.
8. **Receipt Preview & Reprint Modal**
   - Thermal `58mm`/`80mm` Arabic RTL layout with store logo, sequential gap-free invoice number, cashier name, itemized lines, totals, payment & change. Reprints clearly stamped **"نسخة مكررة / Duplicate"**.

---

## 4. Critical Business Rules

1. **Integer Money Only:** All money values in DB, API, and calculations are integer piastres (`100 piastres = 1 EGP`), currency `EGP`. Never use floating-point arithmetic for prices, discounts, totals, or profit.
2. **Immutable Sale Snapshots:** Every `sale_items` row snapshots `unit_price_piastres`, `unit_cost_piastres`, `vat_rate_bps`, and `vat_amount_piastres` at checkout time. Historical profit/loss never shifts when product prices are edited later.
3. **Single Source of Selling Price:** `getCurrentPrice(productId, storeId)` is the sole function computing selling price across POS checkout, Price Checker, and Cloud Sync.
4. **Atomic Stock Locking:** Stock changes happen only inside a single PostgreSQL transaction using deterministic row-level locking (`SELECT ... FOR UPDATE` ordered by `product_id`). Every stock change writes a `stock_movements` row. Negative stock is blocked (`409 INSUFFICIENT_STOCK`) unless `store_settings.allow_negative_stock = true`.
5. **Idempotent Checkout:** Every create-sale request carries a client-generated UUIDv4 `idempotency_key` (`UNIQUE (store_id, idempotency_key)`). Double-clicks or retries return the original invoice without re-deducting stock.
6. **Gap-Free Sequential Invoice Numbers:** Per-store sequential invoice numbers (`1, 2, 3, ...`) allocated inside the sale transaction via a locked `store_sequences` row (never PostgreSQL `SEQUENCE`, which skips numbers on rollback).
7. **Soft Delete Only:** Products, barcodes, categories, users, and sales are never hard-deleted (`deleted_at` timestamp).
8. **Multi-Store & Public Readiness:** Every table includes `store_id` and every query scopes by it. Public fields (`name_ar`, `name_en`, `description`, `images`, `category_id`, `slug`, `is_published`) exist on `products` from Phase 2, but only published products are ever exposed outside POS and availability is exposed only as `in_stock` / `low` / `out_of_stock`.

---

## 5. Scope: IN v1 vs OUT of v1

### IN v1 — Core Pilot (Phases 1–6)
- Repo, Docker Compose (dev/CI), CI, `pnpm verify`, auth with `owner`/`manager`/`cashier` RBAC + rate limiting + IDOR protection.
- Multi-store schema (`store_id` everywhere), migrations, seed, `getCurrentPrice()`.
- Products, barcode scan add/edit, CSV import, stock-in with `stock_movements` + `audit_logs`.
- Concurrent multi-cashier checkout with row locking, idempotency keys, gap-free invoices, price/cost snapshots.
- Shifts + per-cashier EOD sales & profit/loss report.
- Thermal `58mm`/`80mm` Arabic RTL receipt printing with store logo + A4 fallback + duplicate reprint marking.

### IN v1.1 — Full Store Operations (Phases 7–9)
- Returns/refunds, voids, manager approval workflow, price override audit.
- Suppliers, purchase orders/receiving, credit sales (`آجل`) + customer ledger, low-stock alerts, stocktake.
- Client-side offline fallback (when Main PC/LAN is unreachable) + outbox sync + automated backup/restore.

### OUT of v1 (Built Later / Deferred)
- **Phase 10:** Device licensing & activation admin dashboard.
- **Phase 11:** In-store LAN Price Checker kiosk screen.
- **Phase 12:** Store-to-cloud catalog sync + read-only Public API + public store website.
- **Post-Delivery Optional Module (Paid Extra):** Egyptian Tax Authority (ETA) e-receipt integration (disabled by default per store; see [eta-receipt.md](file:///c:/Users/Portatil/Desktop/Desktop/DEV/codro-pos/docs/eta-receipt.md)).
- **Deferred Beyond Current Plan:** Weight-embedded deli/produce scale barcodes (EAN-13 prefix `20–29`) `[ASSUMPTION]`, direct bank/Fawry card terminal hardware integration (v1 records card payments manually) `[ASSUMPTION]`, multi-branch HQ live consolidation, customer loyalty points, multi-currency.

---

## 6. Assumptions Requiring Confirmation

All assumptions are marked `[ASSUMPTION]` above and detailed for decision in [open-questions.md](file:///c:/Users/Portatil/Desktop/Desktop/DEV/codro-pos/docs/open-questions.md):

1. `[ASSUMPTION]` Arabic RTL primary UI with optional English labels.
2. `[ASSUMPTION]` Standard USB HID barcode scanners (act as keyboard + `Enter`).
3. `[ASSUMPTION]` Multiple barcodes & pack quantities per product (e.g., unit vs 6-pack carton) supported via `product_barcodes`.
4. `[ASSUMPTION]` Card payments (`Visa`/`Meeza`) are recorded manually on POS in v1 without direct serial/USB bank-terminal integration.
5. `[ASSUMPTION]` Weighted deli/produce scale barcodes (EAN-13 `20–29`) are out of v1.
6. `[ASSUMPTION]` Blind shift closing (cashier submits counted cash before seeing expected cash).
7. `[ASSUMPTION]` Cashiers may reprint receipts only from their own active/recent shift; manager approval needed otherwise.
8. `[ASSUMPTION]` `manager` can manage products/stock/reports and approve overrides, while only `owner` manages users, roles, and store settings.
9. `[ASSUMPTION]` Cashier discount cap is configurable (`max_cashier_discount_bps`, default `0` = manager required).
10. `[ASSUMPTION]` Default `vat_rate_bps = 0` and `prices_include_vat = false` in v1 (tax hooks inert unless configured).
