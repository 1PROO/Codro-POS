# HANDOFF

Rewritten by the agent at the end of every feature. The next agent session starts by reading this file.

## Project state
- Current phase: Phase 0 complete (planning only, no code yet)
- Last completed feature: Phase 0 architecture & planning docs
- Branch: `docs/phase-0-planning` (committed locally; NOT pushed, awaiting user review & PR merge to `main`)
- `pnpm verify` status: N/A in Phase 0 (no `package.json` or application code yet; created in Phase 1)

## What was done (last session)
- Created `docs/PRD.md`: roles (`owner`/`manager`/`cashier`), RBAC/IDOR rules, v1 screens, business rules, IN/OUT scope, tagged `[ASSUMPTION]` items.
- Created `docs/adr/0001-stack.md`: confirmed `AGENTS.md` core stack, selected Hono + React/Vite (rejected Next.js), store-local Main PC + LAN + Caddy HTTPS + Tauri v2 (Phase 6+), two-tier offline plan.
- Created `docs/adr/0002-cloud-sync-and-public-api.md`: `store_id` multi-tenancy, one-way `sync_outbox` allowlist, read-only cloud DB role, per-store API keys, Phase 11 LAN Price Checker alignment.
- Created `docs/data-model.md`: full schema (`store_id` on all tables, integer piastres, price/cost snapshots, soft delete, `getCurrentPrice()`), plus exact `FOR UPDATE`, idempotency key, `store_sequences`, and RBAC/IDOR test specs.
- Created `docs/eta-receipt.md`: short post-delivery optional module note (disabled by default via `eta_enabled`); minimal zero-behavior v1 hooks only (no ETA UUID/queue tables).
- Created `docs/open-questions.md`: 10 pre-Phase 1 decisions with recommendations (including Caddy HTTPS vs plain HTTP trade-off) + 1 low-priority ETA note.
- Updated `docs/PLAN.md`: Phase 10 is licensing + admin dashboard only; ETA moved to post-delivery optional phase.

## What was tested
- Automated: N/A (Phase 0 planning only; zero application code written). Verified clean Git branch `docs/phase-0-planning`, `docs/`-only diff, no forbidden ETA chain/queue columns, and `docs/HANDOFF.md` < 120 lines.
- Manual (by the user): Pending user review of all 6 docs, confirmation of `[ASSUMPTION]` items in `docs/PRD.md`, answers to `docs/open-questions.md`, and PR merge to `main`.

## Known issues / security findings still open
- Open pre-Phase 1 decisions in `docs/open-questions.md` (notably #1 Windows store runtime and #2 Caddy local HTTPS vs plain HTTP `Secure` cookie + `X-Forwarded-For` trade-off).

## Decisions taken (also add an ADR in docs/adr/ if it is architectural)
- Application stack: Hono (Node.js LTS) + React/Vite RTL SPA in `pnpm` monorepo; Next.js rejected (`docs/adr/0001-stack.md`).
- Store topology: Main Windows PC hosts PostgreSQL + Hono + Caddy local HTTPS; Cashier PCs connect on LAN (`docs/adr/0001-stack.md`).
- Desktop shell: Browser kiosk in Phases 1–5; Tauri v2 in Phase 6+ for ESC/POS printing (`docs/adr/0001-stack.md`).
- Cloud boundary: One-way outbox sync + isolated read-only Public API; never exposes cost, profit, or exact qty (`docs/adr/0002-cloud-sync-and-public-api.md`).
- ETA e-receipts: OUT of v1 as an optional post-delivery module (`eta_enabled = false`); only minimal nullable/zero hooks in Phase 2 (`docs/eta-receipt.md`).

## Next step (ONE feature only)
- **Phase 1: Repo Foundation** on a NEW branch `feat/phase-1-foundation` (after `docs/phase-0-planning` is reviewed and merged into `main`).
- Scope: `pnpm` monorepo (`apps/api`, `apps/web`, `packages/db`, `packages/shared`), Docker Compose (`postgres:16`), `pnpm verify` (lint + typecheck + test), `.github/workflows/ci.yml` compatibility, `.env.example`, and auth with `owner`/`manager`/`cashier` roles.
- Critical `AGENTS.md` rules: server-side RBAC on every route, `httpOnly + Secure + SameSite` cookies (no `localStorage`/`sessionStorage`), login rate limiting with trusted-proxy-only `X-Forwarded-For`, Zod `.strict()` validation, IDOR protection.

## Instructions for the next agent
- Read `AGENTS.md`, `docs/open-questions.md` (check user's confirmed answers), and `docs/adr/0001-stack.md`, then implement ONLY Phase 1 on a NEW branch `feat/phase-1-foundation`.
