/**
 * components/EquitiesSection.tsx — Top-level Equities View: equity concentration donut chart,
 * sortable table aggregated across all filtered accounts, and a slide-over ticker drawer showing
 * per-account holdings, gain/loss, tax treatment (Tax-Free / Pre-Tax / Taxable), and tax lots.
 */
import { useMemo, useState } from 'react';
import { summarizeEquities, TAX_TREATMENTS, type EquitySummary } from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate, pct, shares, tone, usd } from '../lib/format';
import { CATEGORY_TONE, ownerLabel, TAX_COLOR, TAX_DESC, TAX_LABEL, TAX_TONE } from '../lib/labels';
import { AccountDrawer, washText } from './AccountDrawer';
import { IconSort } from './icons';
import { Badge, Card, Drawer, Empty } from './ui';

type SortKey = 'ticker' | 'account_count' | 'shares' | 'price' | 'market_value' | 'weight' | 'unrealized_gl';

const PALETTE = [
  '#5145E9', // Primary Indigo
  '#0EA5A4', // Teal
  '#2CB8EF', // Cash Blue
  '#059669', // Emerald
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#8B5CF6', // Violet
  '#94A3B8', // Slate ("Other")
];

const MAX_SLICES = 7;

function ConcentrationDonut({
  equities,
  onSelectTicker,
}: {
  equities: EquitySummary[];
  onSelectTicker: (ticker: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const total = equities.reduce((s, e) => s + Math.max(e.market_value, 0), 0);
  const slices = useMemo(() => {
    const top = equities.slice(0, MAX_SLICES).map((e, i) => ({
      key: e.ticker,
      label: e.ticker,
      value: Math.max(e.market_value, 0),
      weight: e.weight,
      color: PALETTE[i % (PALETTE.length - 1)],
      clickable: true,
    }));
    if (equities.length > MAX_SLICES) {
      const rest = equities.slice(MAX_SLICES);
      const val = rest.reduce((s, e) => s + Math.max(e.market_value, 0), 0);
      top.push({
        key: '__other__',
        label: `Other (${rest.length})`,
        value: val,
        weight: total > 0 ? (val / total) * 100 : 0,
        color: PALETTE[PALETTE.length - 1],
        clickable: false,
      });
    }
    return top;
  }, [equities, total]);

  const top1 = equities[0];
  const top3Weight = equities.slice(0, 3).reduce((s, e) => s + e.weight, 0);
  const active = slices.find((s) => s.key === hover) ?? null;

  const R = 64;
  const C = 2 * Math.PI * R;
  let acc = 0;

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-bold tracking-tight">Equity Concentration</h3>
          <p className="text-xs text-muted">Aggregated across all accounts in the active filter · click any holding to drill down</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {top1 && (
            <Badge tone={top1.weight >= 25 ? 'amber' : 'indigo'}>
              Top holding: {top1.ticker} ({pct(top1.weight, { dp: 1 })})
            </Badge>
          )}
          {equities.length >= 3 && (
            <Badge tone="gray">Top 3: {pct(top3Weight, { dp: 1 })}</Badge>
          )}
          <Badge tone="gray">{equities.length} position{equities.length === 1 ? '' : 's'}</Badge>
        </div>
      </div>

      <div className="mt-4 flex flex-col items-center gap-6 md:flex-row md:items-center">
        <div className="relative shrink-0">
          <svg width="176" height="176" viewBox="0 0 176 176" role="img" aria-label="Equity concentration donut">
            <g transform="rotate(-90 88 88)">
              <circle cx="88" cy="88" r={R} fill="none" stroke="#EEF2F7" strokeWidth="22" />
              {total > 0 &&
                slices.map((sl) => {
                  const len = (sl.value / total) * C;
                  const gap = slices.length > 1 && len > 3 ? 2 : 0;
                  const isHov = hover === sl.key;
                  const el = (
                    <circle
                      key={sl.key}
                      cx="88"
                      cy="88"
                      r={R}
                      fill="none"
                      stroke={sl.color}
                      strokeWidth={isHov ? 26 : 22}
                      strokeDasharray={`${Math.max(len - gap, 0)} ${C}`}
                      strokeDashoffset={-acc}
                      opacity={hover && !isHov ? 0.45 : 1}
                      className={sl.clickable ? 'cursor-pointer transition-all duration-150' : 'transition-all duration-150'}
                      onMouseEnter={() => setHover(sl.key)}
                      onMouseLeave={() => setHover(null)}
                      onClick={() => sl.clickable && onSelectTicker(sl.key)}
                    />
                  );
                  acc += len;
                  return el;
                })}
            </g>
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
              {active ? active.label : 'Total Equities'}
            </span>
            <span className="mt-0.5 text-sm font-extrabold">
              {usd(active ? active.value : total, { dp: 0 })}
            </span>
            {active && <span className="text-[11px] font-semibold text-primary">{pct(active.weight, { dp: 1 })}</span>}
          </div>
        </div>

        <div className="grid w-full min-w-0 flex-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          {slices.map((sl) => (
            <button
              key={sl.key}
              type="button"
              disabled={!sl.clickable}
              onMouseEnter={() => setHover(sl.key)}
              onMouseLeave={() => setHover(null)}
              onClick={() => sl.clickable && onSelectTicker(sl.key)}
              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors ${
                sl.clickable ? 'hover:bg-indigo-50/50' : 'cursor-default'
              } ${hover === sl.key ? 'bg-indigo-50/60' : ''}`}
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: sl.color }} />
              <span className="min-w-0 flex-1 truncate font-bold">{sl.label}</span>
              <span className="font-semibold">{usd(sl.value, { dp: 0 })}</span>
              <span className="w-12 text-right text-xs text-muted">{pct(sl.weight, { dp: 1 })}</span>
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

export function EquitiesSection() {
  const { model, filter } = useContra();
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'market_value', dir: 'desc' });
  const [openTicker, setOpenTicker] = useState<string | null>(null);
  const [openAccountId, setOpenAccountId] = useState<string | null>(null);

  const equities = useMemo(() => summarizeEquities(model, filter), [model, filter]);

  const sorted = useMemo(() => {
    return [...equities].sort((x, y) => {
      const a = x[sort.key];
      const b = y[sort.key];
      const c = typeof a === 'string' ? a.localeCompare(b as string) : (a as number) - (b as number);
      return sort.dir === 'asc' ? c : -c;
    });
  }, [equities, sort]);

  const selected = useMemo(
    () => (openTicker ? equities.find((e) => e.ticker === openTicker) ?? null : null),
    [equities, openTicker],
  );

  const th = (key: SortKey, label: string, cls = '') => (
    <th className={`th ${cls}`} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-ink"
        onClick={() =>
          setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'ticker' ? 'asc' : 'desc' }))
        }
      >
        {label}
        <IconSort dir={sort.key === key ? sort.dir : null} />
      </button>
    </th>
  );

  return (
    <div className="space-y-4 pt-4">
      {equities.length === 0 ? (
        <Card><Empty>No equity holdings match this filter.</Empty></Card>
      ) : (
        <>
          <ConcentrationDonut equities={equities} onSelectTicker={setOpenTicker} />

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-xs text-muted">
                {equities.length} equit{equities.length === 1 ? 'y' : 'ies'} aggregated across accounts · click any row for per-account holdings &amp; tax breakdown
              </p>
            </div>
            <div className="scroll-x">
              <table className="w-full min-w-[760px] border-collapse">
                <thead className="border-b border-line bg-slate-50/70">
                  <tr>
                    {th('ticker', 'Ticker')}
                    {th('account_count', 'Accounts', 'hidden md:table-cell')}
                    {th('shares', 'Total Shares', 'hidden sm:table-cell')}
                    {th('price', 'Price / Avg Cost', 'hidden lg:table-cell')}
                    {th('market_value', 'Market Value')}
                    {th('weight', 'Weight')}
                    {th('unrealized_gl', 'Unrealized G/L')}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sorted.map((e) => (
                    <tr
                      key={e.ticker}
                      tabIndex={0}
                      onClick={() => setOpenTicker(e.ticker)}
                      onKeyDown={(ev) => ev.key === 'Enter' && setOpenTicker(e.ticker)}
                      className="cursor-pointer transition-colors hover:bg-indigo-50/40 focus-visible:bg-indigo-50/40"
                    >
                      <td className="td">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold">{e.ticker}</span>
                          {!e.has_price && <Badge tone="neg">No price</Badge>}
                          {e.tlh_count > 0 && <Badge tone="amber">TLH {e.tlh_count}</Badge>}
                          {e.wash_risk_count > 0 && <Badge tone="neg">Wash risk</Badge>}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted md:hidden">
                          {e.account_count} acct{e.account_count === 1 ? '' : 's'} · {shares(e.shares)} sh
                        </div>
                      </td>
                      <td className="td hidden md:table-cell">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-semibold">{e.account_count}</span>
                          <span className="text-[11px] text-muted">
                            ({[...new Set(e.accounts.map((a) => ownerLabel(a.account.owner)))].join(', ')})
                          </span>
                        </div>
                      </td>
                      <td className="td hidden sm:table-cell">{shares(e.shares)}</td>
                      <td className="td hidden lg:table-cell">
                        <div className="font-semibold">{e.has_price ? usd(e.price) : '—'}</div>
                        <div className="text-[11px] text-muted">Avg {usd(e.avg_cost)}</div>
                      </td>
                      <td className="td">
                        <div className="font-semibold">{usd(e.market_value)}</div>
                        <div className="text-[11px] text-muted">Cost {usd(e.cost_basis, { dp: 0 })}</div>
                      </td>
                      <td className="td">
                        <div className="w-28">
                          <div className="flex items-center justify-between text-xs font-semibold">
                            <span>{pct(e.weight, { dp: 1 })}</span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(e.weight, 100)}%` }} />
                          </div>
                        </div>
                      </td>
                      <td className="td">
                        <div className={`font-semibold ${tone(e.unrealized_gl)}`}>{usd(e.unrealized_gl, { sign: true })}</div>
                        <div className={`text-[11px] ${tone(e.unrealized_gl)}`}>{pct(e.unrealized_pct, { sign: true })}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <EquityDrawer
        equity={selected}
        onClose={() => setOpenTicker(null)}
        onOpenAccount={(id) => {
          setOpenTicker(null);
          setOpenAccountId(id);
        }}
      />
      <AccountDrawer accountId={openAccountId} onClose={() => setOpenAccountId(null)} />
    </div>
  );
}

