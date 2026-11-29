/**
 * analytics.ts — Filter-aware aggregation over a `PortfolioModel`: KPI summaries, per-account rows,
 * allocation breakdowns, snapshot construction and history series.
 * History is NEVER fabricated: only persisted `valuation_snapshots` plus the live valuation point.
 */
import { addDays, dayNumber, fromDayNumber, startOfYear } from './dates';
import { round2, round6, type LotView, type PortfolioModel } from './ledger-engine';
import { CATEGORIES, OWNERS, TAX_TREATMENTS, type Account, type Category, type Owner, type TaxTreatment, type Transaction, type ValuationSnapshot } from './types';

export interface Filter {
  owner: Owner | 'ALL';
  category: Category | 'ALL';
}
export const ALL_FILTER: Filter = { owner: 'ALL', category: 'ALL' };

export const matchesFilter = (f: Filter, a: { owner: Owner; category: Category }) =>
  (f.owner === 'ALL' || a.owner === f.owner) && (f.category === 'ALL' || a.category === f.category);

export interface Summary {
  cash: number;
  /** Sum of per-account margin debits (accounts with negative cash), as a positive number. */
  margin_debit: number;
  equities: number;
  cost_basis: number;
  /** cash + equities (negative cash deducts). */
  net_value: number;
  unrealized_gl: number;
  unrealized_pct: number;
  realized_st: number;
  realized_lt: number;
  realized_net: number;
  /** Realized losses flagged as wash sales (potentially disallowed). */
  wash_disallowed: number;
  tlh_count: number;
  tlh_unrealized_loss: number;
  tlh_wash_risk_count: number;
  account_count: number;
  lot_count: number;
  by_tax_treatment: Record<TaxTreatment, number>;
}

export function summarize(model: PortfolioModel, f: Filter): Summary {
  const accts = model.accounts.filter((a) => matchesFilter(f, a));
  const ids = new Set(accts.map((a) => a.id));
  let cash = 0;
  let margin = 0;
  for (const a of accts) {
    const c = model.state.cashByAccount[a.id] ?? 0;
    cash += c;
    if (c < 0) margin += -c;
  }
  const lots = model.lots.filter((l) => ids.has(l.account_id));
  const equities = lots.reduce((s, l) => s + l.market_value, 0);
  const cost = lots.reduce((s, l) => s + l.cost_basis_total, 0);
  const unreal = lots.reduce((s, l) => s + l.unrealized_gl, 0);
  const ytd = model.ytdDisposals.filter((d) => ids.has(d.account_id));
  const st = ytd.filter((d) => d.holding_term === 'SHORT').reduce((s, d) => s + d.realized_gl, 0);
  const lt = ytd.filter((d) => d.holding_term === 'LONG').reduce((s, d) => s + d.realized_gl, 0);
  const wash = ytd.filter((d) => d.is_wash_sale).reduce((s, d) => s + d.realized_gl, 0);
  const tlh = lots.filter((l) => l.tlh_eligible);
  const by_tax_treatment: Record<TaxTreatment, number> = { TAX_FREE: 0, PRE_TAX: 0, TAXABLE: 0 };
  for (const a of accts) {
    const aCash = model.state.cashByAccount[a.id] ?? 0;
    const aEq = lots.filter((l) => l.account_id === a.id).reduce((s, l) => s + l.market_value, 0);
    by_tax_treatment[a.tax_treatment] = round2(by_tax_treatment[a.tax_treatment] + aCash + aEq);
  }
  return {
    cash: round2(cash),
    margin_debit: round2(margin),
    equities: round2(equities),
    cost_basis: round2(cost),
    net_value: round2(cash + equities),
    unrealized_gl: round2(unreal),
    unrealized_pct: cost > 0 ? (unreal / cost) * 100 : 0,
    realized_st: round2(st),
    realized_lt: round2(lt),
    realized_net: round2(st + lt),
    wash_disallowed: round2(wash),
    tlh_count: tlh.length,
    tlh_unrealized_loss: round2(tlh.reduce((s, l) => s + l.unrealized_gl, 0)),
    tlh_wash_risk_count: tlh.filter((l) => l.wash_sale_risk).length,
    account_count: accts.length,
    lot_count: lots.length,
    by_tax_treatment,
  };
}

