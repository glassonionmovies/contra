/**
 * components/AccountDrawer.tsx — Slide-over account inspector: cash/margin, open tax lots
 * (Purchase Date, Days Held, ST/LT, Cost/Sh, Price, Market Value, Unrealized G/L, TLH & Wash-Sale badges),
 * quick transaction entry (BUY/SELL/DIVIDEND/TRANSFER_IN/TRANSFER_OUT/MARGIN_DRAW) and recent activity.
 */
import { useMemo, useState } from 'react';
import { TAX_TREATMENTS, normalizeTransaction, type LotMethod, type LotView, type TaxTreatment, type TxType } from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate, pct, price, shares, tone, usd } from '../lib/format';
import { CATEGORY_TONE, ownerLabel, TAX_DESC, TAX_LABEL } from '../lib/labels';
import { findAccountPreBaselineOverlap } from '../lib/overlap';
import { IconAlert, IconX } from './icons';
import { Badge, Button, Card, Drawer, Empty, Field } from './ui';

const QUICK_TYPES: TxType[] = ['BUY', 'SELL', 'DIVIDEND', 'TRANSFER_IN', 'TRANSFER_OUT', 'MARGIN_DRAW'];

export function washText(l: Pick<LotView, 'wash'>): string {
  const w = l.wash;
  if (!w) return '';
  const first = w.replacements[0];
  const who = `${first.owner ?? 'Household'} ${first.tx_type === 'DRIP' ? 'DRIP' : 'bought'} ${shares(first.shares)} sh on ${fmtDate(first.tx_date, true)}`;
  const more = w.replacements.length > 1 ? ` (+${w.replacements.length - 1} more)` : '';
  if (w.window === 'LOT_DATE') return `${who}${more} — within 30 days of this lot’s purchase`;
  return `${who}${more}${w.clear_date ? ` — clear to harvest after ${fmtDate(w.clear_date, true)}` : ''}`;
}

