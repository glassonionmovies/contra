/**
 * components/ingest/PricesTab.tsx — Tab 1: held tickers, 1-click Fetch Live Prices (Finnhub free
 * API key), Copy Symbols / Copy LLM Price Prompt, flexible CSV/JSON paste, before/after % change
 * diff preview, and optional snapshot recording.
 */
import { useMemo, useState } from 'react';
import { buildPricePrompt, parsePricesInput } from '@contra/core';
import { useContra } from '../../db/store';
import { fmtDate, pct, price, shares, tone, usd } from '../../lib/format';
import { fetchFinnhubPrices, formatPricesCsv, getFinnhubKey } from '../../lib/price-fetcher';
import { Badge, Button, CopyButton } from '../ui';

export function PricesTab() {
  const { model, asOf, actions, notify, priceRefresh } = useContra();
  const [text, setText] = useState('');
  const [snap, setSnap] = useState(true);
  const [apiKey, setApiKey] = useState(() => getFinnhubKey());
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [fetching, setFetching] = useState<{ done: number; total: number } | null>(null);
  const [skippedTickers, setSkippedTickers] = useState<string[]>([]);

  const held = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of model.lots) m.set(l.ticker, (m.get(l.ticker) ?? 0) + l.remaining_shares);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [model]);
  const tickers = held.map(([t]) => t);

  // Only ask the LLM for tickers that have no live Finnhub quote OR haven't been updated live in the last 20 mins.
  const FRESH_MS = 20 * 60_000;
  const llmTickers = useMemo(() => {
    const now = Date.now();
    return tickers.filter((t) => {
      const ts = priceRefresh.fetchedAtByTicker[t];
      return !ts || now - ts >= FRESH_MS;
    });
  }, [tickers, priceRefresh.fetchedAtByTicker]);
  const parsed = useMemo(() => parsePricesInput(text, asOf), [text, asOf]);
  const diff = parsed.rows.map((r) => {
    const cur = model.prices.get(r.ticker);
    return { ...r, cur, change: cur && cur.price > 0 ? ((r.price - cur.price) / cur.price) * 100 : null, held: tickers.includes(r.ticker) };
  });
  const missing = tickers.filter((t) => !parsed.rows.some((r) => r.ticker === t));

  const runFetch = async (keyToUse: string) => {
    if (!keyToUse.trim()) {
      setShowKeyBox(true);
      return;
    }
    actions.saveFinnhubKey(keyToUse);
    setShowKeyBox(false);
    setSkippedTickers([]);
    setFetching({ done: 0, total: tickers.length });
    const res = await fetchFinnhubPrices(tickers, keyToUse, asOf, (done, total) => setFetching({ done, total }));
    setFetching(null);
    if (res.error) {
      notify(res.error, 'err');
      return;
    }
    if (res.rows.length > 0) {
      actions.markLiveTickersFetched(res.rows.map((r) => r.ticker));
      setText(formatPricesCsv(res.rows));
    }
    setSkippedTickers(res.skipped);
    notify(
      `Fetched ${res.rows.length} live price${res.rows.length === 1 ? '' : 's'}${res.skipped.length ? ` · ${res.skipped.length} non-public/skipped` : ''}`,
      res.rows.length > 0 ? 'ok' : 'warn',
    );
  };

  return (
    <div className="space-y-5 p-5">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Held tickers <span className="font-medium text-muted">({tickers.length})</span></h3>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={tickers.length === 0 || !!fetching}
              onClick={() => void runFetch(apiKey)}
            >
              {fetching ? `Fetching ${fetching.done}/${fetching.total}…` : 'Fetch Live Prices'}
            </Button>
            <CopyButton label="Copy Symbols" text={() => tickers.join(', ')} onCopied={() => notify('Symbols copied')} />
            <CopyButton
              label={
                llmTickers.length === 0
                  ? 'All Live (<20m)'
                  : llmTickers.length < tickers.length
                    ? `Copy LLM Prompt (${llmTickers.length} non-live/stale)`
                    : 'Copy LLM Price Prompt'
              }
              text={() => buildPricePrompt(llmTickers.length > 0 ? llmTickers : tickers, asOf)}
              onCopied={() =>
                notify(
                  llmTickers.length === 0
                    ? 'All tickers were updated live in the last 20m — copied full list'
                    : `Price prompt copied for ${llmTickers.length} non-live/stale ticker${llmTickers.length === 1 ? '' : 's'}`,
                )
              }
            />
          </div>
        </div>

        {showKeyBox && (
          <div className="mt-3 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 text-xs">
            <p className="font-bold text-ink">Enter your free Finnhub API key</p>
            <p className="text-muted">
              Sign up free at <b>finnhub.io/register</b> (60 calls/min, U.S. stocks &amp; ETFs). Only public ticker symbols are sent; your key stays in this browser’s <code>localStorage</code>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                className="input max-w-xs py-1.5 font-mono text-xs"
                placeholder="Finnhub API key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
              <Button size="sm" variant="primary" disabled={!apiKey.trim()} onClick={() => void runFetch(apiKey)}>
                Save Key &amp; Fetch
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowKeyBox(false)}>Cancel</Button>
            </div>
          </div>
        )}

        {skippedTickers.length > 0 && (
          <p className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <b>Skipped (non-public / mutual fund / plan ID):</b> <span className="font-mono font-semibold">{skippedTickers.join(', ')}</span> — append them manually below or via LLM prompt.
          </p>
        )}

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
        <label className="label" htmlFor="price-paste">Paste or review fetched prices (CSV or JSON — <code>ticker,price,updated_date</code>)</label>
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
            setSkippedTickers([]);
          }}
        >
          Apply {diff.length || ''} price{diff.length === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}
