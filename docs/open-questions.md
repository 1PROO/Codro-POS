# Codro POS — Open Questions (Pre-Phase 1 Decisions)

Please confirm or override each recommendation before Phase 1 begins.

---

## Decisions Needed Before / During Early Phases

1. **Main PC Runtime in Real Stores (Windows):**
   - **Options:** (A) Native Windows PostgreSQL 16 + Node.js Windows service vs (B) Docker Desktop on Windows.
   - **Recommendation:** **(A) Native Windows PostgreSQL + Node service** in stores (avoids WSL2 RAM overhead and Docker Desktop commercial licensing on client PCs), while keeping **Docker Compose** for dev and CI.

2. **Local HTTPS (Caddy) vs Simplest HTTP Alternative on Store LAN:**
   - **Options:** (A) **Caddy local HTTPS** (`https://pos.codro.local` + store local CA cert installed on Cashier PCs) vs (B) **Plain HTTP** (`http://192.168.x.x:3001`) without Caddy.
   - **Recommendation:** **(A) Caddy local HTTPS.**
   - **What we lose if we pick the simplest alternative (Plain HTTP):**
     1. **Cookie `Secure` flag breaks on LAN:** Browsers refuse to store or send `Secure` cookies over non-localhost `http://` LAN IPs. We would have to disable `Secure` (violating `AGENTS.md` and exposing session cookies in plaintext on store LAN/Wi-Fi).
     2. **`X-Forwarded-For` proxy safety & transport encryption:** Without a trusted local reverse proxy, the API must ignore `X-Forwarded-For` (rate-limiting purely on direct socket IP, which breaks if any NAT/proxy is added later), and passwords + session tokens travel unencrypted over the LAN.

3. **Weighted / Deli Scale Barcodes (EAN-13 Prefix `20–29`):**
   - **Options:** (A) Defer to post-v1 vs (B) Parse price/weight-embedded scale barcodes in Phase 3/4.
   - **Recommendation:** **(A) Defer to post-v1** unless your pilot supermarkets use barcode-printing deli/butcher scales from day one.

4. **Multi-Barcode & Pack/Carton Units:**
   - **Options:** (A) Support `pack_quantity` on `product_barcodes` (1 carton barcode deducts N base units) in Phase 2/3 vs (B) Strictly 1:1 barcodes in v1.
   - **Recommendation:** **(A) Include `pack_quantity`** in the Phase 2 schema (already cheap) and support it in Phase 3; common in Egyptian supermarkets.

5. **VAT Calculation in v1:**
   - **Options:** (A) Default `vat_rate_bps = 0` & `prices_include_vat = false` (zero VAT math/display in v1) vs (B) Active VAT breakdown per item on receipts in v1.
   - **Recommendation:** **(A) Default 0 / inactive in v1** (keeps hook ready, matches typical small/mid Egyptian grocery receipt workflow until needed).

6. **Cashier Shift Closing Mode:**
   - **Options:** (A) Blind cash count (cashier enters counted drawer cash before seeing expected total) vs (B) Show expected cash before counting.
   - **Recommendation:** **(A) Blind cash count** — reduces cash drawer tampering; owner/manager still sees expected vs counted variance in EOD.

7. **Cashier Discount Permission:**
   - **Options:** (A) Manager/owner approval required for all discounts (`max_cashier_discount_bps = 0`) vs (B) Allow small configurable % cap per store.
   - **Recommendation:** **(A) Default `0` (manager required)**, configurable per store via `store_settings.max_cashier_discount_bps`.

8. **Negative Stock Default Policy:**
   - **Options:** (A) Strictly block selling below 0 (`allow_negative_stock = false`) vs (B) Allow negative stock by default.
   - **Recommendation:** **(A) Strictly block by default**, owner-toggleable in `store_settings` if a store starts selling before finishing full stock count.

9. **Default Low-Stock Threshold (for Public Availability Bands):**
   - **Options:** Global store default (e.g., `5` units) with optional per-product override vs per-product only.
   - **Recommendation:** **Store default = `5`** with optional `products.low_stock_threshold` override.

10. **Cashier Login UX on Shared Terminals:**
    - **Options:** (A) Username + password only in v1 vs (B) Quick 4–6 digit PIN switch on an already-authorized terminal.
    - **Recommendation:** **(A) Username + password in Phase 1** (simpler, strongest rate-limiting & auditability), revisit quick-PIN switch only if pilot cashiers complain.

---

## Low-Priority Notes (Deferred to Future Optional ETA Module — Not a v1 Blocker)

- **ETA Device Serial per Cashier Lane:** When/if the optional post-delivery ETA e-receipt module is built for a paying store, confirm on `eta.gov.eg` whether each physical cashier PC (`pos_terminals`) must have its own registered ETA device serial number (for per-device `previousUUID` hash chaining) or if multiple lanes can share one store POS serial.
