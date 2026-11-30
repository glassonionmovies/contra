/**
 * types.ts — Canonical domain types for Contra (pure TypeScript, no DOM/Node deps).
 *
 * Mirrors packages/core/schema.sql. Only `accounts`, `transactions`,
 * `security_prices`, and `valuation_snapshots` are persisted inputs; `TaxLot`,
 * `LotDisposal`, `WashSaleFlag` and cash balances are DERIVED by replaying the ledger.
 */

export const DEFAULT_OWNERS = ['John', 'Jane', 'Adam'] as const;
/** @deprecated Prefer dynamic household members configured in Settings; kept as default fallback. */
export const OWNERS: readonly string[] = DEFAULT_OWNERS;
export type Owner = string;

export const CATEGORIES = ['Retirement', 'Non-Retirement', 'Education'] as const;
export type Category = (typeof CATEGORIES)[number];

export const TAX_TREATMENTS = ['TAX_FREE', 'PRE_TAX', 'TAXABLE'] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];

/** Sensible default tax treatment inferred from account name + category. */
export function inferTaxTreatment(name: string, category: Category): TaxTreatment {
  if (/\broth\b|529|\bhsa\b/i.test(name)) return 'TAX_FREE';
  if (category === 'Retirement' || /401\s*\(?k\)?|403\s*\(?b\)?|457|\bira\b|pension|\btsp\b/i.test(name)) {
    return 'PRE_TAX';
  }
  return 'TAXABLE';
}

export const TX_TYPES = [
  'OPENING_LOT',
  'BUY',
  'SELL',
  'DIVIDEND',
  'DRIP',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'MARGIN_DRAW',
  'MARGIN_INTEREST',
  'FEE',
  'SPLIT',
] as const;
export type TxType = (typeof TX_TYPES)[number];

export const LOT_METHODS = ['FIFO', 'LIFO', 'SPEC_ID'] as const;
export type LotMethod = (typeof LOT_METHODS)[number];

export type HoldingTerm = 'SHORT' | 'LONG';

export interface Account {
  id: string;
  owner: Owner;
  category: Category;
  tax_treatment: TaxTreatment;
  name: string;
  notes: string | null;
  created_at: string;
}

/**
 * Append-only ledger row.
 * Conventions (see ledger-engine.ts for full semantics):
 *  - `cash_impact` is signed (+cash in / -cash out). Negative running cash == margin debit.
 *  - OPENING_LOT: `tx_date` is the ORIGINAL acquisition date, `price_per_share` is cost/share.
 *    With a null ticker it seeds the opening cash balance (`cash_impact`).
 *  - SPLIT: `shares` holds the split RATIO (4 = 4-for-1, 0.5 = 1-for-2 reverse split).
 *  - MARGIN_DRAW: cash withdrawn against margin (negative cash_impact).
 *  - SPEC_ID sells name their lots in `notes`: `SPEC:2025-03-14`, `SPEC:#12`, `SPEC:2025-03-14=25`.
 */
export interface Transaction {
  id: number;
  account_id: string;
  tx_date: string;
  tx_type: TxType;
  ticker: string | null;
  shares: number;
  price_per_share: number;
  fees: number;
  cash_impact: number;
  lot_method: LotMethod;
  tx_fingerprint: string;
  notes: string | null;
}

/** A transaction before it has a DB id / fingerprint (ingestion & quick-entry payload). */
export type NewTransaction = Omit<Transaction, 'id' | 'tx_fingerprint'>;

export interface TaxLot {
  /** Equals `open_tx_id` — one lot per lot-opening transaction. */
  id: number;
  account_id: string;
  open_tx_id: number;
  ticker: string;
  open_date: string;
  original_shares: number;
  remaining_shares: number;
  cost_basis_per_share: number;
}

export interface LotDisposal {
  id: number;
  sell_tx_id: number;
  tax_lot_id: number;
  account_id: string;
  ticker: string;
  sell_date: string;
  open_date: string;
  shares_sold: number;
  cost_basis_total: number;
  proceeds_total: number;
  realized_gl: number;
  holding_term: HoldingTerm;
  is_wash_sale: boolean;
}

export interface SecurityPrice {
  ticker: string;
  price_date: string;
  price: number;
}

export interface ValuationSnapshot {
  snap_date: string;
  owner: Owner;
  category: Category;
  cash: number;
  equities: number;
}

export interface WashReplacement {
  tx_id: number;
  account_id: string;
  owner: Owner | null;
  tx_date: string;
  tx_type: 'BUY' | 'DRIP';
  shares: number;
}

/** A realized-loss SELL (REALIZED) or an open loss lot (TLH_RISK) that has a ±30-day replacement purchase. */
export interface WashSaleFlag {
  kind: 'REALIZED' | 'TLH_RISK';
  ticker: string;
  account_id: string;
  /** SELL transaction id (REALIZED) or the open lot id (TLH_RISK). */
  ref_id: number;
  ref_date: string;
  loss: number;
  replacements: WashReplacement[];
  /** TLH_RISK only: first date a harvest would be clear of every known replacement purchase near today. */
  clear_date?: string;
  /**
   * TLH_RISK only: which ±30-day window caught the purchase.
   * HARVEST_DATE = within 30d of today (selling now would be a wash sale);
   * LOT_DATE = within 30d of the lot's own acquisition (informational household-proximity flag);
   * BOTH = either.
   */
  window?: 'HARVEST_DATE' | 'LOT_DATE' | 'BOTH';
}

export type IngestionStatus = 'NEW' | 'SKIP_DUPLICATE' | 'INVALID';

export interface IngestionPreviewRow {
  index: number;
  status: IngestionStatus;
  /** Human label: "NEW", "SKIP (Duplicate)" or "INVALID". */
  label: string;
  tx: NewTransaction | null;
  fingerprint: string | null;
  batch_seq_index: number;
  errors: string[];
}
