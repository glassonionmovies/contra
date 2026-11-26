# AGENTS.md — Contra (Context Around Transactions)

## 1. Mission & Product Identity
- **App Name:** Contra (Context Around Transactions)
- **Purpose:** A private, zero-PII, event-sourced family wealth, tax-lot, and transaction analytics platform designed to run as an on-demand web container (Docker/Colima/Cloud Run) and wrap cleanly into a native iOS/Android mobile app via Capacitor.
- **Household Scope:**
  - Family members: `Mudit`, `Aditi`, `Arth` (minor, age 16).
  - Account categories: `Retirement`, `Non-Retirement`, `Education`.
  - Privacy boundary: **Strictly zero PII** (never store account numbers, SSNs, addresses, or institution login details).

## 2. Architecture & Modularity Rules
- Maintain a clean monorepo boundary between pure domain logic (`packages/core`) and UI (`apps/web`):
  - `packages/core`: Pure TypeScript with zero browser/DOM dependencies so it runs identically in Node/Vitest, WebAssembly browser builds, and Capacitor mobile builds.
  - `apps/web`: Vite + React + TypeScript + Tailwind CSS + `sql.js` (WASM SQLite).
- Keep files modular using sub-functional imports and place a concise top-level comment block at the top of every source file explaining its responsibility.

## 3. Source of Truth vs. Derived State (Critical Invariants)
- **Inputs (Stored in SQLite):**
  1. `accounts` — Account metadata (`id`, `owner`, `category`, `name`, `notes`).
  2. `transactions` — Append-only immutable ledger (`OPENING_LOT`, `BUY`, `SELL`, `DIVIDEND`, `DRIP`, `TRANSFER_IN`, `TRANSFER_OUT`, `MARGIN_DRAW`, `MARGIN_INTEREST`, `FEE`, `SPLIT`).
  3. `security_prices` — Market prices keyed by `(ticker, price_date)`.
  4. `valuation_snapshots` — Persisted periodic checkpoints segmented by `(snap_date, owner, category)`.
- **Derived State (Never stored mutably or redundantly):**
  - Account cash balance (`SUM(cash_impact)` — negative cash represents an active margin debit and deducts from net account value).
  - Open `tax_lots` (`remaining_shares > 0`) and closed `lot_disposals` (via deterministic chronological replay with `FIFO` or `SPEC_ID` matching).
  - Holding classification: Short-Term (`<= 365 days`) vs. Long-Term (`> 365 days`).
  - Unrealized G/L, 2026 YTD Realized G/L, Tax-Loss Harvesting (TLH) candidates (`Non-Retirement` lots with unrealized loss), and 30-day cross-account wash-sale flags across `Mudit`, `Aditi`, and `Arth`.
- **No Fabricated History:** Never synthesize or interpolate historical performance returns. Charts may only plot persisted `valuation_snapshots` plus the current live valuation.

## 4. Deduplication & 3-Tab Ingestion Helper
- Every incoming transaction computes a deterministic fingerprint:
  `tx_fingerprint = SHA256(account_id + "|" + tx_date + "|" + tx_type + "|" + ticker + "|" + fixed6(shares) + "|" + fixed2(cash_impact) + "|" + batch_seq_index)`
- Ingestion must always show a pre-commit preview tagging rows `NEW` vs. `SKIP (Duplicate)` before committing.
- **3-Tab Ingestion & Reconciliation Helper:**
  1. **Security Prices:** Lists all held tickers (`remaining_shares > 0`), provides 1-click `Copy Symbols` and `Copy LLM Price Prompt`, ingests pasted CSV/JSON, shows a `% change` diff preview, and optionally records a `valuation_snapshot`.
  2. **Transactions:** Dynamically injects each account's latest known `MAX(tx_date)` watermark into `Copy LLM Transaction Prompt` so overlapping exports from external LLMs are safely deduplicated.
  3. **Holdings Baseline:** Seeds opening lots/cash for new accounts and reconciles derived balances against actual brokerage totals.

## 5. Persistence, Containerization & Mobile
- Primary file format: Portable SQLite `.db` binary (via `sql.js`), optionally wrapped in a client-side AES-GCM-256 encrypted envelope (`PBKDF2-SHA256`, 150,000 iterations) for safe cloud storage (Google Drive / iCloud) and browser local vault persistence.
- Web deployment: Static Nginx container listening on port `8080` (Cloud Run / Colima compatible) with strict `Content-Security-Policy` (`connect-src 'none'`).
- Mobile deployment: Capacitor (`ios` and `android` targets) wrapping `apps/web/dist`.

## 6. Build & Verification Workflow
1. Build `packages/core` first and write comprehensive Vitest unit tests covering FIFO/SPEC_ID lot matching, margin cash, wash-sale detection, deduplication, and AES-GCM encryption.
2. Build `apps/web` following `docs/DESIGN_SYSTEM.md`.
3. Verify responsive desktop, tablet, and mobile layouts and all financial calculations before finishing.