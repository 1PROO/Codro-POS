# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 1 complete (Repo Foundation + Auth)
- Last completed feature: Monorepo foundation, Postgres auth schema/migrations, RBAC/rate-limited auth API, and minimal Arabic RTL web UI
- Branch: `feat/phase-1-foundation` (committed locally; NOT pushed, awaiting user manual tests, PR, and CI merge to `main`)
- `pnpm verify` status: PASS (lint + typecheck + 26 Vitest tests across `@codro/shared`, `@codro/db`, `@codro/api`, `@codro/web`)

## What was done
- Root monorepo & tooling: `package.json` (`packageManager: pnpm@12.26.0`, `pnpm verify`), `pnpm-workspace.yaml` (`allowBuilds`), `tsconfig.base.json` (strict), `eslint.config.mjs`, `.prettierrc`, `docker-compose.yml` (`postgres:16` with `pos_dev` + `pos_test`), `.env.example`, `.gitattributes`.
- `packages/shared` (`@codro/shared`): `USER_ROLES`, `CREATABLE_USER_ROLES`, strict Zod schemas (`loginRequestSchema`, `createUserRequestSchema`, `updateUserRequestSchema`, `uuidParamSchema`) rejecting unknown fields, and safe DTO types.
- `packages/db` (`@codro/db`): Drizzle schema + SQL migration `0000_huge_midnight.sql` for `stores`, `users`, `sessions`, `audit_logs` only (`store_id` on every child table, partial `UNIQUE (store_id, username) WHERE deleted_at IS NULL`, nullable `audit_logs.actor_id` documented in `docs/data-model.md`).
- `apps/api` (`@codro/api`): Zod startup env validation (`src/config/env.ts`), Argon2id (`@node-rs/argon2`), SHA-256 session tokens in `HttpOnly + Secure + SameSite=Lax` cookies, deny-by-default RBAC (`src/middleware/rbac.ts`), Origin CSRF guard, IP + username rate limiter with exponential backoff & trusted-proxy-only `X-Forwarded-For` (`src/lib/client-ip.ts`, `src/lib/login-rate-limiter.ts`), endpoints (`GET /api/health`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`, `GET/POST /api/users`, `PATCH /api/users/:id`, plus dev/test-only `/api/probes/manager-only` and `/api/probes/users/:userId/summary` excluded in `production`), `audit_logs` writer, and `pnpm bootstrap:owner` CLI (`src/scripts/bootstrap-owner.ts`).
- `apps/web` (`@codro/web`): Arabic RTL (`dir="rtl"`) React + Vite SPA with `src/i18n/ar.ts`, Vite `/api` proxy, `/login`, role landing `/`, and `/users` (owner-only; surfaces server `403`), zero `localStorage`/`sessionStorage`.

## What was tested
- Automated (`pnpm verify` + `pnpm --filter @codro/web build` + `pnpm audit --audit-level=high`):
  - `@codro/shared`: `auth.test.ts` (5/5 passed — `.strict()` rejection & input validation).
  - `@codro/db`: `schema.test.ts` (3/3 passed against real `postgres:16` — partial unique index, soft-delete username reuse, role `CHECK`, unique `token_hash`, nullable `actor_id`).
  - `@codro/api`: 7 suites, 16/16 passed against real `postgres:16` (`env.test.ts`, `rbac-matrix.test.ts`, `deny-by-default.test.ts` including production probe exclusion, `idor.test.ts`, `auth-security.test.ts`, `rate-limit.test.ts` including untrusted vs trusted-proxy `X-Forwarded-For`, `zod-strict.test.ts`).
  - `@codro/web`: `App.test.tsx` (2/2 passed — RTL login, zero browser storage, cashier `403` on `/users`).
  - `pnpm audit --audit-level=high`: exited 0 (0 HIGH/CRITICAL).
- Manual (for user before PR merge): `docker compose up -d`, `pnpm install`, `pnpm db:migrate`, `pnpm bootstrap:owner`, start API & Web, test owner/manager/cashier RBAC, 6 wrong passwords rate limit, DevTools cookie & empty storage check, and live cashier deactivation.

## Known issues / open security findings
- **MEDIUM (in-memory rate limiter):** `LoginRateLimiter` stores buckets in API process memory (resets on restart; assumes single Main Store PC process per store).
- **LOW (dev dependency audit):** 1 moderate advisory in `drizzle-kit > @esbuild-kit/* > esbuild <=0.24.2` (dev CLI only; `pnpm audit --audit-level=high` exits 0).
- Open Phase 3/8 questions in `docs/open-questions.md` (#3/#4 scale model + sample label, #5 credit sales rules) remain deferred until Phase 3 / Phase 8.

## Decisions taken
- Installed `pnpm@12.26.0` using `allowBuilds` in `pnpm-workspace.yaml`; pinned `typescript@^6.0.3` for `typescript-eslint@8.74.0` compatibility (`<6.1.0`).
- Used `@node-rs/argon2` (`Algorithm.Argon2id` = `2`) for native prebuilt Argon2id on Windows and Linux without `node-gyp`.
- Made `audit_logs.actor_id` explicitly nullable in `docs/data-model.md` so failed logins for unknown usernames are audited.
- Separated `pos_dev` (`DATABASE_URL`) and `pos_test` (`TEST_DATABASE_URL`) in `docker-compose.yml` so `pnpm verify` never truncates bootstrapped dev data.

## Next step (ONE feature only)
- **Phase 2: Full Database Schema + Migrations + Seed** on a NEW branch `feat/phase-2-schema` (after Phase 1 PR is manually tested and merged to `main`).
- Tables to add in `packages/db/src/schema.ts` & Drizzle migrations per `docs/data-model.md`: `store_settings`, `store_features` (with default toggles), `scale_barcode_configs`, `pos_terminals`, `categories`, `products` (public catalog fields `name_ar`, `name_en`, `description`, `images`, `slug`, `is_published`, `sold_by`, `unit_type`, integer piastres prices, `vat_rate_bps`), `product_barcodes` (`pack_quantity`), `stock_levels`, `stock_movements`, `store_sequences`, `shifts`, `sales`, `sale_items`, `sale_payments`.
- Shared pure functions & indexes: `getCurrentPrice(productId, storeId, db)` and `calculateLineTotalPiastres(quantityMilli, unitPricePiastres)` (`bigint` half-up rounding in `packages/shared`); B-tree indexes on barcode & SKU; composite indexes starting with `store_id`; `NUMERIC(12,3)` quantities; soft delete (`deleted_at`); idempotent dev seed script.
