# Contra — UI & Visual Design System

## Design Direction
Clean, institutional wealth-management dashboard inspired by Wealthfront and modern portfolio terminals. High-contrast light mode, generous spacing, zero decorative clutter, mobile-first responsiveness.

## Color Tokens
- **App Background:** `#F7F8FC`
- **Card Surface:** `#FFFFFF`
- **Primary Indigo:** `#5145E9` (Hover: `#4338CA`)
- **Positive Emerald:** `#059669`
- **Negative Muted Red:** `#DC5656`
- **Cash Blue:** `#2CB8EF`
- **Muted Text:** `#64748B`
- **Border:** `#E2E8F0`

## Typography
- Font family: `Inter`, system sans-serif fallback.
- Enforce `font-variant-numeric: tabular-nums` on every dollar figure, share quantity, price, and percentage.
- Card border radius: `14px` with `1px solid #E2E8F0` and subtle shadow (`0 1px 2px rgba(15, 23, 42, 0.03)`).

## Information Architecture
1. **Sticky Compact Header:**
   - Contra logo mark + title, `Prices: <Date>` badge, `AES-GCM Vault • PII-Free` badge.
   - Actions: `Snapshot`, `Ingest / Prompts` (opens 3-Tab Helper), `Vault / .db` (Load, Encrypt, Export SQLite `.db`).
   - Horizontal segmented filter bar:
     - Owner: `All Family` | `Mudit` | `Aditi` | `Arth (16)`
     - Category: `All Categories` | `Retirement` | `Non-Retirement` | `Education`
2. **Section A — Portfolio Analytics (Top):**
   - **Asymmetric KPI Grid:** Hero card on left (`Total Portfolio Value` + inline sparkline + `Since Last Snapshot` delta + `Unrealized Equity G/L`); 3 compact cards on right (`Cash Balance` with margin debit warning if `< 0`, `Equities Value` with cost basis, `YTD Realized G/L` with ST/LT split and TLH badge).
   - **Chart 1 (Wide):** Portfolio Valuation History area/line chart with `1M`, `3M`, `YTD`, `1Y`, `ALL` controls and hover tooltips.
   - **Charts 2 & 3 (Two-Column Grid):** Asset Allocation Donut (Equities vs. Cash + category breakdown) and Household Allocation horizontal stacked bars (`Mudit`, `Aditi`, `Arth (16)`).
3. **Section B — Account Management & Tax Analytics (Bottom):**
   - Sub-tabs: `Accounts & Holdings` vs. `Tax Harvesting & YTD Trades`.
   - Default view: Sortable **Compact Account List** (`Account`, `Owner`, `Type`, `Market Value`, `Unrealized G/L`, `Allocation Bar`, `Lots`) with a toggle to **Compact Cards**.
   - Clicking any account opens a **Slide-Over Drawer** displaying cash/margin balance, tax-lot breakdown (`Purchase Date`, `Days Held`, `Short-Term` vs `Long-Term`, `Cost/Sh`, `Price`, `Market Value`, `Unrealized G/L`, `TLH Eligible` badge), and quick transaction entry.