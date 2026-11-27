/**
 * components/ingest/PricesTab.tsx — Tab 1: held tickers, Copy Symbols / Copy LLM Price Prompt,
 * flexible CSV/JSON paste, before/after % change diff preview and optional snapshot recording.
 */
import { useMemo, useState } from 'react';
import { buildPricePrompt, parsePricesInput } from '@contra/core';
import { useContra } from '../../db/store';
import { fmtDate, pct, price, shares, tone, usd } from '../../lib/format';
import { Badge, Button, CopyButton } from '../ui';

export function PricesTab() {
  const { model, asOf, actions, notify } = useContra();
  const [text, setText] = useState('');
  const [snap, setSnap] = useState(true);

  const held = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of model.lots) m.set(l.ticker, (m.get(l.ticker) ?? 0) + l.remaining_shares);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [model]);
  const tickers = held.map(([t]) => t);
  const parsed = useMemo(() => parsePricesInput(text, asOf), [text, asOf]);
  const diff = parsed.rows.map((r) => {
    const cur = model.prices.get(r.ticker);
    return { ...r, cur, change: cur && cur.price > 0 ? ((r.price - cur.price) / cur.price) * 100 : null, held: tickers.includes(r.ticker) };
  });
  const missing = tickers.filter((t) => !parsed.rows.some((r) => r.ticker === t));

  return (
    <div className="space-y-5 p-5">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Held tickers <span className="font-medium text-muted">({tickers.length})</span></h3>
          <div className="flex flex-wrap gap-2">
            <CopyButton label="Copy Symbols" text={() => tickers.join(', ')} onCopied={() => notify('Symbols copied')} />
            <CopyButton label="Copy LLM Price Prompt" variant="primary" text={() => buildPricePrompt(tickers, asOf)} onCopied={() => notify('Price prompt copied — paste it into your LLM tool')} />
          </div>
        </div>
        {tickers.length === 0 ? (
          <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-muted">No open lots yet. Seed holdings first (tab 3) or load sample data.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {held.map(([t, sh]) => {
              const p = model.prices.get(t);
              return (
                <span key={t} className="rounded-lg border border-line bg-slate-50 px-2 py-1 text-xs" title={p ? `Last price ${usd(p.price)} on ${fmtDate(p.price_date)}` : 'No price yet'}>
                  <b>{t}</b> <span className="text-muted">{shares(sh)} sh</span>{!p && <span className="ml-1 text-amber-600">· no price</span>}
                </span>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <label className="label" htmlFor="price-paste">Paste prices (CSV or JSON — <code>ticker,price,updated_date</code>)</label>
        <textarea id="price-paste" className="input h-32 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'ticker,price,updated_date\nVTI,294.50,2026-11-26'} spellCheck={false} />
        {parsed.errors.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-neg">{parsed.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>
        )}
      </div>

      {diff.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line">
          <div className="scroll-x max-h-64 overflow-y-auto">
            <table className="w-full min-w-[520px] border-collapse">
              <thead className="sticky top-0 bg-slate-50"><tr>{['Ticker', 'Date', 'Current', 'New', '% Change', ''].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {diff.map((r) => (
                  <tr key={`${r.ticker}|${r.price_date}`}>
                    <td className="td font-bold">{r.ticker}</td>
                    <td className="td text-muted">{fmtDate(r.price_date, true)}</td>
                    <td className="td text-muted">{r.cur ? price(r.cur.price) : '—'}</td>
                    <td className="td font-semibold">{price(r.price)}</td>
                    <td className={`td font-semibold ${r.change === null ? 'text-muted' : tone(r.change)}`}>{r.change === null ? 'new' : pct(r.change, { sign: true })}</td>
                    <td className="td">{r.held ? <Badge tone="indigo">Held</Badge> : <Badge>Not held</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {missing.length > 0 && diff.length > 0 && <p className="text-xs text-amber-700">Held tickers missing from the paste (will keep their last price): {missing.join(', ')}</p>}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" className="h-4 w-4 accent-primary" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          Record Snapshot after applying
        </label>
        <Button
          variant="primary"
          disabled={diff.length === 0}
          onClick={() => {
            actions.applyPrices(parsed.rows, snap);
            notify(`${parsed.rows.length} prices applied${snap ? ' · snapshot recorded' : ''}`);
            setText('');
          }}
        >
          Apply {diff.length || ''} price{diff.length === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}
