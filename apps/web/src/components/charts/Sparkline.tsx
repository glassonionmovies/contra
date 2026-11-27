/**
 * components/charts/Sparkline.tsx — Tiny inline trend line used in the hero KPI card.
 */
import { useId } from 'react';

export function Sparkline({ values, width = 150, height = 52 }: { values: number[]; width?: number; height?: number }) {
  const gid = useId();
  if (values.length < 2) {
    return (
      <div className="flex items-center justify-center text-[10px] text-muted" style={{ width, height }} title="Record snapshots to build a trend">
        <svg width={width} height={height} aria-hidden>
          <line x1="2" x2={width - 2} y1={height / 2} y2={height / 2} stroke="#CBD5E1" strokeDasharray="3 4" />
          <circle cx={width - 4} cy={height / 2} r="3.5" fill="#5145E9" />
        </svg>
      </div>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 6) + 3, height - 6 - ((v - min) / span) * (height - 12)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} role="img" aria-label="Portfolio trend sparkline">
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#5145E9" stopOpacity="0.22" />
          <stop offset="1" stopColor="#5145E9" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${last[0]},${height} L${pts[0][0]},${height} Z`} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke="#5145E9" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="3.5" fill="#fff" stroke="#5145E9" strokeWidth="2" />
    </svg>
  );
}
