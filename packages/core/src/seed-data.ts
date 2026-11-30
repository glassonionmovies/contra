/**
 * seed-data.ts — Built-in extended demo household (Alex ×4, Maya ×4, Sam ×2 accounts).
 * Includes 2026 YTD trades (ST + LT realized), a margin debit (Alex brokerage), TLH candidates,
 * a realized cross-account wash sale (Alex AMZN loss ← Maya AMZN buy) and 4 historical
 * `valuation_snapshots`. Snapshots are NOT invented: they come from replaying this very ledger as of
 * each date against the dated `security_prices` below, so every number is internally consistent.
 */
import { buildSnapshots } from './analytics';
import { commitPreview } from './ingest';
import { previewIngestion } from './deduplicator';
import { computePortfolio } from './ledger-engine';
import { inferTaxTreatment, type Account, type NewTransaction, type SecurityPrice, type Transaction, type ValuationSnapshot } from './types';

export const SEED_AS_OF = '2026-11-26';
export const SEED_SNAPSHOT_DATES = ['2026-03-31', '2026-06-30', '2026-09-30', '2026-10-31'] as const;
const PRICE_DATES = [...SEED_SNAPSHOT_DATES, '2026-11-25'] as const;

const mk = (id: string, owner: Account['owner'], category: Account['category'], name: string, notes: string | null = null): Account => ({
  id, owner, category, tax_treatment: inferTaxTreatment(name, category), name, notes, created_at: '2025-12-31',
});

export const SEED_ACCOUNTS: Account[] = [
  mk('alex-brokerage', 'Alex', 'Non-Retirement', 'Alex Individual Brokerage', 'Margin enabled'),
  mk('alex-roth', 'Alex', 'Retirement', 'Alex Roth IRA'),
  mk('alex-401k', 'Alex', 'Retirement', 'Alex Rollover IRA'),
  mk('alex-529', 'Alex', 'Education', 'Alex 529 (for Sam)'),
  mk('maya-brokerage', 'Maya', 'Non-Retirement', 'Maya Individual Brokerage'),
  mk('maya-roth', 'Maya', 'Retirement', 'Maya Roth IRA'),
  mk('maya-401k', 'Maya', 'Retirement', 'Maya 401(k)'),
  mk('maya-529', 'Maya', 'Education', 'Maya 529 (for Sam)'),
  mk('sam-utma', 'Sam', 'Non-Retirement', 'Sam UTMA Custodial'),
  mk('sam-roth', 'Sam', 'Retirement', 'Sam Custodial Roth IRA'),
];

/** [03-31, 06-30, 09-30, 10-31, 11-25] */
const PRICE_TABLE: Record<string, number[]> = {
  VTI: [285, 298, 310, 306, 314],
  VXUS: [66, 68, 71, 69, 70.5],
  BND: [73, 73.5, 74.2, 73.8, 74.5],
  AAPL: [215, 228, 240, 236, 247],
  MSFT: [440, 470, 505, 498, 512],
  NVDA: [125, 148, 172, 180, 187],
  GOOGL: [175, 190, 232, 245, 252],
  AMZN: [205, 215, 228, 214, 207],
  TSLA: [270, 310, 395, 360, 342],
  META: [560, 640, 725, 680, 655],
  SCHD: [27, 27.5, 28.4, 28.1, 28.9],
  QQQ: [470, 510, 560, 552, 568],
  VOO: [520, 555, 580, 578, 590],
  VNQ: [88, 90, 91.5, 89.5, 88],
  INTC: [22, 21, 24, 20.5, 19.8],
  PYPL: [70, 68, 72, 60, 58],
};

export const SEED_PRICES: SecurityPrice[] = Object.entries(PRICE_TABLE).flatMap(([ticker, series]) =>
  series.map((price, i) => ({ ticker, price_date: PRICE_DATES[i], price })),
);

// --- tiny ledger DSL ---------------------------------------------------------------------
const r2 = (n: number) => Math.round(n * 100) / 100;
const base = (account_id: string, tx_date: string): Omit<NewTransaction, 'tx_type' | 'ticker' | 'shares' | 'price_per_share' | 'cash_impact'> =>
  ({ account_id, tx_date, fees: 0, lot_method: 'FIFO', notes: null });

