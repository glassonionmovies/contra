/**
 * ledger-engine.ts — Deterministic chronological replay of the append-only `transactions` ledger.
 *
 * DERIVES (never stores): per-account cash (SUM(cash_impact); negative == margin debit), open tax
 * lots, closed lot disposals (FIFO / LIFO / SPEC_ID, partial sales, DRIP lots, SPLIT adjustments),
 * Short vs Long holding terms (<= 365d vs > 365d), unrealized & YTD realized G/L, Tax-Loss-Harvest
 * candidates (Non-Retirement open loss lots) and ±30-day household-wide wash-sale flags.
 *
 * Ordering: by tx_date, then type priority (OPENING_LOT, SPLIT, TRANSFER_IN, BUY/DRIP, other cash
 * events, SELL/TRANSFER_OUT), then id — so same-day buy+sell and split+buy replay sensibly.
 */
import { addDays, daysBetween, holdingTerm, startOfYear, todayIso } from './dates';
import type {
  Account,
  Category,
  LotDisposal,
  LotMethod,
  Owner,
  SecurityPrice,
  TaxLot,
  Transaction,
  TxType,
  WashReplacement,
  WashSaleFlag,
} from './types';

export const WASH_WINDOW_DAYS = 30;

export const round2 = (n: number) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

const TYPE_PRIORITY: Record<TxType, number> = {
  OPENING_LOT: 0,
  SPLIT: 1,
  TRANSFER_IN: 2,
  BUY: 3,
  DRIP: 3,
  DIVIDEND: 4,
  FEE: 4,
  MARGIN_DRAW: 4,
  MARGIN_INTEREST: 4,
  SELL: 5,
  TRANSFER_OUT: 5,
};

export function sortTransactions(txs: readonly Transaction[]): Transaction[] {
  return [...txs].sort(
    (a, b) =>
      a.tx_date.localeCompare(b.tx_date) || TYPE_PRIORITY[a.tx_type] - TYPE_PRIORITY[b.tx_type] || a.id - b.id,
  );
}

export interface LedgerState {
  /** Every lot ever opened (closed lots have remaining_shares === 0). */
  lots: TaxLot[];
  disposals: LotDisposal[];
  cashByAccount: Record<string, number>;
  /** REALIZED wash-sale flags (one per SELL with a flagged loss). */
  washSales: WashSaleFlag[];
  warnings: string[];
}

export const openLots = (state: LedgerState): TaxLot[] => state.lots.filter((l) => l.remaining_shares > 1e-9);

interface SpecRef {
  lotId?: number;
  openDate?: string;
  shares: number;
}

export function parseSpecIds(notes: string | null): SpecRef[] {
  if (!notes) return [];
  const out: SpecRef[] = [];
  const re = /SPEC:(#\d+|\d{4}-\d{2}-\d{2})(?:=([\d.]+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(notes))) {
    const shares = m[2] ? parseFloat(m[2]) : Infinity;
    if (m[1].startsWith('#')) out.push({ lotId: +m[1].slice(1), shares });
    else out.push({ openDate: m[1], shares });
  }
  return out;
}

const fifoOrder = (a: TaxLot, b: TaxLot) => a.open_date.localeCompare(b.open_date) || a.id - b.id;

function pickLots(
  candidates: TaxLot[],
  need: number,
  method: LotMethod,
  notes: string | null,
): { lot: TaxLot; take: number }[] {
  const picks: { lot: TaxLot; take: number }[] = [];
  const taken = new Map<number, number>();
  const avail = (l: TaxLot) => l.remaining_shares - (taken.get(l.id) ?? 0);
  const grab = (lot: TaxLot, qty: number) => {
    const t = Math.min(avail(lot), qty, need);
    if (t <= 1e-9) return 0;
    taken.set(lot.id, (taken.get(lot.id) ?? 0) + t);
    picks.push({ lot, take: t });
    need -= t;
    return t;
  };

  if (method === 'SPEC_ID') {
    for (const spec of parseSpecIds(notes)) {
      let want = spec.shares;
      const matches = candidates
        .filter((l) => (spec.lotId !== undefined ? l.id === spec.lotId : l.open_date === spec.openDate))
        .sort(fifoOrder);
      for (const l of matches) {
        if (need <= 1e-9 || want <= 1e-9) break;
        want -= grab(l, want);
      }
    }
  }
  const ordered = [...candidates].sort(fifoOrder);
  if (method === 'LIFO') ordered.reverse();
  for (const l of ordered) {
    if (need <= 1e-9) break;
    grab(l, Infinity);
  }
  return picks;
}

