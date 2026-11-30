/**
 * components/TaxSection.tsx — Section B "Tax Harvesting & YTD Trades": summary tiles, TLH scanner
 * with cross-account 30-day wash-sale warnings, and the YTD realized disposals ledger.
 */
import { useMemo } from 'react';
import { buildTaxableLotsCsv, matchesFilter, summarize } from '@contra/core';
import { useContra } from '../db/store';
import { downloadBytes, fmtDate, pct, shares, tone, usd } from '../lib/format';
import { ownerLabel } from '../lib/labels';
import { washText } from './AccountDrawer';
import { IconAlert, IconIngest } from './icons';
import { Badge, Button, Card, Empty } from './ui';

function Tile({ label, value, cls = '', sub }: { label: string; value: string; cls?: string; sub?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-xl font-bold ${cls}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </Card>
  );
}

export function TaxSection() {
  const { model, filter, notify } = useContra();
  const s = useMemo(() => summarize(model, filter), [model, filter]);
  const acct = useMemo(() => new Map(model.accounts.map((a) => [a.id, a] as const)), [model]);
  const visible = (id: string) => {
    const a = acct.get(id);
    return !!a && matchesFilter(filter, a);
  };
  const tlh = model.tlhCandidates.filter((l) => visible(l.account_id));
  const taxableLotsCount = useMemo(
    () => model.lots.filter((l) => { const a = acct.get(l.account_id); return !!a && a.tax_treatment === 'TAXABLE' && matchesFilter(filter, a); }).length,
    [model.lots, acct, filter],
  );
  const disposals = model.ytdDisposals.filter((d) => visible(d.account_id)).sort((a, b) => b.sell_date.localeCompare(a.sell_date) || b.id - a.id);
  const realizedWash = model.washFlags.filter((f) => f.kind === 'REALIZED' && visible(f.account_id) && f.ref_date >= `${model.asOf.slice(0, 4)}-01-01`);
  const warnings = model.state.warnings;
  const totals = disposals.reduce((t, d) => ({ p: t.p + d.proceeds_total, c: t.c + d.cost_basis_total, g: t.g + d.realized_gl }), { p: 0, c: 0, g: 0 });

  const exportTaxableCsv = () => {
    const { csv, lotCount, accountCount } = buildTaxableLotsCsv(model, filter);
    const slug = filter.owner === 'ALL' ? 'household' : filter.owner.toLowerCase();
    const filename = `contra-taxable-lots-${slug}-${model.asOf}.csv`;
    downloadBytes(filename, csv, 'text/csv;charset=utf-8');
    notify(`Exported ${lotCount} taxable lot${lotCount === 1 ? '' : 's'} (${accountCount} account${accountCount === 1 ? '' : 's'}) with LLM instructions`);
  };

  return (
    <div className="space-y-4 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-white px-4 py-3">
        <div>
          <p className="text-xs font-bold text-ink">AI Tax-Lot Analysis Export</p>
          <p className="text-[11px] text-muted">
            Downloads all {taxableLotsCount} open taxable lot{taxableLotsCount === 1 ? '' : 's'} with embedded LLM instructions at the top — just upload the CSV with zero typing.
          </p>
        </div>
        <Button variant="primary" size="sm" disabled={taxableLotsCount === 0} onClick={exportTaxableCsv}>
          <IconIngest className="h-3.5 w-3.5" />
          Export Taxable Lots CSV (for LLM)
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Short-Term Realized" value={usd(s.realized_st, { sign: true })} cls={tone(s.realized_st)} sub="Held ≤ 365 days" />
        <Tile label="Long-Term Realized" value={usd(s.realized_lt, { sign: true })} cls={tone(s.realized_lt)} sub="Held > 365 days" />
        <Tile label="Net YTD Realized" value={usd(s.realized_net, { sign: true })} cls={tone(s.realized_net)} sub={s.wash_disallowed < 0 ? `${usd(s.wash_disallowed)} flagged as wash sales` : `Tax year ${model.asOf.slice(0, 4)}`} />
        <Tile label="Unrealized Taxable Losses" value={usd(s.tlh_unrealized_loss)} cls={tone(s.tlh_unrealized_loss)} sub={`${s.tlh_count} harvestable lot${s.tlh_count === 1 ? '' : 's'}`} />
      </div>

      {warnings.length > 0 && (
        <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800" role="alert">
          <IconAlert className="mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">{warnings.length} ledger warning{warnings.length === 1 ? '' : 's'} — no matching lot found, so no cost basis was invented</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            <p className="mt-1">Add the missing opening lot (Ingest → Holdings Baseline) to realize these sales.</p>
          </div>
        </div>
      )}

      {realizedWash.length > 0 && (
        <div className="flex gap-3 rounded-xl border border-red-200 bg-red-50/60 p-3.5 text-xs text-neg" role="alert">
          <IconAlert className="mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">{realizedWash.length} realized loss{realizedWash.length === 1 ? '' : 'es'} flagged as potential wash sale{realizedWash.length === 1 ? '' : 's'}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {realizedWash.map((f) => {
                const r = f.replacements[0];
                return <li key={f.ref_id}>{acct.get(f.account_id)?.owner} sold {f.ticker} at a loss ({usd(f.loss)}) on {fmtDate(f.ref_date, true)} · {r.owner} {r.tx_type === 'DRIP' ? 'DRIP' : 'bought'} {shares(r.shares)} sh on {fmtDate(r.tx_date, true)}</li>;
              })}
            </ul>
          </div>
        </div>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <h3 className="text-sm font-bold">Tax-Loss Harvesting Scanner</h3>
            <p className="text-xs text-muted">Non-Retirement open lots with unrealized losses · wash-sale check across all household accounts (±30 days)</p>
          </div>
          <Badge tone="amber">{tlh.length} candidate{tlh.length === 1 ? '' : 's'}</Badge>
        </div>
        {tlh.length === 0 ? (
          <Empty>No harvestable losses in this filter.</Empty>
        ) : (
          <div className="scroll-x">
            <table className="w-full min-w-[920px] border-collapse">
              <thead className="bg-slate-50/70">
                <tr>{['Ticker', 'Account', 'Purchased', 'Held', 'Shares', 'Cost/Sh', 'Price', 'Unrealized Loss', 'Wash-Sale Check'].map((h) => <th key={h} className="th">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tlh.map((l) => (
                  <tr key={l.id} className="align-top">
                    <td className="td font-bold">{l.ticker}</td>
                    <td className="td"><div className="font-medium">{l.account_name}</div><div className="text-[11px] text-muted">{ownerLabel(l.owner)}</div></td>
                    <td className="td">{fmtDate(l.open_date)}</td>
                    <td className="td"><Badge tone={l.term === 'LONG' ? 'pos' : 'amber'}>{l.term === 'LONG' ? 'LT' : 'ST'}</Badge> <span className="text-[11px] text-muted">{l.days_held}d</span></td>
                    <td className="td">{shares(l.remaining_shares)}</td>
                    <td className="td">{usd(l.cost_basis_per_share)}</td>
                    <td className="td">{usd(l.price)}</td>
                    <td className="td font-semibold text-neg">{usd(l.unrealized_gl)} <span className="text-[11px] font-medium">{pct(l.unrealized_pct)}</span></td>
                    <td className="max-w-[300px] whitespace-normal px-3 py-2.5 text-xs">
                      {l.wash_sale_risk ? (
                        <>
                          <Badge tone="neg">Wash-Sale Risk</Badge>
                          <p className="mt-1 text-neg">{washText(l)}</p>
                        </>
                      ) : (
                        <Badge tone="pos">Clear to harvest</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div>
            <h3 className="text-sm font-bold">YTD Realized Disposals</h3>
            <p className="text-xs text-muted">Lot-level sales from {model.asOf.slice(0, 4)}-01-01 · derived by replaying the ledger</p>
          </div>
          <span className="text-xs text-muted">{disposals.length} lot disposal{disposals.length === 1 ? '' : 's'}</span>
        </div>
        {disposals.length === 0 ? (
          <Empty>No realized sales in this filter yet.</Empty>
        ) : (
          <div className="scroll-x">
            <table className="w-full min-w-[900px] border-collapse">
              <thead className="bg-slate-50/70">
                <tr>{['Sold', 'Account', 'Ticker', 'Shares', 'Acquired', 'Term', 'Proceeds', 'Cost Basis', 'Realized G/L', ''].map((h, i) => <th key={i} className="th">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {disposals.map((d) => (
                  <tr key={d.id}>
                    <td className="td">{fmtDate(d.sell_date)}</td>
                    <td className="td">{acct.get(d.account_id)?.name}</td>
                    <td className="td font-bold">{d.ticker}</td>
                    <td className="td">{shares(d.shares_sold)}</td>
                    <td className="td text-muted">{fmtDate(d.open_date)}</td>
                    <td className="td"><Badge tone={d.holding_term === 'LONG' ? 'pos' : 'amber'}>{d.holding_term === 'LONG' ? 'Long-Term' : 'Short-Term'}</Badge></td>
                    <td className="td">{usd(d.proceeds_total)}</td>
                    <td className="td">{usd(d.cost_basis_total)}</td>
                    <td className={`td font-semibold ${tone(d.realized_gl)}`}>{usd(d.realized_gl, { sign: true })}</td>
                    <td className="td">{d.is_wash_sale && <Badge tone="neg" title="Same-ticker purchase within ±30 days in a household account">Wash sale</Badge>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line bg-slate-50/70">
                <tr>
                  <td className="td font-bold" colSpan={6}>Total</td>
                  <td className="td font-bold">{usd(totals.p)}</td>
                  <td className="td font-bold">{usd(totals.c)}</td>
                  <td className={`td font-bold ${tone(totals.g)}`}>{usd(totals.g, { sign: true })}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
