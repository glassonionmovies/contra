/**
 * prompt-generator.ts — Copy-ready prompts for EXTERNAL LLM/offline tools. Contra itself never
 * calls an LLM or network API; users paste the tool's CSV output back into the ingestion helper.
 */
import type { Account, Category, Owner, TaxTreatment } from './types';

export interface AccountWatermark {
  id: string;
  owner: Owner;
  name: string;
  category: Category;
  tax_treatment?: TaxTreatment;
  /** MAX(tx_date) already in the ledger for this account, or null if empty. */
  watermark: string | null;
}

export interface MasterPromptOptions {
  /** Existing accounts in Contra (with their latest tx_date watermark). */
  accounts: readonly AccountWatermark[];
  /** Current date in Contra (YYYY-MM-DD). */
  asOfDate: string;
  /** Configured household members (from Settings + accounts). */
  owners?: readonly string[];
  /** Optional owner focus (omit or empty for any/multi-owner). */
  owner?: Owner | '';
  /** Optional brokerage hint (e.g. "Fidelity", "Webull", "Robinhood", "Merrill", "Vanguard"). */
  provider?: string;
  /** Optional expected brokerage totals supplied by the user for mandatory reconciliation. */
  expectedTotals?: string;
}

export const TRANSACTION_CSV_HEADER =
  'account_id,tx_date,tx_type,ticker,shares,price_per_share,fees,cash_impact,notes';

export const HOLDINGS_CSV_HEADER =
  'account_id,ticker,shares,cost_basis_per_share,acquired_date';

export const SPLIT_CSV_HEADER = 'ticker,split_date,ratio';

export function buildSplitPrompt(
  tickers: readonly string[],
  sinceDate: string,
  asOfDate: string,
): string {
  const list = [...new Set(tickers.map((t) => t.toUpperCase()))].sort();
  return [
    `List every forward or reverse stock split between ${sinceDate} and ${asOfDate} for these ${list.length} tickers:`,
    '',
    list.join(', '),
    '',
    'Output RAW CSV only — no commentary, no markdown code fences, no extra columns.',
    `Header row exactly: ${SPLIT_CSV_HEADER}`,
    '- ticker: uppercase symbol from the list above',
    '- split_date: effective/ex-split date, YYYY-MM-DD',
    '- ratio: total post-split share multiplier as a decimal number (e.g. 8 for 8-for-1, 20 for 20-for-1, 1.5 for 3-for-2, 0.005 for 1-for-200 reverse split). NEVER output (ratio - 1) like 7 or 19.',
    '',
    'Omit tickers that had no splits in that date range. If none had splits, output only the header row.',
    '',
    'Example rows:',
    SPLIT_CSV_HEADER,
    'VGT,2026-04-21,8',
    'AMZN,2022-06-06,20',
    'CHK,2020-04-15,0.005',
  ].join('\n');
}

export function buildPricePrompt(heldTickers: readonly string[], asOfDate: string): string {
  const list = [...new Set(heldTickers.map((t) => t.toUpperCase()))].sort();
  return [
    `Provide the most recent closing market price (as of ${asOfDate}) for each of these ${list.length} tickers:`,
    '',
    list.join(', '),
    '',
    'Output RAW CSV only — no commentary, no markdown code fences, no extra columns.',
    'Header row exactly: ticker,price,updated_date',
    '- ticker: uppercase symbol exactly as listed above',
    '- price: decimal number in USD, no currency symbol or thousands separators',
    '- updated_date: the trading date of the price, formatted YYYY-MM-DD',
    'Include one row per ticker. If a price cannot be found, omit that ticker rather than guessing.',
  ].join('\n');
}

