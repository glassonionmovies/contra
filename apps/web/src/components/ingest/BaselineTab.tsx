/**
 * components/ingest/BaselineTab.tsx — Tab 3: seed opening lots + cash for one or multiple accounts
 * from any brokerage data (images, spreadsheets, CSVs, PDFs), with inline account mapping/suggestions
 * for unrecognized labels, or reconcile derived balances against actual brokerage totals.
 */
import { useMemo, useState } from 'react';
import {
  CATEGORIES,
  TAX_TREATMENTS,
  buildHoldingsPrompt,
  buildMultiOpeningTransactions,
  commitPreview,
  inferTaxTreatment,
  parseHoldingsInput,
  parseNumber,
  previewIngestion,
  reconcileAccount,
  type Category,
  type HoldingsParseResult,
  type Owner,
  type ReconResult,
  type TaxTreatment,
} from '@contra/core';
import { useContra } from '../../db/store';
import { fmtDate, price, shares, tone, usd } from '../../lib/format';
import { ownerLabel, TAX_LABEL } from '../../lib/labels';
import { Badge, Button, CopyButton, Field, Segmented } from '../ui';
import { AccountMapper } from './AccountMapper';

const ALL = '';
const NEW = '__new__';

export function BaselineTab() {
  const { model, data, owners, asOf, existingFingerprints, actions, notify } = useContra();
  const [mode, setMode] = useState<'seed' | 'reconcile'>('seed');
  const [sel, setSel] = useState<string>(ALL);
  const [owner, setOwner] = useState<Owner>(() => owners[0] ?? 'Primary');
  const [category, setCategory] = useState<Category>('Non-Retirement');
  const [taxTreatment, setTaxTreatment] = useState<TaxTreatment>('TAXABLE');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [actualTotal, setActualTotal] = useState('');

  const isAll = sel === ALL;
  const isNew = sel === NEW && mode === 'seed';
  const account = !isAll && !isNew ? data.accounts.find((a) => a.id === sel) : undefined;
  const validIds = useMemo(() => new Set(data.accounts.map((a) => a.id)), [data.accounts]);
  const nameOf = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name] as const)), [data.accounts]);
  const byNameBase = useMemo(() => new Map(data.accounts.map((a) => [a.name.toLowerCase(), a.id] as const)), [data.accounts]);

  const parsed = useMemo(() => parseHoldingsInput(text, asOf), [text, asOf]);

  // Identify raw account labels in the paste that don't match any persisted Contra account.
  const unknownLabels = useMemo(() => {
    if (!isAll) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    const check = (raw: string | undefined) => {
      if (!raw) return;
      if (validIds.has(raw) || byNameBase.has(raw.toLowerCase())) return;
      if (!seen.has(raw)) {
        seen.add(raw);
        out.push(raw);
      }
    };
    parsed.lots.forEach((l) => check(l.account));
    parsed.cashRows.forEach((c) => check(c.account));
    return out;
  }, [isAll, parsed, validIds, byNameBase]);

  // Resolve a row's account label to an account_id (or null if unmapped/missing).
  const resolveAccount = useMemo(() => {
    const map = new Map(byNameBase);
    for (const [label, targetId] of Object.entries(aliases)) {
      if (targetId && validIds.has(targetId)) map.set(label.toLowerCase(), targetId);
    }
    return (raw: string | undefined): string | null => {
      if (!isAll) return account?.id ?? null;
      if (!raw) return null;
      if (validIds.has(raw)) return raw;
      return map.get(raw.toLowerCase()) ?? null;
    };
  }, [isAll, account, validIds, byNameBase, aliases]);

  const rowsMissingAccount = isAll && (parsed.lots.some((l) => !l.account) || parsed.cashRows.some((c) => !c.account));
  const resolvedLotCount = isNew ? parsed.lots.length : parsed.lots.filter((l) => resolveAccount(l.account) !== null).length;
  const resolvedCashCount = isNew ? parsed.cashRows.length : parsed.cashRows.filter((c) => resolveAccount(c.account) !== null).length;
  const unresolvedCount = parsed.lots.length + parsed.cashRows.length - (resolvedLotCount + resolvedCashCount);

  // Reconcile per resolved account (single selected account, or all resolved accounts in multi-account paste).
  const recons = useMemo(() => {
    if (mode !== 'reconcile' || !text.trim()) return [] as { accountId: string; recon: ReconResult }[];
    if (account) {
      return [{ accountId: account.id, recon: reconcileAccount(model, account.id, parsed, asOf) }];
    }
    const grouped = new Map<string, HoldingsParseResult>();
    const ensure = (id: string) => {
      let g = grouped.get(id);
      if (!g) grouped.set(id, (g = { lots: [], cash: null, cashRows: [], errors: [] }));
      return g;
    };
    for (const l of parsed.lots) {
      const id = resolveAccount(l.account);
      if (id) ensure(id).lots.push(l);
    }
    for (const c of parsed.cashRows) {
      const id = resolveAccount(c.account);
      if (id) {
        const g = ensure(id);
        g.cash = (g.cash ?? 0) + c.balance;
        g.cashRows.push(c);
      }
    }
    return [...grouped.entries()].map(([id, p]) => ({ accountId: id, recon: reconcileAccount(model, id, p, asOf) }));
  }, [mode, text, account, model, parsed, asOf, resolveAccount]);

  const totalReconAdjustments = recons.reduce((s, r) => s + r.recon.adjustments.length, 0);
  const derivedNet = account ? (model.state.cashByAccount[account.id] ?? 0) + model.lots.filter((l) => l.account_id === account.id).reduce((s, l) => s + l.market_value, 0) : 0;
  const actualTotalNum = parseNumber(actualTotal);
  const existingLots = account ? model.lots.filter((l) => l.account_id === account.id).length : 0;

  const canSeed =
    mode === 'seed' &&
    (resolvedLotCount > 0 || resolvedCashCount > 0) &&
    (!isNew || name.trim().length > 0);

  const commitNewTxs = (txs: ReturnType<typeof buildMultiOpeningTransactions>) => {
    const preview = previewIngestion(txs.map((tx) => ({ tx, errors: [] })), existingFingerprints);
    const n = actions.commitTransactions(preview);
    return { n, skipped: preview.length - commitPreview(preview, 0).length };
  };

  return (
    <div className="space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="Baseline mode"
          value={mode}
          onChange={(m) => {
            setMode(m);
            if (m === 'reconcile' && sel === NEW) setSel(ALL);
          }}
          options={[{ value: 'seed', label: 'Seed Opening Lots' }, { value: 'reconcile', label: 'Reconcile vs Brokerage' }]}
        />
        <CopyButton
          label="Copy LLM Holdings Prompt"
          variant="primary"
          text={() => buildHoldingsPrompt(data.accounts, account?.id)}
          onCopied={() => notify('Holdings prompt copied — works with images, spreadsheets, CSVs, or statements across one or multiple accounts')}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Account">
          <select className="input" value={sel} onChange={(e) => setSel(e.target.value)}>
            <option value={ALL}>All accounts (rows carry account_id / account name)</option>
            {mode === 'seed' && <option value={NEW}>+ New account…</option>}
            {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({ownerLabel(a.owner)})</option>)}
          </select>
        </Field>
        {isNew && (
          <div className="grid grid-cols-3 gap-3">
            <Field label="Owner"><select className="input" value={owners.includes(owner) ? owner : (owners[0] ?? 'Primary')} onChange={(e) => setOwner(e.target.value as Owner)}>{owners.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}</select></Field>
            <Field label="Category">
              <select
                className="input"
                value={category}
                onChange={(e) => {
                  const next = e.target.value as Category;
                  setCategory(next);
                  setTaxTreatment(inferTaxTreatment(name, next));
                }}
              >
                {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Tax Tag">
              <select className="input" value={taxTreatment} onChange={(e) => setTaxTreatment(e.target.value as TaxTreatment)}>
                {TAX_TREATMENTS.map((t) => <option key={t} value={t}>{TAX_LABEL[t]}</option>)}
              </select>
            </Field>
            <Field label="Account name" className="col-span-3">
              <input
                className="input"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setTaxTreatment(inferTaxTreatment(e.target.value, category));
                }}
                placeholder="e.g. Roth IRA"
              />
            </Field>
          </div>
        )}
        {mode === 'reconcile' && account && (
          <div className="rounded-lg bg-slate-50 p-3 text-xs text-muted">
            Derived net value <b className="text-ink">{usd(derivedNet)}</b> · cash <b className={model.state.cashByAccount[account.id] < 0 ? 'text-neg' : 'text-ink'}>{usd(model.state.cashByAccount[account.id] ?? 0)}</b> · {existingLots} open lots
          </div>
        )}
      </div>

      {mode === 'seed' && account && existingLots > 0 && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">This account already has {existingLots} open lots. Seeding adds more; rows identical to existing opening rows are skipped as duplicates.</p>
      )}

      <div>
        <label className="label" htmlFor="base-paste">
          {mode === 'seed' ? 'Paste opening lots' : 'Paste actual brokerage positions'} (<code>account_id,ticker,shares,cost_basis_per_share,acquired_date</code> + <code>CASH</code> rows)
        </label>
        <textarea
          id="base-paste"
          className="input h-32 font-mono text-xs"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder={'account_id,ticker,shares,cost_basis_per_share,acquired_date\nprimary-brokerage,VTI,120,218.50,2023-06-12\nprimary-brokerage,CASH,5000,1,2026-11-26'}
        />
        {parsed.errors.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-neg">{parsed.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>}
        {rowsMissingAccount && (
          <p className="mt-2 text-xs text-amber-800">Some rows have no <code>account_id</code> column — select a target account above or include <code>account_id</code> in the CSV.</p>
        )}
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

      {mode === 'seed' && (parsed.lots.length > 0 || parsed.cashRows.length > 0) && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="pos">{resolvedLotCount} lot{resolvedLotCount === 1 ? '' : 's'} ready</Badge>
            {resolvedCashCount > 0 && <Badge tone="cash">{resolvedCashCount} cash row{resolvedCashCount === 1 ? '' : 's'}</Badge>}
            {unresolvedCount > 0 && <Badge tone="amber">{unresolvedCount} unmapped</Badge>}
          </div>
          <div className="overflow-hidden rounded-xl border border-line">
            <div className="scroll-x max-h-60 overflow-y-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead className="sticky top-0 bg-slate-50"><tr>{['Account', 'Ticker', 'Shares', 'Cost / Share', 'Acquired', 'Cost Basis'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {parsed.lots.map((l, i) => {
                    const id = isNew ? NEW : resolveAccount(l.account);
                    const acctLabel = isNew ? (name.trim() || 'New account') : id ? nameOf.get(id) : null;
                    return (
                      <tr key={`lot-${i}`} className={acctLabel ? 'bg-emerald-50/40' : 'bg-amber-50/60'}>
                        <td className="td">{acctLabel ?? <Badge tone="amber">{l.account ?? 'No account'}</Badge>}</td>
                        <td className="td font-bold">{l.ticker}</td>
                        <td className="td">{shares(l.shares)}</td>
                        <td className="td">{price(l.cost_basis_per_share)}</td>
                        <td className="td">{fmtDate(l.acquired_date)}</td>
                        <td className="td font-semibold">{usd(l.shares * l.cost_basis_per_share)}</td>
                      </tr>
                    );
                  })}
                  {parsed.cashRows.map((c, i) => {
                    const id = isNew ? NEW : resolveAccount(c.account);
                    const acctLabel = isNew ? (name.trim() || 'New account') : id ? nameOf.get(id) : null;
                    return (
                      <tr key={`cash-${i}`} className={acctLabel ? 'bg-sky-50/60' : 'bg-amber-50/60'}>
                        <td className="td">{acctLabel ?? <Badge tone="amber">{c.account ?? 'No account'}</Badge>}</td>
                        <td className="td font-bold">CASH</td>
                        <td className="td" colSpan={3}>{c.balance < 0 ? 'Opening margin debit' : 'Opening cash balance'}</td>
                        <td className={`td font-semibold ${c.balance < 0 ? 'text-neg' : ''}`}>{usd(c.balance)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {mode === 'reconcile' && account && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Actual brokerage total value (optional)">
            <input inputMode="decimal" className="input" value={actualTotal} onChange={(e) => setActualTotal(e.target.value)} placeholder="e.g. 128,450.12" />
          </Field>
          {actualTotalNum !== null && (
            <div className="rounded-lg bg-slate-50 p-3 text-xs">
              <p className="text-muted">Derived {usd(derivedNet)} vs actual {usd(actualTotalNum)}</p>
              <p className={`mt-0.5 text-sm font-bold ${tone(actualTotalNum - derivedNet)}`}>{usd(actualTotalNum - derivedNet, { sign: true })} difference</p>
              <p className="mt-0.5 text-muted">Price differences and unposted dividends can explain small gaps.</p>
            </div>
          )}
        </div>
      )}

      {recons.map(({ accountId: aid, recon }) => (
        <div key={aid} className="overflow-hidden rounded-xl border border-line">
          <div className="border-b border-line bg-slate-50 px-4 py-2 text-xs font-bold">{nameOf.get(aid) ?? aid}</div>
          <div className="scroll-x">
            <table className="w-full min-w-[480px] border-collapse">
              <thead className="bg-slate-50/60"><tr>{['Item', 'Derived', 'Actual', 'Difference'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {recon.actual_cash !== null && (
                  <tr><td className="td font-bold">Cash</td><td className="td">{usd(recon.derived_cash)}</td><td className="td">{usd(recon.actual_cash)}</td><td className={`td font-semibold ${tone(recon.cash_diff)}`}>{usd(recon.cash_diff, { sign: true })}</td></tr>
                )}
                {recon.rows.map((r) => (
                  <tr key={r.ticker}><td className="td font-bold">{r.ticker}</td><td className="td">{shares(r.derived_shares)}</td><td className="td">{shares(r.actual_shares)}</td><td className={`td font-semibold ${tone(r.diff)}`}>{r.diff > 0 ? '+' : ''}{shares(r.diff)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={`border-t border-line px-4 py-2.5 text-xs font-semibold ${recon.in_balance ? 'bg-emerald-50 text-pos' : 'bg-amber-50 text-amber-800'}`}>
            {recon.in_balance ? '✓ Derived balances match the brokerage.' : `${recon.adjustments.length} adjustment${recon.adjustments.length === 1 ? '' : 's'} will be appended as TRANSFER_IN / TRANSFER_OUT rows noted “RECON”.`}
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-xs text-muted">{mode === 'seed' ? 'Opening lots keep their original purchase dates so Short/Long-Term stays accurate.' : 'History is never edited — differences become new, labeled ledger rows.'}</p>
        {mode === 'seed' ? (
          <Button
            variant="primary"
            disabled={!canSeed}
            onClick={() => {
              const targetId = isNew ? actions.addAccount({ owner, category, tax_treatment: taxTreatment, name: name.trim() }) : null;
              const resolve = (raw: string | undefined) => targetId ?? resolveAccount(raw);

              // Aggregate pasted holdings by (account_id, ticker) to persist as current Holdings Truth.
              const truthTotals = new Map<string, { account_id: string; ticker: string; target_shares: number; as_of_date: string }>();
              for (const l of parsed.lots) {
                const aid = resolve(l.account);
                if (!aid) continue;
                const tk = l.ticker.toUpperCase();
                const k = `${aid}|${tk}`;
                const prev = truthTotals.get(k);
                truthTotals.set(k, {
                  account_id: aid,
                  ticker: tk,
                  target_shares: Math.round(((prev?.target_shares ?? 0) + l.shares) * 1e6) / 1e6,
                  as_of_date: asOf,
                });
              }
              if (truthTotals.size > 0) actions.upsertHoldingsTruth([...truthTotals.values()]);

              // Avoid double-counting: only seed OPENING_LOT rows for (account, ticker) pairs that
              // do NOT already have ledger transactions; existing ones are checked via Holdings Truth -> Actions.
              const existingPairs = new Set(
                data.transactions
                  .filter((t) => t.ticker)
                  .map((t) => `${t.account_id}|${t.ticker!.toUpperCase()}`),
              );
              const existingCashAccts = new Set(data.transactions.map((t) => t.account_id));

              const allTxs = buildMultiOpeningTransactions(parsed, resolve, asOf);
              const toSeed = allTxs.filter((tx) =>
                tx.ticker
                  ? !existingPairs.has(`${tx.account_id}|${tx.ticker.toUpperCase()}`)
                  : !existingCashAccts.has(tx.account_id),
              );
              const heldForTruth = allTxs.length - toSeed.length;
              const r = toSeed.length > 0 ? commitNewTxs(toSeed) : { n: 0, skipped: 0 };

              const parts: string[] = [];
              if (r.n > 0) parts.push(`${r.n} opening row${r.n === 1 ? '' : 's'} seeded`);
              if (truthTotals.size > 0) parts.push(`${truthTotals.size} holding${truthTotals.size === 1 ? '' : 's'} saved as truth`);
              if (heldForTruth > 0) parts.push(`${heldForTruth} already in ledger (check Actions for any split/transfer mismatch)`);
              notify(parts.join(' · ') || 'Baseline updated');
              if (targetId) setSel(targetId);
              setText('');
              setAliases({});
            }}
          >
            Seed {resolvedLotCount} lot{resolvedLotCount === 1 ? '' : 's'}{resolvedCashCount > 0 ? ` + ${resolvedCashCount} cash` : ''}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={totalReconAdjustments === 0}
            onClick={() => {
              const allAdj = recons.flatMap((r) => r.recon.adjustments);
              const r = commitNewTxs(allAdj);
              notify(`${r.n} reconciliation adjustment${r.n === 1 ? '' : 's'} applied`);
              setText('');
              setAliases({});
            }}
          >
            Apply {totalReconAdjustments} adjustment{totalReconAdjustments === 1 ? '' : 's'}
          </Button>
        )}
      </div>
    </div>
  );
}
