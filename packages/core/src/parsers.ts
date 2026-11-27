/**
 * parsers.ts — Forgiving CSV/JSON readers for pasted prices, transactions and holdings.
 * Accepts header synonyms, $ / comma / (negative) numbers and US or ISO dates, then normalizes
 * signs (BUY/FEE/MARGIN_* negative cash, SELL/DIVIDEND positive) before dedup & commit.
 */
import { isIsoDate } from './dates';
import type { IncomingRow } from './deduplicator';
import { LOT_METHODS, TX_TYPES, type LotMethod, type NewTransaction, type TxType } from './types';

export type RawRecord = Record<string, unknown>;

// ----- primitives --------------------------------------------------------------------------

export function parseNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s || s === '-' || s === '--') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$,\s]/g, '');
  if (s.endsWith('%')) s = s.slice(0, -1);
  const n = Number(s);
  if (!Number.isFinite(n) || s === '') return null;
  return neg ? -n : n;
}

export function parseDateLoose(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/.exec(s);
  if (iso) return isIsoDate(iso[1]) ? iso[1] : null;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (us) {
    const y = us[3].length === 2 ? `20${us[3]}` : us[3];
    const out = `${y}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
    return isIsoDate(out) ? out : null;
  }
  return null;
}

const normKey = (k: string) => k.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** RFC-4180-ish CSV/TSV → rows of cells (handles quotes, escaped quotes, CRLF). */
export function parseDelimited(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const delim = first.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Strip markdown code fences LLMs like to wrap around CSV/JSON. */
export function stripFences(text: string): string {
  return text
    .trim()
    .replace(/^```[a-zA-Z]*\s*\n?/, '')
    .replace(/\n?```\s*$/, '')
    .trim();
}

/** Parse CSV (header row required) or JSON (array / {key:[...]}) into normalized-key records. */
export function parseRecords(text: string, jsonKeys: string[] = []): RawRecord[] {
  const t = stripFences(text);
  if (!t) return [];
  if (t.startsWith('[') || t.startsWith('{')) {
    const data = JSON.parse(t) as unknown;
    let arr: unknown = data;
    if (!Array.isArray(data) && data && typeof data === 'object') {
      const obj = data as RawRecord;
      arr = jsonKeys.map((k) => obj[k]).find(Array.isArray) ?? Object.values(obj).find(Array.isArray) ?? [data];
    }
    return (arr as unknown[]).filter((r): r is RawRecord => !!r && typeof r === 'object').map(normalizeRecordKeys);
  }
  const rows = parseDelimited(t);
  if (rows.length < 2) return [];
  const header = rows[0].map(normKey);
  return rows.slice(1).map((cells) => {
    const rec: RawRecord = {};
    header.forEach((h, i) => (rec[h] = (cells[i] ?? '').trim()));
    return rec;
  });
}

function normalizeRecordKeys(r: RawRecord): RawRecord {
  const out: RawRecord = {};
  for (const [k, v] of Object.entries(r)) out[normKey(k)] = v;
  return out;
}

function pick(rec: RawRecord, names: string[]): unknown {
  for (const n of names) if (rec[n] !== undefined && rec[n] !== '') return rec[n];
  return undefined;
}

// ----- transactions ------------------------------------------------------------------------

const TYPE_SYNONYMS: Record<string, TxType> = {
  BUY: 'BUY', BOUGHT: 'BUY', PURCHASE: 'BUY', 'BUY TO OPEN': 'BUY',
  SELL: 'SELL', SOLD: 'SELL', SALE: 'SELL',
  DIVIDEND: 'DIVIDEND', DIV: 'DIVIDEND', 'QUALIFIED DIVIDEND': 'DIVIDEND', 'CASH DIVIDEND': 'DIVIDEND',
  DRIP: 'DRIP', REINVEST: 'DRIP', REINVESTMENT: 'DRIP', 'DIVIDEND REINVESTMENT': 'DRIP',
  TRANSFER_IN: 'TRANSFER_IN', DEPOSIT: 'TRANSFER_IN', 'TRANSFER IN': 'TRANSFER_IN', CONTRIBUTION: 'TRANSFER_IN',
  TRANSFER_OUT: 'TRANSFER_OUT', WITHDRAWAL: 'TRANSFER_OUT', 'TRANSFER OUT': 'TRANSFER_OUT',
  MARGIN_DRAW: 'MARGIN_DRAW', 'MARGIN DRAW': 'MARGIN_DRAW',
  MARGIN_INTEREST: 'MARGIN_INTEREST', 'MARGIN INTEREST': 'MARGIN_INTEREST',
  FEE: 'FEE', OPENING_LOT: 'OPENING_LOT', SPLIT: 'SPLIT',
};

export function normalizeTxType(v: unknown): TxType | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase().replace(/-/g, ' ');
  if ((TX_TYPES as readonly string[]).includes(s)) return s as TxType;
  return TYPE_SYNONYMS[s] ?? TYPE_SYNONYMS[s.replace(/ /g, '_')] ?? null;
}

export interface TxParseContext {
  validAccountIds: ReadonlySet<string>;
  /** Used when the row has no account_id column/value. */
  defaultAccountId?: string;
  /** If set, overrides whatever account_id the pasted row contains. */
  forceAccountId?: string;
  /** Lower-cased account name → account id, so rows may reference accounts by name. */
  accountIdByName?: ReadonlyMap<string, string>;
}

/** Apply sign conventions and derive missing cash_impact. Returns an error string if impossible. */
export function normalizeCashImpact(
  type: TxType,
  ticker: string | null,
  shares: number,
  price: number,
  fees: number,
  given: number | null,
): { cash: number } | { error: string } {
  const abs = Math.abs;
  const need = (): { error: string } => ({ error: `cash_impact (amount) is required for ${type}` });
  switch (type) {
    case 'BUY':
      return { cash: given !== null ? -abs(given) : -(shares * price + fees) };
    case 'SELL':
      return { cash: given !== null ? abs(given) : shares * price - fees };
    case 'DIVIDEND':
      if (given !== null) return { cash: given };
      return shares && price ? { cash: shares * price } : need();
    case 'DRIP':
    case 'OPENING_LOT':
      return { cash: given ?? 0 };
    case 'TRANSFER_IN':
      return ticker ? { cash: given ?? 0 } : given !== null ? { cash: abs(given) } : need();
    case 'TRANSFER_OUT':
      return ticker ? { cash: given ?? 0 } : given !== null ? { cash: -abs(given) } : need();
    case 'MARGIN_DRAW':
    case 'MARGIN_INTEREST':
    case 'FEE':
      return given !== null ? { cash: -abs(given) } : need();
    case 'SPLIT':
      return { cash: 0 };
  }
}

export function normalizeTransaction(rec: RawRecord, ctx: TxParseContext): IncomingRow {
  const errors: string[] = [];
  const type = normalizeTxType(pick(rec, ['tx_type', 'type', 'action', 'transaction_type']));
  if (!type) errors.push(`Unknown tx_type "${String(pick(rec, ['tx_type', 'type', 'action']) ?? '')}"`);

  const date = parseDateLoose(pick(rec, ['tx_date', 'date', 'trade_date']));
  if (!date) errors.push('Invalid or missing tx_date (use YYYY-MM-DD)');

  const rawAcct = pick(rec, ['account_id', 'account', 'acct', 'account_name']);
  let account_id = ctx.forceAccountId ?? (rawAcct !== undefined ? String(rawAcct).trim() : ctx.defaultAccountId);
  if (!ctx.forceAccountId && account_id && !ctx.validAccountIds.has(account_id)) {
    account_id = ctx.accountIdByName?.get(account_id.toLowerCase()) ?? account_id;
  }
  if (!account_id) errors.push('Missing account_id');
  else if (!ctx.validAccountIds.has(account_id)) errors.push(`Unknown account_id "${account_id}"`);

  const tickerRaw = pick(rec, ['ticker', 'symbol']);
  const ticker = tickerRaw ? String(tickerRaw).trim().toUpperCase() || null : null;
  const shares = parseNumber(pick(rec, ['shares', 'quantity', 'qty'])) ?? 0;
  const price = parseNumber(pick(rec, ['price_per_share', 'price', 'share_price'])) ?? 0;
  const fees = Math.abs(parseNumber(pick(rec, ['fees', 'fee', 'commission'])) ?? 0);
  const given = parseNumber(pick(rec, ['cash_impact', 'amount', 'net_amount', 'cash']));
  const methodRaw = String(pick(rec, ['lot_method', 'method']) ?? 'FIFO').trim().toUpperCase();
  const lot_method: LotMethod = (LOT_METHODS as readonly string[]).includes(methodRaw) ? (methodRaw as LotMethod) : 'FIFO';
  const notesRaw = pick(rec, ['notes', 'memo', 'description']);
  const notes = notesRaw ? String(notesRaw) : null;

  if (type) {
    const needsTicker: TxType[] = ['BUY', 'SELL', 'DRIP', 'SPLIT'];
    if (needsTicker.includes(type) && !ticker) errors.push(`ticker is required for ${type}`);
    const needsShares: TxType[] = ['BUY', 'SELL', 'DRIP', 'SPLIT'];
    if (needsShares.includes(type) && !(Math.abs(shares) > 0)) errors.push(`shares must be > 0 for ${type}`);
    if (type === 'OPENING_LOT' && ticker && !(Math.abs(shares) > 0)) errors.push('shares must be > 0 for OPENING_LOT');
  }

  let cash = 0;
  if (type && !errors.length) {
    const r = normalizeCashImpact(type, ticker, Math.abs(shares), price, fees, given);
    if ('error' in r) errors.push(r.error);
    else cash = r.cash;
  }
  if (errors.length || !type || !date || !account_id) return { tx: null, errors };

  return {
    errors: [],
    tx: {
      account_id,
      tx_date: date,
      tx_type: type,
      ticker,
      shares: Math.abs(shares),
      price_per_share: price,
      fees,
      cash_impact: Math.round(cash * 100) / 100,
      lot_method,
      notes,
    },
  };
}

export function parseTransactionsInput(text: string, ctx: TxParseContext): IncomingRow[] {
  let recs: RawRecord[];
  try {
    recs = parseRecords(text, ['transactions', 'rows', 'data']);
  } catch (e) {
    return [{ tx: null, errors: [`Could not parse input: ${(e as Error).message}`] }];
  }
  return recs.map((r) => normalizeTransaction(r, ctx));
}

// ----- prices ------------------------------------------------------------------------------

export interface ParsedPriceRow {
  ticker: string;
  price: number;
  price_date: string;
}
export interface PriceParseResult {
  rows: ParsedPriceRow[];
  errors: string[];
}

export function parsePricesInput(text: string, defaultDate: string): PriceParseResult {
  const t = stripFences(text);
  const rows: ParsedPriceRow[] = [];
  const errors: string[] = [];
  if (!t) return { rows, errors };
  const push = (tickerV: unknown, priceV: unknown, dateV: unknown, label: string) => {
    const ticker = typeof tickerV === 'string' ? tickerV.trim().toUpperCase() : '';
    const price = parseNumber(priceV);
    const date = dateV === undefined || dateV === '' ? defaultDate : parseDateLoose(dateV);
    if (!ticker || price === null || price <= 0) return void errors.push(`${label}: invalid ticker/price`);
    if (!date) return void errors.push(`${label}: invalid date "${String(dateV)}"`);
    rows.push({ ticker, price, price_date: date });
  };
  try {
    if (t.startsWith('{') && !Array.isArray(JSON.parse(t) as unknown)) {
      const obj = JSON.parse(t) as RawRecord;
      const arr = ['prices', 'data', 'rows'].map((k) => obj[k]).find(Array.isArray);
      if (!arr) {
        // {"AAPL": 190.5, ...} map form
        Object.entries(obj).forEach(([k, v]) => push(k, v, undefined, k));
        return { rows, errors };
      }
    }
    if (t.startsWith('[') || t.startsWith('{')) {
      parseRecords(t, ['prices', 'data', 'rows']).forEach((r, i) =>
        push(pick(r, ['ticker', 'symbol']), pick(r, ['price', 'close', 'last']), pick(r, ['updated_date', 'price_date', 'date', 'as_of']), `Row ${i + 1}`),
      );
      return { rows, errors };
    }
    const cells = parseDelimited(t);
    const head = cells[0].map(normKey);
    const hasHeader = head.some((h) => ['ticker', 'symbol', 'price'].includes(h));
    if (hasHeader) {
      parseRecords(t).forEach((r, i) =>
        push(pick(r, ['ticker', 'symbol']), pick(r, ['price', 'close', 'last']), pick(r, ['updated_date', 'price_date', 'date', 'as_of']), `Row ${i + 1}`),
      );
    } else {
      cells.forEach((c, i) => push(c[0], c[1], c[2], `Row ${i + 1}`));
    }
  } catch (e) {
    errors.push(`Could not parse input: ${(e as Error).message}`);
  }
  // last one wins for duplicate tickers
  const byKey = new Map(rows.map((r) => [`${r.ticker}|${r.price_date}`, r] as const));
  return { rows: [...byKey.values()], errors };
}

// ----- holdings baseline -------------------------------------------------------------------

export interface HoldingSeedLot {
  /** Optional raw account_id / account name from multi-account holdings CSV/JSON. */
  account?: string;
  ticker: string;
  shares: number;
  cost_basis_per_share: number;
  acquired_date: string;
}
export interface HoldingSeedCash {
  /** Optional raw account_id / account name from multi-account holdings CSV/JSON. */
  account?: string;
  balance: number;
  date: string;
}
export interface HoldingsParseResult {
  lots: HoldingSeedLot[];
  /** Sum of all `CASH` rows (negative == margin debit). null when absent. */
  cash: number | null;
  /** Per-row cash entries (preserves account labels for multi-account pastes). */
  cashRows: HoldingSeedCash[];
  errors: string[];
}

/** CSV/JSON: [account_id,]ticker,shares,cost_basis_per_share,acquired_date — plus optional `CASH,<balance>` rows. */
export function parseHoldingsInput(text: string, defaultDate: string): HoldingsParseResult {
  const out: HoldingsParseResult = { lots: [], cash: null, cashRows: [], errors: [] };
  const t = stripFences(text);
  if (!t) return out;
  let recs: RawRecord[];
  try {
    recs = parseRecords(t, ['holdings', 'lots', 'positions', 'data']);
  } catch (e) {
    out.errors.push(`Could not parse input: ${(e as Error).message}`);
    return out;
  }
  recs.forEach((r, i) => {
    const label = `Row ${i + 1}`;
    const rawAcct = pick(r, ['account_id', 'account', 'account_name', 'acct']);
    const account = rawAcct !== undefined ? String(rawAcct).trim() || undefined : undefined;
    const ticker = String(pick(r, ['ticker', 'symbol']) ?? '').trim().toUpperCase();
    const shares = parseNumber(pick(r, ['shares', 'quantity', 'qty', 'balance', 'amount']));
    const dateRaw = pick(r, ['acquired_date', 'purchase_date', 'open_date', 'date']);
    const date = dateRaw === undefined ? defaultDate : parseDateLoose(dateRaw);
    if (ticker === 'CASH') {
      if (shares === null) out.errors.push(`${label}: CASH row needs a balance`);
      else {
        out.cash = (out.cash ?? 0) + shares;
        out.cashRows.push({ account, balance: shares, date: date ?? defaultDate });
      }
      return;
    }
    const cost = parseNumber(pick(r, ['cost_basis_per_share', 'cost_per_share', 'cost_basis', 'price_per_share', 'price']));
    if (!ticker || shares === null || shares <= 0) return void out.errors.push(`${label}: invalid ticker/shares`);
    if (cost === null || cost < 0) return void out.errors.push(`${label}: invalid cost_basis_per_share`);
    if (!date) return void out.errors.push(`${label}: invalid acquired_date`);
    out.lots.push({ account, ticker, shares, cost_basis_per_share: cost, acquired_date: date });
  });
  return out;
}

/** Convert a single-account parsed baseline into OPENING_LOT ledger rows (+ an opening-cash row when provided). */
export function buildOpeningTransactions(
  accountId: string,
  parsed: HoldingsParseResult,
  baselineDate: string,
): NewTransaction[] {
  const txs: NewTransaction[] = [];
  if (parsed.cash !== null) {
    txs.push({
      account_id: accountId, tx_date: baselineDate, tx_type: 'OPENING_LOT', ticker: null, shares: 0,
      price_per_share: 0, fees: 0, cash_impact: Math.round(parsed.cash * 100) / 100, lot_method: 'FIFO',
      notes: 'Opening cash baseline',
    });
  }
  for (const l of parsed.lots) {
    txs.push({
      account_id: accountId, tx_date: l.acquired_date, tx_type: 'OPENING_LOT', ticker: l.ticker, shares: l.shares,
      price_per_share: l.cost_basis_per_share, fees: 0, cash_impact: 0, lot_method: 'FIFO',
      notes: 'Opening lot (baseline)',
    });
  }
  return txs;
}

/** Convert a multi-account parsed baseline into OPENING_LOT ledger rows using a resolver per row. */
export function buildMultiOpeningTransactions(
  parsed: HoldingsParseResult,
  resolveAccount: (raw: string | undefined) => string | null,
  baselineDate: string,
): NewTransaction[] {
  const txs: NewTransaction[] = [];
  const cashByAcct = new Map<string, { total: number; date: string }>();
  for (const c of parsed.cashRows) {
    const id = resolveAccount(c.account);
    if (!id) continue;
    const prev = cashByAcct.get(id);
    cashByAcct.set(id, { total: (prev?.total ?? 0) + c.balance, date: c.date || baselineDate });
  }
  for (const [account_id, { total, date }] of cashByAcct) {
    txs.push({
      account_id, tx_date: date, tx_type: 'OPENING_LOT', ticker: null, shares: 0,
      price_per_share: 0, fees: 0, cash_impact: Math.round(total * 100) / 100, lot_method: 'FIFO',
      notes: 'Opening cash baseline',
    });
  }
  for (const l of parsed.lots) {
    const account_id = resolveAccount(l.account);
    if (!account_id) continue;
    txs.push({
      account_id, tx_date: l.acquired_date, tx_type: 'OPENING_LOT', ticker: l.ticker, shares: l.shares,
      price_per_share: l.cost_basis_per_share, fees: 0, cash_impact: 0, lot_method: 'FIFO',
      notes: 'Opening lot (baseline)',
    });
  }
  return txs;
}

// ----- stock splits ------------------------------------------------------------------------

export interface ParsedSplitRow {
  ticker: string;
  split_date: string;
  ratio: number;
}
export interface SplitParseResult {
  rows: ParsedSplitRow[];
  errors: string[];
}

/** Parse numeric ratio (8, 0.005) OR textual forms ("8-for-1", "1-for-200", "3:2", "3/2"). */
export function parseSplitRatio(v: unknown): number | null {
  const n = parseNumber(v);
  if (n !== null) return n > 0 ? n : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  const m = /^([\d.]+)\s*(?:-?\s*for\s*-?|[:/])\s*([\d.]+)$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  return a / b;
}

/** CSV/JSON: ticker,split_date,ratio (accepts 8, 0.005, "8-for-1", "1-for-200"). */
export function parseSplitsInput(text: string): SplitParseResult {
  const rows: ParsedSplitRow[] = [];
  const errors: string[] = [];
  const t = stripFences(text);
  if (!t) return { rows, errors };
  const push = (tickerV: unknown, dateV: unknown, ratioV: unknown, label: string) => {
    const ticker = typeof tickerV === 'string' ? tickerV.trim().toUpperCase() : '';
    const split_date = parseDateLoose(dateV);
    const ratio = parseSplitRatio(ratioV);
    if (!ticker) return void errors.push(`${label}: missing ticker`);
    if (!split_date) return void errors.push(`${label}: invalid split_date "${String(dateV ?? '')}"`);
    if (ratio === null || ratio <= 0) return void errors.push(`${label}: invalid ratio "${String(ratioV ?? '')}"`);
    rows.push({ ticker, split_date, ratio });
  };
  try {
    if (t.startsWith('[') || t.startsWith('{')) {
      parseRecords(t, ['splits', 'data', 'rows']).forEach((r, i) =>
        push(pick(r, ['ticker', 'symbol']), pick(r, ['split_date', 'date', 'effective_date']), pick(r, ['ratio', 'split_ratio', 'multiplier']), `Row ${i + 1}`),
      );
    } else {
      const cells = parseDelimited(t);
      const head = cells[0].map(normKey);
      const hasHeader = head.some((h) => ['ticker', 'symbol', 'split_date', 'ratio'].includes(h));
      if (hasHeader) {
        parseRecords(t).forEach((r, i) =>
          push(pick(r, ['ticker', 'symbol']), pick(r, ['split_date', 'date', 'effective_date']), pick(r, ['ratio', 'split_ratio', 'multiplier']), `Row ${i + 1}`),
        );
      } else {
        cells.forEach((c, i) => push(c[0], c[1], c[2], `Row ${i + 1}`));
      }
    }
  } catch (e) {
    errors.push(`Could not parse input: ${(e as Error).message}`);
  }
  const uniq = new Map(rows.map((r) => [`${r.ticker}|${r.split_date}`, r] as const));
  return { rows: [...uniq.values()], errors };
}