export interface TaxTreatmentSlice {
  treatment: TaxTreatment;
  net: number;
  share: number;
}

export function taxTreatmentBreakdown(model: PortfolioModel, f: Filter): TaxTreatmentSlice[] {
  const s = summarize(model, f);
  const total = TAX_TREATMENTS.reduce((t, k) => t + Math.max(s.by_tax_treatment[k], 0), 0);
  return TAX_TREATMENTS.map((treatment) => ({
    treatment,
    net: s.by_tax_treatment[treatment],
    share: total > 0 ? (Math.max(s.by_tax_treatment[treatment], 0) / total) * 100 : 0,
  }));
}

export interface EquityAccountSlice {
  account: Account;
  shares: number;
  cost_basis: number;
  avg_cost: number;
  market_value: number;
  unrealized_gl: number;
  unrealized_pct: number;
  share_of_ticker: number;
  lot_count: number;
  tlh_count: number;
  wash_risk_count: number;
  lots: LotView[];
}

export interface EquitySummary {
  ticker: string;
  shares: number;
  price: number;
  price_date: string | null;
  has_price: boolean;
  cost_basis: number;
  avg_cost: number;
  market_value: number;
  unrealized_gl: number;
  unrealized_pct: number;
  /** Percentage of total equities market value in the active filter. */
  weight: number;
  account_count: number;
  lot_count: number;
  tlh_count: number;
  wash_risk_count: number;
  by_tax_treatment: Record<TaxTreatment, number>;
  accounts: EquityAccountSlice[];
  lots: LotView[];
}

/** Aggregate all open equity lots by ticker across filtered accounts, with per-account drilldown. */
export function summarizeEquities(model: PortfolioModel, f: Filter = ALL_FILTER): EquitySummary[] {
  const acctById = new Map(model.accounts.map((a) => [a.id, a] as const));
  const filteredLots = model.lots.filter((l) => matchesFilter(f, l));
  const totalEquities = filteredLots.reduce((s, l) => s + Math.max(l.market_value, 0), 0);

  const byTicker = new Map<string, LotView[]>();
  for (const l of filteredLots) {
    const arr = byTicker.get(l.ticker);
    if (arr) arr.push(l);
    else byTicker.set(l.ticker, [l]);
  }

  const out: EquitySummary[] = [];
  for (const [ticker, lots] of byTicker) {
    const shares = round6(lots.reduce((s, l) => s + l.remaining_shares, 0));
    const cost = round2(lots.reduce((s, l) => s + l.cost_basis_total, 0));
    const mv = round2(lots.reduce((s, l) => s + l.market_value, 0));
    const unreal = round2(lots.reduce((s, l) => s + l.unrealized_gl, 0));
    const sample = lots[0];

    const byAcct = new Map<string, LotView[]>();
    for (const l of lots) {
      const arr = byAcct.get(l.account_id);
      if (arr) arr.push(l);
      else byAcct.set(l.account_id, [l]);
    }

    const by_tax_treatment: Record<TaxTreatment, number> = { TAX_FREE: 0, PRE_TAX: 0, TAXABLE: 0 };
    const accounts: EquityAccountSlice[] = [];
    for (const [aid, aLots] of byAcct) {
      const account = acctById.get(aid);
      if (!account) continue;
      const aShares = round6(aLots.reduce((s, l) => s + l.remaining_shares, 0));
      const aCost = round2(aLots.reduce((s, l) => s + l.cost_basis_total, 0));
      const aMv = round2(aLots.reduce((s, l) => s + l.market_value, 0));
      const aUnreal = round2(aLots.reduce((s, l) => s + l.unrealized_gl, 0));
      by_tax_treatment[account.tax_treatment] = round2(by_tax_treatment[account.tax_treatment] + aMv);
      accounts.push({
        account,
        shares: aShares,
        cost_basis: aCost,
        avg_cost: aShares > 0 ? aCost / aShares : 0,
        market_value: aMv,
        unrealized_gl: aUnreal,
        unrealized_pct: aCost > 0 ? (aUnreal / aCost) * 100 : 0,
        share_of_ticker: mv > 0 ? (aMv / mv) * 100 : 0,
        lot_count: aLots.length,
        tlh_count: aLots.filter((l) => l.tlh_eligible).length,
        wash_risk_count: aLots.filter((l) => l.wash_sale_risk).length,
        lots: aLots.sort((a, b) => a.open_date.localeCompare(b.open_date)),
      });
    }
    accounts.sort((a, b) => b.market_value - a.market_value);

    out.push({
      ticker,
      shares,
      price: sample.price,
      price_date: sample.price_date,
      has_price: sample.has_price,
      cost_basis: cost,
      avg_cost: shares > 0 ? cost / shares : 0,
      market_value: mv,
      unrealized_gl: unreal,
      unrealized_pct: cost > 0 ? (unreal / cost) * 100 : 0,
      weight: totalEquities > 0 ? (Math.max(mv, 0) / totalEquities) * 100 : 0,
      account_count: accounts.length,
      lot_count: lots.length,
      tlh_count: lots.filter((l) => l.tlh_eligible).length,
      wash_risk_count: lots.filter((l) => l.wash_sale_risk).length,
      by_tax_treatment,
      accounts,
      lots: [...lots].sort((a, b) => a.open_date.localeCompare(b.open_date)),
    });
  }

  return out.sort((a, b) => b.market_value - a.market_value);
}