export function AccountDrawer({ accountId, onClose }: { accountId: string | null; onClose: () => void }) {
  const { model, data, actions, notify } = useContra();
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [activityQuery, setActivityQuery] = useState('');
  const account = model.accounts.find((a) => a.id === accountId) ?? null;
  const lots = useMemo(
    () => (account ? model.lots.filter((l) => l.account_id === account.id).sort((a, b) => a.ticker.localeCompare(b.ticker) || a.open_date.localeCompare(b.open_date)) : []),
    [model, account],
  );
  const cash = account ? model.state.cashByAccount[account.id] ?? 0 : 0;
  const equities = lots.reduce((s, l) => s + l.market_value, 0);
  const cost = lots.reduce((s, l) => s + l.cost_basis_total, 0);
  const unreal = lots.reduce((s, l) => s + l.unrealized_gl, 0);
  const accountTxs = useMemo(
    () => (account ? data.transactions.filter((t) => t.account_id === account.id).sort((a, b) => b.tx_date.localeCompare(a.tx_date) || b.id - a.id) : []),
    [data.transactions, account],
  );
  const accountTruths = useMemo(
    () => (account ? data.holdingsTruth.filter((h) => h.account_id === account.id) : []),
    [data.holdingsTruth, account],
  );
  const overlap = useMemo(() => findAccountPreBaselineOverlap(accountTxs, accountTruths), [accountTxs, accountTruths]);
  const filteredTxs = useMemo(() => {
    const q = activityQuery.trim().toLowerCase();
    if (!q) return accountTxs;
    return accountTxs.filter(
      (t) =>
        (t.ticker && t.ticker.toLowerCase().includes(q)) ||
        t.tx_type.toLowerCase().includes(q) ||
        t.tx_date.includes(q) ||
        (t.notes && t.notes.toLowerCase().includes(q)),
    );
  }, [accountTxs, activityQuery]);
  const visibleTxs = activityQuery.trim() || showAllActivity ? filteredTxs : filteredTxs.slice(0, 12);

  return (
    <Drawer
      open={!!account}
      onClose={onClose}
      title={account?.name ?? ''}
      subtitle={
        account && (
          <>
            <Badge tone="gray">{ownerLabel(account.owner)}</Badge>
            <Badge tone={CATEGORY_TONE[account.category]}>{account.category}</Badge>
            <select
              aria-label="Account tax treatment"
              title="Change tax treatment (Tax-Free, Pre-Tax, or Taxable)"
              className="rounded-md border border-line bg-white px-2 py-0.5 text-[11px] font-semibold text-ink"
              value={account.tax_treatment}
              onChange={(e) => {
                const next = e.target.value as TaxTreatment;
                actions.setAccountTaxTreatment(account.id, next);
                notify(`${account.name} tagged as ${TAX_LABEL[next]}`);
              }}
            >
              {TAX_TREATMENTS.map((t) => (
                <option key={t} value={t}>{TAX_LABEL[t]} ({TAX_DESC[t]})</option>
              ))}
            </select>
            {cash < 0 && <Badge tone="neg">Margin debit {usd(-cash)}</Badge>}
            {account.notes && <span className="text-xs text-muted">{account.notes}</span>}
          </>
        )
      }
    >
      {account && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Net Value" value={usd(cash + equities)} />
            <Stat label={cash < 0 ? 'Margin Balance' : 'Cash Balance'} value={usd(cash)} neg={cash < 0} sub={cash < 0 ? 'Deducted from net value' : undefined} />
            <Stat label="Equities" value={usd(equities)} sub={`Cost ${usd(cost)}`} />
            <Stat label="Unrealized G/L" value={usd(unreal, { sign: true })} cls={tone(unreal)} sub={pct(cost ? (unreal / cost) * 100 : 0, { sign: true })} />
          </div>

          {overlap && (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between" role="alert">
              <div className="flex gap-2.5">
                <IconAlert className="mt-0.5 shrink-0 text-amber-600" />
                <div>
                  <p className="font-bold">Possible double-counting with your {fmtDate(overlap.cutoffDate)} opening baseline</p>
                  <p className="mt-0.5 text-amber-800">
                    Found <b>{overlap.overlapping.length}</b> transaction{overlap.overlapping.length === 1 ? '' : 's'} dated on or before {fmtDate(overlap.cutoffDate)}. If your opening lot already reflects the current brokerage share total, remove those pre-baseline rows to match your brokerage.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="danger"
                className="shrink-0"
                onClick={() => {
                  if (!window.confirm(`Delete ${overlap.overlapping.length} non-opening transactions dated on or before ${overlap.cutoffDate}? Your OPENING_LOT baseline will be kept.`)) return;
                  const n = actions.deleteTransactions(overlap.overlapping.map((t) => t.id));
                  notify(`Removed ${n} pre-baseline transaction${n === 1 ? '' : 's'} — balances updated`);
                }}
              >
                Remove {overlap.overlapping.length} pre-baseline
              </Button>
            </div>
          )}

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="text-sm font-bold">Open Tax Lots</h3>
              <span className="text-xs text-muted">{lots.length} lot{lots.length === 1 ? '' : 's'}</span>
            </div>
            {lots.length === 0 ? (
              <Empty>No open lots. Log a BUY below or seed a baseline from Ingest / Prompts.</Empty>
            ) : (
              <div className="scroll-x">
                <table className="w-full min-w-[860px] border-collapse">
                  <thead className="bg-slate-50/70">
                    <tr>
                      {['Ticker', 'Purchase Date', 'Shares', 'Days Held', 'Term', 'Cost/Sh', 'Price', 'Market Value', 'Unrealized G/L', 'Flags'].map((h) => (
                        <th key={h} className="th">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {lots.map((l) => (
                      <tr key={l.id}>
                        <td className="td font-bold">{l.ticker}</td>
                        <td className="td">{fmtDate(l.open_date)}</td>
                        <td className="td">{shares(l.remaining_shares)}</td>
                        <td className="td">{l.days_held.toLocaleString()}</td>
                        <td className="td"><Badge tone={l.term === 'LONG' ? 'pos' : 'amber'}>{l.term === 'LONG' ? 'Long-Term' : 'Short-Term'}</Badge></td>
                        <td className="td">
                          {l.cost_basis_per_share <= 0 ? (
                            <Badge tone="neg" title="Missing cost basis (e.g. ACAT transfer) — fix in Actions tab">$0.00 · Missing</Badge>
                          ) : (
                            usd(l.cost_basis_per_share)
                          )}
                        </td>
                        <td className="td">{l.has_price ? usd(l.price) : <Badge tone="gray" title="No price loaded; carried at cost">No price</Badge>}</td>
                        <td className="td font-semibold">{usd(l.market_value)}</td>
                        <td className={`td font-semibold ${tone(l.unrealized_gl)}`}>
                          {usd(l.unrealized_gl, { sign: true })} <span className="text-[11px] font-medium">{pct(l.unrealized_pct, { sign: true })}</span>
                        </td>
                        <td className="td">
                          <div className="flex gap-1">
                            {l.tlh_eligible && <Badge tone="amber">TLH Eligible</Badge>}
                            {l.wash_sale_risk && <Badge tone="neg" title={washText(l)}>Wash-Sale Risk</Badge>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {lots.some((l) => l.wash_sale_risk) && (
              <ul className="space-y-1 border-t border-line bg-red-50/40 px-4 py-3 text-xs text-neg">
                {lots.filter((l) => l.wash_sale_risk).map((l) => (
                  <li key={l.id}><b>{l.ticker}</b> · {washText(l)}</li>
                ))}
              </ul>
            )}
          </Card>

          <QuickTransaction accountId={account.id} lots={lots} onDone={() => undefined} />

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h3 className="text-sm font-bold">
                Activity <span className="font-medium text-muted">({activityQuery.trim() ? `${filteredTxs.length} of ${accountTxs.length}` : accountTxs.length})</span>
              </h3>
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  aria-label="Search activity"
                  className="input w-44 py-1 text-xs sm:w-56"
                  placeholder="Search ticker, type, date, notes…"
                  value={activityQuery}
                  onChange={(e) => setActivityQuery(e.target.value)}
                />
                {!activityQuery.trim() && accountTxs.length > 12 && (
                  <button
                    type="button"
                    className="whitespace-nowrap text-xs font-semibold text-primary hover:underline"
                    onClick={() => setShowAllActivity((v) => !v)}
                  >
                    {showAllActivity ? 'Show recent 12' : `Show all ${accountTxs.length}`}
                  </button>
                )}
              </div>
            </div>
            {filteredTxs.length === 0 ? (
              <Empty>{activityQuery.trim() ? `No transactions matching “${activityQuery}”.` : 'No transactions yet.'}</Empty>
            ) : (
              <div className="scroll-x">
                <table className="w-full min-w-[560px] border-collapse">
                  <tbody className="divide-y divide-line">
                    {visibleTxs.map((t) => (
                      <tr key={t.id} className="group hover:bg-slate-50/70">
                        <td className="td text-muted">{fmtDate(t.tx_date)}</td>
                        <td className="td"><Badge tone={t.tx_type === 'OPENING_LOT' ? 'indigo' : 'gray'}>{t.tx_type}</Badge></td>
                        <td className="td font-semibold">{t.ticker ?? '—'}</td>
                        <td className="td">{t.shares ? `${shares(t.shares)} @ ${price(t.price_per_share)}` : ''}</td>
                        <td className={`td text-right font-semibold ${tone(t.cash_impact)}`}>{usd(t.cash_impact, { sign: true })}</td>
                        <td className="td w-8 text-right">
                          <button
                            type="button"
                            aria-label={`Delete ${t.tx_type} on ${t.tx_date}`}
                            title="Delete transaction"
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-neg"
                            onClick={() => {
                              if (!window.confirm(`Delete ${t.tx_type} ${t.ticker ?? ''} on ${t.tx_date} (${usd(t.cash_impact, { sign: true })})?`)) return;
                              actions.deleteTransactions([t.id]);
                              notify('Transaction deleted');
                            }}
                          >
                            <IconX width={14} height={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </Drawer>
  );
}

function Stat({ label, value, sub, neg, cls = '' }: { label: string; value: string; sub?: string; neg?: boolean; cls?: string }) {
  return (
    <div className="card p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-lg font-bold ${neg ? 'text-neg' : cls}`}>{value}</p>
      {sub && <p className={`text-[11px] ${cls || 'text-muted'}`}>{sub}</p>}
    </div>
  );
}

function QuickTransaction({ accountId, lots, onDone }: { accountId: string; lots: LotView[]; onDone: () => void }) {
  const { actions, notify, asOf } = useContra();
  const [type, setType] = useState<TxType>('BUY');
  const [date, setDate] = useState(asOf);
  const [ticker, setTicker] = useState('');
  const [qty, setQty] = useState('');
  const [px, setPx] = useState('');
  const [fees, setFees] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<LotMethod>('FIFO');
  const [specLot, setSpecLot] = useState('');

  const isTrade = type === 'BUY' || type === 'SELL';
  const needsTicker = isTrade;
  const tk = ticker.trim().toUpperCase();
  const held = lots.filter((l) => l.ticker === tk).reduce((s, l) => s + l.remaining_shares, 0);
  const spec = type === 'SELL' && method === 'SPEC_ID' && specLot ? `SPEC:#${specLot}` : null;

  const parsed = useMemo(
    () =>
      normalizeTransaction(
        {
          tx_date: date, tx_type: type, ticker: needsTicker || type === 'DIVIDEND' ? tk : '', shares: isTrade ? qty : '',
          price_per_share: isTrade ? px : '', fees: isTrade ? fees : '', cash_impact: isTrade ? '' : amount,
          lot_method: type === 'SELL' ? method : 'FIFO', notes: spec ?? '',
        },
        { validAccountIds: new Set([accountId]), forceAccountId: accountId },
      ),
    [date, type, tk, qty, px, fees, amount, method, spec, accountId, isTrade, needsTicker],
  );
  const sellError = type === 'SELL' && parsed.tx && parsed.tx.shares > held + 1e-9 ? `Only ${shares(held)} ${tk || 'shares'} held in this account.` : null;
  const error = parsed.errors[0] ?? sellError;

  return (
    <Card className="p-4">
      <h3 className="text-sm font-bold">Log Transaction</h3>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-6">
        <Field label="Type" className="col-span-2 sm:col-span-2">
          <select className="input" value={type} onChange={(e) => setType(e.target.value as TxType)}>
            {QUICK_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Date" className="col-span-2 sm:col-span-2">
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {(needsTicker || type === 'DIVIDEND') && (
          <Field label="Ticker" className="sm:col-span-2">
            <input className="input uppercase" value={ticker} onChange={(e) => setTicker(e.target.value)} placeholder="VTI" maxLength={8} />
          </Field>
        )}
        {isTrade ? (
          <>
            <Field label="Shares"><input inputMode="decimal" className="input" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="10" /></Field>
            <Field label="Price / Share"><input inputMode="decimal" className="input" value={px} onChange={(e) => setPx(e.target.value)} placeholder="0.00" /></Field>
            <Field label="Fees"><input inputMode="decimal" className="input" value={fees} onChange={(e) => setFees(e.target.value)} placeholder="0.00" /></Field>
            {type === 'SELL' && (
              <Field label="Lot Method">
                <select className="input" value={method} onChange={(e) => setMethod(e.target.value as LotMethod)}>
                  <option>FIFO</option><option>LIFO</option><option>SPEC_ID</option>
                </select>
              </Field>
            )}
            {type === 'SELL' && method === 'SPEC_ID' && (
              <Field label="Specific Lot" className="col-span-2">
                <select className="input" value={specLot} onChange={(e) => setSpecLot(e.target.value)}>
                  <option value="">Select lot…</option>
                  {lots.filter((l) => l.ticker === tk).map((l) => (
                    <option key={l.id} value={l.id}>{fmtDate(l.open_date, true)} · {shares(l.remaining_shares)} sh @ {usd(l.cost_basis_per_share)}</option>
                  ))}
                </select>
              </Field>
            )}
          </>
        ) : (
          <Field label="Amount (USD)" className="col-span-2 sm:col-span-2">
            <input inputMode="decimal" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </Field>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className={`text-xs ${error ? 'text-neg' : 'text-muted'}`}>
          {error ? error : parsed.tx ? <>Cash impact <b className={tone(parsed.tx.cash_impact)}>{usd(parsed.tx.cash_impact, { sign: true })}</b>{type === 'MARGIN_DRAW' ? ' (borrowed against margin)' : ''}</> : 'Fill in the fields to preview.'}
        </p>
        <Button
          variant="primary"
          disabled={!parsed.tx || !!sellError}
          onClick={() => {
            if (!parsed.tx) return;
            actions.addManualTransaction(parsed.tx);
            notify(`${parsed.tx.tx_type} logged: ${usd(parsed.tx.cash_impact, { sign: true })}`);
            setQty(''); setPx(''); setFees(''); setAmount(''); setSpecLot('');
            onDone();
          }}
        >
          Add Transaction
        </Button>
      </div>
    </Card>
  );
}
