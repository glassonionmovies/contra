/**
 * components/ActionsSection.tsx — Centralized "Actions" view surfacing every data-quality or
 * reconciliation issue across filtered accounts:
 *  1. Holdings vs. Transactions mismatches (split or missing transfer-in) with inline Split & Missing Lot fixes.
 *  2. Stock Splits manager (edit existing split ratios like 7->8 / 19->20 or record new splits).
 *  3. Open tax lots with $0 / missing cost basis (inline Cost/Sh + Original Acquired Date editor).
 *  4. Missing or stale (> 7 days) security prices.
 *  5. Possible pre-baseline double-counting overlaps (1-click cleanup).
 *  6. Oversold / missing-lot ledger warnings.
 *  7. Cross-account 30-day wash-sale flags.
 */
import { useMemo, useState } from 'react';
import {
  buildSplitPrompt,
  daysBetween,
  isIsoDate,
  matchesFilter,
  parseNumber,
  parseSplitsInput,
  round6,
  type Filter,
  type LotView,
  type PortfolioModel,
  type Transaction,
} from '@contra/core';
import type { DbData } from '../db/sqlite';
import { useContra } from '../db/store';
import { fmtDate, shares, tone, usd } from '../lib/format';
import { ownerLabel } from '../lib/labels';
import { findAccountPreBaselineOverlap, findDuplicateTransactions, type DuplicateGroup } from '../lib/overlap';
import { washText } from './AccountDrawer';
import { IconAlert, IconCheck } from './icons';
import { Badge, Button, Card, CopyButton } from './ui';

const STALE_DAYS = 7;

export interface HoldingMismatch {
  account_id: string;
  account_name: string;
  owner: string;
  ticker: string;
  derived_shares: number;
  target_shares: number;
  diff: number;
  as_of_date: string;
}

export interface ActionCounts {
  mismatches: number;
  duplicates: number;
  missingBasis: number;
  priceIssues: number;
  overlaps: number;
  warnings: number;
  washFlags: number;
  total: number;
}

export function computeActionItems(model: PortfolioModel, data: DbData, filter: Filter, asOf: string) {
  const acctById = new Map(model.accounts.map((a) => [a.id, a] as const));
  const visibleAcct = (id: string) => {
    const a = acctById.get(id);
    return !!a && matchesFilter(filter, a);
  };

  // Holdings Truth vs Ledger-derived shares (only 2 root causes: missing transfer/lot or stock split).
  const derivedByPair = new Map<string, number>();
  for (const l of model.lots) {
    const k = `${l.account_id}|${l.ticker.toUpperCase()}`;
    derivedByPair.set(k, round6((derivedByPair.get(k) ?? 0) + l.remaining_shares));
  }
  const mismatches: HoldingMismatch[] = [];
  for (const h of data.holdingsTruth) {
    const acct = acctById.get(h.account_id);
    if (!acct || !matchesFilter(filter, acct)) continue;
    const derived = derivedByPair.get(`${h.account_id}|${h.ticker.toUpperCase()}`) ?? 0;
    const diff = round6(h.target_shares - derived);
    if (Math.abs(diff) > 1e-4) {
      mismatches.push({
        account_id: h.account_id,
        account_name: acct.name,
        owner: ownerLabel(acct.owner),
        ticker: h.ticker.toUpperCase(),
        derived_shares: derived,
        target_shares: h.target_shares,
        diff,
        as_of_date: h.as_of_date,
      });
    }
  }

  const missingBasisLots = model.lots
    .filter((l) => matchesFilter(filter, l) && l.cost_basis_per_share <= 0)
    .sort((a, b) => b.market_value - a.market_value);

  const missingPrices = new Set<string>();
  const stalePrices = new Map<string, string>();
  for (const l of model.lots) {
    if (!matchesFilter(filter, l)) continue;
    if (!l.has_price || !l.price_date) missingPrices.add(l.ticker);
    else if (daysBetween(l.price_date, asOf) > STALE_DAYS) stalePrices.set(l.ticker, l.price_date);
  }

  const overlaps: { accountId: string; accountName: string; owner: string; cutoffDate: string; txIds: number[] }[] = [];
  for (const a of model.accounts) {
    if (!matchesFilter(filter, a)) continue;
    const txs = data.transactions.filter((t) => t.account_id === a.id);
    const truths = data.holdingsTruth.filter((h) => h.account_id === a.id);
    const ov = findAccountPreBaselineOverlap(txs, truths);
    if (ov) {
      overlaps.push({
        accountId: a.id,
        accountName: a.name,
        owner: ownerLabel(a.owner),
        cutoffDate: ov.cutoffDate,
        txIds: ov.overlapping.map((t) => t.id),
      });
    }
  }

  const duplicateGroups: DuplicateGroup[] = findDuplicateTransactions(
    data.transactions.filter((t) => visibleAcct(t.account_id)),
  );

  const splits = data.transactions
    .filter((t) => t.tx_type === 'SPLIT' && visibleAcct(t.account_id))
    .sort((a, b) => b.tx_date.localeCompare(a.tx_date));

  const warnings = model.state.warnings;
  const washLots = model.lots.filter((l) => matchesFilter(filter, l) && l.wash_sale_risk);
  const realizedWash = model.washFlags.filter(
    (f) => f.kind === 'REALIZED' && visibleAcct(f.account_id) && f.ref_date >= `${asOf.slice(0, 4)}-01-01`,
  );

  const counts: ActionCounts = {
    mismatches: mismatches.length,
    duplicates: duplicateGroups.length,
    missingBasis: missingBasisLots.length,
    priceIssues: missingPrices.size + stalePrices.size,
    overlaps: overlaps.length,
    warnings: warnings.length,
    washFlags: washLots.length + realizedWash.length,
    total:
      mismatches.length +
      duplicateGroups.length +
      missingBasisLots.length +
      (missingPrices.size + stalePrices.size > 0 ? 1 : 0) +
      overlaps.length +
      warnings.length +
      washLots.length +
      realizedWash.length,
  };

  return {
    mismatches,
    duplicateGroups,
    splits,
    missingBasisLots,
    missingPrices: [...missingPrices].sort(),
    stalePrices: [...stalePrices.entries()].sort(([a], [b]) => a.localeCompare(b)),
    overlaps,
    warnings,
    washLots,
    realizedWash,
    acctById,
    counts,
  };
}

