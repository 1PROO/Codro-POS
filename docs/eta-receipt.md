# Egyptian Tax Authority (ETA) e-Receipt — Future Optional Module

**Status:** **OUT of v1.** Post-delivery optional module (paid extra), **disabled by default per store** (`store_features` row `feature_key = 'eta_receipt'`, `enabled = false`).

---

## 1. What It Is

Egypt's **ETA e-Receipt (B2C)** system requires compliant retail POS software to submit standardized electronic sales/return receipts to the Egyptian Tax Authority via REST APIs (or the ETA Integration Toolkit), chain receipts per POS device, and print a verification QR code on customer receipts.

**Scope Decision:** We build and deliver the complete core Codro POS first (Phases 1–12). No ETA API integration, UUID/hash chaining, QR generation, offline ETA submission queue, or ETA Toolkit code is built or designed in detail in v1.

---

## 2. Small Schema Hooks Prepared Now (Zero Behavior in v1)

To avoid breaking migrations if a store later enables the paid ETA add-on, only these cheap, nullable/default-zero hooks exist in the Phase 2 data model:

- **`products`:** `vat_rate_bps` (integer, default `0`), optional `item_code` (`TEXT NULL`, for future GS1/EGS mapping)
- **`sale_items`:** snapshot of `vat_rate_bps` (default `0`) and `vat_amount_piastres` (integer piastres, default `0`)
- **`store_settings`:** `prices_include_vat` (`BOOLEAN DEFAULT false`), optional `tax_registration_number` (`TEXT NULL`)
- **`store_features`:** `feature_key = 'eta_receipt'` (`enabled = false` by default, zero ETA code behind it in v1)
- **`pos_terminals` table:** tracks cashier PCs per store

**Explicitly excluded from v1:** No `eta_uuid`, `previous_uuid`, chaining columns, or `eta_submission_queue` table are added now.

---

## 3. Official Reference Links (For Future Implementation)

- ETA Official Portal: https://www.eta.gov.eg
- ETA e-Invoicing / e-Receipt SDK: https://sdk.invoicing.eta.gov.eg
- ETA e-Invoicing Portal: https://invoicing.eta.gov.eg
- Official ETA Support: Hotline `16395` | Email `eReceipt.hd@eta.gov.eg`
