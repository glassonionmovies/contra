/**
 * prompt-generator.ts — Copy-ready prompts for EXTERNAL LLM/offline tools. Contra itself never
 * calls an LLM or network API; users paste the tool's CSV output back into the ingestion helper.
 */
import type { Account, Category, Owner } from './types';

export interface AccountWatermark {
  id: string;
  owner: Owner;
  name: string;
  category: Category;
  /** MAX(tx_date) already in the ledger for this account, or null if empty. */
  watermark: string | null;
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
          'Use a short, consistent, PII-free account label in account_id (e.g. "Robinhood Brokerage", "Mudit 401(k)") — never an account number. Contra will let you map or create accounts on paste.',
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
          'No accounts are configured in Contra yet. Use a short, consistent, PII-free account label in account_id (e.g. "Robinhood Brokerage", "Mudit 401(k)") — never an account number. Contra will let you map or create accounts on paste.',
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