export function buildTransactionPrompt(
  accountsWithWatermarks: readonly AccountWatermark[],
  targetAccountId?: string,
): string {
  const target = targetAccountId ? accountsWithWatermarks.find((a) => a.id === targetAccountId) : undefined;

  const accountSection = target
    ? [
        `Target account: ${target.id} (${target.name} · ${target.owner} · ${target.category})`,
        target.watermark
          ? `Date boundary: The system already has transactions through ${target.watermark} for ${target.name}; extract activity on or after ${target.watermark}. (Overlap is fine — duplicates are detected automatically.)`
          : `Date boundary: The system has NO transactions for ${target.name} yet; extract all transactions in the attached file(s).`,
      ]
    : accountsWithWatermarks.length > 0
      ? [
          'Extract ALL transactions from the attached file(s) — do NOT filter by date unless I specify a date range.',
          'Optional existing account_id reference (use a matching ID below ONLY if the file belongs to that account; otherwise use a short, PII-free account name like "Robinhood Brokerage" and Contra will map or create it on paste):',
          ...accountsWithWatermarks.map((a) =>
            a.watermark
              ? `- ${a.id} (${a.name} · ${a.owner} · ${a.category} — already has data through ${a.watermark})`
              : `- ${a.id} (${a.name} · ${a.owner} · ${a.category})`,
          ),
        ]
      : [
          'Extract ALL transactions from the attached file(s).',
          'Use a short, consistent, PII-free account label in account_id (e.g. "Robinhood Brokerage", "Primary 401(k)") — never an account number. Contra will let you map or create accounts on paste.',
        ];

  const exampleAcct = target?.id ?? accountsWithWatermarks[0]?.id ?? 'robinhood-brokerage';

  return [
    'Extract transaction activity from the provided brokerage data (CSVs, spreadsheets, PDFs, images, or statements — including Robinhood, Fidelity, Schwab, Vanguard, etc.) into RAW CSV.',
    '',
    ...accountSection,
    '',
    'Output RAW CSV only — no commentary, no markdown code fences. Ignore blank lines and disclaimer footers.',
    `Header row exactly: ${TRANSACTION_CSV_HEADER}`,
    '',
    'Column rules:',
    target
      ? `- account_id: use "${target.id}" for every row.`
      : '- account_id: matching account_id from above if applicable, otherwise a short, consistent, PII-free account name (never an account number).',
    '- tx_date: YYYY-MM-DD (use Activity Date / Trade Date).',
    '- tx_type: one of BUY, SELL, DIVIDEND, DRIP, TRANSFER_IN, TRANSFER_OUT, MARGIN_DRAW, MARGIN_INTEREST, FEE, SPLIT.',
    '- ticker: uppercase symbol; leave blank for pure cash events (ACH/debit transfers, margin interest, fees, cash interest/boosts).',
    '- shares: positive decimal quantity (always positive, even for SELL or share TRANSFER_OUT; strip trailing letters like "500S" -> 500). Use 0 for pure cash events. For SPLIT put the split RATIO (4 for 4-for-1, 0.5 for 1-for-2).',
    '- price_per_share: execution price per share in USD (no $ or commas); 0 for cash events or share transfers with no price.',
    '- fees: commissions/fees as a positive number, else 0.',
    '- cash_impact: NET signed cash effect in USD (+ cash in, - cash out), no $ or commas (convert parentheses like ($24,502.50) to -24502.50).',
    '  BUY negative, SELL positive, DIVIDEND positive, DRIP 0, TRANSFER_IN positive (or 0 for share-only transfer in), TRANSFER_OUT negative (or 0 for share-only transfer out), MARGIN_DRAW negative, MARGIN_INTEREST negative, FEE negative.',
    '- notes: optional short text (avoid commas or wrap in double quotes); strip all PII (no account numbers, bank/card last-4 digits, SSNs, or addresses).',
    '',
    'Brokerage code mapping rules (e.g. Robinhood / Fidelity / Schwab):',
    '- Dividend reinvestment: if the broker lists BOTH a cash dividend row (CDIV/MDIV, +cash) AND a separate "Dividend Reinvestment" Buy row (-cash), keep the dividend as DIVIDEND (+cash) and the reinvestment as BUY (-cash) so cash balances net to 0. Use DRIP (cash_impact=0) only when there is a single combined row with 0 net cash.',
    '- Cash interest / deposit boosts / ACAT bonus interest (INT, GDBP, ABIP) -> DIVIDEND with blank ticker and +cash_impact.',
    '- Margin interest (MINT) -> MARGIN_INTEREST with -cash_impact.',
    '- Subscription / recordkeeping / account fees (GOLD, FEE) -> FEE with -cash_impact.',
    '- Cash deposits (ACH Deposit, DCF debit transfer) -> TRANSFER_IN (+cash_impact). Cash withdrawals / cancelled ACH (ACH CANCEL, negative cash ITRF) -> TRANSFER_OUT (-cash_impact).',
    '- Share transfers: ACATI (ACAT in) -> TRANSFER_IN (ticker, positive shares, cash_impact=0). Share ITRF (e.g. Quantity "500S" with blank amount) -> TRANSFER_OUT (ticker, shares=500 with trailing "S" removed, cash_impact=0).',
    '- Stock splits (SPL): Robinhood SPL rows list only the ADDITIONAL bonus shares received (e.g. 38 added on 2 held for a 20-for-1 split, or 364.7133 added on 52.0458 held for an 8-for-1 split). For Contra SPLIT, shares MUST be the TOTAL post-split multiplier ratio = (held + added) / held (e.g. 20 for 20-for-1, 8 for 8-for-1 — NEVER 19 or 7!), with price_per_share=0 and cash_impact=0.',
    '',
    'Example rows:',
    TRANSACTION_CSV_HEADER,
    `${exampleAcct},2026-11-25,BUY,VGT,250,98.01,0,-24502.50,`,
    `${exampleAcct},2026-11-13,DIVIDEND,ACN,0,0,0,0.62,Cash dividend`,
    `${exampleAcct},2026-10-29,MARGIN_INTEREST,,0,0,0,-35.86,Margin interest`,
    `${exampleAcct},2026-06-16,TRANSFER_OUT,VGT,500,0,0,0,Internal share transfer`,
    '',
    'Preserve every genuine trade and transfer, including multiple identical rows on the same day (list each one separately).',
  ].join('\n');
}