function MismatchRow({ item }: { item: HoldingMismatch }) {
  const { actions, notify, asOf } = useContra();
  const [fixMode, setFixMode] = useState<'split' | 'lot'>('split');
  const [dateStr, setDateStr] = useState(asOf);
  const [ratioStr, setRatioStr] = useState(
    item.derived_shares > 0 && item.target_shares > item.derived_shares
      ? String(Math.round((item.target_shares / item.derived_shares) * 100) / 100)
      : '',
  );
  const [lotShares, setLotShares] = useState(String(Math.abs(item.diff)));
  const [lotCost, setLotCost] = useState('');

  const ratio = parseNumber(ratioStr);
  const sh = parseNumber(lotShares);
  const cost = parseNumber(lotCost) ?? 0;

  return (
    <div className="space-y-2.5 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-bold text-ink">{item.ticker}</span>
          <span className="ml-2 text-muted">{item.account_name} · {item.owner}</span>
          <div className="mt-0.5 text-[11px] text-muted">
            Ledger: <b className="text-ink">{shares(item.derived_shares)} sh</b> · Holdings Truth ({fmtDate(item.as_of_date, true)}):{' '}
            <b className="text-ink">{shares(item.target_shares)} sh</b> · Diff:{' '}
            <b className={tone(item.diff)}>{item.diff > 0 ? '+' : ''}{shares(item.diff)} sh</b>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant={fixMode === 'split' ? 'primary' : 'secondary'} onClick={() => setFixMode('split')}>
            Record Split
          </Button>
          <Button size="sm" variant={fixMode === 'lot' ? 'primary' : 'secondary'} onClick={() => setFixMode('lot')}>
            {item.diff > 0 ? 'Add Missing Lot' : 'Remove Extra Shares'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              actions.deleteHoldingTruth(item.account_id, item.ticker);
              notify(`Dismissed truth check for ${item.ticker}`);
            }}
          >
            Dismiss
          </Button>
        </div>
      </div>

      {fixMode === 'split' ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2.5">
          <span className="text-[11px] font-semibold text-muted">Split date:</span>
          <input type="date" className="input w-36 py-1 text-xs" value={dateStr} onChange={(e) => setDateStr(e.target.value)} />
          <span className="text-[11px] font-semibold text-muted">Multiplier (e.g. 8 for 8-for-1):</span>
          <input inputMode="decimal" className="input w-24 py-1 text-xs" value={ratioStr} onChange={(e) => setRatioStr(e.target.value)} placeholder="8" />
          <Button
            size="sm"
            variant="primary"
            disabled={!isIsoDate(dateStr) || ratio === null || ratio <= 0}
            onClick={() => {
              if (!isIsoDate(dateStr) || ratio === null || ratio <= 0) return;
              actions.addManualTransaction({
                account_id: item.account_id,
                tx_date: dateStr,
                tx_type: 'SPLIT',
                ticker: item.ticker,
                shares: ratio,
                price_per_share: 0,
                fees: 0,
                cash_impact: 0,
                lot_method: 'FIFO',
                notes: `${ratio}-for-1 stock split`,
              });
              notify(`Recorded ${ratio}-for-1 split for ${item.ticker} on ${fmtDate(dateStr, true)}`);
            }}
          >
            Apply Split
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2.5">
          <span className="text-[11px] font-semibold text-muted">Date:</span>
          <input type="date" className="input w-36 py-1 text-xs" value={dateStr} onChange={(e) => setDateStr(e.target.value)} />
          <span className="text-[11px] font-semibold text-muted">Shares:</span>
          <input inputMode="decimal" className="input w-24 py-1 text-xs" value={lotShares} onChange={(e) => setLotShares(e.target.value)} />
          {item.diff > 0 && (
            <>
              <span className="text-[11px] font-semibold text-muted">Cost/Sh ($):</span>
              <input inputMode="decimal" className="input w-24 py-1 text-xs" value={lotCost} onChange={(e) => setLotCost(e.target.value)} placeholder="0.00" />
            </>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={!isIsoDate(dateStr) || sh === null || sh <= 0}
            onClick={() => {
              if (!isIsoDate(dateStr) || sh === null || sh <= 0) return;
              actions.addManualTransaction({
                account_id: item.account_id,
                tx_date: dateStr,
                tx_type: item.diff > 0 ? 'TRANSFER_IN' : 'TRANSFER_OUT',
                ticker: item.ticker,
                shares: sh,
                price_per_share: item.diff > 0 ? cost : 0,
                fees: 0,
                cash_impact: 0,
                lot_method: 'FIFO',
                notes: 'Reconciled missing transfer/lot',
              });
              notify(`Added ${item.diff > 0 ? 'TRANSFER_IN' : 'TRANSFER_OUT'} of ${shares(sh)} ${item.ticker}`);
            }}
          >
            Apply
          </Button>
        </div>
      )}
    </div>
  );
}

