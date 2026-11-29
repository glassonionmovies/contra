/**
 * components/CapitalFlowSection.tsx — Transaction-derived "Value Added / Capital Flow" view.
 * Never fabricates historical market prices: supports Weekly, Quarterly, and Yearly rollups,
 * bar/cumulative modes, year + quarter X-axis labels, and full-date hover tooltips.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildWeeklyCapitalFlow, FLOW_RANGES, round2, type FlowRange, type WeeklyFlowPoint } from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate, tone, usd, usdCompact } from '../lib/format';
import { Badge, Card, Empty, Segmented } from './ui';

const H = 260;
const PAD = { l: 60, r: 24, t: 18, b: 32 };

type Granularity = 'week' | 'quarter' | 'year';

interface FlowBucket extends Omit<WeeklyFlowPoint, 'week_start'> {
  key: string;
  date: string;
  quarterLabel: string;
  axisLabel: string;
  titleLabel: string;
}

function quarterOf(iso: string): { q: number; year: string; label: string } {
  const year = iso.slice(0, 4);
  const month = Number(iso.slice(5, 7));
  const q = Math.floor((month - 1) / 3) + 1;
  return { q, year, label: `Q${q} ${year}` };
}

function rollupBuckets(points: readonly WeeklyFlowPoint[], granularity: Granularity): FlowBucket[] {
  if (granularity === 'week') {
    return points.map((p) => {
      const q = quarterOf(p.week_start);
      return {
        ...p,
        key: p.week_start,
        date: p.week_start,
        quarterLabel: q.label,
        axisLabel: q.label,
        titleLabel: `Week of ${fmtDate(p.week_start)}`,
      };
    });
  }

  const map = new Map<string, FlowBucket>();
  for (const p of points) {
    const q = quarterOf(p.week_start);
    const key = granularity === 'quarter' ? `${q.year}-Q${q.q}` : q.year;
    const cur = map.get(key);
    if (!cur) {
      map.set(key, {
        key,
        date: p.week_start,
        quarterLabel: granularity === 'quarter' ? q.label : q.year,
        axisLabel: granularity === 'quarter' ? q.label : q.year,
        titleLabel: granularity === 'quarter' ? q.label : `Year ${q.year}`,
        net_contributions: p.net_contributions,
        buys: p.buys,
        sells: p.sells,
        dividends: p.dividends,
        fees_and_interest: p.fees_and_interest,
        net_added: p.net_added,
        cumulative_added: p.cumulative_added,
        tx_count: p.tx_count,
      });
    } else {
      cur.net_contributions = round2(cur.net_contributions + p.net_contributions);
      cur.buys = round2(cur.buys + p.buys);
      cur.sells = round2(cur.sells + p.sells);
      cur.dividends = round2(cur.dividends + p.dividends);
      cur.fees_and_interest = round2(cur.fees_and_interest + p.fees_and_interest);
      cur.net_added = round2(cur.net_added + p.net_added);
      cur.cumulative_added = p.cumulative_added;
      cur.tx_count += p.tx_count;
    }
  }
  return [...map.values()];
}

function Tile({ label, value, cls = '', sub }: { label: string; value: string; cls?: string; sub?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-xl font-bold ${cls}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </Card>
  );
}

export function CapitalFlowSection() {
  const { data, filter, asOf } = useContra();
  const [range, setRange] = useState<FlowRange>('YTD');
  const [granularity, setGranularity] = useState<Granularity>('week');
  const [chartMode, setChartMode] = useState<'weekly' | 'cumulative'>('weekly');
  const [includeOpening, setIncludeOpening] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setW(Math.max(280, el.clientWidth));
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { points: rawPoints, totals } = useMemo(
    () => buildWeeklyCapitalFlow(data.accounts, data.transactions, filter, range, asOf, includeOpening),
    [data.accounts, data.transactions, filter, range, asOf, includeOpening],
  );

  const buckets = useMemo(() => rollupBuckets(rawPoints, granularity), [rawPoints, granularity]);

  const geo = useMemo(() => {
    if (!buckets.length) return null;
    const iw = w - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;

    const vals = chartMode === 'weekly' ? buckets.map((p) => p.net_added) : buckets.map((p) => p.cumulative_added);
    let lo = Math.min(...vals, chartMode === 'weekly' ? 0 : Math.min(...vals));
    let hi = Math.max(...vals, chartMode === 'weekly' ? 0 : Math.max(...vals));
    if (hi - lo < 10) {
      lo -= 100;
      hi += 100;
    } else {
      const pad = (hi - lo) * 0.1;
      if (chartMode === 'weekly') {
        if (lo < 0) lo -= pad;
        if (hi > 0) hi += pad;
      } else {
        lo -= pad;
        hi += pad;
      }
    }

    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
    const zeroY = y(0);
    const step = iw / Math.max(buckets.length, 1);
    const barW = Math.max(3, Math.min(34, step * 0.68));
    const x = (i: number) => PAD.l + step * i + step / 2;
    const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
    const maxLabels = Math.min(buckets.length, w < 520 ? 4 : 6);
    const xLabels: number[] = [];
    if (buckets.length <= maxLabels) {
      for (let i = 0; i < buckets.length; i++) xLabels.push(i);
    } else {
      for (let k = 0; k < maxLabels; k++) {
        xLabels.push(Math.round((k * (buckets.length - 1)) / (maxLabels - 1)));
      }
    }

    return { y, zeroY, x, barW, ticks, xLabels: [...new Set(xLabels)], base: PAD.t + ih };
  }, [buckets, w, chartMode]);

  const onMove = (clientX: number, rect: DOMRect) => {
    if (!geo || !buckets.length) return;
    const px = clientX - rect.left;
    let best = 0;
    buckets.forEach((_, i) => {
      if (Math.abs(geo.x(i) - px) < Math.abs(geo.x(best) - px)) best = i;
    });
    setHover(best);
  };

  const hp = hover !== null ? buckets[hover] : null;
  const linePath =
    geo && chartMode === 'cumulative'
      ? buckets.map((p, i) => `${i ? 'L' : 'M'}${geo.x(i).toFixed(1)},${geo.y(p.cumulative_added).toFixed(1)}`).join(' ')
      : '';
  const areaPath =
    geo && chartMode === 'cumulative' && buckets.length > 1
      ? `${linePath} L${geo.x(buckets.length - 1)},${geo.base} L${geo.x(0)},${geo.base} Z`
      : '';

  const periodWord = granularity === 'week' ? 'week' : granularity === 'quarter' ? 'quarter' : 'year';

  return (
    <div className="space-y-4 pt-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label={`Net Value Added (${range})`}
          value={usd(totals.net_added, { sign: true })}
          cls={tone(totals.net_added)}
          sub="Contributions + dividends − fees"
        />
        <Tile
          label="Net Contributions"
          value={usd(totals.net_contributions, { sign: true })}
          cls={tone(totals.net_contributions)}
          sub={`${buckets.length} active ${periodWord}${buckets.length === 1 ? '' : 's'}`}
        />
        <Tile
          label="Equities Bought / Sold"
          value={usd(totals.buys)}
          sub={`Sold ${usd(totals.sells)}`}
        />
        <Tile
          label="Dividends & Fees"
          value={usd(totals.dividends, { sign: true })}
          cls={tone(totals.dividends)}
          sub={`Fees & margin int. ${usd(totals.fees_and_interest)}`}
        />
      </div>

      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-bold tracking-tight">Value Added (Transaction-Based)</h3>
            <p className="text-xs text-muted">
              Derived strictly from transaction dates — no estimated historical stock prices
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-primary"
                checked={includeOpening}
                onChange={(e) => setIncludeOpening(e.target.checked)}
              />
              Opening baselines
            </label>
            <Segmented
              label="Granularity"
              value={granularity}
              onChange={(g) => {
                setGranularity(g);
                setHover(null);
              }}
              options={[
                { value: 'week', label: 'Weekly' },
                { value: 'quarter', label: 'Quarterly' },
                { value: 'year', label: 'Yearly' },
              ]}
            />
            <Segmented
              label="Chart mode"
              value={chartMode}
              onChange={setChartMode}
              options={[
                { value: 'weekly', label: 'Bars' },
                { value: 'cumulative', label: 'Cumulative' },
              ]}
            />
            <Segmented
              label="Flow range"
              value={range}
              onChange={(r) => {
                setRange(r);
                setHover(null);
              }}
              options={FLOW_RANGES.map((r) => ({ value: r, label: r }))}
            />
          </div>
        </div>

        {buckets.length === 0 || !geo ? (
          <Empty>No transactions in this range and filter.</Empty>
        ) : (
          <div ref={wrap} className="relative mt-4 select-none" style={{ height: H }}>
            <svg
              width={w}
              height={H}
              role="img"
              aria-label="Value added chart"
              className="touch-pan-y"
              onMouseMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
              onTouchMove={(e) => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
              onMouseLeave={() => setHover(null)}
            >
              <defs>
                <linearGradient id="flow-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#5145E9" stopOpacity="0.2" />
                  <stop offset="1" stopColor="#5145E9" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              {geo.ticks.map((t) => (
                <g key={t}>
                  <line x1={PAD.l} x2={w - PAD.r} y1={geo.y(t)} y2={geo.y(t)} stroke="#E2E8F0" strokeDasharray="3 4" />
                  <text x={PAD.l - 8} y={geo.y(t) + 4} textAnchor="end" fontSize="11" fill="#64748B">{usdCompact(t)}</text>
                </g>
              ))}
              {chartMode === 'weekly' ? (
                <>
                  <line x1={PAD.l} x2={w - PAD.r} y1={geo.zeroY} y2={geo.zeroY} stroke="#94A3B8" strokeWidth="1" />
                  {buckets.map((p, i) => {
                    const cx = geo.x(i);
                    const vy = geo.y(p.net_added);
                    const top = Math.min(vy, geo.zeroY);
                    const h = Math.max(Math.abs(vy - geo.zeroY), 1.5);
                    const pos = p.net_added >= 0;
                    return (
                      <rect
                        key={p.key}
                        x={cx - geo.barW / 2}
                        y={top}
                        width={geo.barW}
                        height={h}
                        rx={2}
                        fill={pos ? '#059669' : '#DC5656'}
                        opacity={hover === null || hover === i ? 0.9 : 0.35}
                      />
                    );
                  })}
                </>
              ) : (
                <>
                  {areaPath && <path d={areaPath} fill="url(#flow-fill)" />}
                  {linePath && <path d={linePath} fill="none" stroke="#5145E9" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" />}
                  {buckets.length <= 50 &&
                    buckets.map((p, i) => (
                      <circle
                        key={p.key}
                        cx={geo.x(i)}
                        cy={geo.y(p.cumulative_added)}
                        r={hover === i ? 5 : 2.5}
                        fill={hover === i ? '#5145E9' : '#fff'}
                        stroke="#5145E9"
                        strokeWidth="1.75"
                      />
                    ))}
                  {hover !== null && buckets.length > 50 && (
                    <circle
                      cx={geo.x(hover)}
                      cy={geo.y(buckets[hover].cumulative_added)}
                      r={5}
                      fill="#5145E9"
                      stroke="#fff"
                      strokeWidth="2"
                      pointerEvents="none"
                    />
                  )}
                </>
              )}
              {geo.xLabels.map((i) => (
                <text
                  key={i}
                  x={geo.x(i)}
                  y={H - 8}
                  fontSize="11"
                  fill="#64748B"
                  textAnchor={i === 0 && buckets.length > 1 ? 'start' : i === buckets.length - 1 && buckets.length > 1 ? 'end' : 'middle'}
                >
                  {buckets[i].axisLabel}
                </text>
              ))}
              {hover !== null && (
                <line
                  x1={geo.x(hover)}
                  x2={geo.x(hover)}
                  y1={PAD.t}
                  y2={geo.base}
                  stroke="#5145E9"
                  strokeOpacity="0.3"
                  pointerEvents="none"
                />
              )}
            </svg>

            {hp && hover !== null && (
              <div
                className="pointer-events-none absolute z-10 w-56 rounded-lg border border-line bg-white p-2.5 text-xs shadow-lg"
                style={{ left: Math.min(Math.max(geo.x(hover) - 112, 4), w - 232), top: 6 }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-bold">{hp.titleLabel}</span>
                  <Badge tone="gray">{hp.tx_count} tx</Badge>
                </div>
                {granularity === 'week' && (
                  <p className="mt-0.5 text-[11px] font-semibold text-primary">{hp.quarterLabel}</p>
                )}
                <p className={`mt-1 text-sm font-bold ${tone(hp.net_added)}`}>
                  Net added {usd(hp.net_added, { sign: true })}
                </p>
                <p className="text-muted">Cumulative {usd(hp.cumulative_added)}</p>
                <div className="mt-1 space-y-0.5 border-t border-line pt-1 text-[11px] text-muted">
                  <p>Contributions: {usd(hp.net_contributions, { sign: true })}</p>
                  {hp.buys > 0 && <p>Buys: {usd(hp.buys)}</p>}
                  {hp.sells > 0 && <p>Sells: {usd(hp.sells)}</p>}
                  {hp.dividends > 0 && <p>Dividends: {usd(hp.dividends, { sign: true })}</p>}
                  {hp.fees_and_interest < 0 && <p>Fees/Margin: {usd(hp.fees_and_interest)}</p>}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {buckets.length > 0 && (
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h3 className="text-sm font-bold">
              {granularity === 'week' ? 'Weekly' : granularity === 'quarter' ? 'Quarterly' : 'Yearly'} Breakdown
            </h3>
            <span className="text-xs text-muted">{buckets.length} {periodWord}{buckets.length === 1 ? '' : 's'} (newest first)</span>
          </div>
          <div className="scroll-x max-h-96 overflow-y-auto">
            <table className="w-full min-w-[820px] border-collapse">
              <thead className="sticky top-0 bg-slate-50">
                <tr>
                  {[
                    granularity === 'week' ? 'Week Of' : granularity === 'quarter' ? 'Quarter' : 'Year',
                    ...(granularity === 'week' ? ['Quarter'] : []),
                    'Txns',
                    'Contributions',
                    'Buys',
                    'Sells',
                    'Dividends',
                    'Fees / Margin',
                    'Net Added',
                    'Cumulative',
                  ].map((h) => (
                    <th key={h} className="th">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {[...buckets].reverse().map((p) => (
                  <tr key={p.key}>
                    <td className="td font-medium">{granularity === 'week' ? fmtDate(p.date) : p.axisLabel}</td>
                    {granularity === 'week' && <td className="td"><Badge tone="indigo">{p.quarterLabel}</Badge></td>}
                    <td className="td text-muted">{p.tx_count}</td>
                    <td className={`td ${tone(p.net_contributions)}`}>{p.net_contributions ? usd(p.net_contributions, { sign: true }) : '—'}</td>
                    <td className="td">{p.buys ? usd(p.buys) : '—'}</td>
                    <td className="td">{p.sells ? usd(p.sells) : '—'}</td>
                    <td className={`td ${tone(p.dividends)}`}>{p.dividends ? usd(p.dividends, { sign: true }) : '—'}</td>
                    <td className={`td ${tone(p.fees_and_interest)}`}>{p.fees_and_interest ? usd(p.fees_and_interest) : '—'}</td>
                    <td className={`td font-semibold ${tone(p.net_added)}`}>{usd(p.net_added, { sign: true })}</td>
                    <td className="td font-semibold">{usd(p.cumulative_added)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