function EquityDrawer({
  equity,
  onClose,
  onOpenAccount,
}: {
  equity: EquitySummary | null;
  onClose: () => void;
  onOpenAccount: (accountId: string) => void;
}) {
  return (
    <Drawer
      open={!!equity}
      onClose={onClose}
      title={equity ? equity.ticker : ''}
      subtitle={
        equity && (
          <>
            <Badge tone="indigo">{pct(equity.weight, { dp: 1 })} of equities</Badge>
            <Badge tone="gray">{equity.account_count} account{equity.account_count === 1 ? '' : 's'}</Badge>
            <Badge tone="gray">{equity.lot_count} lot{equity.lot_count === 1 ? '' : 's'}</Badge>
            {equity.has_price && equity.price_date ? (
              <span className="text-xs text-muted">Price {usd(equity.price)} ({fmtDate(equity.price_date, true)})</span>
            ) : (
              <Badge tone="neg">No market price loaded</Badge>
            )}
          </>
        )
      }
    >
      {equity && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Total Market Value" value={usd(equity.market_value)} sub={`${shares(equity.shares)} shares`} />
            <Stat label="Cost Basis" value={usd(equity.cost_basis)} sub={`Avg ${usd(equity.avg_cost)} / sh`} />
            <Stat
              label="Unrealized G/L"
              value={usd(equity.unrealized_gl, { sign: true })}
              cls={tone(equity.unrealized_gl)}
              sub={pct(equity.unrealized_pct, { sign: true })}
            />
            <div className="card p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Tax Breakdown</p>
              <div className="mt-1.5 space-y-1 text-xs">
                {TAX_TREATMENTS.map((t) => {
                  const v = equity.by_tax_treatment[t];
                  if (v <= 0) return null;
                  return (
                    <div key={t} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-muted">
                        <span className="h-2 w-2 rounded-full" style={{ background: TAX_COLOR[t] }} />
                        {TAX_LABEL[t]}
                      </span>
                      <span className="font-semibold">{usd(v, { dp: 0 })}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <h3 className="text-sm font-bold">Holdings by Account</h3>
                <p className="text-xs text-muted">Click any account to open its full account drawer</p>
              </div>
              <span className="text-xs text-muted">{equity.accounts.length} account{equity.accounts.length === 1 ? '' : 's'}</span>
            </div>
            <div className="scroll-x">
              <table className="w-full min-w-[780px] border-collapse">
                <thead className="bg-slate-50/70">
                  <tr>
                    {['Account', 'Tax Tag', 'Shares', 'Avg Cost', 'Market Value', 'Unrealized G/L', 'Flags'].map((h) => (
                      <th key={h} className="th">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {equity.accounts.map((a) => (
                    <tr
                      key={a.account.id}
                      tabIndex={0}
                      onClick={() => onOpenAccount(a.account.id)}
                      onKeyDown={(ev) => ev.key === 'Enter' && onOpenAccount(a.account.id)}
                      className="cursor-pointer transition-colors hover:bg-indigo-50/40"
                    >
                      <td className="td">
                        <div className="font-semibold">{a.account.name}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                          <span>{ownerLabel(a.account.owner)}</span>
                          <span>·</span>
                          <Badge tone={CATEGORY_TONE[a.account.category]}>{a.account.category}</Badge>
                        </div>
                      </td>
                      <td className="td">
                        <Badge tone={TAX_TONE[a.account.tax_treatment]} title={TAX_DESC[a.account.tax_treatment]}>
                          {TAX_LABEL[a.account.tax_treatment]}
                        </Badge>
                      </td>
                      <td className="td">{shares(a.shares)}</td>
                      <td className="td">{usd(a.avg_cost)}</td>
                      <td className="td">
                        <div className="font-semibold">{usd(a.market_value)}</div>
                        <div className="text-[11px] text-muted">{pct(a.share_of_ticker, { dp: 1 })} of {equity.ticker}</div>
                      </td>
                      <td className={`td font-semibold ${tone(a.unrealized_gl)}`}>
                        <div>{usd(a.unrealized_gl, { sign: true })}</div>
                        <div className="text-[11px] font-medium">{pct(a.unrealized_pct, { sign: true })}</div>
                      </td>
                      <td className="td">
                        <div className="flex gap-1">
                          {a.tlh_count > 0 && <Badge tone="amber">TLH {a.tlh_count}</Badge>}
                          {a.wash_risk_count > 0 && <Badge tone="neg">Wash risk</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="text-sm font-bold">All Open Tax Lots ({equity.lots.length})</h3>
            </div>
            <div className="scroll-x">
              <table className="w-full min-w-[820px] border-collapse">
                <thead className="bg-slate-50/70">
                  <tr>
                    {['Account', 'Purchased', 'Shares', 'Held', 'Term', 'Cost/Sh', 'Market Value', 'Unrealized G/L', 'Flags'].map((h) => (
                      <th key={h} className="th">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {equity.lots.map((l) => (
                    <tr key={l.id}>
                      <td className="td">
                        <div className="font-medium">{l.account_name}</div>
                        <div className="text-[11px] text-muted">{ownerLabel(l.owner)}</div>
                      </td>
                      <td className="td">{fmtDate(l.open_date)}</td>
                      <td className="td">{shares(l.remaining_shares)}</td>
                      <td className="td">{l.days_held.toLocaleString()}d</td>
                      <td className="td"><Badge tone={l.term === 'LONG' ? 'pos' : 'amber'}>{l.term === 'LONG' ? 'Long-Term' : 'Short-Term'}</Badge></td>
                      <td className="td">
                        {l.cost_basis_per_share <= 0 ? (
                          <Badge tone="neg" title="Missing cost basis (e.g. ACAT transfer) — fix in Actions tab">$0.00 · Missing</Badge>
                        ) : (
                          usd(l.cost_basis_per_share)
                        )}
                      </td>
                      <td className="td font-semibold">{usd(l.market_value)}</td>
                      <td className={`td font-semibold ${tone(l.unrealized_gl)}`}>
                        {usd(l.unrealized_gl, { sign: true })} <span className="text-[11px] font-medium">{pct(l.unrealized_pct, { sign: true })}</span>
                      </td>
                      <td className="td">
                        <div className="flex gap-1">
                          {l.tlh_eligible && <Badge tone="amber">TLH</Badge>}
                          {l.wash_sale_risk && <Badge tone="neg" title={washText(l)}>Wash</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </Drawer>
  );
}

function Stat({ label, value, sub, cls = '' }: { label: string; value: string; sub?: string; cls?: string }) {
  return (
    <div className="card p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-lg font-bold ${cls}`}>{value}</p>
      {sub && <p className={`text-[11px] ${cls || 'text-muted'}`}>{sub}</p>}
    </div>
  );
}
