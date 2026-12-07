# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 2 complete (Full Database Schema + Migrations + Seed + Shared Money/Quantity Functions)
- Last completed feature: Root `.env` loader fix, pure `bigint` money/quantity helpers, full Phase 2 Drizzle schema + migration `0001`, append-only/immutability triggers, `initializeStore`, `getCurrentPrice`, and idempotent dev seed (`pnpm db:seed`)
- Branch: `feat/phase-2-schema` (5 local commits ahead of `main`; NOT pushed, awaiting user manual tests, PR, and CI merge to `main`)
- `pnpm verify` status: PASS (lint + typecheck + 79 Vitest tests across 18 files in `@codro/shared`, `@codro/db`, `@codro/api`, `@codro/web`)

## What was done
- **Root `.env` fix (`packages/db`, `apps/api`):** Added `findRepoRoot`, `loadRootEnv`, `requireDatabaseUrl` (`packages/db/src/env-loader.ts`) walking up to `pnpm-workspace.yaml` so `pnpm bootstrap:owner`, `pnpm db:migrate`, `pnpm db:seed`, `drizzle-kit`, and `apps/api` always load the single root `.env` and fail with a clear path hint if missing.
- **Shared pure helpers (`packages/shared`):** Added `domain.ts` (feature keys/defaults, sold-by/unit, scale, movement, sequence, shift, sale, payment enums) and `money-quantity.ts` (`parseQuantityToMilli`, `formatMilli`, `calculateLineTotalPiastres` half-up `bigint` math, zero floats).
- **Schema & migration `0001` (`packages/db`):** Kept `0000_huge_midnight.sql` untouched; added `0001_eminent_medusa.sql` for all 14 core tables (`store_settings`, `store_features`, `scale_barcode_configs`, `pos_terminals`, `categories`, `products`, `product_barcodes`, `stock_levels`, `stock_movements`, `store_sequences`, `shifts`, `sales`, `sale_items`, `sale_payments`) with `UNIQUE (store_id, id)` + composite FKs `(store_id, parent_id)` (including upgraded `sessions`/`audit_logs` user FKs), `NUMERIC` 3-decimal `CHECK`s, `BIGINT` (`mode: 'bigint'`) money/sequences, partial unique indexes, B-tree `(store_id, barcode)` index, and `BEFORE UPDATE OR DELETE` append-only triggers on `audit_logs`, `stock_movements`, `sale_items`, `sale_payments` plus `sales` column-immutability trigger.
- **Store init, pricing & dev seed (`packages/db`, `apps/api`):** Added `initializeStore(db, storeId)` (wired into `bootstrap-owner.ts`), `getCurrentPrice(productId, storeId, db)` (throws `ProductNotFoundError`, omits cost), and `pnpm db:seed` (`seed.ts`, `seed-data.ts`, `run-seed.ts`: 6 categories, 40 products [34 unit, 6 weight kg, 4 unpublished], 43 barcodes incl. pack barcodes, `stock_levels` + initial `stock_movements`, 1 DEMO prefix-`20` scale config; refuses `NODE_ENV=production` or non-`_dev`/`_test` DBs).

## What was tested
- Automated (`pnpm verify` + `pnpm audit --audit-level=high`):
  - `@codro/shared`: `auth.test.ts` (5/5), `money-quantity.test.ts` (37/37 — strict parsing, formatting, half-up rounding table, huge `bigint`s).
  - `@codro/db`: `env-loader.test.ts` (5/5), `schema.test.ts` (3/3), `migrations.test.ts` (2/2 — empty DB + `0000`->`0001` upgrade preserving rows), `constraints.test.ts` (2/2 — every `CHECK` incl. 4-decimal rejection + all 8 partial unique indexes), `triggers-and-fks.test.ts` (2/2 — 18 cross-store composite FKs + append-only/`sales` triggers), `store-init-pricing.test.ts` (2/2), `seed.test.ts` (2/2 — idempotency + prod/non-dev refusal), `barcode-perf.test.ts` (1/1 — 50k products `EXPLAIN` uses `Index Scan`/`Index Only Scan` on `product_barcodes_store_barcode_active_idx`).
  - `@codro/api` (16/16 across 7 suites) & `@codro/web` (2/2).
  - `pnpm audit --audit-level=high`: exited 0 (0 HIGH/CRITICAL).
- Manual (for user before PR merge): fresh `docker compose down -v && up -d`, `db:migrate`, `bootstrap:owner`, `db:seed` x2 idempotency, inspect tables/counts, `EXPLAIN` barcode scan, negative price + `stock_movements` `UPDATE` failure checks, PR + CI green.

## Known issues / open security findings
- **MEDIUM (carried from Phase 1):** `LoginRateLimiter` stores buckets in API process memory (assumes single Main Store PC process).
- **LOW (dev dependency audit):** 1 moderate advisory in `drizzle-kit > @esbuild-kit/* > esbuild <=0.24.2` (dev CLI only; `pnpm audit --audit-level=high` exits 0).
- **Production DB hardening note (for Phase 10 installer):** The production app PostgreSQL role must NOT have `TRUNCATE` privilege so row-level append-only triggers cannot be bypassed.
- Open Phase 3/8 questions in `docs/open-questions.md` (#3/#4 scale model + sample label, #5 credit sales rules) remain deferred.

## Decisions taken
- Used `NUMERIC` (no scale typmod) + `CHECK (col = round(col, 3) AND abs(col) < 1000000000)` so Postgres rejects 4-decimal quantities instead of silently rounding; code/tests compare via `parseQuantityToMilli`/`formatMilli` (`docs/data-model.md`).
- Used Drizzle `bigint(..., { mode: 'bigint' })` with `.default(sql\`0\`)` (so `drizzle-kit` snapshot JSON serializes cleanly) and `getCurrentPrice` returning `bigint`; **Phase 3 API rule:** convert `bigint` to JSON via ONE checked helper throwing if `> Number.MAX_SAFE_INTEGER` (exact JSON money format decided in Phase 3).
- Upgraded `sessions` and `audit_logs` user FKs to composite `(store_id, user_id)` in `0001` and added `BEFORE UPDATE OR DELETE` triggers on `audit_logs`, `stock_movements`, `sale_items`, `sale_payments`, and `sales`.

## Next step (ONE feature only)
- **Phase 3: Products, Weighted Items & Stock Receiving** on a NEW branch `feat/phase-3-products` (after Phase 2 PR is manually tested and merged to `main`).
- Scope: CRUD/search for `categories`, `products` (Arabic/English/slug/SKU/`is_published`, `sold_by`/`unit_type`, cost & selling price in integer piastres, `getCurrentPrice` reuse), `product_barcodes` (`pack_quantity`), `scale_barcode_configs` (behind `weighted_items` toggle -> `403 FEATURE_DISABLED` when off), CSV bulk import with strict Zod validation, and stock-in receiving (`stock_levels` + `stock_movements` inside DB transaction with `FOR UPDATE` + `audit_logs`).
- Key rules: enforce server-side RBAC (`owner`/`manager` only for mutations and cost prices; never expose `cost_price_piastres` to `cashier`), reject unknown Zod fields, use ONE checked `bigint`-to-JSON helper at the API boundary, and add Arabic RTL UI using `apps/web/src/i18n/ar.ts`.