export function buildHoldingsPrompt(
  accounts: readonly Pick<Account, 'id' | 'owner' | 'name' | 'category'>[],
  targetAccountId?: string,
): string {
  const target = targetAccountId ? accounts.find((a) => a.id === targetAccountId) : undefined;
  const acctLines = target
    ? [`Target account: ${target.id} (${target.name} · ${target.owner} · ${target.category})`]
    : accounts.length
      ? [
          'Optional existing account_id reference (use a matching ID below ONLY if the file belongs to that account; otherwise use a short, PII-free account name and Contra will map or create it on paste):',
          ...accounts.map((a) => `- ${a.id} (${a.name} · ${a.owner} · ${a.category})`),
        ]
      : [
          'No accounts are configured in Contra yet. Use a short, consistent, PII-free account label in account_id (e.g. "Robinhood Brokerage", "Primary 401(k)") — never an account number. Contra will let you map or create accounts on paste.',
        ];

  const exampleAcct = target?.id ?? accounts[0]?.id ?? 'robinhood-brokerage';

  return [
    'Extract all open tax lots and cash balances from the provided brokerage data (positions exports, activity/transaction CSVs like Robinhood, spreadsheets, PDFs, images, or statements) into RAW CSV.',
    'You may include holdings for one or multiple accounts in the same CSV.',
    '',
    ...acctLines,
    '',
    'Output RAW CSV only — no commentary, no markdown code fences. Ignore blank lines and disclaimer footers.',
    `Header row exactly: ${HOLDINGS_CSV_HEADER}`,
    '',
    'Column rules:',
    target
      ? `- account_id: use "${target.id}" for every row.`
      : '- account_id: matching account_id from above if applicable, otherwise a short, consistent, PII-free account label (never an account number).',
    '- ticker: uppercase symbol (or CASH for the account cash/margin balance row).',
    '- shares: positive decimal quantity for that lot. For a CASH row, put the cash balance in USD (use a NEGATIVE number for a margin debit / margin loan).',
    '- cost_basis_per_share: total lot cost divided by shares in USD (use 1 for CASH rows; use 0 if unknown such as an ACAT-in with no cost basis listed).',
    '- acquired_date: original purchase date, YYYY-MM-DD (needed for Short-Term vs. Long-Term classification; for CASH rows use the statement date or today).',
    '',
    'If the source is an activity/transaction report (not a positions snapshot):',
    '- Replay chronologically (FIFO): add Buy, Dividend Reinvestment, and ACAT-in (ACATI) lots; subtract Sell and share transfers-out (e.g. Robinhood ITRF with trailing "S" like "500S" -> 500 shares out). Output only remaining open lots (shares > 0).',
    '- Compute the net CASH row by summing all signed cash amounts (deposits, dividends, interest, sells minus buys, fees, margin interest, cash transfers out).',
    '',
    'Additional rules:',
    '- List one row per open tax lot (the same ticker may appear multiple times with different dates and costs).',
    '- Include one CASH row per account that has a non-zero cash or margin balance.',
    '- Never include account numbers, bank/card digits, SSNs, addresses, or any personal identifiers.',
    '',
    'Example rows:',
    HOLDINGS_CSV_HEADER,
    `${exampleAcct},VGT,250,98.01,2026-11-25`,
    `${exampleAcct},CASH,5000.00,1,2026-11-26`,
  ].join('\n');
}