export interface AccountSummary {
  account: Account;
  cash: number;
  margin_debit: number;
  equities: number;
  cost_basis: number;
  net_value: number;
  unrealized_gl: number;
  unrealized_pct: number;
  lot_count: number;
  tlh_count: number;
  wash_risk_count: number;
  /** Most recent tx_date in the ledger for this account (the ingestion watermark). */
  watermark: string | null;
}

export function summarizeAccounts(
  model: PortfolioModel,
  transactions: readonly { account_id: string; tx_date: string }[],
  f: Filter = ALL_FILTER,
): AccountSummary[] {
  const wm = new Map<string, string>();
  for (const t of transactions) if (!wm.has(t.account_id) || t.tx_date > wm.get(t.account_id)!) wm.set(t.account_id, t.tx_date);
  return model.accounts
    .filter((a) => matchesFilter(f, a))
    .map((account) => {
      const lots = model.lots.filter((l) => l.account_id === account.id);
      const cash = model.state.cashByAccount[account.id] ?? 0;
      const equities = lots.reduce((s, l) => s + l.market_value, 0);
      const cost = lots.reduce((s, l) => s + l.cost_basis_total, 0);
      const unreal = lots.reduce((s, l) => s + l.unrealized_gl, 0);
      return {
        account,
        cash: round2(cash),
        margin_debit: cash < 0 ? round2(-cash) : 0,
        equities: round2(equities),
        cost_basis: round2(cost),
        net_value: round2(cash + equities),
        unrealized_gl: round2(unreal),
        unrealized_pct: cost > 0 ? (unreal / cost) * 100 : 0,
        lot_count: lots.length,
        tlh_count: lots.filter((l) => l.tlh_eligible).length,
        wash_risk_count: lots.filter((l) => l.wash_sale_risk).length,
        watermark: wm.get(account.id) ?? null,
      };
    });
}

export interface CategorySlice {
  category: Category;
  equities: number;
  cash: number;
  net: number;
}

export function categoryBreakdown(model: PortfolioModel, f: Filter): CategorySlice[] {
  return CATEGORIES.map((category) => {
    const s = summarize(model, { owner: f.owner, category });
    return { category, equities: s.equities, cash: s.cash, net: s.net_value };
  }).filter((c) => (f.category === 'ALL' || c.category === f.category) && (c.equities !== 0 || c.cash !== 0));
}

export interface OwnerSlice {
  owner: Owner;
  net: number;
  equities: number;
  cash: number;
  byCategory: Record<Category, number>;
}

export function ownerBreakdown(model: PortfolioModel, f: Filter): OwnerSlice[] {
  return OWNERS.filter((o) => f.owner === 'ALL' || f.owner === o).map((owner) => {
    const byCategory = {} as Record<Category, number>;
    for (const category of CATEGORIES) byCategory[category] = summarize(model, { owner, category }).net_value;
    const s = summarize(model, { owner, category: f.category });
    return { owner, net: s.net_value, equities: s.equities, cash: s.cash, byCategory };
  });
}