export interface ReplayOptions {
  /** Ignore transactions dated after this day (default: replay everything). */
  asOf?: string;
}

export function replayLedger(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  opts: ReplayOptions = {},
): LedgerState {
  const txs = sortTransactions(opts.asOf ? transactions.filter((t) => t.tx_date <= opts.asOf!) : transactions);
  const lots: TaxLot[] = [];
  const lotsByKey = new Map<string, TaxLot[]>();
  const disposals: LotDisposal[] = [];
  const cash: Record<string, number> = {};
  const warnings: string[] = [];
  for (const a of accounts) cash[a.id] = 0;

  const key = (acct: string, ticker: string) => `${acct}|${ticker}`;
  const lotsOf = (acct: string, ticker: string) => {
    const k = key(acct, ticker);
    let arr = lotsByKey.get(k);
    if (!arr) lotsByKey.set(k, (arr = []));
    return arr;
  };

  for (const tx of txs) {
    cash[tx.account_id] = (cash[tx.account_id] ?? 0) + tx.cash_impact;
    const ticker = tx.ticker ? tx.ticker.toUpperCase() : null;
    const shares = Math.abs(tx.shares);

    switch (tx.tx_type) {
      case 'OPENING_LOT':
      case 'BUY':
      case 'DRIP':
      case 'TRANSFER_IN': {
        if (!ticker || shares <= 0) break; // pure cash event
        let basis = tx.price_per_share;
        if (tx.tx_type === 'BUY') {
          const gross = tx.price_per_share > 0 ? shares * tx.price_per_share + tx.fees : Math.abs(tx.cash_impact);
          basis = gross / shares;
        }
        const lot: TaxLot = {
          id: tx.id,
          account_id: tx.account_id,
          open_tx_id: tx.id,
          ticker,
          open_date: tx.tx_date,
          original_shares: shares,
          remaining_shares: shares,
          cost_basis_per_share: basis,
        };
        lots.push(lot);
        lotsOf(tx.account_id, ticker).push(lot);
        break;
      }
      case 'SPLIT': {
        if (!ticker || shares <= 0) break;
        for (const l of lotsOf(tx.account_id, ticker)) {
          if (l.remaining_shares <= 0) continue;
          l.original_shares = round6(l.original_shares * shares);
          l.remaining_shares = round6(l.remaining_shares * shares);
          l.cost_basis_per_share = l.cost_basis_per_share / shares;
        }
        break;
      }
      case 'SELL': {
        if (!ticker || shares <= 0) break;
        const picks = pickLots(
          lotsOf(tx.account_id, ticker).filter((l) => l.remaining_shares > 1e-9),
          shares,
          tx.lot_method,
          tx.notes,
        );
        const matched = picks.reduce((s, p) => s + p.take, 0);
        if (matched + 1e-6 < shares) {
          warnings.push(
            `Oversold ${ticker} in ${tx.account_id} on ${tx.tx_date}: sold ${shares} but only ${round6(matched)} held.`,
          );
        }
        const netProceeds = tx.cash_impact > 0 ? tx.cash_impact : shares * tx.price_per_share - tx.fees;
        let allocated = 0;
        picks.forEach((p, i) => {
          p.lot.remaining_shares = round6(p.lot.remaining_shares - p.take);
          if (p.lot.remaining_shares < 1e-6) p.lot.remaining_shares = 0;
          const isLast = i === picks.length - 1 && matched + 1e-6 >= shares;
          const proceeds = isLast ? round2(netProceeds - allocated) : round2((netProceeds * p.take) / shares);
          allocated += proceeds;
          const cost = round2(p.take * p.lot.cost_basis_per_share);
          disposals.push({
            id: disposals.length + 1,
            sell_tx_id: tx.id,
            tax_lot_id: p.lot.id,
            account_id: tx.account_id,
            ticker,
            sell_date: tx.tx_date,
            open_date: p.lot.open_date,
            shares_sold: round6(p.take),
            cost_basis_total: cost,
            proceeds_total: proceeds,
            realized_gl: round2(proceeds - cost),
            holding_term: holdingTerm(p.lot.open_date, tx.tx_date),
            is_wash_sale: false,
          });
        });
        break;
      }
      case 'TRANSFER_OUT': {
        if (!ticker || shares <= 0) break; // cash transfer
        const picks = pickLots(
          lotsOf(tx.account_id, ticker).filter((l) => l.remaining_shares > 1e-9),
          shares,
          tx.lot_method,
          tx.notes,
        );
        for (const p of picks) {
          p.lot.remaining_shares = round6(p.lot.remaining_shares - p.take);
          if (p.lot.remaining_shares < 1e-6) p.lot.remaining_shares = 0;
        }
        break;
      }
      default:
        break; // DIVIDEND, MARGIN_*, FEE only move cash
    }
  }

  const washSales = flagRealizedWashSales(accounts, txs, lots, disposals);
  return { lots, disposals, cashByAccount: cash, washSales, warnings };
}

