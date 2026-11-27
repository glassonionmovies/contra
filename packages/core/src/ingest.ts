/**
 * ingest.ts — Turns an ingestion preview into committable ledger rows.
 * Only `NEW` rows are committed; `SKIP (Duplicate)` and `INVALID` rows are never written.
 */
import type { IngestionPreviewRow, Transaction } from './types';

export function commitPreview(preview: readonly IngestionPreviewRow[], startId: number): Transaction[] {
  const out: Transaction[] = [];
  let id = startId;
  for (const row of preview) {
    if (row.status !== 'NEW' || !row.tx || !row.fingerprint) continue;
    out.push({ ...row.tx, id: id++, tx_fingerprint: row.fingerprint });
  }
  return out;
}

export function countByStatus(preview: readonly IngestionPreviewRow[]) {
  return {
    new: preview.filter((r) => r.status === 'NEW').length,
    duplicate: preview.filter((r) => r.status === 'SKIP_DUPLICATE').length,
    invalid: preview.filter((r) => r.status === 'INVALID').length,
  };
}
