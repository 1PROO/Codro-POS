# PLAN — POS for Egyptian supermarkets

How each phase runs (same loop every time):
1. NEW agent session. First message: "Read AGENTS.md and docs/HANDOFF.md".
2. Give the phase prompt (generated with the meta-prompt below, reviewed by the user). Use PLAN mode first.
3. Agent builds on branch `feat/<name>`, runs `pnpm verify`, `security-audit`, `feature-handoff`.
4. User does the MANUAL TESTS. Then push, open PR, wait for green CI, merge.
5. `git switch main && git pull`. Next phase in a NEW session.

## Meta-prompt (give to a strong chat model; fill the brackets)

```
Act as a principal software architect. I am building a POS system for Egyptian supermarkets.
Stack (fixed): TypeScript, pnpm, PostgreSQL, Drizzle, zod, Docker Compose, Vitest.
Rules are in AGENTS.md (money in integer piastres, stock changes in transactions with row
locking, idempotency keys, server-side RBAC, IDOR protection, soft delete).
Current phase: [PHASE NAME FROM PLAN.md].
Handoff from the previous phase: [PASTE HANDOFF.md].
Generate ONE concise, precise prompt for a coding agent to implement ONLY this phase.
Include: exact tables/columns and indexes where relevant, the required keywords below,
tests to write (including a concurrency test where stock or invoices are involved),
and the manual test steps I must run myself. Do not add features outside the phase.
Required keywords for this phase: [FROM THE PHASE TABLE]
```

Always READ the generated prompt before sending it. Fix anything that does not match the store's reality.

## Phase 0 — Planning (no code, can take days, this is normal)
Deliverables written by the agent in plan mode, reviewed by the user:
- docs/PRD.md: users, roles, screens, rules, what is OUT of scope for v1.
- docs/adr/0001-stack.md: confirm stack. Decide the deployment shape: one "main" PC in the store hosting the database, cashier PCs connecting over LAN, desktop shell (Tauri or similar), and the offline plan.
- docs/data-model.md: tables, relations, indexes.
- docs/adr/0002-cloud-sync-and-public-api.md: how the store data syncs to the cloud (store -> cloud, one direction for the catalog), and the design of a read-only public API (published products, price, availability only). Decide `store_id` multi-tenancy.
- docs/eta-receipt.md: requirements of the Egyptian Tax Authority e-receipt system, checked against the OFFICIAL ETA documentation (do not rely on third-party blogs). Decide if v1 must integrate.
Manual test: user reads everything and answers every open question.

## Phases (each = one branch + one PR)

| # | Phase | Required keywords in the prompt | Manual tests the user must run |
|---|---|---|---|
| 1 | Foundation: repo, Docker Compose, `pnpm verify`, CI, env handling, auth with roles (owner/manager/cashier) | server-side RBAC, httpOnly cookie, rate limiting, X-Forwarded-For, IDOR protection | Login as each role; cashier opens an owner URL and gets 403/404; 6 wrong logins get blocked |
| 2 | Database schema + migrations + seed (stores, products with public fields, barcodes, stock, sales, sale_items, stock_movements, shifts, users, store_settings) + indexes. `store_id` on every table | B-tree index on barcode and sku, composite indexes starting with store_id, unique constraints per store, soft delete, integer piastres, is_published, single price function | Run migration on empty DB; check seed; search a barcode and confirm it is fast |
| 3 | Products and receiving stock: add product (barcode via scanner, buy price, sell price), bulk import CSV, stock-in with movement log | zod validation, stock_movements, audit log, scanner works as keyboard input + Enter | Scan 5 products; import CSV with a bad row; edit price and confirm old sales keep old price |
| 4 | **Sale flow (most critical)**: scan items, cart, discount, payment, invoice, stock decrement | SERIALIZABLE transaction or SELECT FOR UPDATE, idempotency key, gap-free invoice number, cost+price snapshot | Two browsers/PCs sell the LAST unit at the same second: exactly one succeeds. Double-click Pay: one invoice only. Sell more than stock: clear error |
| 5 | Shifts and end-of-day report per cashier: open/close shift, cash count, sales total, profit/loss, difference | role-based visibility, report queries scoped by cashier, profit from cost snapshot | Cashier A and B sell; report shows each total correctly; cashier A cannot open B's report by changing the URL; profit matches a hand calculation |
| 6 | Receipt printing with store logo (thermal 58/80mm, ESC/POS, Arabic text), reprint, A4 fallback | ESC/POS, Arabic shaping/RTL, logo bitmap | Print on the real printer; Arabic reads correctly; reprint is marked as duplicate |
| 7 | Returns/refunds, voids, manager approval, price override audit | audit log, manager approval, idempotency on refunds | Return an item: stock goes back, report adjusts; cashier cannot void without approval |
| 8 | Purchases and suppliers, credit sales (آجل) and customer balances, low-stock alerts, stocktake | row locking on stock, ledger entries, no negative balance corruption | Receive purchase; sell on credit; pay part; balance correct |
| 9 | Offline mode + sync + backup/restore | outbox pattern, idempotent sync, conflict rules | Cut the network mid-shift; sales continue; reconnect with no duplicates; restore a backup |
| 11 | Price Checker screen in the store (LAN-only page, scan barcode -> name + current price + offer). Read-only, kiosk mode, approved device only | getCurrentPrice reuse, LAN-only, no cost/quantity exposure, rate limiting | Scan 10 products; price equals the cashier screen; change a price and see it update; cost price never appears in the response |
| 12 | Catalog sync to cloud + public read-only API + store website/widget (products, price, in stock / out of stock) | outbox pattern, per-store API key, read-only role, no cost/profit in responses, cache with "last updated" | Sell the last unit: website shows out of stock; unpublish a product: disappears; call the API with another store's key and get nothing; check the API response for any cost field |
| 10 | Licensing (activation code per device) + admin dashboard | signed license, device binding, offline grace period | Activate on a clean PC; expired license behaves as designed |
| Opt | Post-delivery (Optional): ETA e-receipt module (per docs/eta-receipt.md), disabled by default per store | per-store flag, async submission, QR & chaining | Enable per store; test receipt reaches ETA sandbox |

Rules for the plan itself:
- Do not start phase N+1 before phase N is merged and manually tested.
- If a phase grows too big, split it. Never mix two phases in one branch.
- Pilot in 3-5 real stores after phase 6 at the latest, then continue.