const cashOpen = (a: string, amt: number): NewTransaction => ({ ...base(a, '2025-12-31'), tx_type: 'OPENING_LOT', ticker: null, shares: 0, price_per_share: 0, cash_impact: amt, notes: 'Opening cash baseline' });
const lot = (a: string, date: string, t: string, sh: number, cost: number): NewTransaction => ({ ...base(a, date), tx_type: 'OPENING_LOT', ticker: t, shares: sh, price_per_share: cost, cash_impact: 0, notes: 'Opening lot' });
const buy = (a: string, date: string, t: string, sh: number, px: number, notes: string | null = null): NewTransaction => ({ ...base(a, date), tx_type: 'BUY', ticker: t, shares: sh, price_per_share: px, cash_impact: r2(-sh * px), notes });
const sell = (a: string, date: string, t: string, sh: number, px: number, notes: string | null = null): NewTransaction => ({ ...base(a, date), tx_type: 'SELL', ticker: t, shares: sh, price_per_share: px, cash_impact: r2(sh * px), notes });
const drip = (a: string, date: string, t: string, sh: number, px: number): NewTransaction => ({ ...base(a, date), tx_type: 'DRIP', ticker: t, shares: sh, price_per_share: px, cash_impact: 0, notes: 'Dividend reinvested' });
const div = (a: string, date: string, t: string, amt: number): NewTransaction => ({ ...base(a, date), tx_type: 'DIVIDEND', ticker: t, shares: 0, price_per_share: 0, cash_impact: amt, notes: null });
const dep = (a: string, date: string, amt: number, notes = 'Contribution'): NewTransaction => ({ ...base(a, date), tx_type: 'TRANSFER_IN', ticker: null, shares: 0, price_per_share: 0, cash_impact: amt, notes });
const draw = (a: string, date: string, amt: number): NewTransaction => ({ ...base(a, date), tx_type: 'MARGIN_DRAW', ticker: null, shares: 0, price_per_share: 0, cash_impact: -amt, notes: 'Margin draw' });
const mint = (a: string, date: string, amt: number): NewTransaction => ({ ...base(a, date), tx_type: 'MARGIN_INTEREST', ticker: null, shares: 0, price_per_share: 0, cash_impact: -amt, notes: 'Monthly margin interest' });

