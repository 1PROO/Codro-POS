# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 3 complete (Products, Weighted Items & Stock Receiving)
- Last completed feature: Catalog CRUD (`categories`, `products`, `product_barcodes`), configuration-driven `scale_barcode_configs` with EAN-13 presets & sample-label inference, CSV bulk import, row-locked weighted-average cost stock receiving (`POST /api/stock/receive`), Arabic RTL UI, API-UI contract alignment, Playwright E2E infrastructure + Phase 1 & Phase 3 E2E specs, and `push: [main]` CI trigger.
- Branch: `feat/phase-3-products` (PR ready for CI & squash-merge to `main`)
- `pnpm verify` status: PASS (lint + typecheck + 135 Vitest tests across 26 files + 8 Playwright E2E tests in real Chromium against PostgreSQL)

## What was done
- **Shared contracts & pure helpers (`packages/shared`):** Added `catalog.ts` (strict Zod DTOs/requests, `MAX_CSV_BYTES`), `scale-barcode.ts` (`SCALE_BARCODE_PRESETS`, `parseScaleBarcode`, `inferScaleBarcodeConfigFromSample`, EAN-13 check digit), and `money-quantity.ts` (`bigintToSafeInt`, `safeIntToBigInt`, `calculateWeightedAverageCostPiastres`).
- **API routes & middleware (`apps/api`):** Added `requireFeature` (`403 FEATURE_DISABLED`) & `DELETE` policy support in `middleware/rbac.ts`; implemented `routes/store.ts`, `routes/categories.ts`, `routes/products.ts` (role-based DTOs stripping `costPricePiastres` for `cashier`, `getCurrentPrice` lookup), `routes/scale-configs.ts` (gated by `weighted_items`), `lib/csv-import.ts` (RFC-4180 parser + savepoint isolation), and `routes/stock.ts` (`stock_levels` -> `products` `FOR UPDATE` row-locked weighted-average cost update + `stock_movements` + `audit_logs`).
- **Web UI (`apps/web`):** Added `scanner.ts` (keyboard-wedge input + Enter), Arabic RTL pages (`ProductsPage`, `ScaleConfigsPage`, `StockReceivePage`, `StoreSettingsPage`), updated `HomePage.tsx`/`App.tsx`/`lib/api.ts`/`i18n/ar.ts`.
- **E2E & CI (`e2e/`, `.github/workflows/ci.yml`):** Added Playwright config (`workers: 1`), `e2e/helpers/{auth,db}.ts`, `e2e/phase1-auth.spec.ts` (3 tests), `e2e/phase3-products.spec.ts` (5 tests), and wired `pnpm test:e2e` + `push: [main]` into `ci.yml`.

## What was tested
- `pnpm verify` (all green):
  - `pnpm lint` (`eslint . && prettier --check .`) + `pnpm -r typecheck`: PASS
  - `@codro/shared`: 4 files, **78/78** tests passed (incl. `money-quantity.test.ts` 54, `scale-barcode.test.ts` 11, `catalog.test.ts` 8, `auth.test.ts` 5).
  - `@codro/web`: 2 files, **12/12** tests passed (`scanner.test.ts` 5, `App.test.tsx` 7).
  - `@codro/db`: 8 files, **19/19** tests passed.
  - `@codro/api`: 12 files, **26/26** tests passed (incl. multi-connection stock-receive concurrency, hand-calculated golden scenario, 24-op seeded stock simulator + recursive cashier leak checks, RBAC matrix, store feature toggles, CSV import, scale configs).
  - `pnpm test:e2e`: **8/8** Playwright tests passed (`phase1-auth.spec.ts` 3/3, `phase3-products.spec.ts` 5/5).
- `pnpm audit --audit-level=high`: PASS (0 HIGH/CRITICAL; 1 moderate dev advisory in `drizzle-kit > esbuild`).
- Independent `codro-reviewer` security audit: 0 CRITICAL, 0 HIGH — verdict **Safe to merge** (incl. approval of `e2e/phase1-auth.spec.ts:28` `nav-users` selector disambiguation).

## Known issues / open security findings
- **MEDIUM (`weighted_items` edge cases):** `PATCH /api/products/:id` gates only when `patch.soldBy === 'weight'` (pre-existing weighted item updates omitting `soldBy` pass when disabled); `GET /api/products/lookup/:barcode` returns `200`/`404` instead of `403 FEATURE_DISABLED` on weighted/scale barcodes when disabled; `GET /api/scale-configs/presets` is ungated static metadata.
- **MEDIUM (DoS bounds):** `parseJsonBody` buffers JSON before Hono `bodyLimit` middleware (`ProductsPage` reads `file.text()` before checking size); CSV import has no `MAX_CSV_ROWS` cap within `2MB` `MAX_CSV_BYTES`.
- **LOW:** `GET /api/products` has no `q` max length or SQL `LIMIT` and reads `row.sellingPricePiastres` directly instead of `getCurrentPrice` (`products.ts:261,1080`); `receiveStockResponseSchema.quantity` rejects negative post-receive stock string; `images` URLs allow arbitrary strings (`public_catalog` later) & CSV lacks formula prefix check; `LoginRateLimiter` in-memory per process.
- **Hardware note:** Scale-barcode parser is **NOT validated on a real physical scale** (configuration-driven presets + sample-label inference only).

## Decisions taken
- Keep Playwright `workers: 1` (`fullyParallel: false`) against shared `pos_test` DB until/unless per-worker DBs/ports exist.
- `POST /api/stock/receive` updates `products.cost_price_piastres` via weighted-average cost (`bigint` half-up; `recv_cost` when `old_qty <= 0`) under `stock_levels` -> `products` row locks when `unitCostPiastres` is provided.
- Money at JSON boundary uses checked `bigintToSafeInt`; quantities remain strict 3-decimal strings.

## Next step (ONE feature only)
- **Phase 4: Sale Flow (Most Critical)** on a new branch `feat/phase-4-sale-flow` from updated `main`.
- **Scope:** Additive migration `0002` (`sales.idempotency_payload_hash TEXT NULL`), shared contracts in `packages/shared/src/sales.ts`, minimal `POST /api/shifts/open` + `GET /api/shifts/current`, atomic `createSale` (`pg_advisory_xact_lock` -> payload-hash `409 IDEMPOTENCY_CONFLICT` vs replay -> `getCurrentPrice` + exact printed scale price -> `stock_levels` `ORDER BY product_id ASC FOR UPDATE` -> `store_sequences` `FOR UPDATE` -> `sales`/`sale_items`/`sale_payments`/`stock_movements`), POS checkout UI (`/pos`), deterministic Store Day Simulator (small in CI + large `pnpm test:sim:large` + golden scenario + independent SQL/TS oracle), E2E tests, and **20x concurrency gate**.
- **Critical rules (`AGENTS.md` + `docs/data-model.md`):** integer piastres, `calculateLineTotalPiastres`, zero cost/profit in cashier DTOs, server-side RBAC + IDOR (`cashier` own sales only), `weighted_items` server check (`403 FEATURE_DISABLED`), and full request/response schema contracts exported in Wave 1 before parallel Wave 2 streams start.
