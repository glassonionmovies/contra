/**
 * reconcile.ts — Compares derived account state (cash + open shares per ticker) with actual
 * brokerage figures and proposes ledger adjustments (never edits history; adjustments are new rows).
 */
import type { HoldingsParseResult } from './parsers';
import { round2, round6, type PortfolioModel } from './ledger-engine';
import type { NewTransaction } from './types';

export interface ReconRow {
  ticker: string;
  derived_shares: number;
  actual_shares: number;
  diff: number;
}

export interface ReconResult {
  derived_cash: number;
  actual_cash: number | null;
  cash_diff: number;
  rows: ReconRow[];
  adjustments: NewTransaction[];
  in_balance: boolean;
}

export function reconcileAccount(
  model: PortfolioModel,
  accountId: string,
  actual: HoldingsParseResult,
  date: string,
): ReconResult {
  const derivedCash = model.state.cashByAccount[accountId] ?? 0;
  const derived = new Map<string, number>();
  for (const l of model.lots) if (l.account_id === accountId) derived.set(l.ticker, (derived.get(l.ticker) ?? 0) + l.remaining_shares);
  const actualShares = new Map<string, number>();
  for (const l of actual.lots) actualShares.set(l.ticker, (actualShares.get(l.ticker) ?? 0) + l.shares);
  const basis = new Map<string, number>();
  for (const l of actual.lots) basis.set(l.ticker, l.cost_basis_per_share);

  const compareShares = actual.lots.length > 0;
  const tickers = [...new Set([...(compareShares ? derived.keys() : []), ...actualShares.keys()])].sort();
  const rows: ReconRow[] = tickers.map((ticker) => {
    const d = round6(derived.get(ticker) ?? 0);
    const a = round6(actualShares.get(ticker) ?? 0);
    return { ticker, derived_shares: d, actual_shares: a, diff: round6(a - d) };
  });

  const adjustments: NewTransaction[] = [];
  const cashDiff = actual.cash === null ? 0 : round2(actual.cash - derivedCash);
  if (Math.abs(cashDiff) >= 0.005) {
    adjustments.push({
      account_id: accountId, tx_date: date, tx_type: cashDiff > 0 ? 'TRANSFER_IN' : 'TRANSFER_OUT', ticker: null,
      shares: 0, price_per_share: 0, fees: 0, cash_impact: cashDiff, lot_method: 'FIFO',
      notes: `RECON cash adjustment to match brokerage (${cashDiff > 0 ? '+' : ''}${cashDiff.toFixed(2)})`,
    });
  }
  for (const r of rows) {
    if (Math.abs(r.diff) < 1e-6) continue;
    const px = basis.get(r.ticker) ?? model.prices.get(r.ticker)?.price ?? 0;
    adjustments.push({
      account_id: accountId, tx_date: date, tx_type: r.diff > 0 ? 'TRANSFER_IN' : 'TRANSFER_OUT', ticker: r.ticker,
      shares: Math.abs(r.diff), price_per_share: px, fees: 0, cash_impact: 0, lot_method: 'FIFO',
      notes: `RECON share adjustment to match brokerage (${r.diff > 0 ? '+' : ''}${r.diff})`,
    });
  }
  return {
    derived_cash: round2(derivedCash),
    actual_cash: actual.cash,
    cash_diff: cashDiff,
    rows,
    adjustments,
    in_balance: adjustments.length === 0,
  };
}
