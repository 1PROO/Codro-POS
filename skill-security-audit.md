---
name: security-audit
description: Run after every feature and before opening a PR. Reviews the changed code for security problems specific to this POS (auth, roles, IDOR, stock races, money, input validation).
---

# security-audit

Review only the code changed on this branch (`git diff main...HEAD`), then report findings as CRITICAL / HIGH / MEDIUM / LOW with file and line.

Checklist:
1. Authorization: every route/server action checks the session AND the role on the server. List any endpoint without a check.
2. IDOR: can a cashier change an id/URL/query param and read another cashier's shift, sales or report? Are all queries scoped by user/role/store?
3. Input: zod validation on every input, unknown fields rejected, numeric ranges checked (quantity > 0, price >= 0, discount <= total).
4. Sessions: httpOnly + Secure + SameSite cookie. Nothing sensitive in localStorage/sessionStorage. Logout invalidates the session server-side.
5. Login protection: rate limiting exists; X-Forwarded-For is only trusted from a known proxy.
6. Stock and invoices: stock change inside a transaction with row lock or SERIALIZABLE; idempotency key on sale creation; no negative stock path; stock_movements row written.
7. Money: integers only, no float math, cost/sale snapshot stored on sale items, discounts cannot make a negative total.
8. Data exposure: cost price and profit never returned to cashier role (check API responses, not only the UI).
9. Secrets: nothing in code or git history; .env.example updated.
10. Dependencies: run `pnpm audit`; report HIGH/CRITICAL.
11. Logs/audit trail: voids, refunds, price overrides, and stock adjustments record who did it and when.

Output:
- A short report (max 40 lines).
- Fix CRITICAL and HIGH issues now, add a test for each fix.
- Put remaining MEDIUM/LOW items in HANDOFF.md under "Known issues".
- Say clearly: "Safe to merge" or "Not safe to merge, because ...".