// ---------------------------------------------------------------------------------------------
// Wash sales
// ---------------------------------------------------------------------------------------------

type AcquisitionIndex = Map<string, WashReplacement[]>;

export function buildAcquisitionIndex(accounts: readonly Account[], txs: readonly Transaction[]): AcquisitionIndex {
  const owners = new Map(accounts.map((a) => [a.id, a.owner] as const));
  const idx: AcquisitionIndex = new Map();
  for (const t of txs) {
    if ((t.tx_type !== 'BUY' && t.tx_type !== 'DRIP') || !t.ticker) continue;
    const k = t.ticker.toUpperCase();
    const arr = idx.get(k) ?? [];
    arr.push({
      tx_id: t.id,
      account_id: t.account_id,
      owner: owners.get(t.account_id) ?? null,
      tx_date: t.tx_date,
      tx_type: t.tx_type,
      shares: Math.abs(t.shares),
    });
    idx.set(k, arr);
  }
  return idx;
}

/** BUY/DRIP of `ticker` in ANY household account within ±30 days of `date`, excluding `excludeTxId`. */
export function findReplacements(
  index: AcquisitionIndex,
  ticker: string,
  date: string,
  excludeTxId: number,
): WashReplacement[] {
  return (index.get(ticker.toUpperCase()) ?? [])
    .filter((r) => r.tx_id !== excludeTxId && Math.abs(daysBetween(date, r.tx_date)) <= WASH_WINDOW_DAYS)
    .sort((a, b) => a.tx_date.localeCompare(b.tx_date) || a.tx_id - b.tx_id);
}

function flagRealizedWashSales(
  accounts: readonly Account[],
  txs: readonly Transaction[],
  lots: readonly TaxLot[],
  disposals: LotDisposal[],
): WashSaleFlag[] {
  const index = buildAcquisitionIndex(accounts, txs);
  const lotById = new Map(lots.map((l) => [l.id, l] as const));
  const flags = new Map<number, WashSaleFlag>();
  for (const d of disposals) {
    if (d.realized_gl >= 0) continue;
    const lot = lotById.get(d.tax_lot_id);
    const reps = findReplacements(index, d.ticker, d.sell_date, lot ? lot.open_tx_id : -1);
    if (!reps.length) continue;
    d.is_wash_sale = true;
    const f = flags.get(d.sell_tx_id);
    if (f) {
      f.loss = round2(f.loss + d.realized_gl);
    } else {
      flags.set(d.sell_tx_id, {
        kind: 'REALIZED',
        ticker: d.ticker,
        account_id: d.account_id,
        ref_id: d.sell_tx_id,
        ref_date: d.sell_date,
        loss: d.realized_gl,
        replacements: reps,
      });
    }
  }
  return [...flags.values()];
}

// ---------------------------------------------------------------------------------------------
// Valuation, TLH
// ---------------------------------------------------------------------------------------------

export type PriceMap = Map<string, { price: number; price_date: string }>;

/** Latest known price per ticker on or before `asOf`. */
export function latestPriceMap(prices: readonly SecurityPrice[], asOf?: string): PriceMap {
  const map: PriceMap = new Map();
  for (const p of prices) {
    if (asOf && p.price_date > asOf) continue;
    const k = p.ticker.toUpperCase();
    const cur = map.get(k);
    if (!cur || p.price_date > cur.price_date) map.set(k, { price: p.price, price_date: p.price_date });
  }
  return map;
}

