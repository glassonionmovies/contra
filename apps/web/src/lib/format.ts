/**
 * lib/format.ts — Number/date formatting and small browser helpers (clipboard, downloads).
 */

const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 });
const usd0Fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export function usd(n: number, opts: { sign?: boolean; dp?: 0 | 2 } = {}): string {
  const v = Object.is(n, -0) || Math.abs(n) < 0.005 ? 0 : n;
  const dp = opts.dp ?? (Math.abs(v) >= 1000 ? 0 : 2);
  const body = (dp === 0 ? usd0Fmt : usdFmt).format(Math.abs(v));
  if (v < 0) return `−${body}`;
  return opts.sign && v > 0 ? `+${body}` : body;
}

export function usdCompact(n: number): string {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K` : a.toFixed(0);
  return `${n < 0 ? '−' : ''}$${s}`;
}

export function pct(n: number, opts: { sign?: boolean; dp?: number } = {}): string {
  const dp = opts.dp ?? 2;
  const v = Math.abs(n) < 0.005 ? 0 : n;
  return `${v < 0 ? '−' : opts.sign && v > 0 ? '+' : ''}${Math.abs(v).toFixed(dp)}%`;
}

export function shares(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

export function price(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export const tone = (n: number) => (n > 0.004 ? 'text-pos' : n < -0.004 ? 'text-neg' : 'text-muted');

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const dateShortFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function fmtDate(iso: string, short = false): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return (short ? dateShortFmt : dateFmt).format(d);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function downloadBytes(filename: string, data: Uint8Array | string, mime = 'application/octet-stream') {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function readFileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}
