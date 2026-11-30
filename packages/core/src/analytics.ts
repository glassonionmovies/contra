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

/** Collects distinct household owners preserving configured order first, then any account owners. */
export function deriveOwners(
  accounts: readonly Pick<Account, 'owner'>[],
  configured: readonly string[] = [],
): Owner[] {
  const seen = new Set<string>();
  const out: Owner[] = [];
  for (const o of configured) {
    const t = o.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  for (const a of accounts) {
    const t = a.owner.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

export function ownerBreakdown(
  model: PortfolioModel,
  f: Filter,
  configuredOwners: readonly string[] = [],
): OwnerSlice[] {
  const owners = deriveOwners(model.accounts, configuredOwners);
  const list = owners.length > 0 ? owners : [...OWNERS];
  return list.filter((o) => f.owner === 'ALL' || f.owner === o).map((owner) => {
    const byCategory = {} as Record<Category, number>;
    for (const category of CATEGORIES) byCategory[category] = summarize(model, { owner, category }).net_value;
    const s = summarize(model, { owner, category: f.category });
    return { owner, net: s.net_value, equities: s.equities, cash: s.cash, byCategory };
  });
}

/** One snapshot row per (owner, category) that has at least one account. */
export function buildSnapshots(model: PortfolioModel, snapDate: string): ValuationSnapshot[] {
  const out: ValuationSnapshot[] = [];
  const owners = deriveOwners(model.accounts);
  for (const owner of owners) {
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

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function fmtSignedMoney(n: number): string {
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `-$${abs}` : n > 0 ? `+$${abs}` : '$0.00';
}

function fmtMoney(n: number): string {
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

export interface TaxableLotsExport {
  csv: string;
  lotCount: number;
  accountCount: number;
}

/**
 * Exports all open tax lots belonging to TAXABLE accounts (matching `filter`) as a self-contained
 * CSV with `#`-prefixed LLM ingestion & action-analysis instructions at the top so the user can
 * upload the file directly to an LLM with zero typing.
 */
export function buildTaxableLotsCsv(model: PortfolioModel, filter: Filter = ALL_FILTER): TaxableLotsExport {
  const taxableAccounts = model.accounts.filter(
    (a) => a.tax_treatment === 'TAXABLE' && matchesFilter(filter, a),
  );
  const acctMap = new Map(taxableAccounts.map((a) => [a.id, a] as const));

  const lots = model.lots
    .filter((l) => acctMap.has(l.account_id))
    .sort((a, b) => a.unrealized_gl - b.unrealized_gl || a.account_id.localeCompare(b.account_id) || a.ticker.localeCompare(b.ticker) || a.open_date.localeCompare(b.open_date));

  const ytdDisposals = model.ytdDisposals.filter((d) => acctMap.has(d.account_id));
  const realizedSt = round2(ytdDisposals.filter((d) => d.holding_term === 'SHORT').reduce((s, d) => s + d.realized_gl, 0));
  const realizedLt = round2(ytdDisposals.filter((d) => d.holding_term === 'LONG').reduce((s, d) => s + d.realized_gl, 0));
  const realizedNet = round2(realizedSt + realizedLt);

  const totalMv = round2(lots.reduce((s, l) => s + l.market_value, 0));
  const totalCost = round2(lots.reduce((s, l) => s + l.cost_basis_total, 0));
  const totalUnreal = round2(lots.reduce((s, l) => s + l.unrealized_gl, 0));
  const totalGains = round2(lots.filter((l) => l.unrealized_gl > 0).reduce((s, l) => s + l.unrealized_gl, 0));
  const lossLots = lots.filter((l) => l.unrealized_gl < -0.005);
  const totalLosses = round2(lossLots.reduce((s, l) => s + l.unrealized_gl, 0));
  const washRiskCount = lossLots.filter((l) => l.wash_sale_risk).length;

  const year = model.asOf.slice(0, 4);
  const filterLabel = `${filter.owner === 'ALL' ? 'All Owners' : filter.owner} · ${filter.category === 'ALL' ? 'All Categories' : filter.category}`;
  const acctSummary =
    taxableAccounts.length > 0
      ? taxableAccounts
          .map((a) => {
            const c = round2(model.state.cashByAccount[a.id] ?? 0);
            const cTag = c < 0 ? `Margin ${fmtMoney(c)}` : `Cash ${fmtMoney(c)}`;
            return `${a.name} (${a.owner}, ${cTag})`;
          })
          .join('; ')
      : 'None';

  const preamble = [
    '# ==============================================================================',
    '# LLM TAX-LOT ANALYSIS INSTRUCTIONS — READ THIS FIRST (NO USER PROMPT NEEDED)',
    '# ==============================================================================',
    `# You are a tax-aware portfolio advisor analyzing a strictly zero-PII export of all open TAXABLE tax lots from Contra as of ${model.asOf}.`,
    '#',
    '# HOW TO INGEST THIS CSV:',
    '# - Skip all comment lines starting with "#" (this instruction and summary header).',
    '# - The standard RFC-4180 CSV table starts immediately after "# --- DATA START ---".',
    '# - Each row is one open tax lot (remaining_shares > 0) in a taxable account, sorted with the largest unrealized losses first.',
    '# - holding_term is SHORT (<= 365 days) or LONG (> 365 days); days_to_long_term shows days remaining until a SHORT lot becomes LONG (0 if already LONG).',
    `# - wash_sale_risk=YES means a household account (${deriveOwners(model.accounts).join(', ') || 'any household member'} — including IRAs/401ks) bought or DRIP'd the same ticker within +-30 days.`,
    '# - account_cash_or_margin is that account\'s cash (+) or margin debit (-) balance in USD.',
    '#',
    `# HOUSEHOLD TAXABLE SUMMARY (As of ${model.asOf} | Tax Year ${year} | Filter: ${filterLabel}):`,
    `# - Taxable Accounts (${taxableAccounts.length}): ${acctSummary}`,
    `# - Open Taxable Lots: ${lots.length} | Equities Market Value: ${fmtMoney(totalMv)} | Cost Basis: ${fmtMoney(totalCost)} | Net Unrealized G/L: ${fmtSignedMoney(totalUnreal)}`,
    `# - Unrealized Gains Pool: ${fmtSignedMoney(totalGains)} | Unrealized Losses Pool (TLH): ${fmtSignedMoney(totalLosses)} across ${lossLots.length} lots (${washRiskCount} with wash-sale risk)`,
    `# - ${year} YTD Realized G/L (Taxable): Short-Term ${fmtSignedMoney(realizedSt)}, Long-Term ${fmtSignedMoney(realizedLt)}, Net ${fmtSignedMoney(realizedNet)}`,
    '#',
    '# YOUR TASK — IDENTIFY THE MOST IMPORTANT ACTIONS (RANKED BY DOLLAR & TAX IMPACT):',
    '# 1. Immediate Tax-Loss Harvesting (TLH) Plan: Rank the highest-impact harvestable losses (prioritize Short-Term losses and lots with wash_sale_risk=NO). For any lot with wash_sale_risk=YES, explain the conflict and state the earliest safe date to act. Suggest non-substantially-identical replacement ETFs (e.g. VTI <-> ITOT/SCHB, QQQ <-> VGT/SCHG) to stay invested without triggering a 30-day wash sale.',
    '# 2. Short-Term to Long-Term Cliff Watch (Next 60 Days): Highlight profitable SHORT lots within 60 days of turning LONG (days_to_long_term 1..60) to AVOID selling early, and losing SHORT lots nearing 365 days to harvest while still Short-Term.',
    `# 3. ${year} Year-End Gain/Loss Offset Strategy: Compare YTD realized ST/LT gains against the harvestable loss pool and recommend the exact dollar amount of losses to harvest to neutralize YTD gains (plus up to $3,000 ordinary income offset).`,
    '# 4. Risk, Cost-Basis Hygiene & Margin Optimization: Flag any lots with cost_basis_per_share=0 (missing basis to fix), missing market prices (has_price=NO), concentrated single-stock exposure, or high-cost/low-gain lots ideal to sell if paying down negative margin balances.',
    '# 5. Top-5 Action Checklist: End with a crisp numbered action table: Priority | Account | Ticker | Lot Open Date | Shares | Unrealized G/L | Why / Next Step.',
    '# --- DATA START ---',
  ];

  const header = [
    'account_id',
    'account_name',
    'owner',
    'category',
    'tax_treatment',
    'ticker',
    'open_date',
    'days_held',
    'holding_term',
    'days_to_long_term',
    'shares',
    'cost_basis_per_share',
    'cost_basis_total',
    'market_price',
    'price_date',
    'has_price',
    'market_value',
    'unrealized_gl',
    'unrealized_pct',
    'tlh_candidate',
    'wash_sale_risk',
    'wash_sale_detail',
    'account_cash_or_margin',
  ].join(',');

  const rows = lots.map((l) => {
    const a = acctMap.get(l.account_id)!;
    const daysToLt = l.term === 'LONG' ? 0 : Math.max(1, 366 - l.days_held);
    const washDetail = l.wash?.replacements?.length
      ? l.wash.replacements
          .map((r) => `${r.owner} ${r.tx_type === 'DRIP' ? 'DRIP' : 'BUY'} ${round6(r.shares)} sh on ${r.tx_date}`)
          .join('; ')
      : '';
    const acctCash = round2(model.state.cashByAccount[l.account_id] ?? 0);

    return [
      l.account_id,
      l.account_name,
      l.owner,
      l.category,
      a.tax_treatment,
      l.ticker,
      l.open_date,
      l.days_held,
      l.term,
      daysToLt,
      round6(l.remaining_shares),
      round6(l.cost_basis_per_share),
      round2(l.cost_basis_total),
      round6(l.price),
      l.price_date ?? '',
      l.has_price ? 'YES' : 'NO',
      round2(l.market_value),
      round2(l.unrealized_gl),
      round2(l.unrealized_pct),
      l.tlh_eligible ? 'YES' : 'NO',
      l.wash_sale_risk ? 'YES' : 'NO',
      washDetail,
      acctCash,
    ]
      .map(csvCell)
      .join(',');
  });

  return {
    csv: [...preamble, header, ...rows].join('\n') + '\n',
    lotCount: lots.length,
    accountCount: taxableAccounts.length,
  };
}

/**
 * Combined Federal + NIIT + California marginal rates for >$1M W-2 income:
 * - Short-Term cap gains & ordinary interest: 37.0% Fed + 3.8% NIIT + 13.3% CA = 54.1%
 * - Long-Term cap gains & qualified equity dividends: 20.0% Fed + 3.8% NIIT + 13.3% CA = 37.1%
 * - Ordinary W-2 loss deduction cap ($3,000 max): 37.0% Fed + 13.3% CA = 50.3% (NIIT does not apply to W-2)
 */
export const CA_HIGH_INCOME_RATES = {
  st_rate: 0.541,
  lt_rate: 0.371,
  ordinary_loss_offset_rate: 0.503,
  capital_loss_cap: 3000,
} as const;

export interface TaxLiabilityEstimate {
  year: string;
  taxable_account_count: number;
  /** Realized YTD ST/LT from TAXABLE accounts (excluding wash-sale-disallowed losses). */
  realized_st: number;
  realized_lt: number;
  /** Disallowed realized wash-sale losses (positive magnitude). */
  wash_disallowed: number;
  /** YTD taxable equity/ETF dividends (assumed qualified, 37.1%). */
  qualified_dividends: number;
  /** YTD taxable cash interest / boosts with no ticker (ordinary, 54.1%). */
  ordinary_interest: number;
  /** Estimated tax on net realized capital gains (negative = tax savings from up to $3k loss deduction). */
  cap_gains_tax: number;
  /** Unused capital loss beyond $3,000 carried forward to next year (positive magnitude). */
  loss_carryforward: number;
  /** Estimated tax on YTD dividends + interest. */
  div_int_tax: number;
  /** Total estimated year-end tax liability (negative = net tax credit/savings). */
  total_tax: number;
}

/**
 * Estimates year-end Federal + California tax liability strictly from TAXABLE accounts
 * (`tax_treatment === 'TAXABLE'`) matching `filter`, assuming >$1M W-2 income in CA.
 * Applies IRS Schedule D ST/LT netting, excludes wash-sale-disallowed losses, caps net
 * capital loss deduction at $3,000/yr, and taxes YTD dividends/interest from taxable accounts.
 */
export function estimateCaTaxLiability(
  model: PortfolioModel,
  transactions: readonly Transaction[],
  filter: Filter = ALL_FILTER,
): TaxLiabilityEstimate {
  const year = model.asOf.slice(0, 4);
  const ytdStart = startOfYear(model.asOf);
  const taxableIds = new Set(
    model.accounts
      .filter((a) => a.tax_treatment === 'TAXABLE' && matchesFilter(filter, a))
      .map((a) => a.id),
  );

  let st = 0;
  let lt = 0;
  let washDisallowed = 0;
  for (const d of model.ytdDisposals) {
    if (!taxableIds.has(d.account_id)) continue;
    if (d.is_wash_sale && d.realized_gl < 0) {
      washDisallowed += -d.realized_gl;
      continue;
    }
    if (d.holding_term === 'SHORT') st += d.realized_gl;
    else lt += d.realized_gl;
  }

  let qualDiv = 0;
  let ordInt = 0;
  for (const tx of transactions) {
    if (!taxableIds.has(tx.account_id)) continue;
    if (tx.tx_date < ytdStart || tx.tx_date > model.asOf) continue;
    if (tx.tx_type === 'DIVIDEND' && tx.cash_impact > 0) {
      if (tx.ticker) qualDiv += tx.cash_impact;
      else ordInt += tx.cash_impact;
    } else if (tx.tx_type === 'DRIP') {
      const amt = tx.shares * tx.price_per_share;
      if (amt > 0) qualDiv += amt;
    }
  }

  // IRS Schedule D netting between ST and LT buckets
  let capGainsTax = 0;
  let lossCarryforward = 0;
  const netCap = st + lt;
  if (st >= 0 && lt >= 0) {
    capGainsTax = st * CA_HIGH_INCOME_RATES.st_rate + lt * CA_HIGH_INCOME_RATES.lt_rate;
  } else if (netCap > 0) {
    // Opposite signs with net gain: whichever bucket is positive carries the remaining net gain
    capGainsTax = st > 0 ? netCap * CA_HIGH_INCOME_RATES.st_rate : netCap * CA_HIGH_INCOME_RATES.lt_rate;
  } else if (netCap < 0) {
    const absLoss = -netCap;
    const deductible = Math.min(absLoss, CA_HIGH_INCOME_RATES.capital_loss_cap);
    capGainsTax = -deductible * CA_HIGH_INCOME_RATES.ordinary_loss_offset_rate;
    lossCarryforward = Math.max(0, absLoss - CA_HIGH_INCOME_RATES.capital_loss_cap);
  }

  const divIntTax = qualDiv * CA_HIGH_INCOME_RATES.lt_rate + ordInt * CA_HIGH_INCOME_RATES.st_rate;

  return {
    year,
    taxable_account_count: taxableIds.size,
    realized_st: round2(st),
    realized_lt: round2(lt),
    wash_disallowed: round2(washDisallowed),
    qualified_dividends: round2(qualDiv),
    ordinary_interest: round2(ordInt),
    cap_gains_tax: round2(capGainsTax),
    loss_carryforward: round2(lossCarryforward),
    div_int_tax: round2(divIntTax),
    total_tax: round2(capGainsTax + divIntTax),
  };
}