function SplitEditRow({ tx, accountName }: { tx: Transaction; accountName: string }) {
  const { actions, notify } = useContra();
  const [dateStr, setDateStr] = useState(tx.tx_date);
  const [ratioStr, setRatioStr] = useState(String(tx.shares));
  const ratio = parseNumber(ratioStr);
  const dirty = dateStr !== tx.tx_date || ratio !== tx.shares;
  const valid = isIsoDate(dateStr) && ratio !== null && ratio > 0;

  return (
    <tr className="align-middle">
      <td className="td font-bold">{tx.ticker}</td>
      <td className="td text-muted">{accountName}</td>
      <td className="td">
        <input type="date" className="input w-36 py-1 text-xs" value={dateStr} onChange={(e) => setDateStr(e.target.value)} />
      </td>
      <td className="td">
        <input inputMode="decimal" className="input w-24 py-1 text-xs" value={ratioStr} onChange={(e) => setRatioStr(e.target.value)} />
      </td>
      <td className="td text-right">
        <div className="flex justify-end gap-1.5">
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || !valid}
            onClick={() => {
              if (!valid || ratio === null) return;
              actions.updateTransactionSplit(tx.id, ratio, dateStr);
              notify(`Updated ${tx.ticker} split to ${ratio}-for-1 on ${fmtDate(dateStr, true)}`);
            }}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              if (!window.confirm(`Delete ${tx.shares}-for-1 split on ${tx.ticker} (${tx.tx_date})?`)) return;
              actions.deleteTransactions([tx.id]);
              notify(`Deleted ${tx.ticker} split`);
            }}
          >
            Delete
          </Button>
        </div>
      </td>
    </tr>
  );
}

