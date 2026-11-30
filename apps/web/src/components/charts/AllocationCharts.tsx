/**
 * components/charts/AllocationCharts.tsx — Asset Allocation donut (Equities vs Cash + category
 * breakdown) and Household Allocation horizontal stacked bars (dynamic household members).
 */
import { useMemo } from 'react';
import { CATEGORIES, categoryBreakdown, ownerBreakdown, summarize } from '@contra/core';
import { useContra } from '../../db/store';
import { pct, usd } from '../../lib/format';
import { CATEGORY_COLOR, ownerLabel } from '../../lib/labels';
import { Card, Empty } from '../ui';

const EQ = '#5145E9';
const CASH = '#2CB8EF';

export function AssetDonut() {
  const { model, filter } = useContra();
  const s = useMemo(() => summarize(model, filter), [model, filter]);
  const cats = useMemo(() => categoryBreakdown(model, filter), [model, filter]);
  const eq = Math.max(s.equities, 0);
  const cash = Math.max(s.cash, 0);
  const gross = eq + cash;
  const R = 56;
  const C = 2 * Math.PI * R;
  const segs = [
    { v: eq, color: EQ },
    { v: cash, color: CASH },
  ];
  let acc = 0;
  const catTotal = cats.reduce((t, c) => t + Math.max(c.net, 0), 0);

  return (
    <Card className="p-4 sm:p-5">
      <h3 className="text-[15px] font-bold tracking-tight">Asset Allocation</h3>
      <p className="text-xs text-muted">Equities vs cash, and where it sits</p>
      <div className="mt-4 flex flex-col items-center gap-5 sm:flex-row sm:items-start">
        <div className="relative shrink-0">
          <svg width="150" height="150" viewBox="0 0 150 150" role="img" aria-label="Asset allocation donut">
            <g transform="rotate(-90 75 75)">
              <circle cx="75" cy="75" r={R} fill="none" stroke="#EEF2F7" strokeWidth="18" />
              {gross > 0 &&
                segs.map((sg, i) => {
                  const len = (sg.v / gross) * C;
                  const el = (
                    <circle key={i} cx="75" cy="75" r={R} fill="none" stroke={sg.color} strokeWidth="18" strokeDasharray={`${Math.max(len - (len > 0 && segs.filter((x) => x.v > 0).length > 1 ? 2 : 0), 0)} ${C}`} strokeDashoffset={-acc} />
                  );
                  acc += len;
                  return el;
                })}
            </g>
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Net value</span>
            <span className="text-sm font-extrabold">{usd(s.net_value, { dp: 0 })}</span>
          </div>
        </div>
        <div className="w-full min-w-0 flex-1 space-y-2.5 text-[13px]">
          <Row color={EQ} label="Equities" value={usd(s.equities, { dp: 0 })} share={gross ? (eq / gross) * 100 : 0} />
          <Row color={s.cash < 0 ? '#DC5656' : CASH} label={s.cash < 0 ? 'Margin debit (net)' : 'Cash'} value={usd(s.cash, { dp: 0 })} share={gross ? (cash / gross) * 100 : 0} neg={s.cash < 0} />
          <div className="border-t border-line pt-2.5">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">By category</p>
            {cats.length === 0 ? (
              <p className="text-xs text-muted">No holdings in this filter.</p>
            ) : (
              cats.map((c) => (
                <Row key={c.category} color={CATEGORY_COLOR[c.category]} label={c.category} value={usd(c.net, { dp: 0 })} share={catTotal ? (Math.max(c.net, 0) / catTotal) * 100 : 0} />
              ))
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

function Row({ color, label, value, share, neg }: { color: string; label: string; value: string; share: number; neg?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
      <span className="min-w-0 flex-1 truncate text-muted">{label}</span>
      <span className={`font-semibold ${neg ? 'text-neg' : ''}`}>{value}</span>
      <span className="w-12 text-right text-xs text-muted">{pct(share, { dp: 1 })}</span>
    </div>
  );
}

export function HouseholdBars() {
  const { model, filter, owners: configuredOwners } = useContra();
  const owners = useMemo(() => ownerBreakdown(model, filter, configuredOwners), [model, filter, configuredOwners]);
  const max = Math.max(...owners.map((o) => Math.max(o.net, 0)), 1);
  const total = owners.reduce((t, o) => t + Math.max(o.net, 0), 0);
  const empty = owners.every((o) => o.net === 0 && o.equities === 0);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-bold tracking-tight">Household Allocation</h3>
          <p className="text-xs text-muted">Net value by owner, stacked by category</p>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {CATEGORIES.map((c) => (
            <span key={c} className="flex items-center gap-1.5 text-[11px] text-muted">
              <span className="h-2 w-2 rounded-sm" style={{ background: CATEGORY_COLOR[c] }} />
              {c}
            </span>
          ))}
        </div>
      </div>
      {empty ? (
        <Empty>No holdings in this filter.</Empty>
      ) : (
        <div className="mt-5 space-y-4">
          {owners.map((o) => {
            const sum = CATEGORIES.reduce((t, c) => t + Math.max(o.byCategory[c], 0), 0);
            return (
              <div key={o.owner}>
                <div className="mb-1.5 flex items-baseline justify-between text-[13px]">
                  <span className="font-semibold">{ownerLabel(o.owner)}</span>
                  <span>
                    <span className="font-semibold">{usd(o.net, { dp: 0 })}</span>
                    <span className="ml-2 text-xs text-muted">{pct(total ? (Math.max(o.net, 0) / total) * 100 : 0, { dp: 1 })}</span>
                  </span>
                </div>
                <div className="h-5 w-full overflow-hidden rounded-md bg-slate-100">
                  <div className="flex h-full" style={{ width: `${(Math.max(o.net, 0) / max) * 100}%` }}>
                    {CATEGORIES.map((c) => {
                      const v = Math.max(o.byCategory[c], 0);
                      if (!v || !sum) return null;
                      return <div key={c} title={`${c}: ${usd(v, { dp: 0 })}`} style={{ width: `${(v / sum) * 100}%`, background: CATEGORY_COLOR[c] }} className="h-full border-r border-white/70 last:border-r-0" />;
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
