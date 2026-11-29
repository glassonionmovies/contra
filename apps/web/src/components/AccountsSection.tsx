/**
 * components/AccountsSection.tsx — Section B "Accounts & Holdings": sortable compact account list
 * (default on desktop; cards default on mobile) with a List / Cards toggle, allocation bars, margin
 * badges and TLH indicators. Clicking an account opens the slide-over AccountDrawer.
 */
import { useMemo, useState } from 'react';
import { summarizeAccounts, type AccountSummary } from '@contra/core';
import { useContra } from '../db/store';
import { pct, tone, usd } from '../lib/format';
import { CATEGORY_TONE, ownerLabel, TAX_DESC, TAX_LABEL, TAX_TONE } from '../lib/labels';
import { AccountDrawer } from './AccountDrawer';
import { IconSort } from './icons';
import { Badge, Card, Empty, Segmented } from './ui';

type SortKey = 'name' | 'owner' | 'category' | 'net_value' | 'unrealized_gl' | 'lot_count';

export function AllocBar({ eq, cash, margin }: { eq: number; cash: number; margin: number }) {
  const c = Math.max(cash, 0);
  const total = eq + c + margin;
  if (total <= 0) return <div className="h-2 w-full rounded-full bg-slate-100" />;
  const seg = (v: number, color: string, label: string) => (v > 0 ? <div title={`${label}: ${usd(v, { dp: 0 })}`} style={{ width: `${(v / total) * 100}%`, background: color }} className="h-full" /> : null);
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Equities ${usd(eq, { dp: 0 })}, cash ${usd(c, { dp: 0 })}, margin ${usd(margin, { dp: 0 })}`}>
      {seg(eq, '#5145E9', 'Equities')}
      {seg(c, '#2CB8EF', 'Cash')}
      {seg(margin, '#DC5656', 'Margin debit')}
    </div>
  );
}

function Flags({ a }: { a: AccountSummary }) {
  return (
    <>
      <Badge tone={TAX_TONE[a.account.tax_treatment]} title={TAX_DESC[a.account.tax_treatment]}>
        {TAX_LABEL[a.account.tax_treatment]}
      </Badge>
      {a.margin_debit > 0 && <Badge tone="neg" title={`Negative cash ${usd(-a.margin_debit)} = margin debit`}>Margin −{usd(a.margin_debit, { dp: 0 }).replace('−', '')}</Badge>}
      {a.tlh_count > 0 && <Badge tone="amber" title="Open Non-Retirement lots with unrealized losses">TLH {a.tlh_count}</Badge>}
      {a.wash_risk_count > 0 && <Badge tone="neg" title="Same-ticker purchase elsewhere in the household within 30 days">Wash risk</Badge>}
    </>
  );
}

export function AccountsSection() {
  const { model, data, filter } = useContra();
  const [view, setView] = useState<'list' | 'cards'>(() => (typeof window !== 'undefined' && window.innerWidth < 640 ? 'cards' : 'list'));
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'net_value', dir: 'desc' });
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const r = summarizeAccounts(model, data.transactions, filter);
    const val = (a: AccountSummary): string | number =>
      sort.key === 'name' ? a.account.name : sort.key === 'owner' ? a.account.owner : sort.key === 'category' ? a.account.category : a[sort.key];
    return r.sort((x, y) => {
      const a = val(x);
      const b = val(y);
      const c = typeof a === 'string' ? a.localeCompare(b as string) : (a as number) - (b as number);
      return sort.dir === 'asc' ? c : -c;
    });
  }, [model, data.transactions, filter, sort]);

  const th = (key: SortKey, label: string, cls = '', right = false) => (
    <th className={`th ${cls}`} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-ink ${right ? 'flex-row-reverse' : ''}`}
        onClick={() => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' || key === 'owner' || key === 'category' ? 'asc' : 'desc' }))}
      >
        {label}
        <IconSort dir={sort.key === key ? sort.dir : null} />
      </button>
    </th>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-3 pt-4">
        <p className="text-xs text-muted">{rows.length} account{rows.length === 1 ? '' : 's'} · tap one to inspect lots &amp; log trades</p>
        <Segmented label="Account view" value={view} onChange={setView} options={[{ value: 'list', label: 'List' }, { value: 'cards', label: 'Cards' }]} />
      </div>
      {rows.length === 0 ? (
        <Card><Empty>No accounts match this filter.</Empty></Card>
      ) : view === 'list' ? (
        <Card className="overflow-hidden">
          <div className="scroll-x">
            <table className="w-full min-w-[640px] border-collapse">
              <thead className="border-b border-line bg-slate-50/70">
                <tr>
                  {th('name', 'Account')}
                  {th('owner', 'Owner', 'hidden md:table-cell')}
                  {th('category', 'Type', 'hidden md:table-cell')}
                  {th('net_value', 'Net Value', '', false)}
                  {th('unrealized_gl', 'Unrealized G/L')}
                  <th className="th hidden w-40 lg:table-cell">Allocation</th>
                  {th('lot_count', 'Lots', 'hidden sm:table-cell')}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((a) => (
                  <tr key={a.account.id} tabIndex={0} onClick={() => setOpen(a.account.id)} onKeyDown={(e) => e.key === 'Enter' && setOpen(a.account.id)} className="cursor-pointer transition-colors hover:bg-indigo-50/40 focus-visible:bg-indigo-50/40">
                    <td className="td">
                      <div className="font-semibold">{a.account.name}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="text-[11px] text-muted md:hidden">{ownerLabel(a.account.owner)} · {a.account.category}</span>
                        <Flags a={a} />
                      </div>
                    </td>
                    <td className="td hidden md:table-cell">{ownerLabel(a.account.owner)}</td>
                    <td className="td hidden md:table-cell"><Badge tone={CATEGORY_TONE[a.account.category]}>{a.account.category}</Badge></td>
                    <td className="td">
                      <div className="font-semibold">{usd(a.net_value)}</div>
                      <div className={`text-[11px] ${a.cash < 0 ? 'text-neg' : 'text-muted'}`}>
                        Eq {usd(a.equities)} · {a.cash < 0 ? 'Margin' : 'Cash'} {usd(a.cash)}
                      </div>
                    </td>
                    <td className="td">
                      <div className={`font-semibold ${tone(a.unrealized_gl)}`}>{usd(a.unrealized_gl, { sign: true })}</div>
                      <div className={`text-[11px] ${tone(a.unrealized_gl)}`}>{pct(a.unrealized_pct, { sign: true })}</div>
                    </td>
                    <td className="td hidden lg:table-cell"><AllocBar eq={a.equities} cash={a.cash} margin={a.margin_debit} /></td>
                    <td className="td hidden sm:table-cell">{a.lot_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((a) => (
            <button key={a.account.id} onClick={() => setOpen(a.account.id)} className="card p-4 text-left transition-shadow hover:shadow-md">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">{a.account.name}</p>
                  <p className="mt-0.5 text-[11px] text-muted">{ownerLabel(a.account.owner)} · {a.account.category}</p>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1"><Flags a={a} /></div>
              </div>
              <p className="mt-3 text-xl font-extrabold">{usd(a.net_value)}</p>
              <p className="text-[11px] text-muted">Equities {usd(a.equities, { dp: 0 })} · <span className={a.cash < 0 ? 'text-neg' : ''}>{a.cash < 0 ? 'Margin' : 'Cash'} {usd(a.cash, { dp: 0 })}</span></p>
              <div className="mt-3"><AllocBar eq={a.equities} cash={a.cash} margin={a.margin_debit} /></div>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className="text-muted">{a.lot_count} lots</span>
                <span className={`font-semibold ${tone(a.unrealized_gl)}`}>{usd(a.unrealized_gl, { sign: true })} ({pct(a.unrealized_pct, { sign: true })})</span>
              </div>
            </button>
          ))}
        </div>
      )}
      <AccountDrawer accountId={open} onClose={() => setOpen(null)} />
    </>
  );
}
