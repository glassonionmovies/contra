/**
 * components/PriceAlertBanner.tsx — Top red alert banner warning when any held security in the
 * current filter is missing a market price or has a price older than 7 days (which skews totals).
 * Displays up to 5 ticker symbols inline per category and links straight to Ingest → Security Prices.
 */
import { useMemo } from 'react';
import { daysBetween, matchesFilter } from '@contra/core';
import { useContra } from '../db/store';
import { IconAlert } from './icons';
import { Button } from './ui';

const STALE_DAYS = 7;
const MAX_INLINE = 5;

function formatTickers(tickers: string[]): string {
  if (tickers.length <= MAX_INLINE) return tickers.join(', ');
  return `${tickers.slice(0, MAX_INLINE).join(', ')} (+${tickers.length - MAX_INLINE} more)`;
}

export function PriceAlertBanner({ onUpdatePrices }: { onUpdatePrices: () => void }) {
  const { model, filter, asOf } = useContra();

  const { missing, outdated } = useMemo(() => {
    const miss = new Set<string>();
    const stale = new Set<string>();
    for (const l of model.lots) {
      if (!matchesFilter(filter, l)) continue;
      if (!l.has_price || !l.price_date) {
        miss.add(l.ticker);
      } else if (daysBetween(l.price_date, asOf) > STALE_DAYS) {
        stale.add(l.ticker);
      }
    }
    return { missing: [...miss].sort(), outdated: [...stale].sort() };
  }, [model.lots, filter, asOf]);

  if (missing.length === 0 && outdated.length === 0) return null;

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5">
        <IconAlert className="mt-0.5 shrink-0 text-neg" />
        <div className="space-y-1">
          <p className="font-bold text-neg">
            Portfolio value may be skewed by {missing.length > 0 && outdated.length > 0 ? 'missing & outdated' : missing.length > 0 ? 'missing' : 'outdated'} security prices
          </p>
          {missing.length > 0 && (
            <p>
              <span className="font-semibold">Missing prices ({missing.length}, carried at cost):</span>{' '}
              <span className="font-mono font-semibold">{formatTickers(missing)}</span>
            </p>
          )}
          {outdated.length > 0 && (
            <p>
              <span className="font-semibold">Outdated &gt; 7 days ({outdated.length}):</span>{' '}
              <span className="font-mono font-semibold">{formatTickers(outdated)}</span>
            </p>
          )}
        </div>
      </div>
      <Button size="sm" variant="danger" className="shrink-0" onClick={onUpdatePrices}>
        Update Prices
      </Button>
    </div>
  );
}
