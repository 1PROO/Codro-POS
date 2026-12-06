# Codro POS (Egyptian supermarkets) — Agent Rules

Product: Codro POS, desktop-first POS for supermarkets in Egypt. Multiple cashiers sell at the same time from one shared store database. End-of-day report per cashier with profit/loss. Receipt with store logo. Arabic-first UI (RTL).
Full product spec: docs/PRD.md. Decisions: docs/adr/. Current state: docs/HANDOFF.md.

## Start of every session
1. Read docs/HANDOFF.md first. Continue ONLY the "Next step" written there.
2. Do not redesign anything that is already built. If the plan seems wrong, stop and tell the user.

## Git workflow (never break)
- NEVER commit or push to `main`. One branch per feature: `feat/<short-name>`.
- Merge happens only through a Pull Request after CI is green. Never merge yourself.
- Commit small and often. Never force-push.

## Definition of done (every feature)
Run `pnpm verify` (= lint + typecheck + test). All three must pass. Then:
1. Run the `security-audit` skill. Fix HIGH/CRITICAL findings before continuing.
2. Run the `feature-handoff` skill to update docs/HANDOFF.md.
3. Give the user a MANUAL TEST list (exact steps, URLs, test users) before saying "done".

## Stack (decided in docs/adr/0001-stack.md — do not change without asking)
TypeScript strict, pnpm, PostgreSQL, Drizzle ORM, zod validation, Docker Compose for all services (db, etc.), Vitest.
Always install the LATEST stable version of each package yourself; never assume from memory.

## Money and stock rules (critical)
- Money = integer piastres (قروش). NEVER floats. Currency EGP.
- A sale item stores a SNAPSHOT of sale price AND cost price at sale time. Profit is computed from the snapshot, never from the current product price.
- Stock changes happen ONLY inside one DB transaction with row-level locking (`SELECT ... FOR UPDATE`) or SERIALIZABLE isolation. Two cashiers selling the last unit at the same time: one succeeds, one gets a clear error. Stock must never go negative unless the store setting explicitly allows it.
- Every "create sale" request carries an idempotency key. A double click or network retry must NEVER create two invoices.
- Every stock movement writes a row in `stock_movements` (sale, purchase, return, adjustment). Never edit stock without a movement row.
- Never hard-delete products, sales, or users. Soft delete only.
- Invoice numbers are sequential per store and gap-free (no random IDs on printed receipts).

## Multi-store and public catalog (future-proofing, built from day one)
- EVERY table has `store_id`. Every query is scoped by it. No exceptions.
- Products have public-facing fields from the start: name_ar, name_en, description, images, category, slug, `is_published`. Only published products may ever be exposed outside the POS.
- Selling price comes from ONE function (e.g. `getCurrentPrice(productId, storeId)`). The cashier screen, price checker and public API all use it. Never compute price elsewhere.
- Availability is exposed as in_stock / low / out_of_stock, never the exact quantity.
- The public website and price checker NEVER connect to the store database directly. Public API is separate, read-only, per-store API key, and can never return cost price, profit, or customer data.
- Build the website, public API, and price checker ONLY in their own phases (see docs/PLAN.md). Until then, just keep the data model ready.

## Security rules (server-side only)
- Authorization (roles: owner, manager, cashier) is checked on the SERVER for every request. Never trust the client or hide buttons as protection.
- Prevent IDOR: a cashier can never read another cashier's shift/report by changing an ID in the URL. Always scope queries by the authenticated user/role.
- Validate ALL input with zod on the server. Reject unknown fields.
- Session token only in httpOnly + Secure + SameSite cookie. NEVER in localStorage/sessionStorage.
- Rate-limit login. If behind a proxy, handle X-Forwarded-For safely (trusted proxy only) so IPs cannot be spoofed.
- Cost prices and profit are visible to owner/manager only.
- No secrets in code. Use .env (git-ignored) and keep .env.example updated.

## Per-store feature toggles
- Core features (sales, shifts, products, stock, reports, receipts) are always enabled and are not toggles.
- Optional features live in `store_features` (`weighted_items`, `credit_sales`, `returns`, `suppliers_purchases`, `stocktake`, `price_checker`, `public_catalog`, `eta_receipt`).
- The SERVER enforces toggles: any route of a disabled feature returns `403 FEATURE_DISABLED`. Hiding UI is never enough.
- The data model for every feature always exists; toggles only enable behavior.
- Only the `owner` can change toggles; each change is written to `audit_logs`.

## Code rules
- Small files, small functions. No dead code, no TODO left without an entry in HANDOFF.md.
- Every feature ships with tests, including at least one concurrency test for anything touching stock or invoices.
- Arabic UI text lives in a translations file, not hard-coded in components.

## Skills (load only when needed, they live in /skills)
- feature-handoff: after every feature.
- security-audit: after every feature, before PR.
- Use the design skill/prototype images in /prototype when building UI.

## Ask the user before
Changing the database schema in a way that drops data, adding a paid dependency, changing the stack, or touching anything outside the current feature.