function BasisFixRow({ lot }: { lot: LotView }) {
  const { actions, notify } = useContra();
  const [costStr, setCostStr] = useState('');
  const [dateStr, setDateStr] = useState(lot.open_date);

  const cost = parseNumber(costStr);
  const valid = cost !== null && cost > 0 && isIsoDate(dateStr);

  return (
    <tr className="align-middle">
      <td className="td">
        <div className="font-bold">{lot.ticker}</div>
        <div className="text-[11px] text-muted">{shares(lot.remaining_shares)} sh</div>
      </td>
      <td className="td">
        <div className="font-medium">{lot.account_name}</div>
        <div className="text-[11px] text-muted">{ownerLabel(lot.owner)}</div>
      </td>
      <td className="td font-semibold">{usd(lot.market_value)}</td>
      <td className="td">
        <input
          type="date"
          aria-label={`Original acquired date for ${lot.ticker}`}
          className="input w-36 py-1.5 text-xs"
          value={dateStr}
          onChange={(e) => setDateStr(e.target.value)}
        />
      </td>
      <td className="td">
        <input
          inputMode="decimal"
          aria-label={`Cost basis per share for ${lot.ticker}`}
          className="input w-28 py-1.5 text-xs"
          placeholder="e.g. 412.50"
          value={costStr}
          onChange={(e) => setCostStr(e.target.value)}
        />
      </td>
      <td className="td text-right">
        <Button
          size="sm"
          variant="primary"
          disabled={!valid}
          onClick={() => {
            if (!valid || cost === null) return;
            actions.updateTransactionBasis(lot.open_tx_id, cost, dateStr);
            notify(`Updated ${lot.ticker} basis to ${usd(cost)}/sh (acquired ${fmtDate(dateStr, true)})`);
          }}
        >
          Save
        </Button>
      </td>
    </tr>
  );
}