export function buildHoldingsSeedPrompt(owner: Owner, accountName: string, category: Category): string {
  const id = accountName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account';
  return buildHoldingsPrompt([{ id, owner, name: accountName, category }], id);
}

/**
 * Master all-in-one prompt for external LLMs. Accepts any mix of brokerage statements (PDF),
 * positions/tax-lot/activity CSVs, spreadsheets, and screenshots, reconciles every account
 * against reported brokerage totals, and returns step-by-step Contra paste instructions + CSVs.
 */
export function buildMasterIngestPrompt(opts: MasterPromptOptions): string {
  const { accounts, asOfDate, owners, owner, provider, expectedTotals } = opts;
  const householdOwners = [...new Set([...(owners ?? []), ...accounts.map((a) => a.owner)].filter(Boolean))];

  const focusLines: string[] = [];
  if (owner) focusLines.push(`- Target owner: ${owner}`);
  if (provider) focusLines.push(`- Brokerage / provider: ${provider}`);
  if (expectedTotals && expectedTotals.trim()) {
    focusLines.push(`- User-reported brokerage totals to reconcile against:\n  ${expectedTotals.trim().replace(/\n/g, '\n  ')}`);
  }

  const existingAcctLines =
    accounts.length > 0
      ? accounts.map((a) => {
          const tax = a.tax_treatment ? ` · ${a.tax_treatment}` : '';
          const wm = a.watermark ? ` · latest tx ${a.watermark}` : ' · empty';
          return `- ${a.id} | "${a.name}" (${a.owner} · ${a.category}${tax}${wm})`;
        })
      : ['- (No accounts exist in Contra yet — propose clean kebab-case account_ids.)'];

  return [
    'You are a precision financial data extraction & reconciliation assistant for **Contra**, a private, strictly zero-PII family portfolio and tax-lot tracker.',
    '',
    'I am attaching one or more brokerage files (any mix of monthly/quarterly PDF statements, Positions CSVs, per-ticker Tax Lot CSVs, Activity/Orders CSVs, spreadsheets, or screenshots of positions/prices).',
    'Your job is to:',
    '1. Extract clean, zero-PII Contra CSVs (Security Prices, Holdings Baseline, and — if transaction history is attached — Transactions).',
    '2. **Reconcile your extracted math against the brokerage’s reported overall account total(s)** BEFORE giving me the CSVs, and verify every penny/dollar.',
    '3. Give me **exact, step-by-step instructions** on what to create/delete/paste in Contra so I can ingest everything without errors or double-counting.',
    '',
    '## 1. Current Contra Context',
    `- Today / As-Of Date: ${asOfDate}`,
    `- Household members: ${householdOwners.length > 0 ? householdOwners.join(', ') : '(configure your household members in Settings)'}.`,
    '- Categories & Tax Tags:',
    '  - Non-Retirement → TAXABLE (Individual / Joint / TOD brokerage)',
    '  - Retirement → PRE_TAX (401k, Traditional/Rollover/SEP IRA, BrokerageLink) OR TAX_FREE (Roth IRA)',
    '  - Education → TAX_FREE (529 Plan) OR TAXABLE (UTMA / Custodial)',
    '- Existing Contra accounts (reuse an exact account_id below ONLY if the attached file belongs to that same account; otherwise propose a new kebab-case slug like "partner-webull-brokerage"):',
    ...existingAcctLines,
    ...(focusLines.length > 0 ? ['', '## 2. Specific Context for This Upload', ...focusLines] : []),
    '',
    '## 3. Strict Zero-PII & Data Integrity Rules',
    '- **STRICTLY ZERO PII:** NEVER output account numbers, last-4 digits, SSNs, addresses, emails, phone numbers, or institution login info in any table, CSV, or note. Map raw account numbers to clean PII-free slugs (e.g. `partner-fidelity-individual`).',
    '- **Never fabricate history or guess missing numbers:** Only use values present in the attached files/screenshots. Flag anything missing clearly.',
    '- **Combine summary + granular tax-lot files without double-counting:**',
    '  - If I provide BOTH a summary Positions export AND per-ticker Tax Lot CSVs (e.g. Fidelity `Portfolio_Positions` + `VTI_Tax_Lots`, `QQQ_Tax_Lots`, `FSKAX_Tax_Lots`), use the granular tax-lot rows for those tickers (keeping every lot’s exact `acquired_date` and `cost_basis_per_share` for Short/Long-Term & TLH) and use the summary Positions file for the remaining tickers.',
    '  - Cross-check that `SUM(tax-lot shares)` equals the summary position’s total shares for each ticker.',
    '- **Combine statement PDF + newer screenshot cleanly:** If a statement PDF gives exact shares, cost basis, and cash/margin, while a newer screenshot gives updated live prices, use the statement for shares/cost/cash and the screenshot for the latest prices — and explicitly note the holdings date vs. price date.',
    '- **Core cash & money-market sweeps MUST be `CASH` (never equity lots):**',
    '  - Treat settlement / money-market / sweep funds (`SPAXX`, `SPAXX**`, `FDRXX`, `FCASH`, `VMFXX`, `TTTXX`, Bank Deposit Program, Core Cash) as a `CASH` row (`ticker=CASH, shares=<USD balance>, cost_basis_per_share=1, acquired_date=<asOfDate>`). Combine multiple core cash lines in the same account into a single `CASH` row.',
    '  - Represent a **margin debit / margin loan** as a **NEGATIVE** `CASH` row (e.g. `shares = -44235.12`, `cost_basis_per_share = 1`).',
    '- **Cost basis precision:** Compute `cost_basis_per_share = total_lot_cost / shares` to 4–6 decimal places so `shares × cost_basis_per_share` reproduces exact total cost basis. If cost basis is genuinely missing (e.g. ACAT transfer), set `0` and flag it under follow-ups.',
    '- **Brokerage-specific rules:**',
    '  - *Fidelity:* Strip trailing `**` from symbols (`SPAXX**` → `CASH`). Keep non-public 401(k)/529 symbols (e.g. `NH1000908`) with their statement NAV in the Prices CSV. Note any pending/unsettled contribution that explains a balance gap.',
    '  - *Webull:* Monthly Statement PDF has exact shares, cost basis, and cash/margin; Orders CSV omits dividends/ACH/margin interest. Separate Individual vs. IRA accounts.',
    '  - *Robinhood:* Keep Individual vs. Roth IRA separate. For `SPL` stock splits, `SPLIT` `shares` MUST be the TOTAL post-split multiplier `(held + added) / held` (e.g. `8` for 8-for-1, `20` for 20-for-1 — NEVER `ratio - 1`). Keep separate `CDIV` (`DIVIDEND`, `+cash`) and reinvestment (`BUY`, `-cash`) rows so cash nets to 0.',
    '  - *Merrill / Vanguard:* Treat sweep / settlement funds (`VMFXX`, Bank Deposit Program) as `CASH`; separate Taxable vs. IRA accounts.',
    '',
    '## 4. Mandatory Reconciliation Check (DO THIS BEFORE OUTPUTTING CSVs)',
    'For EVERY account found in the files, calculate:',
    '- `Equity Value = SUM(shares × price)` using the prices in your Security Prices CSV',
    '- `Cash / Margin = CASH row balance` (+ for cash, − for margin debit)',
    '- `Computed Net Value = Equity Value + Cash / Margin`',
    '- `Computed Cost Basis = SUM(shares × cost_basis_per_share)` (for equity lots)',
    '- `Computed Unrealized G/L = Equity Value − Computed Cost Basis`',
    '',
    'Compare `Computed Net Value` against the **Brokerage Reported Account Total** (from the statement/screenshot or the totals I gave above):',
    '- If `|Diff| > $1.00`, STOP and diagnose why (missing cash/sweep row, wrong margin sign, double-counted ticker, price date mismatch between statement and live screenshot, pending deposit/dividend, or share rounding). Fix any extraction mistake BEFORE printing the CSVs, or explicitly explain the exact dollar cause of any real timing/price difference.',
    '- Also compute the **Grand Total** across all accounts in this batch.',
    '',
    '## 5. Exact CSV Schemas Required by Contra',
    'No currency symbols (`$`), no commas inside numbers, no parentheses for negatives (use `-1234.56`), dates strictly `YYYY-MM-DD`:',
    '- **CSV 1 — Security Prices** (for `Ingest / Prompts → 1 · Security Prices`):',
    '  Header: `ticker,price,updated_date`',
    '  (One row per unique equity/fund ticker; omit `CASH`; omit tickers with no known price rather than guessing.)',
    '- **CSV 2 — Holdings Baseline** (for `Ingest / Prompts → 3 · Holdings Baseline`):',
    `  Header: \`${HOLDINGS_CSV_HEADER}\``,
    '  (One row per open tax lot + one `CASH` row per account with non-zero cash or margin.)',
    '- **CSV 3 — Transactions** (ONLY if transaction history is attached; for `Ingest / Prompts → 2 · Transactions`):',
    `  Header: \`${TRANSACTION_CSV_HEADER}\``,
    '  (`tx_type` in `BUY, SELL, DIVIDEND, DRIP, TRANSFER_IN, TRANSFER_OUT, MARGIN_DRAW, MARGIN_INTEREST, FEE, SPLIT`; `shares` always positive; `cash_impact` signed `+` cash in / `-` cash out.)',
    '',
    '## 6. Required Response Format',
    'Structure your answer in this exact order:',
    '1. **Reconciliation Summary Table** — Markdown table with columns: `Account (Contra ID) | Brokerage Total | Computed Net Value | Diff | Cost Basis | Unrealized G/L | Status`. Include a **Total** row and brief notes explaining any non-zero diff.',
    '2. **Step 1 — Accounts Setup (in Contra → Settings)** — Tell me which existing `account_id`s are reused, any new accounts to create (`Name`, `Owner`, `Category`, `Tax Tag`, and expected `account_id`), and whether any old/duplicate account should be deleted first.',
    '3. **Step 2 — Paste Security Prices** — Exact click path (`Ingest / Prompts → 1 · Security Prices → Paste → Commit`) + fenced ```csv block.',
    '4. **Step 3 — Paste Holdings Baseline** — Exact click path (`Ingest / Prompts → 3 · Holdings Baseline → Select "All accounts" → Paste → Seed`) + fenced ```csv block.',
    '5. **Step 4 — Paste Transactions (only if history was attached)** — Exact click path (`Ingest / Prompts → 2 · Transactions`), explicitly advising whether to keep **"Skip pre-baseline rows"** checked or click **"Replace opening baseline & commit"**, + fenced ```csv block.',
    '6. **Step 5 — What You Should See & Follow-Ups** — Expected Net Value & Unrealized G/L per account in Contra after pasting, plus any follow-up actions (e.g. `$0` cost basis lots to edit in **Actions**, stock splits to verify, or non-live mutual funds/401k tickers).',
  ].join('\n');
}
