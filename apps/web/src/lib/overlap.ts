/**
 * lib/overlap.ts — Detects non-opening transactions that overlap an account's OPENING_LOT baseline
 * (which causes double-counting when a point-in-time positions snapshot is combined with prior buys).
 */
import type { NewTransaction, Transaction } from '@contra/core';

type TxLike = Pick<Transaction, 'account_id' | 'tx_date' | 'tx_type' | 'ticker'>;

export interface AccountBaseline {
  maxOpeningByTicker: Map<string, string>;
  maxOpeningCashDate: string | null;
  maxAnyOpeningDate: string | null;
}

export function buildBaselines(txs: readonly TxLike[]): Map<string, AccountBaseline> {
  const map = new Map<string, AccountBaseline>();
  const ensure = (id: string) => {
    let b = map.get(id);
    if (!b) map.set(id, (b = { maxOpeningByTicker: new Map(), maxOpeningCashDate: null, maxAnyOpeningDate: null }));
    return b;
  };
  for (const t of txs) {
    if (t.tx_type !== 'OPENING_LOT') continue;
    const b = ensure(t.account_id);
    if (!b.maxAnyOpeningDate || t.tx_date > b.maxAnyOpeningDate) b.maxAnyOpeningDate = t.tx_date;
    if (t.ticker) {
      const k = t.ticker.toUpperCase();
      const prev = b.maxOpeningByTicker.get(k);
      if (!prev || t.tx_date > prev) b.maxOpeningByTicker.set(k, t.tx_date);
    } else if (!b.maxOpeningCashDate || t.tx_date > b.maxOpeningCashDate) {
      b.maxOpeningCashDate = t.tx_date;
    }
  }
  return map;
}

const EQUITY_ADD_TYPES = new Set(['BUY', 'DRIP', 'TRANSFER_IN']);

/** Find persisted transactions in `accountId` that likely double-count an OPENING_LOT baseline. */
export function findAccountPreBaselineOverlap(
  accountTxs: readonly Transaction[],
): { cutoffDate: string; overlapping: Transaction[] } | null {
  const b = buildBaselines(accountTxs).values().next().value as AccountBaseline | undefined;
  if (!b || !b.maxAnyOpeningDate) return null;

  let overlapCutoff: string | null = null;
  for (const t of accountTxs) {
    if (t.tx_type === 'OPENING_LOT') continue;
    if (t.ticker && EQUITY_ADD_TYPES.has(t.tx_type)) {
      const openDate = b.maxOpeningByTicker.get(t.ticker.toUpperCase());
      if (openDate && t.tx_date <= openDate) {
        if (!overlapCutoff || openDate > overlapCutoff) overlapCutoff = openDate;
      }
    }
  }
  if (!overlapCutoff) return null;

  const overlapping = accountTxs.filter((t) => t.tx_type !== 'OPENING_LOT' && t.tx_date <= overlapCutoff!);
  return overlapping.length ? { cutoffDate: overlapCutoff, overlapping } : null;
}

/** Check whether an incoming pasted transaction overlaps an already-persisted OPENING_LOT baseline. */
export function isIncomingPreBaseline(
  tx: NewTransaction,
  baselines: ReadonlyMap<string, AccountBaseline>,
  accountsWithIncomingEquityOverlap: ReadonlySet<string>,
): boolean {
  if (tx.tx_type === 'OPENING_LOT') return false;
  const b = baselines.get(tx.account_id);
  if (!b) return false;
  if (tx.ticker && EQUITY_ADD_TYPES.has(tx.tx_type)) {
    const openDate = b.maxOpeningByTicker.get(tx.ticker.toUpperCase());
    return !!openDate && tx.tx_date <= openDate;
  }
  if (!tx.ticker && b.maxAnyOpeningDate && tx.tx_date <= b.maxAnyOpeningDate) {
    return (
      (b.maxOpeningCashDate !== null && tx.tx_date <= b.maxOpeningCashDate) ||
      accountsWithIncomingEquityOverlap.has(tx.account_id)
    );
  }
  return false;
}