export function ActionsSection({ onOpenIngest, onOpenTax }: { onOpenIngest: () => void; onOpenTax: () => void }) {
  const { model, data, filter, asOf, actions, notify } = useContra();
  const items = useMemo(() => computeActionItems(model, data, filter, asOf), [model, data, filter, asOf]);

  // Quick Add Split + Bulk Paste Split state
  const [spAcct, setSpAcct] = useState(data.accounts[0]?.id ?? '');
  const [spTicker, setSpTicker] = useState('');
  const [spDate, setSpDate] = useState(asOf);
  const [spRatio, setSpRatio] = useState('');
  const [splitPaste, setSplitPaste] = useState('');
  const spRatioNum = parseNumber(spRatio);
  const canAddSplit = !!spAcct && spTicker.trim().length > 0 && isIsoDate(spDate) && spRatioNum !== null && spRatioNum > 0;

  const { allTickers, earliestDate } = useMemo(() => {
    const tks = new Set<string>();
    let minDate = asOf;
    for (const t of data.transactions) {
      if (!items.acctById.has(t.account_id)) continue;
      if (t.ticker) tks.add(t.ticker.toUpperCase());
      if (t.tx_date < minDate) minDate = t.tx_date;
    }
    return { allTickers: [...tks].sort(), earliestDate: minDate };
  }, [data.transactions, items.acctById, asOf]);

  const parsedSplits = useMemo(() => parseSplitsInput(splitPaste), [splitPaste]);

  // Match each pasted split against accounts that had prior activity on that ticker before split_date.
  const splitPlan = useMemo(() => {
    const out: {
      accountId: string;
      accountName: string;
      ticker: string;
      split_date: string;
      ratio: number;
      action: 'NEW' | 'UPDATE' | 'SKIP_EXISTS' | 'SKIP_NOT_HELD';
      existingTxId?: number;
      existingRatio?: number;
    }[] = [];

    for (const r of parsedSplits.rows) {
      const candidateAccts = new Set<string>();
      for (const t of data.transactions) {
        if (!t.ticker || t.ticker.toUpperCase() !== r.ticker) continue;
        if (!items.acctById.has(t.account_id)) continue;
        if (t.tx_date < r.split_date && ['OPENING_LOT', 'BUY', 'DRIP', 'TRANSFER_IN'].includes(t.tx_type)) {
          candidateAccts.add(t.account_id);
        }
      }
      if (candidateAccts.size === 0) {
        out.push({
          accountId: '',
          accountName: '—',
          ticker: r.ticker,
          split_date: r.split_date,
          ratio: r.ratio,
          action: 'SKIP_NOT_HELD',
        });
        continue;
      }
      for (const aid of candidateAccts) {
        const existing = data.transactions.find(
          (t) =>
            t.account_id === aid &&
            t.tx_type === 'SPLIT' &&
            t.ticker?.toUpperCase() === r.ticker &&
            Math.abs(daysBetween(t.tx_date, r.split_date)) <= 5,
        );
        const acctName = items.acctById.get(aid)?.name ?? aid;
        if (existing) {
          if (Math.abs(existing.shares - r.ratio) < 1e-4) {
            out.push({ accountId: aid, accountName: acctName, ticker: r.ticker, split_date: r.split_date, ratio: r.ratio, action: 'SKIP_EXISTS', existingTxId: existing.id, existingRatio: existing.shares });
          } else {
            out.push({ accountId: aid, accountName: acctName, ticker: r.ticker, split_date: r.split_date, ratio: r.ratio, action: 'UPDATE', existingTxId: existing.id, existingRatio: existing.shares });
          }
        } else {
          out.push({ accountId: aid, accountName: acctName, ticker: r.ticker, split_date: r.split_date, ratio: r.ratio, action: 'NEW' });
        }
      }
    }
    return out;
  }, [parsedSplits.rows, data.transactions, items.acctById]);

  const actionableSplits = splitPlan.filter((p) => p.action === 'NEW' || p.action === 'UPDATE');

  return (
    <div className="space-y-4 pt-4">
      {items.counts.total === 0 && (
        <Card className="p-6 text-center">
          <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-pos">
            <IconCheck width={20} height={20} />
          </div>
          <h3 className="text-sm font-bold">All clear — no open action items</h3>
          <p className="mt-1 text-xs text-muted">
            Every open lot has a valid cost basis, holdings match transactions, prices are current, and no warnings were found.
          </p>
        </Card>
      )}

      {/* 1. Holdings Truth vs Transactions Mismatches */}
      {items.mismatches.length > 0 && (
        <Card className="overflow-hidden border-red-200">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-red-200 bg-red-50/70 px-4 py-3">
            <div className="flex items-start gap-2.5">
              <IconAlert className="mt-0.5 shrink-0 text-neg" />
              <div>
                <h3 className="text-sm font-bold text-neg">
                  Holdings vs. Transactions Mismatches ({items.mismatches.length})
                </h3>
                <p className="mt-0.5 text-xs text-red-900/80">
                  Transaction replay differs from your pasted Holdings Truth — this happens when a <b>stock split</b> ratio is missing/off (e.g. 7 instead of 8, or 19 instead of 20) or an earlier <b>transfer-in / lot</b> is missing.
                </p>
              </div>
            </div>
            <Badge tone="neg">Split or Missing Lot</Badge>
          </div>
          <div className="divide-y divide-line">
            {items.mismatches.map((m) => (
              <MismatchRow key={`${m.account_id}|${m.ticker}`} item={m} />
            ))}
          </div>
        </Card>
      )}

      {/* 2. Missing / $0 Cost Basis */}
      {items.missingBasisLots.length > 0 && (
        <Card className="overflow-hidden border-red-200">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-red-200 bg-red-50/70 px-4 py-3">
            <div className="flex items-start gap-2.5">
              <IconAlert className="mt-0.5 shrink-0 text-neg" />
              <div>
                <h3 className="text-sm font-bold text-neg">
                  Missing / $0.00 Cost Basis ({items.missingBasisLots.length} lot{items.missingBasisLots.length === 1 ? '' : 's'})
                </h3>
                <p className="mt-0.5 text-xs text-red-900/80">
                  Usually caused by ACAT or cross-brokerage transfers where shares arrived without original purchase history. Enter the original cost/share and purchase date below so Unrealized G/L and Short/Long-Term status are accurate.
                </p>
              </div>
            </div>
            <Badge tone="neg">Skews Unrealized G/L</Badge>
          </div>
          <div className="scroll-x">
            <table className="w-full min-w-[720px] border-collapse">
              <thead className="bg-slate-50/70">
                <tr>
                  {['Ticker', 'Account', 'Market Value', 'Original Acquired Date', 'Cost / Share ($)', ''].map((h, i) => (
                    <th key={i} className="th">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.missingBasisLots.map((lot) => (
                  <BasisFixRow key={lot.id} lot={lot} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* 3. Missing / Outdated Prices */}
      {items.counts.priceIssues > 0 && (
        <Card className="overflow-hidden border-red-200">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex items-start gap-2.5">
              <IconAlert className="mt-0.5 shrink-0 text-neg" />
              <div className="space-y-1 text-xs">
                <h3 className="text-sm font-bold text-neg">Missing or Outdated Security Prices</h3>
                {items.missingPrices.length > 0 && (
                  <p className="text-red-900">
                    <b>Missing ({items.missingPrices.length}):</b> <span className="font-mono font-semibold">{items.missingPrices.join(', ')}</span>
                  </p>
                )}
                {items.stalePrices.length > 0 && (
                  <p className="text-red-900">
                    <b>Outdated &gt; 7 days ({items.stalePrices.length}):</b>{' '}
                    <span className="font-mono font-semibold">
                      {items.stalePrices.map(([t, d]) => `${t} (${fmtDate(d, true)})`).join(', ')}
                    </span>
                  </p>
                )}
              </div>
            </div>
            <Button size="sm" variant="primary" onClick={onOpenIngest}>Update Prices</Button>
          </div>
        </Card>
      )}

      {/* 4. Pre-Baseline Overlaps */}
      {items.overlaps.length > 0 && (
        <Card className="overflow-hidden border-amber-200">
          <div className="border-b border-amber-200 bg-amber-50/70 px-4 py-3">
            <h3 className="text-sm font-bold text-amber-900">Possible Double-Counting (Pre-Baseline Overlaps)</h3>
            <p className="mt-0.5 text-xs text-amber-800">
              These accounts have transactions dated on or before an opening baseline lot, which can double-count shares already rolled into the baseline.
            </p>
          </div>
          <div className="divide-y divide-line">
            {items.overlaps.map((o) => (
              <div key={o.accountId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div>
                  <p className="font-bold text-ink">{o.accountName} <span className="font-normal text-muted">· {o.owner}</span></p>
                  <p className="text-muted">{o.txIds.length} transaction{o.txIds.length === 1 ? '' : 's'} on or before {fmtDate(o.cutoffDate)} opening baseline</p>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    if (!window.confirm(`Delete ${o.txIds.length} pre-baseline transactions in ${o.accountName}?`)) return;
                    const n = actions.deleteTransactions(o.txIds);
                    notify(`Removed ${n} pre-baseline transactions in ${o.accountName}`);
                  }}
                >
                  Remove {o.txIds.length} pre-baseline
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 4b. Possible Duplicate Transactions Already in Ledger */}
      {items.duplicateGroups.length > 0 && (
        <Card className="overflow-hidden border-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/70 px-4 py-3">
            <div>
              <h3 className="text-sm font-bold text-amber-900">
                Possible Duplicate Transactions ({items.duplicateGroups.length} group{items.duplicateGroups.length === 1 ? '' : 's'})
              </h3>
              <p className="mt-0.5 text-xs text-amber-800">
                Same account, date, type, ticker, and matching shares/cash. Keep intentional repeat same-day trades, or remove accidental extras.
              </p>
            </div>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                const extras = items.duplicateGroups.flatMap((g) => g.rows.slice(1).map((r) => r.id));
                if (!window.confirm(`Remove ${extras.length} duplicate transaction(s), keeping the earliest copy in each group?`)) return;
                const n = actions.deleteTransactions(extras);
                notify(`Removed ${n} duplicate transaction${n === 1 ? '' : 's'}`);
              }}
            >
              Deduplicate All ({items.duplicateGroups.reduce((s, g) => s + g.rows.length - 1, 0)})
            </Button>
          </div>
          <div className="divide-y divide-line text-xs">
            {items.duplicateGroups.map((g) => (
              <div key={g.key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div>
                  <span className="font-bold">{g.rows.length}×</span>{' '}
                  <Badge>{g.tx_type}</Badge>{' '}
                  <b>{g.ticker ?? 'Cash'}</b>{' '}
                  <span className="text-muted">
                    · {items.acctById.get(g.account_id)?.name} · {fmtDate(g.tx_date, true)} · {g.rows[0].shares ? `${shares(g.rows[0].shares)} sh · ` : ''}
                    {usd(g.rows[0].cash_impact, { sign: true })}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const extras = g.rows.slice(1).map((r) => r.id);
                    const n = actions.deleteTransactions(extras);
                    notify(`Kept 1, removed ${n} duplicate${n === 1 ? '' : 's'}`);
                  }}
                >
                  Keep 1 (remove {g.rows.length - 1})
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 5. Ledger Warnings (Oversold / Missing Lot) */}
      {items.warnings.length > 0 && (
        <Card className="overflow-hidden border-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50/70 px-4 py-3">
            <div>
              <h3 className="text-sm font-bold text-amber-900">Unmatched Sales / Missing Lots ({items.warnings.length})</h3>
              <p className="mt-0.5 text-xs text-amber-800">
                Contra never invents cost basis for sales without a matching open lot. Add the missing prior purchase or opening lot.
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={onOpenIngest}>Open Ingest</Button>
          </div>
          <ul className="list-disc space-y-1 px-8 py-3 text-xs text-amber-900">
            {items.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        </Card>
      )}

      {/* 6. Wash-Sale Risks */}
      {items.counts.washFlags > 0 && (
        <Card className="overflow-hidden border-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50/70 px-4 py-3">
            <div>
              <h3 className="text-sm font-bold text-amber-900">Wash-Sale Alerts ({items.counts.washFlags})</h3>
              <p className="mt-0.5 text-xs text-amber-800">30-day cross-account wash-sale flags across all household accounts.</p>
            </div>
            <Button size="sm" variant="secondary" onClick={onOpenTax}>View Tax Harvesting</Button>
          </div>
          <ul className="divide-y divide-line text-xs">
            {items.realizedWash.map((f) => {
              const r = f.replacements[0];
              return (
                <li key={`rw-${f.ref_id}`} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                  <Badge tone="neg">Realized Wash</Badge>
                  <span>
                    <b>{f.ticker}</b> ({items.acctById.get(f.account_id)?.name}): loss {usd(f.loss)} on {fmtDate(f.ref_date, true)} · {r.owner} {r.tx_type === 'DRIP' ? 'DRIP' : 'bought'} {shares(r.shares)} sh on {fmtDate(r.tx_date, true)}
                  </span>
                </li>
              );
            })}
            {items.washLots.map((l) => (
              <li key={`tlh-${l.id}`} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <Badge tone="amber">TLH Wash Risk</Badge>
                <span><b>{l.ticker}</b> ({l.account_name}): {washText(l)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* 7. Stock Splits Manager (Prompt + Bulk Paste + Edit/Add) */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h3 className="text-sm font-bold">Stock Splits</h3>
            <p className="mt-0.5 text-xs text-muted">
              Copy the prompt to check all {allTickers.length} tickers for splits since {fmtDate(earliestDate, true)}, paste the CSV back, and Contra will add missing splits or fix wrong ratios (e.g. 7 → 8, 19 → 20) automatically.
            </p>
          </div>
          <CopyButton
            label="Copy LLM Split Prompt"
            variant="primary"
            text={() => buildSplitPrompt(allTickers, earliestDate, asOf)}
            onCopied={() => notify(`Split prompt copied for ${allTickers.length} tickers (${earliestDate} → ${asOf})`)}
          />
        </div>

        {/* Bulk Paste Splits from LLM */}
        <div className="space-y-3 border-b border-line p-4">
          <label className="label" htmlFor="split-paste">Paste splits from LLM (<code>ticker,split_date,ratio</code>)</label>
          <textarea
            id="split-paste"
            className="input h-24 font-mono text-xs"
            value={splitPaste}
            onChange={(e) => setSplitPaste(e.target.value)}
            spellCheck={false}
            placeholder={'ticker,split_date,ratio\nVGT,2026-04-21,8\nAMZN,2022-06-06,20\nCHK,2020-04-15,0.005'}
          />
          {parsedSplits.errors.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-neg">{parsedSplits.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>
          )}
          {splitPlan.length > 0 && (
            <>
              <div className="overflow-hidden rounded-lg border border-line">
                <div className="scroll-x max-h-56 overflow-y-auto">
                  <table className="w-full min-w-[560px] border-collapse">
                    <thead className="sticky top-0 bg-slate-50">
                      <tr>{['Action', 'Ticker', 'Account', 'Split Date', 'Ratio'].map((h) => <th key={h} className="th">{h}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {splitPlan.map((p, i) => (
                        <tr
                          key={`${p.ticker}|${p.split_date}|${p.accountId}|${i}`}
                          className={
                            p.action === 'NEW'
                              ? 'bg-emerald-50/50'
                              : p.action === 'UPDATE'
                                ? 'bg-amber-50/60'
                                : 'bg-slate-50 text-slate-400'
                          }
                        >
                          <td className="td">
                            {p.action === 'NEW' && <Badge tone="pos">NEW</Badge>}
                            {p.action === 'UPDATE' && <Badge tone="amber">UPDATE ({p.existingRatio} → {p.ratio})</Badge>}
                            {p.action === 'SKIP_EXISTS' && <Badge tone="gray">SKIP (Exists)</Badge>}
                            {p.action === 'SKIP_NOT_HELD' && <Badge tone="gray">SKIP (Not held)</Badge>}
                          </td>
                          <td className="td font-bold">{p.ticker}</td>
                          <td className="td">{p.accountName}</td>
                          <td className="td">{fmtDate(p.split_date, true)}</td>
                          <td className="td font-semibold">{p.ratio}-for-1</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="flex items-center justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={actionableSplits.length === 0}
                  onClick={() => {
                    let added = 0;
                    let updated = 0;
                    for (const p of actionableSplits) {
                      if (p.action === 'UPDATE' && p.existingTxId !== undefined) {
                        actions.updateTransactionSplit(p.existingTxId, p.ratio, p.split_date);
                        updated++;
                      } else if (p.action === 'NEW') {
                        actions.addManualTransaction({
                          account_id: p.accountId,
                          tx_date: p.split_date,
                          tx_type: 'SPLIT',
                          ticker: p.ticker,
                          shares: p.ratio,
                          price_per_share: 0,
                          fees: 0,
                          cash_impact: 0,
                          lot_method: 'FIFO',
                          notes: `${p.ratio}-for-1 stock split`,
                        });
                        added++;
                      }
                    }
                    notify(`Splits applied: ${added} added · ${updated} updated`);
                    setSplitPaste('');
                  }}
                >
                  Apply {actionableSplits.length} split{actionableSplits.length === 1 ? '' : 's'}
                </Button>
              </div>
            </>
          )}
        </div>

        {items.splits.length > 0 && (
          <div className="scroll-x border-b border-line">
            <table className="w-full min-w-[560px] border-collapse">
              <thead className="bg-slate-50/70">
                <tr>{['Ticker', 'Account', 'Split Date', 'Multiplier (Ratio)', ''].map((h, i) => <th key={i} className="th">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.splits.map((tx) => (
                  <SplitEditRow key={tx.id} tx={tx} accountName={items.acctById.get(tx.account_id)?.name ?? tx.account_id} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2.5 bg-slate-50/50 p-4">
          <label className="block">
            <span className="label">Account</span>
            <select className="input py-1.5 text-xs" value={spAcct} onChange={(e) => setSpAcct(e.target.value)}>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Ticker</span>
            <input className="input w-24 py-1.5 text-xs uppercase" value={spTicker} onChange={(e) => setSpTicker(e.target.value)} placeholder="VGT" />
          </label>
          <label className="block">
            <span className="label">Split Date</span>
            <input type="date" className="input w-36 py-1.5 text-xs" value={spDate} onChange={(e) => setSpDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="label">Ratio (e.g. 8)</span>
            <input inputMode="decimal" className="input w-24 py-1.5 text-xs" value={spRatio} onChange={(e) => setSpRatio(e.target.value)} placeholder="8" />
          </label>
          <Button
            size="sm"
            variant="primary"
            disabled={!canAddSplit}
            onClick={() => {
              if (!canAddSplit || spRatioNum === null) return;
              const tk = spTicker.trim().toUpperCase();
              actions.addManualTransaction({
                account_id: spAcct,
                tx_date: spDate,
                tx_type: 'SPLIT',
                ticker: tk,
                shares: spRatioNum,
                price_per_share: 0,
                fees: 0,
                cash_impact: 0,
                lot_method: 'FIFO',
                notes: `${spRatioNum}-for-1 stock split`,
              });
              notify(`Added ${spRatioNum}-for-1 split for ${tk} on ${fmtDate(spDate, true)}`);
              setSpTicker('');
              setSpRatio('');
            }}
          >
            + Add Split
          </Button>
        </div>
      </Card>
    </div>
  );
}
