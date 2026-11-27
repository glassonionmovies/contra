/**
 * sample-loader.ts — Builds the canonical demo dataset from the three `samples/*.csv` texts
 * (opening_lots.csv, transactions_delta.csv, security_prices.csv). Pure: callers supply CSV text
 * (fs in tests, Vite `?raw` imports in the web app) and receive accounts, new transactions and prices.
 *
 * opening_lots.csv columns: owner,account_name,category,ticker,shares,purchase_date,cost_basis_per_share,cash_balance
 *  - account id = slug(account_name); `CASH` ticker rows only contribute cash.
 *  - Each account's cash_balance values are summed into ONE opening-cash row dated SAMPLE_BASELINE_DATE.
 * transactions_delta.csv references accounts by `account_name`.
 */
import type { IncomingRow } from './deduplicator';
import {
  parseDateLoose,
  parseNumber,
  parsePricesInput,
  parseRecords,
  parseTransactionsInput,
  type RawRecord,
} from './parsers';
import {
  CATEGORIES,
  OWNERS,
  inferTaxTreatment,
  type Account,
  type Category,
  type NewTransaction,
  type Owner,
  type SecurityPrice,
} from './types';

export const SAMPLE_BASELINE_DATE = '2026-01-01';

export const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export interface SampleInputs {
  openingLotsCsv: string;
  transactionsCsv: string;
  pricesCsv: string;
}

export interface SampleDataset {
  accounts: Account[];
  /** Opening rows first, then delta rows — as parsed, not yet fingerprinted. */
  openingRows: IncomingRow[];
  deltaRows: IncomingRow[];
  prices: SecurityPrice[];
  errors: string[];
}

const str = (r: RawRecord, k: string) => String(r[k] ?? '').trim();

export function buildSampleDataset(
  inputs: SampleInputs,
  opts: { asOf: string; createdAt?: string },
): SampleDataset {
  const errors: string[] = [];
  const accounts = new Map<string, Account>();
  const cashByAccount = new Map<string, number>();
  const lots: NewTransaction[] = [];

  let recs: RawRecord[] = [];
  try {
    recs = parseRecords(inputs.openingLotsCsv, ['lots', 'holdings']);
  } catch (e) {
    errors.push(`opening_lots: ${(e as Error).message}`);
  }
  recs.forEach((r, i) => {
    const label = `opening_lots row ${i + 2}`;
    const owner = str(r, 'owner') as Owner;
    const category = str(r, 'category') as Category;
    const name = str(r, 'account_name');
    if (!(OWNERS as readonly string[]).includes(owner)) return void errors.push(`${label}: unknown owner "${owner}"`);
    if (!(CATEGORIES as readonly string[]).includes(category))
      return void errors.push(`${label}: unknown category "${category}"`);
    if (!name) return void errors.push(`${label}: missing account_name`);
    const id = slugify(name);
    if (!accounts.has(id))
      accounts.set(id, {
        id,
        owner,
        category,
        tax_treatment: inferTaxTreatment(name, category),
        name,
        notes: null,
        created_at: opts.createdAt ?? SAMPLE_BASELINE_DATE,
      });

    const cash = parseNumber(r['cash_balance']) ?? 0;
    if (cash) cashByAccount.set(id, (cashByAccount.get(id) ?? 0) + cash);

    const ticker = str(r, 'ticker').toUpperCase();
    const shares = parseNumber(r['shares']) ?? 0;
    if (!ticker || ticker === 'CASH' || shares <= 0) return;
    const date = parseDateLoose(str(r, 'purchase_date'));
    const cost = parseNumber(r['cost_basis_per_share']);
    if (!date || cost === null) return void errors.push(`${label}: invalid purchase_date/cost_basis_per_share`);
    lots.push({
      account_id: id, tx_date: date, tx_type: 'OPENING_LOT', ticker, shares, price_per_share: cost,
      fees: 0, cash_impact: 0, lot_method: 'FIFO', notes: 'Opening lot (sample baseline)',
    });
  });

  const cashRows: NewTransaction[] = [...cashByAccount.entries()].map(([id, cash]) => ({
    account_id: id, tx_date: SAMPLE_BASELINE_DATE, tx_type: 'OPENING_LOT', ticker: null, shares: 0,
    price_per_share: 0, fees: 0, cash_impact: Math.round(cash * 100) / 100, lot_method: 'FIFO',
    notes: 'Opening cash baseline (sample)',
  }));

  const openingRows: IncomingRow[] = [...cashRows, ...lots].map((tx) => ({ tx, errors: [] }));

  const accountIdByName = new Map([...accounts.values()].map((a) => [a.name.toLowerCase(), a.id] as const));
  const deltaRows = parseTransactionsInput(inputs.transactionsCsv, {
    validAccountIds: new Set(accounts.keys()),
    accountIdByName,
  });
  deltaRows.forEach((r, i) => r.errors.forEach((e) => errors.push(`transactions_delta row ${i + 2}: ${e}`)));

  const pr = parsePricesInput(inputs.pricesCsv, opts.asOf);
  pr.errors.forEach((e) => errors.push(`security_prices: ${e}`));
  const prices: SecurityPrice[] = pr.rows.map((p) => ({ ticker: p.ticker, price_date: p.price_date, price: p.price }));

  return { accounts: [...accounts.values()], openingRows, deltaRows, prices, errors };
}
