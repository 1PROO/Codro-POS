# ADR 0001 — Technology Stack, Deployment Shape & Offline Strategy

**Status:** Accepted (Phase 0)  
**Date:** 2026-12-07

---

## 1. Context

Codro POS must run on Windows desktop PCs inside Egyptian supermarkets where:
- 2+ cashiers sell concurrently against one shared stock pool.
- Internet connectivity can drop mid-shift without interrupting sales.
- Hardware includes USB barcode scanners and `58mm`/`80mm` Arabic thermal printers.
- Strict transactional integrity (integer piastres, row-locked stock, idempotency, gap-free invoices) and server-side security (`httpOnly + Secure + SameSite` cookies, RBAC, IDOR checks) are non-negotiable.

---

## 2. Decisions

### 2.1 Core Stack (Confirmed from `AGENTS.md`)
- **Language:** TypeScript (`strict: true`) across backend, frontend, and shared schemas.
- **Package Manager:** `pnpm` workspace monorepo (`apps/api`, `apps/web`, `packages/db`, `packages/shared`).
- **Database & ORM:** PostgreSQL 16+ with Drizzle ORM (`drizzle-kit` migrations).
- **Validation:** Zod on all API inputs (rejecting unknown fields via `.strict()`) and environment config.
- **Testing:** Vitest (unit, API integration, RBAC/IDOR, and multi-connection DB concurrency tests).
- **Dev & CI Containers:** Docker Compose for local development and GitHub Actions CI (`postgres:16`).
- *Rule:* Install the latest stable version of each package at implementation time.

### 2.2 Application Layer: Hono (REST API) + React/Vite (RTL SPA)
- **Backend (`apps/api`):** **Hono** on Node.js LTS — lightweight, fast TypeScript router, first-class Zod validation, clean middleware pipeline for session auth, RBAC, rate limiting, and trusted-proxy `X-Forwarded-For` handling.
- **Frontend (`apps/web`):** **React + Vite** SPA — Arabic-first (`dir="rtl"`), keyboard-driven POS UI, static bundle easily served by Hono/Caddy in browser kiosk mode or embedded directly inside Tauri v2.

**Why Next.js Was Rejected:**
1. **Resource overhead on store hardware:** Budget Egyptian supermarket PCs (often 4–8 GB RAM) already run PostgreSQL, POS UI, and print services; Next.js SSR/Node server adds unnecessary memory and CPU load.
2. **No benefit from SSR/RSC:** Every POS route is behind local authentication and is a highly interactive single-page workstation; SSR hydration introduces extra failure modes and complexity for zero SEO/UX gain.
3. **Clean Tauri v2 packaging:** A static React/Vite SPA bundles directly into Tauri v2, whereas Next.js requires either static export (losing Next.js API routes anyway) or bundling a second Node server per cashier PC.
4. **Explicit security boundary:** A standalone Hono API makes server-side RBAC, IDOR query scoping, LAN Price Checker routes, and future print bridges transparent and easy to audit.

### 2.3 Deployment Shape: Store-Local Hub-and-Spoke over LAN

```mermaid
flowchart LR
    subgraph LAN["Store Local Network (Ethernet LAN)"]
        C1["Cashier PC #1 (Tauri v2 / Browser)"]
        C2["Cashier PC #2 (Tauri v2 / Browser)"]
        subgraph Main["Main Store PC (Windows 10/11 + UPS)"]
            Caddy["Caddy Local HTTPS Proxy (:443)"]
            API["Hono API (:3001)"]
            PG[("PostgreSQL 16 (:5432)")]
        end
    end
    C1 & C2 -->|"HTTPS + Secure Cookie"| Caddy
    Caddy -->|"HTTP + Trusted X-Forwarded-For"| API
    API -->|"Transactions + FOR UPDATE"| PG
```

- **Main Store PC** (Windows 10/11 Pro + UPS battery backup) hosts PostgreSQL, the Hono API, and Caddy.
- **Cashier PCs (#1..N)** connect over wired store LAN Ethernet (never relying on public internet for checkout).
- **Store Runtime Trade-off (Dev vs Prod):** Docker Compose is mandatory for dev/CI. For actual store installs on Windows, running **native Windows PostgreSQL + Node Windows service** avoids Docker Desktop's WSL2 RAM footprint and commercial licensing rules (confirmed in [open-questions.md](file:///c:/Users/Portatil/Desktop/Desktop/DEV/codro-pos/docs/open-questions.md)).

### 2.4 Local HTTPS on LAN (Caddy + Store Root CA)
- `AGENTS.md` requires session tokens in **`httpOnly + Secure + SameSite` cookies**.
- Browsers reject `Secure` cookies over plain `http://192.168.x.x` LAN addresses.
- **Decision:** Run **Caddy** on the Main PC serving `https://pos.codro.local` (or LAN IP) with a store-generated local root CA installed on each Cashier PC during setup.
- **Security benefit:** Preserves `Secure` cookies on LAN, encrypts passwords/sessions over store Wi-Fi/LAN, and establishes Caddy on `127.0.0.1` as the sole trusted proxy for safe `X-Forwarded-For` rate limiting. *(Simplest non-Caddy alternative & its security trade-offs are documented in [open-questions.md](file:///c:/Users/Portatil/Desktop/Desktop/DEV/codro-pos/docs/open-questions.md).)*

### 2.5 Desktop Shell: Tauri v2 (Phase 6+)
- **Phases 1–5:** Run the React/Vite SPA in Chromium/Edge `--kiosk` mode to iterate quickly without desktop build overhead.
- **Phase 6+:** Wrap the frontend in **Tauri v2** (native Windows WebView2, ~10 MB installer vs ~150 MB Electron) to gain direct, dialog-free **ESC/POS thermal printer** and cash-drawer kick support via USB/LAN/Windows spooler.

### 2.6 Two-Tier Offline Strategy
| Failure Scenario | Behavior | Phase |
|---|---|---|
| **Internet drops** (normal store LAN intact) | **100% transparent.** Cashier PCs continue selling against Main PC PostgreSQL with full row locking and gap-free invoices. Cloud sync pauses and resumes automatically. | Phases 1–6 (by architecture) |
| **Main PC / LAN drops** (extreme outage) | Cashier PC queues sales in local outbox with `idempotency_key`, prints temporary local receipt, displays offline warning banner, and replays on reconnect with conflict alerting (e.g., if stock went negative). | Phase 9 |

---

## 3. Consequences

- **Positive:** Zero split-brain stock conflicts during internet outages; lightweight RAM/CPU footprint; clean separation for Phase 11 Price Checker and Phase 12 Cloud Sync.
- **Trade-off:** Initial store setup requires installing a local CA certificate on Cashier PCs (scriptable in installer) and a UPS on the Main PC so power loss does not interrupt all lanes.