export const SEED_TRANSACTIONS_RAW: NewTransaction[] = [
  // Alex — brokerage (margin)
  cashOpen('alex-brokerage', 12000),
  lot('alex-brokerage', '2023-05-18', 'AAPL', 120, 168.4),
  lot('alex-brokerage', '2022-11-04', 'MSFT', 40, 310.25),
  lot('alex-brokerage', '2024-02-12', 'VTI', 150, 232.1),
  lot('alex-brokerage', '2025-01-22', 'TSLA', 40, 245),
  dep('alex-brokerage', '2026-01-15', 15000, 'ACH deposit'),
  buy('alex-brokerage', '2026-02-10', 'NVDA', 100, 132.5),
  sell('alex-brokerage', '2026-05-06', 'AAPL', 40, 212, 'Trim long-term AAPL'),
  buy('alex-brokerage', '2026-06-02', 'GOOGL', 60, 188.4),
  sell('alex-brokerage', '2026-07-15', 'NVDA', 40, 158.2, 'Short-term gain'),
  buy('alex-brokerage', '2026-08-12', 'AMZN', 80, 226.3),
  div('alex-brokerage', '2026-08-14', 'AAPL', 20),
  buy('alex-brokerage', '2026-09-18', 'TSLA', 25, 388, 'Added on strength'),
  mint('alex-brokerage', '2026-09-30', 96.4),
  draw('alex-brokerage', '2026-10-02', 8000),
  sell('alex-brokerage', '2026-10-22', 'AMZN', 80, 211.5, 'Loss sale — household wash-sale example'),
  buy('alex-brokerage', '2026-10-28', 'QQQ', 20, 552),
  mint('alex-brokerage', '2026-10-31', 118.75),
  // Alex — Roth
  cashOpen('alex-roth', 3500),
  lot('alex-roth', '2023-08-01', 'QQQ', 60, 355),
  lot('alex-roth', '2023-01-10', 'SCHD', 300, 24.1),
  lot('alex-roth', '2024-01-05', 'VXUS', 150, 58.9),
  dep('alex-roth', '2026-01-20', 7000),
  buy('alex-roth', '2026-04-14', 'META', 10, 605),
  div('alex-roth', '2026-06-26', 'SCHD', 150),
  sell('alex-roth', '2026-07-20', 'QQQ', 20, 538),
  drip('alex-roth', '2026-09-24', 'SCHD', 3.5, 28.2),
  buy('alex-roth', '2026-10-05', 'VOO', 12, 578),
  // Alex — Rollover IRA
  cashOpen('alex-401k', 4200),
  lot('alex-401k', '2022-06-15', 'VTI', 400, 218.3),
  lot('alex-401k', '2023-10-30', 'BND', 500, 72.1),
  lot('alex-401k', '2022-12-02', 'VXUS', 300, 55.4),
  dep('alex-401k', '2026-01-15', 6000),
  buy('alex-401k', '2026-02-17', 'VTI', 20, 291.5),
  buy('alex-401k', '2026-03-10', 'BND', 30, 73.2),
  div('alex-401k', '2026-06-30', 'BND', 210),
  sell('alex-401k', '2026-10-08', 'VXUS', 100, 70.2),
  // Alex — 529
  cashOpen('alex-529', 1200),
  lot('alex-529', '2024-06-20', 'VTI', 90, 241),
  lot('alex-529', '2024-06-20', 'BND', 120, 72.8),
  dep('alex-529', '2026-07-06', 6000),
  buy('alex-529', '2026-07-06', 'VTI', 20, 301.2),
  // Maya — brokerage
  cashOpen('maya-brokerage', 8000),
  lot('maya-brokerage', '2023-09-14', 'GOOGL', 80, 142),
  lot('maya-brokerage', '2024-07-22', 'META', 25, 480),
  lot('maya-brokerage', '2024-11-18', 'INTC', 300, 31.5),
  lot('maya-brokerage', '2025-12-02', 'PYPL', 100, 78.4),
  dep('maya-brokerage', '2026-05-15', 15000, 'ACH deposit'),
  buy('maya-brokerage', '2026-06-10', 'VOO', 25, 559),
  buy('maya-brokerage', '2026-08-19', 'AAPL', 20, 231),
  sell('maya-brokerage', '2026-10-15', 'GOOGL', 30, 241, 'Long-term gain'),
  buy('maya-brokerage', '2026-11-05', 'AMZN', 50, 214.5, 'Within 30d of Alex AMZN loss sale'),
  // Maya — Roth
  cashOpen('maya-roth', 2800),
  lot('maya-roth', '2022-03-03', 'VTI', 120, 205),
  lot('maya-roth', '2023-06-01', 'SCHD', 250, 23.2),
  dep('maya-roth', '2026-03-15', 5000),
  buy('maya-roth', '2026-04-02', 'NVDA', 30, 128.4),
  drip('maya-roth', '2026-09-24', 'SCHD', 2.9, 28.1),
  // Maya — 401(k)
  cashOpen('maya-401k', 5100),
  lot('maya-401k', '2023-02-22', 'VOO', 90, 410),
  lot('maya-401k', '2023-09-15', 'BND', 300, 71.5),
  lot('maya-401k', '2024-03-04', 'VNQ', 120, 85),
  dep('maya-401k', '2026-02-01', 2500, 'Payroll deferral'),
  dep('maya-401k', '2026-05-01', 2500, 'Payroll deferral'),
  dep('maya-401k', '2026-08-01', 2500, 'Payroll deferral'),
  buy('maya-401k', '2026-07-01', 'VOO', 6, 556),
  // Maya — 529
  cashOpen('maya-529', 900),
  lot('maya-529', '2024-09-10', 'VTI', 60, 250),
  lot('maya-529', '2024-09-10', 'BND', 80, 72.5),
  dep('maya-529', '2026-06-01', 4000),
  buy('maya-529', '2026-06-05', 'VTI', 15, 296),
  // Sam — UTMA
  cashOpen('sam-utma', 2400),
  lot('sam-utma', '2024-12-10', 'AAPL', 15, 190),
  lot('sam-utma', '2025-06-18', 'VTI', 30, 275),
  div('sam-utma', '2026-08-14', 'AAPL', 3),
  sell('sam-utma', '2026-09-10', 'AAPL', 5, 241),
  buy('sam-utma', '2026-09-26', 'NVDA', 12, 172),
  dep('sam-utma', '2026-11-10', 3000, 'Gift'),
  buy('sam-utma', '2026-11-12', 'TSLA', 8, 351.4, 'Within 30d of Alex TSLA lot'),
  // Sam — custodial Roth
  cashOpen('sam-roth', 800),
  lot('sam-roth', '2025-03-05', 'VOO', 8, 505),
  dep('sam-roth', '2026-03-20', 1500),
  buy('sam-roth', '2026-03-25', 'SCHD', 40, 27.4),
  buy('sam-roth', '2026-09-22', 'QQQ', 2, 556),
];

export interface SeedDataset {
  asOf: string;
  accounts: Account[];
  transactions: Transaction[];
  prices: SecurityPrice[];
  snapshots: ValuationSnapshot[];
}

export function buildSeedDataset(asOf: string = SEED_AS_OF): SeedDataset {
  const transactions = commitPreview(
    previewIngestion(SEED_TRANSACTIONS_RAW.map((tx) => ({ tx, errors: [] })), new Set()),
    1,
  );
  const snapshots = SEED_SNAPSHOT_DATES.flatMap((d) =>
    buildSnapshots(computePortfolio(SEED_ACCOUNTS, transactions, SEED_PRICES, d), d),
  );
  return { asOf, accounts: SEED_ACCOUNTS, transactions, prices: SEED_PRICES, snapshots };
}
