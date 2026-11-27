/**
 * lib/overlap.ts — Detects:
 *  1. Incoming transactions that overlap an account's Holdings Baseline (`OPENING_LOT` / `holdings_truth`),
 *     covering ALL tx types (BUY, SELL, SPLIT, DIVIDEND, DRIP, TRANSFER_*, MARGIN_*, FEE) on or before
 *     the baseline date so prior transactions never double-count or corrupt a current holdings baseline.
 *  2. Persisted pre-baseline overlaps when an account has both `OPENING_LOT`s and prior transactions.
 *  3. Likely duplicate transactions already committed in the same account (exact or near-identical
 *     date + type + ticker + shares + cash_impact).
 */
import type { NewTransaction, Transaction } from '@contra/core';
import type { HoldingTruth } from '../db/sqlite';

type TxLike = Pick<Transaction, 'account_id' | 'tx_date' | 'tx_type' | 'ticker'>;

export interface AccountBaseline {
  /** Latest `as_of_date` from `holdings_truth` for this account (true snapshot cutoff). */
  truthAsOfDate: string | null;
  maxOpeningByTicker: Map<string, string>;
  maxOpeningCashDate: string | null;
  maxAnyOpeningDate: string | null;
  hasOpeningLots: boolean;
}

export function buildBaselines(
  txs: readonly TxLike[],
  truths: readonly HoldingTruth[] = [],
): Map<string, AccountBaseline> {
  const map = new Map<string, AccountBaseline>();
  const ensure = (id: string) => {
    let b = map.get(id);
    if (!b) {
      map.set(
        id,
        (b = {
          truthAsOfDate: null,
          maxOpeningByTicker: new Map(),
          maxOpeningCashDate: null,
          maxAnyOpeningDate: null,
          hasOpeningLots: false,
        }),
      );
    }
    return b;
  };
  for (const t of txs) {
    if (t.tx_type !== 'OPENING_LOT') continue;
    const b = ensure(t.account_id);
    b.hasOpeningLots = true;
    if (!b.maxAnyOpeningDate || t.tx_date > b.maxAnyOpeningDate) b.maxAnyOpeningDate = t.tx_date;
    if (t.ticker) {
      const k = t.ticker.toUpperCase();
      const prev = b.maxOpeningByTicker.get(k);
      if (!prev || t.tx_date > prev) b.maxOpeningByTicker.set(k, t.tx_date);
    } else if (!b.maxOpeningCashDate || t.tx_date > b.maxOpeningCashDate) {
      b.maxOpeningCashDate = t.tx_date;
    }
  }
  for (const h of truths) {
    const b = ensure(h.account_id);
    if (!b.truthAsOfDate || h.as_of_date > b.truthAsOfDate) b.truthAsOfDate = h.as_of_date;
    if (!b.maxAnyOpeningDate || h.as_of_date > b.maxAnyOpeningDate) b.maxAnyOpeningDate = h.as_of_date;
    const k = h.ticker.toUpperCase();
    const prev = b.maxOpeningByTicker.get(k);
    if (!prev || h.as_of_date > prev) b.maxOpeningByTicker.set(k, h.as_of_date);
  }
  return map;
}

/**
 * Check whether an incoming pasted transaction is on or before an account's holdings baseline.
 * When an account has a `holdings_truth` snapshot as of date D (or OPENING_LOT baseline),
 * EVERY non-opening tx type (BUY, SELL, SPLIT, DIVIDEND, DRIP, TRANSFER_*, MARGIN_*, FEE) dated <= D
 * is already reflected in that baseline and should be skipped by default.
 */
export function isIncomingPreBaseline(
  tx: NewTransaction,
  baselines: ReadonlyMap<string, AccountBaseline>,
): boolean {
  if (tx.tx_type === 'OPENING_LOT') return false;
  const b = baselines.get(tx.account_id);
  if (!b) return false;

  // If the account has a recorded Holdings Truth checkpoint, anything on/before that as_of_date is pre-baseline.
  if (b.truthAsOfDate && tx.tx_date <= b.truthAsOfDate) return true;

  // Otherwise check against OPENING_LOT dates directly.
  if (tx.ticker) {
    const openDate = b.maxOpeningByTicker.get(tx.ticker.toUpperCase());
    if (openDate && tx.tx_date <= openDate) return true;
  }
  if (b.maxOpeningCashDate && tx.tx_date <= b.maxOpeningCashDate) return true;
  return false;
}

/**
 * Find persisted non-opening transactions in an account that overlap its OPENING_LOT baseline.
 * Only flags accounts that actually have OPENING_LOTs (so pure transaction-built accounts are not flagged).
 */
export function findAccountPreBaselineOverlap(
  accountTxs: readonly Transaction[],
  accountTruths: readonly HoldingTruth[] = [],
): { cutoffDate: string; overlapping: Transaction[] } | null {
  const b = buildBaselines(accountTxs, accountTruths).values().next().value as AccountBaseline | undefined;
  if (!b || !b.hasOpeningLots) return null;

  // Use the Holdings Truth date if present, otherwise any OPENING_LOT date that sits on/after a non-opening equity add.
  let cutoff: string | null = b.truthAsOfDate;
  if (!cutoff) {
    for (const t of accountTxs) {
      if (t.tx_type === 'OPENING_LOT') continue;
      if (t.ticker) {
        const openDate = b.maxOpeningByTicker.get(t.ticker.toUpperCase());
        if (openDate && t.tx_date <= openDate && (!cutoff || openDate > cutoff)) cutoff = openDate;
      }
    }
  }
  if (!cutoff) return null;

  const overlapping = accountTxs.filter((t) => t.tx_type !== 'OPENING_LOT' && t.tx_date <= cutoff!);
  return overlapping.length ? { cutoffDate: cutoff, overlapping } : null;
}

export interface DuplicateGroup {
  key: string;
  account_id: string;
  tx_date: string;
  tx_type: Transaction['tx_type'];
  ticker: string | null;
  rows: Transaction[];
}

/**
 * Find groups of 2+ transactions in the same account with the same date, type, ticker,
 * and near-identical shares (within 0.001) & cash impact (within $0.05).
 */
export function findDuplicateTransactions(txs: readonly Transaction[]): DuplicateGroup[] {
  const buckets = new Map<string, Transaction[]>();
  for (const t of txs) {
    const shBucket = Math.round(t.shares * 1000);
    const cashBucket = Math.round(t.cash_impact * 20); // $0.05 tolerance
    const k = `${t.account_id}|${t.tx_date}|${t.tx_type}|${(t.ticker ?? '').toUpperCase()}|${shBucket}|${cashBucket}`;
    const arr = buckets.get(k);
    if (arr) arr.push(t);
    else buckets.set(k, [t]);
  }
  const out: DuplicateGroup[] = [];
  for (const [key, rows] of buckets) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.id - b.id);
    out.push({
      key,
      account_id: rows[0].account_id,
      tx_date: rows[0].tx_date,
      tx_type: rows[0].tx_type,
      ticker: rows[0].ticker,
      rows,
    });
  }
  return out.sort((a, b) => b.tx_date.localeCompare(a.tx_date));
}