export interface LotView extends TaxLot {
  owner: Owner;
  category: Category;
  account_name: string;
  price: number;
  price_date: string | null;
  /** False when no price is known; the lot is then carried at cost (zero unrealized G/L). */
  has_price: boolean;
  cost_basis_total: number;
  market_value: number;
  unrealized_gl: number;
  unrealized_pct: number;
  days_held: number;
  term: 'SHORT' | 'LONG';
  tlh_eligible: boolean;
  wash_sale_risk: boolean;
  wash: WashSaleFlag | null;
}

export interface PortfolioModel {
  asOf: string;
  accounts: Account[];
  state: LedgerState;
  /** Open lots, valued. */
  lots: LotView[];
  prices: PriceMap;
  tlhCandidates: LotView[];
  /** All wash flags: REALIZED sells + TLH_RISK open lots. */
  washFlags: WashSaleFlag[];
  /** Disposals with sell_date in the as-of calendar year. */
  ytdDisposals: LotDisposal[];
}

export function computePortfolio(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  prices: readonly SecurityPrice[],
  asOf: string = todayIso(),
): PortfolioModel {
  const state = replayLedger(accounts, transactions, { asOf });
  const priceMap = latestPriceMap(prices, asOf);
  const acctById = new Map(accounts.map((a) => [a.id, a] as const));
  const txsAsOf = transactions.filter((t) => t.tx_date <= asOf);
  const acqIndex = buildAcquisitionIndex(accounts, txsAsOf);

  const lots: LotView[] = [];
  const tlhFlags: WashSaleFlag[] = [];
  for (const l of openLots(state)) {
    const acct = acctById.get(l.account_id);
    if (!acct) continue;
    const p = priceMap.get(l.ticker);
    const price = p ? p.price : l.cost_basis_per_share;
    const cost = round2(l.remaining_shares * l.cost_basis_per_share);
    const mv = round2(l.remaining_shares * price);
    const gl = p ? round2(mv - cost) : 0;
    const tlh = acct.category === 'Non-Retirement' && !!p && gl < 0;
    let wash: WashSaleFlag | null = null;
    if (tlh) {
      const nearToday = findReplacements(acqIndex, l.ticker, asOf, l.open_tx_id);
      const nearLot = findReplacements(acqIndex, l.ticker, l.open_date, l.open_tx_id);
      const merged = new Map([...nearLot, ...nearToday].map((r) => [r.tx_id, r] as const));
      const reps = [...merged.values()].sort((a, b) => a.tx_date.localeCompare(b.tx_date) || a.tx_id - b.tx_id);
      if (reps.length) {
        wash = {
          kind: 'TLH_RISK',
          ticker: l.ticker,
          account_id: l.account_id,
          ref_id: l.id,
          ref_date: asOf,
          loss: gl,
          replacements: reps,
          window: nearToday.length && nearLot.length ? 'BOTH' : nearToday.length ? 'HARVEST_DATE' : 'LOT_DATE',
          clear_date: nearToday.length
            ? addDays(nearToday[nearToday.length - 1].tx_date, WASH_WINDOW_DAYS + 1)
            : undefined,
        };
        tlhFlags.push(wash);
      }
    }
    lots.push({
      ...l,
      owner: acct.owner,
      category: acct.category,
      account_name: acct.name,
      price,
      price_date: p ? p.price_date : null,
      has_price: !!p,
      cost_basis_total: cost,
      market_value: mv,
      unrealized_gl: gl,
      unrealized_pct: cost > 0 ? (gl / cost) * 100 : 0,
      days_held: daysBetween(l.open_date, asOf),
      term: holdingTerm(l.open_date, asOf),
      tlh_eligible: tlh,
      wash_sale_risk: !!wash,
      wash,
    });
  }

  const yStart = startOfYear(asOf);
  return {
    asOf,
    accounts: [...accounts],
    state,
    lots,
    prices: priceMap,
    tlhCandidates: lots.filter((l) => l.tlh_eligible).sort((a, b) => a.unrealized_gl - b.unrealized_gl),
    washFlags: [...state.washSales, ...tlhFlags],
    ytdDisposals: state.disposals.filter((d) => d.sell_date >= yStart && d.sell_date <= asOf),
  };
}
