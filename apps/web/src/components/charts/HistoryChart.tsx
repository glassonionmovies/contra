/**
 * components/charts/HistoryChart.tsx — Collapsible SVG valuation history card (folded by default,
 * expands/folds in place on click) with 1M/3M/YTD/1Y/ALL toggles and hover tooltips.
 * Plots ONLY persisted snapshots + the live valuation.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildHistory, dayNumber, summarize, HISTORY_RANGES, type HistoryRange } from '@contra/core';
import { useContra } from '../../db/store';
import { fmtDate, usd, usdCompact } from '../../lib/format';
import { IconChevron } from '../icons';
import { Badge, Card, Segmented } from '../ui';

const H = 250;
const PAD = { l: 58, r: 18, t: 14, b: 28 };

export function HistoryChart() {
  const { model, filter, data, asOf } = useContra();
  const [expanded, setExpanded] = useState(false);
  const [range, setRange] = useState<HistoryRange>('ALL');
  const [hover, setHover] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);

  useEffect(() => {
    if (!expanded) return;
    const el = wrap.current;
    if (!el) return;
    setW(Math.max(260, el.clientWidth));
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded]);

  const s = useMemo(() => summarize(model, filter), [model, filter]);
  const allPts = useMemo(
    () => buildHistory(data.snapshots, filter, { asOf, cash: s.cash, equities: s.equities }, 'ALL'),
    [data.snapshots, filter, asOf, s.cash, s.equities],
  );
  const pts = useMemo(
    () => buildHistory(data.snapshots, filter, { asOf, cash: s.cash, equities: s.equities }, range),
    [data.snapshots, filter, asOf, s.cash, s.equities, range],
  );

  const geo = useMemo(() => {
    const vals = pts.map((p) => p.value);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi - lo < Math.abs(hi) * 0.002) {
      const pad = Math.max(Math.abs(hi) * 0.02, 50);
      lo -= pad;
      hi += pad;
    } else {
      const pad = (hi - lo) * 0.12;
      lo -= pad;
      hi += pad;
    }
    const d0 = dayNumber(pts[0].date);
    const d1 = dayNumber(pts[pts.length - 1].date);
    const iw = w - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;
    const x = (d: string) => (pts.length === 1 || d1 === d0 ? PAD.l + iw / 2 : PAD.l + ((dayNumber(d) - d0) / (d1 - d0)) * iw);
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
    const xy = pts.map((p) => [x(p.date), y(p.value)] as const);
    const ticks = [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
    const xLabels = pts.length <= 4 ? pts.map((_, i) => i) : [0, Math.round((pts.length - 1) / 3), Math.round(((pts.length - 1) * 2) / 3), pts.length - 1];
    return { xy, ticks, y, xLabels: [...new Set(xLabels)], base: PAD.t + ih };
  }, [pts, w]);

  const line = geo.xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${geo.xy[geo.xy.length - 1][0]},${geo.base} L${geo.xy[0][0]},${geo.base} Z`;

  const onMove = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    let best = 0;
    geo.xy.forEach(([x], i) => {
      if (Math.abs(x - px) < Math.abs(geo.xy[best][0] - px)) best = i;
    });
    setHover(best);
  };

  const hp = hover !== null ? pts[hover] : null;
  const hxy = hover !== null ? geo.xy[hover] : null;
  const onlyLive = pts.length === 1;
  const snapCount = Math.max(0, allPts.length - 1);

  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left transition-colors hover:bg-slate-50/70 sm:px-5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-bold tracking-tight">Portfolio Valuation History</h3>
            <Badge tone={snapCount > 0 ? 'indigo' : 'gray'}>
              {snapCount > 0 ? `${snapCount} snapshot${snapCount === 1 ? '' : 's'} + live` : 'Live only'}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted">Persisted snapshots + live valuation — never interpolated</p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-muted">
          <span className="hidden sm:inline">{expanded ? 'Fold' : 'Expand'}</span>
          <IconChevron className={`transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`} />
        </span>
      </button>

      {expanded && (
        <div className="border-t border-line px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
          <div className="flex justify-end">
            <Segmented label="History range" value={range} onChange={setRange} options={HISTORY_RANGES.map((r) => ({ value: r, label: r }))} />
          </div>
          <div ref={wrap} className="relative mt-3 select-none" style={{ height: H }}>
            <svg
              width={w}
              height={H}
              role="img"
              aria-label="Portfolio valuation history chart"
              className="touch-pan-y"
              onMouseMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
              onTouchMove={(e) => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
              onMouseLeave={() => setHover(null)}
            >
              <defs>
                <linearGradient id="hist-fill" x1="0" x2="0" y1="0" y2="1">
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
              {!onlyLive && <path d={area} fill="url(#hist-fill)" />}
              {!onlyLive && <path d={line} fill="none" stroke="#5145E9" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" />}
              {geo.xy.map(([x, y], i) => (
                <circle key={pts[i].date} cx={x} cy={y} r={pts[i].live ? 5 : 3.5} fill={pts[i].live ? '#fff' : '#5145E9'} stroke="#5145E9" strokeWidth={pts[i].live ? 2.5 : 0} />
              ))}
              {geo.xLabels.map((i) => (
                <text key={i} x={geo.xy[i][0]} y={H - 8} fontSize="11" fill="#64748B" textAnchor={i === 0 && pts.length > 1 ? 'start' : i === pts.length - 1 && pts.length > 1 ? 'end' : 'middle'}>
                  {fmtDate(pts[i].date, true)}
                </text>
              ))}
              {hxy && (
                <g pointerEvents="none">
                  <line x1={hxy[0]} x2={hxy[0]} y1={PAD.t} y2={geo.base} stroke="#5145E9" strokeOpacity="0.35" />
                  <circle cx={hxy[0]} cy={hxy[1]} r="6" fill="#5145E9" fillOpacity="0.2" />
                  <circle cx={hxy[0]} cy={hxy[1]} r="4" fill="#5145E9" stroke="#fff" strokeWidth="1.5" />
                </g>
              )}
            </svg>
            {onlyLive && (
              <div className="pointer-events-none absolute inset-x-0 top-3 text-center text-xs text-muted">
                Only the live valuation exists so far — press <b>Snapshot</b> over time to build history.
              </div>
            )}
            {hp && hxy && (
              <div
                className="pointer-events-none absolute z-10 w-44 rounded-lg border border-line bg-white p-2.5 text-xs shadow-lg"
                style={{ left: Math.min(Math.max(hxy[0] - 88, 4), w - 180), top: Math.max(hxy[1] - 96, 0) }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{fmtDate(hp.date)}</span>
                  {hp.live ? <Badge tone="pos">Live</Badge> : <Badge>Snapshot</Badge>}
                </div>
                <p className="mt-1 text-base font-bold">{usd(hp.value)}</p>
                <p className="text-muted">Equities {usd(hp.equities, { dp: 0 })}</p>
                <p className={hp.cash < 0 ? 'text-neg' : 'text-muted'}>{hp.cash < 0 ? 'Margin' : 'Cash'} {usd(hp.cash, { dp: 0 })}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
