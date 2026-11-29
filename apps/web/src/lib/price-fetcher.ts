/**
 * lib/price-fetcher.ts — Optional browser-direct quote fetcher using Finnhub's free REST API
 * (https://finnhub.io, 60 calls/min, CORS-enabled). Only public ticker symbols are ever sent —
 * never balances, shares, or personal data. API key is stored locally in browser localStorage.
 */
import type { ParsedPriceRow } from '@contra/core';

const KEY_STORAGE = 'contra.finnhub.key';
const INTERVAL_STORAGE = 'contra.finnhub.intervalMin';

export const AUTO_REFRESH_OPTIONS = [0, 1, 5, 15] as const;

export function getAutoRefreshMin(): number {
  try {
    const raw = localStorage.getItem(INTERVAL_STORAGE);
    if (raw === null) return 5; // default every 5 minutes once a key is saved
    const n = Number(raw);
    return AUTO_REFRESH_OPTIONS.includes(n as 0 | 1 | 5 | 15) ? n : 5;
  } catch {
    return 5;
  }
}

export function setAutoRefreshMin(min: number): void {
  try {
    localStorage.setItem(INTERVAL_STORAGE, String(min));
  } catch {
    // ignore storage errors
  }
}

export function getFinnhubKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setFinnhubKey(key: string): void {
  try {
    const clean = key.trim();
    if (clean) localStorage.setItem(KEY_STORAGE, clean);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // ignore storage errors
  }
}

interface FinnhubQuote {
  c?: number; // current price
  pc?: number; // previous close
  t?: number; // unix timestamp (seconds)
  error?: string;
}

export interface PriceFetchResult {
  rows: ParsedPriceRow[];
  skipped: string[];
  error: string | null;
}

/**
 * Fetch quotes for a list of tickers in small batches (5 concurrent) to stay well within
 * Finnhub's 60 req/min free tier. Non-public identifiers (CITs, 529 pools, CUSIPs) return c=0
 * and are cleanly reported in `skipped`.
 */
export async function fetchFinnhubPrices(
  tickers: readonly string[],
  apiKey: string,
  fallbackDate: string,
  onProgress?: (done: number, total: number) => void,
): Promise<PriceFetchResult> {
  const key = apiKey.trim();
  if (!key) return { rows: [], skipped: [], error: 'Enter a Finnhub API key first.' };

  const unique = [...new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))].sort();
  const rows: ParsedPriceRow[] = [];
  const skipped: string[] = [];
  let fatalError: string | null = null;
  let done = 0;

  const BATCH = 5;
  for (let i = 0; i < unique.length && !fatalError; i += BATCH) {
    const slice = unique.slice(i, i + BATCH);
    await Promise.all(
      slice.map(async (ticker) => {
        // Skip obvious non-exchange plan IDs/CUSIPs (digits-heavy > 6 chars) without wasting quota
        if (/^[A-Z0-9]{7,}$/.test(ticker) && /\d{3,}/.test(ticker)) {
          skipped.push(ticker);
          done++;
          onProgress?.(done, unique.length);
          return;
        }
        try {
          const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(key)}`;
          const res = await fetch(url);
          if (res.status === 401) {
            fatalError = 'Invalid Finnhub API key (HTTP 401). Check your key in Settings.';
            return;
          }
          if (res.status === 429) {
            fatalError = 'Finnhub rate limit reached (60/min). Wait a moment and try again.';
            return;
          }
          // HTTP 403 on Finnhub free tier means the symbol (e.g. mutual fund like FSPGX) isn't covered on free tier — skip it.
          if (res.status === 403 || !res.ok) {
            skipped.push(ticker);
            return;
          }
          const q = (await res.json()) as FinnhubQuote;
          const px = typeof q.c === 'number' && q.c > 0 ? q.c : typeof q.pc === 'number' && q.pc > 0 ? q.pc : 0;
          if (px <= 0) {
            skipped.push(ticker);
            return;
          }
          const priceDate =
            typeof q.t === 'number' && q.t > 1_000_000_000
              ? new Date(q.t * 1000).toISOString().slice(0, 10)
              : fallbackDate;
          rows.push({ ticker, price: Math.round(px * 10000) / 10000, price_date: priceDate });
        } catch {
          skipped.push(ticker);
        } finally {
          done++;
          onProgress?.(done, unique.length);
        }
      }),
    );
  }

  rows.sort((a, b) => a.ticker.localeCompare(b.ticker));
  skipped.sort();
  return { rows, skipped, error: fatalError };
}

export function formatPricesCsv(rows: readonly ParsedPriceRow[]): string {
  return ['ticker,price,updated_date', ...rows.map((r) => `${r.ticker},${r.price},${r.price_date}`)].join('\n');
}
