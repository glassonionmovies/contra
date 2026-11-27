/**
 * components/ingest/TransactionsTab.tsx — Tab 2: per-account watermark selector, Copy LLM Transaction
 * Prompt, CSV/JSON paste, inline mapping/creation for unrecognized account names, and a pre-commit
 * preview tagging rows NEW (emerald) vs SKIP (Duplicate) (gray).
 */
import { useMemo, useState } from 'react';
import {
  buildTransactionPrompt,
  commitPreview,
  countByStatus,
  parseTransactionsInput,
  previewIngestion,
  replayLedger,
  summarizeAccounts,
  type AccountWatermark,
} from '@contra/core';
import { useContra } from '../../db/store';
import { fmtDate, price, shares, tone, usd } from '../../lib/format';
import { buildBaselines, isIncomingPreBaseline } from '../../lib/overlap';
import { Badge, Button, CopyButton } from '../ui';
import { AccountMapper } from './AccountMapper';

const UNKNOWN_ACCT_RE = /^Unknown account_id "(.+)"$/;

export function TransactionsTab() {
  const { model, data, existingFingerprints, actions, notify } = useContra();
  const [accountId, setAccountId] = useState('');
  const [text, setText] = useState('');
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [skipPreBaseline, setSkipPreBaseline] = useState(true);

  const marks: AccountWatermark[] = useMemo(
    () => summarizeAccounts(model, data.transactions).map((a) => ({ id: a.account.id, owner: a.account.owner, category: a.account.category, name: a.account.name, watermark: a.watermark })),
    [model, data.transactions],
  );
  const nameOf = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name] as const)), [data.accounts]);
  const validIds = useMemo(() => new Set(data.accounts.map((a) => a.id)), [data.accounts]);

  // First pass against only persisted accounts so we know which pasted labels need mapping/creation.
  const unknownLabels = useMemo(() => {
    if (!text.trim() || accountId) return [];
    const baseMap = new Map(data.accounts.map((a) => [a.name.toLowerCase(), a.id] as const));
    const base = parseTransactionsInput(text, { validAccountIds: validIds, accountIdByName: baseMap });
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of base) {
      for (const e of r.errors) {
        const m = UNKNOWN_ACCT_RE.exec(e);
        if (m && !seen.has(m[1])) {
          seen.add(m[1]);
          out.push(m[1]);
        }
      }
    }
    return out;
  }, [text, accountId, data.accounts, validIds]);

  const rows = useMemo(() => {
    if (!text.trim()) return [];
    const byName = new Map(data.accounts.map((a) => [a.name.toLowerCase(), a.id] as const));
    for (const [label, targetId] of Object.entries(aliases)) {
      if (targetId && validIds.has(targetId)) byName.set(label.toLowerCase(), targetId);
    }
    return parseTransactionsInput(text, {
      validAccountIds: validIds,
      accountIdByName: byName,
      forceAccountId: accountId || undefined,
    });
  }, [text, data.accounts, validIds, aliases, accountId]);

  const rawPreview = useMemo(() => previewIngestion(rows, existingFingerprints), [rows, existingFingerprints]);
  const baselines = useMemo(() => buildBaselines(data.transactions, data.holdingsTruth), [data.transactions, data.holdingsTruth]);
  const preBaselineIndexes = useMemo(() => {
    const set = new Set<number>();
    for (const r of rawPreview) {
      if (r.status === 'NEW' && r.tx && isIncomingPreBaseline(r.tx, baselines)) set.add(r.index);
    }
    return set;
  }, [rawPreview, baselines]);

  const preview = useMemo(
    () =>
      skipPreBaseline && preBaselineIndexes.size > 0
        ? rawPreview.map((r) =>
            preBaselineIndexes.has(r.index)
              ? { ...r, status: 'SKIP_DUPLICATE' as const, label: 'SKIP (Pre-Baseline)' }
              : r,
          )
        : rawPreview,
    [rawPreview, skipPreBaseline, preBaselineIndexes],
  );
  const counts = countByStatus(preview);
  const preBaseSkippedCount = skipPreBaseline ? preBaselineIndexes.size : 0;
  const exactDupCount = counts.duplicate - preBaseSkippedCount;
  const preBaselineAccountIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of rawPreview) {
      if (preBaselineIndexes.has(r.index) && r.tx) ids.add(r.tx.account_id);
    }
    return [...ids];
  }, [rawPreview, preBaselineIndexes]);
  const rawNewCount = useMemo(() => rawPreview.filter((r) => r.status === 'NEW').length, [rawPreview]);

  const newWarnings = useMemo(() => {
    if (!counts.new) return [];
    const nextId = Math.max(0, ...data.transactions.map((t) => t.id)) + 1;
    const before = new Set(model.state.warnings);
    return replayLedger(data.accounts, [...data.transactions, ...commitPreview(preview, nextId)]).warnings.filter((w) => !before.has(w));
  }, [counts.new, preview, data.accounts, data.transactions, model.state.warnings]);

  return (
    <div className="space-y-5 p-5">
      <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <label className="label" htmlFor="tx-account">Account</label>
          <select id="tx-account" className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">All accounts (rows carry account_id / account name)</option>
            {marks.map((m) => (
              <option key={m.id} value={m.id}>{m.name} — {m.watermark ? `through ${m.watermark}` : 'no transactions yet'}</option>
            ))}
          </select>
        </div>
        <CopyButton
          label="Copy LLM Transaction Prompt"
          variant="primary"
          text={() => buildTransactionPrompt(marks, accountId || undefined)}
          onCopied={() => notify('Transaction prompt copied — it includes each account’s watermark date')}
        />
      </div>

      {marks.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {marks.filter((m) => !accountId || m.id === accountId).map((m) => (
            <span key={m.id} className="rounded-lg border border-line bg-slate-50 px-2 py-1 text-[11px]">
              <b>{m.name}</b> <span className="text-muted">· watermark {m.watermark ? fmtDate(m.watermark, true) : 'none'}</span>
            </span>
          ))}
        </div>
      )}

      <div>
        <label className="label" htmlFor="tx-paste">Paste transactions (CSV or JSON)</label>
        <textarea id="tx-paste" className="input h-32 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} placeholder={'account_id,tx_date,tx_type,ticker,shares,price_per_share,fees,cash_impact,notes\n…'} />
      </div>

      <AccountMapper
        unknownLabels={unknownLabels}
        accounts={data.accounts}
        aliases={aliases}
        onAliasChange={(label, targetId) => setAliases((a) => ({ ...a, [label]: targetId }))}
        onCreateAccount={(a) => {
          actions.addAccount(a);
          notify(`Created account “${a.name}” (${a.owner}, ${a.category})`);
        }}
      />

      {preBaselineIndexes.size > 0 && (
        <div className="space-y-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>
              <b>{preBaselineIndexes.size} row{preBaselineIndexes.size === 1 ? '' : 's'}</b> dated on or before an account’s <code>OPENING_LOT</code> / Holdings baseline.
            </p>
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={skipPreBaseline}
                onChange={(e) => setSkipPreBaseline(e.target.checked)}
              />
              Skip pre-baseline rows
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/80 pt-2.5">
            <p className="text-[11px] text-amber-800">
              Want to build from full transaction history instead? Replace the account’s opening lots with these transactions (your Holdings Truth check stays active in Actions).
            </p>
            <Button
              size="sm"
              variant="primary"
              disabled={rawNewCount === 0}
              onClick={() => {
                const res = actions.replaceOpeningLotsAndCommit(preBaselineAccountIds, rawPreview);
                notify(
                  `Replaced ${res.removedOpening} opening lot${res.removedOpening === 1 ? '' : 's'} and committed ${res.committed} transaction${res.committed === 1 ? '' : 's'}`,
                );
                setText('');
                setAliases({});
              }}
            >
              Replace opening baseline &amp; commit {rawNewCount}
            </Button>
          </div>
        </div>
      )}

      {preview.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="pos">{counts.new} NEW</Badge>
            <Badge tone="gray">{exactDupCount} SKIP (Duplicate)</Badge>
            {preBaseSkippedCount > 0 && <Badge tone="amber">{preBaseSkippedCount} SKIP (Pre-Baseline)</Badge>}
            {counts.invalid > 0 && <Badge tone="neg">{counts.invalid} INVALID</Badge>}
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            <div className="scroll-x max-h-72 overflow-y-auto">
              <table className="w-full min-w-[760px] border-collapse">
                <thead className="sticky top-0 bg-slate-50"><tr>{['Status', 'Date', 'Account', 'Type', 'Ticker', 'Qty @ Price', 'Cash Impact'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {preview.map((r) => {
                    const t = r.tx;
                    const dup = r.status === 'SKIP_DUPLICATE';
                    return (
                      <tr key={r.index} className={dup ? 'bg-slate-50 text-slate-400' : r.status === 'NEW' ? 'bg-emerald-50/50' : 'bg-red-50/50'}>
                        <td className="td">
                          {r.status === 'NEW' ? <Badge tone="pos">NEW</Badge> : dup ? <Badge tone="gray">{r.label}</Badge> : <Badge tone="neg">INVALID</Badge>}
                        </td>
                        {t ? (
                          <>
                            <td className="td">{fmtDate(t.tx_date, true)}</td>
                            <td className="td">{nameOf.get(t.account_id) ?? t.account_id}</td>
                            <td className="td">{t.tx_type}</td>
                            <td className="td font-semibold">{t.ticker ?? '—'}</td>
                            <td className="td">{t.shares ? `${shares(t.shares)} @ ${price(t.price_per_share)}` : '—'}</td>
                            <td className={`td font-semibold ${dup ? '' : tone(t.cash_impact)}`}>{usd(t.cash_impact, { sign: true })}</td>
                          </>
                        ) : (
                          <td className="td whitespace-normal text-xs text-neg" colSpan={6}>Row {r.index + 1}: {r.errors.join('; ')}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {newWarnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <b>Heads-up:</b> committing these rows creates ledger warnings (sale without a matching lot):
              <ul className="mt-1 list-disc pl-4">{newWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
        </>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-xs text-muted">Overlapping exports are safe: identical rows hash to the same fingerprint and are skipped.</p>
        <Button
          variant="primary"
          disabled={counts.new === 0}
          onClick={() => {
            const n = actions.commitTransactions(preview);
            notify(`${n} new transaction${n === 1 ? '' : 's'} committed · ${counts.duplicate} duplicate${counts.duplicate === 1 ? '' : 's'} skipped`);
            setText('');
            setAliases({});
          }}
        >
          Commit {counts.new} new
        </Button>
      </div>
    </div>
  );
}
