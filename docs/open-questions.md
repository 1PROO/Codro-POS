# Codro POS — Open Questions (Pre-Phase 1 & Pre-Phase 3 Decisions)

Please confirm or override each recommendation. Items marked **Phase 3 Blocker** do not block Phase 1–2, but must be answered before Phase 3 begins.

---

## Decisions Needed

1. **Main PC Runtime in Real Stores (Windows):**
   - **Options:** (A) Native Windows PostgreSQL 16 + Node.js Windows service vs (B) Docker Desktop on Windows.
   - **Recommendation:** **(A) Native Windows PostgreSQL + Node service** in stores (avoids WSL2 RAM overhead and Docker Desktop commercial licensing on client PCs), while keeping **Docker Compose** for dev and CI.

2. **Local HTTPS (Caddy in Phase 10 Installer) vs Simplest HTTP Alternative on Store LAN:**
   - **Context:** Local dev (Phases 1–9) uses `localhost`, where Chromium treats HTTP as a secure context and `Secure` cookies work without Caddy. For multi-PC store LANs, Caddy local HTTPS (`https://pos.codro.local` + store local CA cert) is scheduled in the **Phase 10 Windows installer**.
   - **Simplest alternative:** Plain HTTP on LAN (`http://192.168.x.x:3001`) without Caddy.
   - **What we lose if we pick the simplest alternative (Plain HTTP):**
     1. **Cookie `Secure` flag breaks on LAN:** Browsers refuse to store or send `Secure` cookies over non-localhost `http://` LAN IPs — forcing us to disable `Secure` (violating `AGENTS.md` and exposing session cookies in plaintext on store LAN/Wi-Fi).
     2. **`X-Forwarded-For` proxy safety & transport encryption:** Without a trusted local reverse proxy, the API must ignore `X-Forwarded-For` (rate-limiting strictly on direct socket IP, breaking if a proxy/NAT is introduced later), and credentials + session tokens travel unencrypted over the store LAN.
   - **Recommendation:** Keep `localhost` for Phases 1–9 dev, and bundle **Caddy local HTTPS** in the **Phase 10 installer**.

3. **Scale Model & Sample Label (`[BLOCKER FOR PHASE 3]`):**
   - **Context:** Weighted items are **IN v1** (Phases 3–4, behind `weighted_items` toggle). Scale barcode formats differ across brands/models (`scale_barcode_configs`).
   - **Question:** Which electronic scale brand/model does the first pilot store use? Please provide **one real sample printed label / 13-digit barcode number** (and what product/weight/price it represents) **before Phase 3 starts**.

4. **Weighted Item Entry Mode in First Store (`[BLOCKER FOR PHASE 3]`):**
   - **Question:** Does the first store print barcode labels at a deli/produce scale (`mode a`), or does the cashier weigh at checkout and type the weight manually (`mode b`), or use both?
   - **Recommendation:** Build **both modes** in Phases 3–4 (`scale_barcode_configs` parser + manual decimal weight input), gated by `store_features.weighted_items` (default `false`).

5. **Credit Sales (`آجل`) Rules (Phase 8, Behind `credit_sales` Toggle):**
   - **Questions:**
     - Should each customer have a **hard credit limit** (block sale if exceeded) or soft warning with owner/manager override?
     - Who can approve selling on credit (`owner`/`manager` only vs `cashier` up to customer's limit)?
     - How are partial payments handled (at sale time via `mixed` cash+credit, and later partial repayments against customer balance)?
   - **Recommendation:** Hard `credit_limit_piastres` per customer (overrideable only by `owner`/`manager` with `audit_logs`), cashiers allowed within approved customer limit once `credit_sales` is enabled, and full partial-payment + FIFO/ledger repayment support in `customer_ledger`.

6. **Multi-Barcode & Pack/Carton Units:**
   - **Options:** (A) Support `pack_quantity` on `product_barcodes` (1 carton barcode deducts N base units) in Phase 2/3 vs (B) Strictly 1:1 barcodes in v1.
   - **Recommendation:** **(A) Support `pack_quantity`** in Phase 2/3; common in Egyptian supermarkets.

7. **VAT Calculation in v1:**
   - **Options:** (A) Default `vat_rate_bps = 0` & `prices_include_vat = false` (zero VAT math/display in v1) vs (B) Active VAT breakdown per item on receipts in v1.
   - **Recommendation:** **(A) Default 0 / inactive in v1**.

8. **Cashier Shift Closing Mode:**
   - **Options:** (A) Blind cash count (cashier enters counted cash before seeing expected total) vs (B) Show expected cash before counting.
   - **Recommendation:** **(A) Blind cash count**.

9. **Cashier Discount Permission & Negative Stock Default:**
   - **Recommendation:** `max_cashier_discount_bps = 0` (manager/owner approval required for discounts) and `allow_negative_stock = false` (strictly block negative stock), both configurable by `owner` in `store_settings`.

10. **Default Low-Stock Threshold & Cashier Login UX:**
    - **Recommendation:** `default_low_stock_threshold = 5.000` (with per-product override) and **username + password** login in Phase 1 (revisit quick-PIN terminal switch only if pilot cashiers request it).

---

## Low-Priority Notes (Deferred to Future Optional ETA Module — Not a v1 Blocker)

- **ETA Device Serial per Cashier Lane:** When/if the optional post-delivery ETA e-receipt module (`eta_receipt`) is built for a paying store, confirm on `eta.gov.eg` whether each physical cashier PC (`pos_terminals`) must have its own registered ETA device serial number or if multiple lanes can share one store POS serial.