/** One snapshot row per (owner, category) that has at least one account. */
export function buildSnapshots(model: PortfolioModel, snapDate: string): ValuationSnapshot[] {
  const out: ValuationSnapshot[] = [];
  for (const owner of OWNERS) {
    for (const category of CATEGORIES) {
      if (!model.accounts.some((a) => a.owner === owner && a.category === category)) continue;
      const s = summarize(model, { owner, category });
      out.push({ snap_date: snapDate, owner, category, cash: s.cash, equities: s.equities });
    }
  }
  return out;
}

export type HistoryRange = '1M' | '3M' | 'YTD' | '1Y' | 'ALL';
export const HISTORY_RANGES: HistoryRange[] = ['1M', '3M', 'YTD', '1Y', 'ALL'];

export interface HistoryPoint {
  date: string;
  value: number;
  cash: number;
  equities: number;
  live: boolean;
}

function snapshotsByDate(snapshots: readonly ValuationSnapshot[], f: Filter) {
  const m = new Map<string, { cash: number; equities: number }>();
  for (const s of snapshots) {
    if (!matchesFilter(f, s)) continue;
    const cur = m.get(s.snap_date) ?? { cash: 0, equities: 0 };
    cur.cash += s.cash;
    cur.equities += s.equities;
    m.set(s.snap_date, cur);
  }
  return m;
}

export function buildHistory(
  snapshots: readonly ValuationSnapshot[],
  f: Filter,
  live: { asOf: string; cash: number; equities: number },
  range: HistoryRange,
): HistoryPoint[] {
  const byDate = snapshotsByDate(snapshots, f);
  byDate.delete(live.asOf);
  const pts: HistoryPoint[] = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, cash: round2(v.cash), equities: round2(v.equities), value: round2(v.cash + v.equities), live: false }));
  pts.push({ date: live.asOf, cash: live.cash, equities: live.equities, value: round2(live.cash + live.equities), live: true });
  const start =
    range === 'ALL' ? null
    : range === 'YTD' ? startOfYear(live.asOf)
    : addDays(live.asOf, range === '1M' ? -31 : range === '3M' ? -92 : -366);
  return start ? pts.filter((p) => p.date >= start) : pts;
}

/** Delta of the live net value vs the latest snapshot strictly before `asOf` (null if none). */
export function lastSnapshotDelta(
  snapshots: readonly ValuationSnapshot[],
  f: Filter,
  liveNet: number,
  asOf: string,
): { date: string; value: number; delta: number; pct: number } | null {
  const byDate = snapshotsByDate(snapshots, f);
  const dates = [...byDate.keys()].filter((d) => d < asOf).sort();
  if (!dates.length) return null;
  const date = dates[dates.length - 1];
  const v = byDate.get(date)!;
  const value = round2(v.cash + v.equities);
  return { date, value, delta: round2(liveNet - value), pct: value !== 0 ? ((liveNet - value) / Math.abs(value)) * 100 : 0 };
}

// ---------------------------------------------------------------------------------------------
// Weekly Transaction-Based Value Added / Capital Flow History (never fabricates market prices)
// ---------------------------------------------------------------------------------------------

export type FlowRange = '3M' | '6M' | 'YTD' | '1Y' | 'ALL';
export const FLOW_RANGES: FlowRange[] = ['3M', '6M', 'YTD', '1Y', 'ALL'];

export interface WeeklyFlowPoint {
  /** Monday ISO date of the week bucket (YYYY-MM-DD). */
  week_start: string;
  /** Net external contributions (TRANSFER_IN + OPENING_LOT basis/cash - TRANSFER_OUT). */
  net_contributions: number;
  /** Gross equity purchases (BUY + DRIP). */
  buys: number;
  /** Gross equity sales (SELL proceeds). */
  sells: number;
  /** Dividends & interest received (DIVIDEND + DRIP value). */
  dividends: number;
  /** Fees + margin interest paid (negative). */
  fees_and_interest: number;
  /** Total net value added to the portfolio this week (net_contributions + dividends + fees_and_interest). */
  net_added: number;
  /** Running cumulative net value added through this week. */
  cumulative_added: number;
  tx_count: number;
}

/** Return the Monday (YYYY-MM-DD) of the week containing `iso`. */
export function weekStartIso(iso: string): string {
  const dn = dayNumber(iso);
  // 1970-01-01 was a Thursday (day-of-week index 3 if Monday=0).
  const dow = (((dn + 3) % 7) + 7) % 7;
  return fromDayNumber(dn - dow);
}

