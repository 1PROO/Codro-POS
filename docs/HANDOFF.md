# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 0 complete (planning revised, no code yet)
- Last completed feature: Phase 0 planning docs + concurrency/weighted/toggle refinements
- Branch: `docs/phase-0-planning` (committed locally; NOT pushed, awaiting user review & PR merge to `main`)
- `pnpm verify` status: N/A in Phase 0 (no `package.json` or application code yet; created in Phase 1)

## What was done (last session)
- Updated `AGENTS.md`: added `## Per-store feature toggles` (`store_features`, server-enforced `403 FEATURE_DISABLED`, owner-only + `audit_logs`).
- Updated `docs/data-model.md`: added `store_features` & `scale_barcode_configs`, converted quantities/thresholds to `NUMERIC(12,3)`, added `sold_by`/`unit_type` on `products`, single half-up `calculateLineTotalPiastres()`, exact `createSale` lock order (`pg_advisory_xact_lock` -> idempotency lookup -> `FOR UPDATE` stock sorted by `product_id` -> `store_sequences`), plus fractional stock & non-409 idempotency concurrency test specs.
- Updated `docs/PRD.md`: moved weighted items IN v1 (Phases 3–4, scale label + manual weight), documented `store_features` defaults & governance, moved first real pilot milestone to after Phase 7 (returns).
- Updated `docs/adr/0001-stack.md`: moved Caddy local HTTPS from Phase 1 to Phase 10 installer (`localhost` used in dev), added Phase 6 Tauri same-origin `SameSite` cookie risk note.
- Updated `docs/PLAN.md`: reordered phases `1..12` + `Opt`, updated Phases 2/3/4/8/10 for `store_features`, weighted items, credit sales toggle, and installer/Caddy; pilot moved to after Phase 7.
- Updated `docs/open-questions.md` & `docs/eta-receipt.md`: added Phase 3 scale model/sample barcode blockers, weighted entry mode, credit sales rules, and aligned `eta_receipt` toggle.

## What was tested
- Automated: N/A (Phase 0 planning only; zero application code written). Verified branch `docs/phase-0-planning`, `AGENTS.md` + `docs/`-only diff, zero forbidden ETA chain/queue columns, and `docs/HANDOFF.md` < 120 lines.
- Manual (by the user): Pending review of all docs, answers to `docs/open-questions.md` (Phase 3 scale model/sample label before Phase 3), and PR merge to `main`.

## Known issues / security findings still open
- Open decisions in `docs/open-questions.md` (#1 Windows runtime, #2 Caddy in Phase 10 vs plain HTTP trade-off, #3/#4 scale model + sample label needed before Phase 3, #5 credit sales rules).
- Phase 6 risk to test early: Tauri WebView2 must load from the same origin as the API so `SameSite` session cookies are sent (`docs/adr/0001-stack.md`).

## Decisions taken (also add an ADR in docs/adr/ if it is architectural)
- Stack & topology: Hono + React/Vite (`pnpm` monorepo; Next.js rejected), Main PC + LAN, `localhost` dev, Caddy local HTTPS in Phase 10 installer, Tauri v2 in Phase 6+ (`docs/adr/0001-stack.md`).
- Cloud boundary: One-way outbox sync + isolated read-only Public API (`docs/adr/0002-cloud-sync-and-public-api.md`).
- Sale lock order: `pg_advisory_xact_lock(store_id, idempotency_key)` -> idempotency lookup -> `FOR UPDATE` stock -> `store_sequences` (`docs/data-model.md`).
- Weighted items IN v1 (`NUMERIC(12,3)`, half-up piastre rounding, configurable `scale_barcode_configs`); `store_features` toggles server-enforced (`403 FEATURE_DISABLED`); ETA optional post-delivery (`docs/eta-receipt.md`).

## Next step (ONE feature only)
- **Phase 1: Repo Foundation** on a NEW branch `feat/phase-1-foundation` (after `docs/phase-0-planning` is reviewed and merged into `main`).
- Scope: `pnpm` monorepo (`apps/api`, `apps/web`, `packages/db`, `packages/shared`), Docker Compose (`postgres:16`), `pnpm verify`, CI, `.env.example`, and auth (`owner`/`manager`/`cashier`) on `localhost` dev.
- Critical `AGENTS.md` rules: server-side RBAC, `httpOnly + Secure + SameSite` cookies, rate-limited login with trusted-proxy-only `X-Forwarded-For`, Zod `.strict()`, IDOR protection.

## Instructions for the next agent
- Read `AGENTS.md`, `docs/open-questions.md`, and `docs/adr/0001-stack.md`, then implement ONLY Phase 1 on a NEW branch `feat/phase-1-foundation`.
