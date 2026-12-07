# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 4 complete (Sale Flow, Concurrency Engine, Arabic RTL POS & Store Day Simulator)
- Last completed feature: Additive migration `0002` (`sales.idempotency_payload_hash`), shared sales/shift contracts, minimal shifts (`POST /api/shifts/open`, `GET /api/shifts/current`), atomic `createSale` (`pg_advisory_xact_lock` + payload hash `409 IDEMPOTENCY_CONFLICT` vs replay + `getCurrentPrice` + exact `price` scale label + `stock_levels` `ORDER BY product_id ASC FOR UPDATE` + gap-free `store_sequences`), Arabic RTL POS screen (`/pos`), deterministic Store Day Simulator (small + large + golden scenario + 10-invariant SQL/TS oracle), 20x concurrency gate (20/20), and Phase 4 E2E suite.
- Branch: `feat/phase-4-sale-flow` (PR ready for CI & squash-merge to `main`)
- `pnpm verify` status: PASS (lint + typecheck + 176 Vitest tests across 31 files + 12 Playwright E2E tests in Chromium against Postgres)

## What was done
- **Schema & contracts (`packages/db`, `packages/shared`):** Added `0002_curious_patch.sql` (`sales.idempotency_payload_hash` + updated `enforce_sales_immutability` trigger); added `deriveQuantityMilliFromPricePiastres`; added `packages/shared/src/sales.ts` (`openShift*`, `createSale*`, `canonicalizeSalePayload`, `listSales*`, role-scoped `SaleCashierDto` / `SaleManagerDto`, error codes).
- **Sale & shift API (`apps/api`):** Added `routes/shifts.ts`, `lib/sale-service.ts`, `routes/sales.ts`, wired into `app.ts` & `CORE_ROUTE_POLICIES`; enforces open shift, `weighted_items` (`403 FEATURE_DISABLED`), `maxCashierDiscountBps` (`403 DISCOUNT_LIMIT_EXCEEDED`), exact printed `price`-mode scale totals, multi-connection `ORDER BY product_id ASC FOR UPDATE`, gap-free invoices, `cashier` IDOR (`404` foreign sale), and zero cost/profit keys for `cashier`.
- **Web POS (`apps/web`):** Added `/pos` route (`PosPage.tsx`), `HomePage.tsx` cards, typed `lib/api.ts` wrappers, Arabic `ar.ts` labels, keyboard-wedge scanner, manual weight modal, cart/line discounts, cash/card/mixed change, and double-click-safe `idempotencyKey` reuse.
- **Simulator & E2E (`apps/api/src/__tests__/simulator/`, `e2e/`):** Added `prng.ts`, independent `oracle.ts` (10 invariants), `store-day-simulator.ts`, `golden-scenario.test.ts`, `store-day.test.ts` (200 sales), `store-day-large.test.ts` (`pnpm test:sim:large`, 2,550 sales), and `e2e/phase4-sale-flow.spec.ts` (4 concurrent Chromium tests).

## What was tested
- `pnpm verify`: `pnpm lint` + `pnpm -r typecheck` PASS; `@codro/shared` **101/101** (5 files); `@codro/web` **15/15** (2 files); `@codro/db` **20/20** (8 files); `@codro/api` **40/40** (16 files, incl. `sales.test.ts` 4/4, `sales-concurrency.test.ts` 7/7, `golden-scenario.test.ts` 2/2, `store-day.test.ts` 1/1); `pnpm test:e2e` **12/12** (`phase4-sale-flow.spec.ts` 4/4).
- **20x concurrency gate:** `sales-concurrency.test.ts` (7 multi-connection tests) passed **20/20** consecutive runs (140/140 checks).
- **Large simulator (`pnpm test:sim:large`):** PASS — `committedSales=2550, failedAttempts=50, replays=10, conflicts=10, receives=48` in `105.5s` across all 10 oracle invariants.
- `pnpm audit --audit-level=high`: PASS (0 HIGH/CRITICAL).
- Independent `codro-reviewer`: 0 CRITICAL, 0 HIGH — **Safe to merge**.

## Known issues / open security findings
- **MEDIUM (`READ COMMITTED` product/cost snapshot timing):** `sale-service.ts` reads `products`/`store_settings`/`store_features` before acquiring `stock_levels ... FOR UPDATE`; concurrent `stock/receive` or `PATCH /api/products/:id` can update cost/price mid-flight (fix later by locking `products ... ORDER BY id ASC FOR SHARE` after `stock_levels`).
- **LOW:** `PosPage.tsx:126` falls back to `Math.random()` when `crypto.randomUUID` is unavailable on plain HTTP LAN; `sales.ts:86` allows passing unused `barcode` alongside `scaleBarcode`; `sale-service.ts:649` omits `deletedAt IS NULL` / owner-manager cross-actor check on idempotent replay; `stock.ts:353` lacks `ctid DESC` tie-breaker for same-timestamp movements; plus Phase 3 carried MEDIUM/LOW items and dev-only `esbuild` moderate advisory.
- **Hardware note:** Scale-barcode parser is **NOT validated on a real physical scale**.

## Decisions taken
- Additive migration `0002` stores immutable `idempotency_payload_hash`; same `idempotency_key` with modified payload returns `409 IDEMPOTENCY_CONFLICT`.
- Minimal `POST /api/shifts/open` and `GET /api/shifts/current` included in Phase 4; full close & EOD reporting deferred to Phase 5.
- Scale barcodes with `valueType = 'price'` preserve `lineTotalPiastres === printedPricePiastres` exactly.

## Next step (ONE feature only)
- **Phase 5: Shifts & End-of-Day Report per Cashier** on a new branch `feat/phase-5-shifts-reports` from updated `main`.
- **Scope:** Blind shift close (`POST /api/shifts/:id/close`), `GET /api/shifts`, `GET /api/shifts/:id` (cashier scoped to own shifts), stock write-offs/adjustments (`POST /api/stock/adjust` with `damaged`/`expired`/`shortage`/`other`, row-locked `stock_movements` + `audit_logs`), and owner/manager-only `GET /api/reports/eod` (explicitly labeled `"gross profit / مجمل الربح"` excluding operating expenses; breakdowns by date range, cashier, product, category; at-or-below-cost sale lines; and SEPARATE returns/voids/write-offs with cost value). Wire `GET /api/reports/eod` into the Store Day Simulator oracle + Arabic UI + Playwright E2E.