export function buildWeeklyCapitalFlow(
  accounts: readonly Account[],
  transactions: readonly Transaction[],
  f: Filter,
  range: FlowRange,
  asOf: string,
  includeOpening = false,
): { points: WeeklyFlowPoint[]; totals: Omit<WeeklyFlowPoint, 'week_start' | 'cumulative_added'> } {
  const allowed = new Set(accounts.filter((a) => matchesFilter(f, a)).map((a) => a.id));
  const buckets = new Map<string, Omit<WeeklyFlowPoint, 'cumulative_added'>>();

  const ensure = (w: string) => {
    let b = buckets.get(w);
    if (!b) {
      buckets.set(
        w,
        (b = {
          week_start: w,
          net_contributions: 0,
          buys: 0,
          sells: 0,
          dividends: 0,
          fees_and_interest: 0,
          net_added: 0,
          tx_count: 0,
        }),
      );
    }
    return b;
  };

  for (const t of transactions) {
    if (!allowed.has(t.account_id) || t.tx_date > asOf) continue;
    if (t.tx_type === 'OPENING_LOT' && !includeOpening) continue;
    const w = weekStartIso(t.tx_date);
    const b = ensure(w);
    b.tx_count++;

    switch (t.tx_type) {
      case 'OPENING_LOT': {
        const val = t.ticker ? Math.abs(t.shares) * t.price_per_share : t.cash_impact;
        b.net_contributions += val;
        break;
      }
      case 'TRANSFER_IN': {
        const val = t.ticker ? Math.abs(t.shares) * t.price_per_share : t.cash_impact;
        b.net_contributions += val;
        break;
      }
      case 'TRANSFER_OUT': {
        const val = t.ticker ? -(Math.abs(t.shares) * t.price_per_share) : t.cash_impact;
        b.net_contributions += val;
        break;
      }
      case 'MARGIN_DRAW':
        b.net_contributions += t.cash_impact; // negative cash outflow
        break;
      case 'BUY':
        b.buys += Math.abs(t.cash_impact) || Math.abs(t.shares) * t.price_per_share;
        break;
      case 'SELL':
        b.sells += Math.abs(t.cash_impact) || Math.abs(t.shares) * t.price_per_share;
        break;
      case 'DIVIDEND':
        b.dividends += t.cash_impact;
        break;
      case 'DRIP': {
        const val = Math.abs(t.shares) * t.price_per_share;
        b.dividends += val;
        b.buys += val;
        break;
      }
      case 'FEE':
      case 'MARGIN_INTEREST':
        b.fees_and_interest += t.cash_impact; // negative
        break;
      default:
        break;
    }
  }

  const allWeeks = [...buckets.values()].sort((a, b) => a.week_start.localeCompare(b.week_start));
  let cum = 0;
  const full: WeeklyFlowPoint[] = allWeeks.map((b) => {
    const net_added = round2(b.net_contributions + b.dividends + b.fees_and_interest);
    cum = round2(cum + net_added);
    return {
      week_start: b.week_start,
      net_contributions: round2(b.net_contributions),
      buys: round2(b.buys),
      sells: round2(b.sells),
      dividends: round2(b.dividends),
      fees_and_interest: round2(b.fees_and_interest),
      net_added,
      cumulative_added: cum,
      tx_count: b.tx_count,
    };
  });

  const cutoff =
    range === 'ALL'
      ? null
      : range === 'YTD'
        ? startOfYear(asOf)
        : addDays(asOf, range === '3M' ? -92 : range === '6M' ? -183 : -366);
  const points = cutoff ? full.filter((p) => p.week_start >= cutoff) : full;

  const totals = points.reduce(
    (t, p) => ({
      net_contributions: round2(t.net_contributions + p.net_contributions),
      buys: round2(t.buys + p.buys),
      sells: round2(t.sells + p.sells),
      dividends: round2(t.dividends + p.dividends),
      fees_and_interest: round2(t.fees_and_interest + p.fees_and_interest),
      net_added: round2(t.net_added + p.net_added),
      tx_count: t.tx_count + p.tx_count,
    }),
    { net_contributions: 0, buys: 0, sells: 0, dividends: 0, fees_and_interest: 0, net_added: 0, tx_count: 0 },
  );

  return { points, totals };
}
