/**
 * components/KpiGrid.tsx — Asymmetric KPI grid: hero Total Portfolio Value card (sparkline,
 * Since-Last-Snapshot delta, Tax-Free / Pre-Tax / Taxable breakup, Unrealized Equity G/L)
 * + 3 compact cards on the right (Est. CA Year-End Tax, Cash/Margin, YTD Realized).
 */
import { useMemo } from 'react';
import { buildHistory, estimateCaTaxLiability, lastSnapshotDelta, summarize, taxTreatmentBreakdown } from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate, pct, tone, usd } from '../lib/format';
import { TAX_COLOR, TAX_DESC, TAX_LABEL } from '../lib/labels';
import { Sparkline } from './charts/Sparkline';
import { IconRefresh } from './icons';
import { Badge, Card } from './ui';

function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{children}</p>;
}

export function KpiGrid() {
  const { model, filter, data, asOf, priceRefresh, actions } = useContra();
  const s = useMemo(() => summarize(model, filter), [model, filter]);
  const taxEst = useMemo(() => estimateCaTaxLiability(model, data.transactions, filter), [model, data.transactions, filter]);
  const taxSlices = useMemo(() => taxTreatmentBreakdown(model, filter), [model, filter]);
  const delta = useMemo(() => lastSnapshotDelta(data.snapshots, filter, s.net_value, asOf), [data.snapshots, filter, s.net_value, asOf]);
  const spark = useMemo(
    () => buildHistory(data.snapshots, filter, { asOf, cash: s.cash, equities: s.equities }, 'ALL').map((p) => p.value),
    [data.snapshots, filter, asOf, s.cash, s.equities],
  );
  const marginAccts = model.accounts.filter((a) => (model.state.cashByAccount[a.id] ?? 0) < 0 && (filter.owner === 'ALL' || a.owner === filter.owner) && (filter.category === 'ALL' || a.category === filter.category)).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
      <Card className="flex flex-col justify-between gap-4 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Label>Total Portfolio Value</Label>
              <button
                type="button"
                aria-label="Refresh live prices"
                title={
                  priceRefresh.loading && priceRefresh.progress
                    ? `Updating ${priceRefresh.progress.done}/${priceRefresh.progress.total}…`
                    : priceRefresh.hasApiKey
                      ? `Refresh live prices${priceRefresh.autoIntervalMin > 0 ? ` (auto every ${priceRefresh.autoIntervalMin}m)` : ''}`
                      : 'Add a Finnhub API key in Settings to enable 1-click live price refresh'
                }
                disabled={priceRefresh.loading}
                onClick={() => void actions.refreshLivePrices()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-slate-100 hover:text-primary disabled:opacity-60"
              >
                <IconRefresh width={13} height={13} className={priceRefresh.loading ? 'animate-spin text-primary' : ''} />
                {priceRefresh.loading && priceRefresh.progress ? (
                  <span className="text-primary">{priceRefresh.progress.done}/{priceRefresh.progress.total}</span>
                ) : priceRefresh.lastRefreshedAt ? (
                  <span>{priceRefresh.lastRefreshedAt}</span>
                ) : null}
              </button>
            </div>
            <p className="mt-1.5 text-[34px] font-extrabold leading-none tracking-tight sm:text-[42px]" data-testid="total-value">{usd(s.net_value)}</p>
            <p className={`mt-2 text-[13px] font-semibold ${delta ? tone(delta.delta) : 'text-muted'}`}>
              {delta ? (
                <>
                  {usd(delta.delta, { sign: true })} <span className="font-medium">({pct(delta.pct, { sign: true })})</span>{' '}
                  <span className="font-medium text-muted">Since Last Snapshot · {fmtDate(delta.date, true)}</span>
                </>
              ) : (
                <span className="font-medium">No earlier snapshot yet — press Snapshot to start tracking</span>
              )}
            </p>
          </div>
          <div className="hidden shrink-0 pt-1 min-[400px]:block">
            <Sparkline values={spark} />
          </div>
        </div>

        {/* Tax-Treatment Breakup */}
        <div className="space-y-2.5 border-t border-line pt-3.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label="Tax treatment breakup">
            {taxSlices.map((sl) =>
              sl.share > 0 ? (
                <div
                  key={sl.treatment}
                  title={`${TAX_LABEL[sl.treatment]}: ${usd(sl.net)} (${pct(sl.share, { dp: 1 })})`}
                  style={{ width: `${sl.share}%`, background: TAX_COLOR[sl.treatment] }}
                  className="h-full border-r border-white/70 last:border-r-0"
                />
              ) : null,
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {taxSlices.map((sl) => (
              <div key={sl.treatment} className="min-w-0" title={TAX_DESC[sl.treatment]}>
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: TAX_COLOR[sl.treatment] }} />
                  <span className="truncate text-[11px] font-semibold text-muted">{TAX_LABEL[sl.treatment]}</span>
                </div>
                <p className="mt-0.5 truncate text-[13px] font-bold sm:text-sm">{usd(sl.net, { dp: 0 })}</p>
                <p className="text-[11px] text-muted">{pct(sl.share, { dp: 1 })}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-t border-line pt-3.5">
          <div>
            <Label>Unrealized Equity G/L</Label>
            <p className={`mt-1 text-lg font-bold ${tone(s.unrealized_gl)}`}>{usd(s.unrealized_gl, { sign: true })}</p>
            <p className={`text-xs font-semibold ${tone(s.unrealized_gl)}`}>{pct(s.unrealized_pct, { sign: true })}</p>
          </div>
          <div>
            <Label>Accounts · Open Lots</Label>
            <p className="mt-1 text-lg font-bold">{s.account_count} <span className="text-muted">·</span> {s.lot_count}</p>
            <p className="text-xs text-muted">in current filter</p>
          </div>
        </div>
      </Card>

      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
        <Card className="p-4">
          <div
            title={`California >$1M W-2 estimate (Taxable accounts only):\n• ST Gains & Interest: 54.1% (37% Fed + 3.8% NIIT + 13.3% CA)\n• LT Gains & Qual. Div: 37.1% (20% Fed + 3.8% NIIT + 13.3% CA)\n• Net Cap Loss Offset: capped at $3,000/yr at 50.3% (37% Fed + 13.3% CA)\n• Wash-sale disallowed losses excluded (${usd(taxEst.wash_disallowed)})`}
          >
            <div className="flex items-center justify-between gap-2">
              <Label>Est. {taxEst.year} Tax (Taxable)</Label>
              <Badge tone="indigo">CA · &gt;$1M W2</Badge>
            </div>
            <p className={`mt-1 text-xl font-bold ${taxEst.total_tax > 0 ? 'text-neg' : taxEst.total_tax < 0 ? 'text-pos' : ''}`}>
              {taxEst.total_tax < 0 ? usd(taxEst.total_tax, { sign: true }) : usd(taxEst.total_tax)}
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Gains tax <span className={taxEst.cap_gains_tax > 0 ? 'text-neg' : taxEst.cap_gains_tax < 0 ? 'text-pos' : ''}>{usd(taxEst.cap_gains_tax, { sign: taxEst.cap_gains_tax < 0 })}</span>
              {' · '}Div/Int tax {usd(taxEst.div_int_tax)}
              {taxEst.qualified_dividends + taxEst.ordinary_interest > 0
                ? ` (on ${usd(taxEst.qualified_dividends + taxEst.ordinary_interest)})`
                : ''}
              {taxEst.loss_carryforward > 0 ? ` · ${usd(taxEst.loss_carryforward)} carryfwd` : ''}
            </p>
          </div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2">
            <Label>Cash / Margin Balance</Label>
            {s.cash < 0 && <Badge tone="neg">Margin debit</Badge>}
          </div>
          <p className={`mt-1 text-xl font-bold ${s.cash < 0 ? 'text-neg' : ''}`}>{usd(s.cash)}</p>
          <p className="mt-0.5 text-xs text-muted">
            {s.margin_debit > 0
              ? `${marginAccts} account${marginAccts === 1 ? '' : 's'} on margin · ${usd(s.margin_debit)} borrowed, deducted from net value`
              : 'Settled cash across accounts'}
          </p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2">
            <Label>YTD Realized G/L</Label>
            {s.tlh_count > 0 && <Badge tone="amber" title={`${s.tlh_count} Non-Retirement lots with unrealized losses`}>{s.tlh_count} TLH</Badge>}
          </div>
          <p className={`mt-1 text-xl font-bold ${tone(s.realized_net)}`}>{usd(s.realized_net, { sign: true })}</p>
          <p className="mt-0.5 text-xs text-muted">
            ST <span className={tone(s.realized_st)}>{usd(s.realized_st, { sign: true })}</span> · LT{' '}
            <span className={tone(s.realized_lt)}>{usd(s.realized_lt, { sign: true })}</span>
          </p>
        </Card>
      </div>
    </div>
  );
}
