/**
 * deduplicator.ts — Deterministic transaction fingerprints and pre-commit ingestion preview.
 *
 * tx_fingerprint = SHA256(account_id|tx_date|tx_type|ticker|fixed6(shares)|fixed2(cash_impact)|batch_seq_index)
 * `batch_seq_index` numbers otherwise-identical rows (0,1,2…) so genuine repeated same-day trades
 * survive, while re-pasting an overlapping export reproduces the same fingerprints → SKIP (Duplicate).
 */
import { sha256Hex } from './sha256';
import type { IngestionPreviewRow, NewTransaction } from './types';

const stripNegZero = (s: string) => (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s);
export const fixed6 = (n: number) => stripNegZero(n.toFixed(6));
export const fixed2 = (n: number) => stripNegZero(n.toFixed(2));

type FingerprintFields = Pick<NewTransaction, 'account_id' | 'tx_date' | 'tx_type' | 'ticker' | 'shares' | 'cash_impact'>;

function baseKey(tx: FingerprintFields): string {
  return [
    tx.account_id,
    tx.tx_date,
    tx.tx_type,
    (tx.ticker ?? '').toUpperCase(),
    fixed6(tx.shares),
    fixed2(tx.cash_impact),
  ].join('|');
}

export function computeFingerprint(tx: FingerprintFields, batchSeqIndex: number): string {
  return sha256Hex(`${baseKey(tx)}|${batchSeqIndex}`);
}

/** Smallest seq whose fingerprint isn't already stored — for quick manual entry of repeat trades. */
export function nextAvailableFingerprint(
  tx: FingerprintFields,
  existing: ReadonlySet<string>,
): { fingerprint: string; seq: number } {
  for (let seq = 0; ; seq++) {
    const fp = computeFingerprint(tx, seq);
    if (!existing.has(fp)) return { fingerprint: fp, seq };
  }
}

export interface IncomingRow {
  tx: NewTransaction | null;
  errors: string[];
}

export const STATUS_LABEL = {
  NEW: 'NEW',
  SKIP_DUPLICATE: 'SKIP (Duplicate)',
  INVALID: 'INVALID',
} as const;

/** Assign batch sequence indexes and tag each incoming row NEW / SKIP (Duplicate) / INVALID. */
export function previewIngestion(rows: readonly IncomingRow[], existing: ReadonlySet<string>): IngestionPreviewRow[] {
  const seen = new Map<string, number>();
  return rows.map((row, index) => {
    if (!row.tx || row.errors.length) {
      return {
        index,
        status: 'INVALID',
        label: STATUS_LABEL.INVALID,
        tx: row.tx,
        fingerprint: null,
        batch_seq_index: 0,
        errors: row.errors,
      };
    }
    const k = baseKey(row.tx);
    const seq = seen.get(k) ?? 0;
    seen.set(k, seq + 1);
    const fingerprint = computeFingerprint(row.tx, seq);
    const dup = existing.has(fingerprint);
    return {
      index,
      status: dup ? 'SKIP_DUPLICATE' : 'NEW',
      label: dup ? STATUS_LABEL.SKIP_DUPLICATE : STATUS_LABEL.NEW,
      tx: row.tx,
      fingerprint,
      batch_seq_index: seq,
      errors: [],
    };
  });
}
