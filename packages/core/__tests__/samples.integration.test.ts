/**
 * samples.integration.test.ts — End-to-end: samples/*.csv → parsers → dedup → ledger engine.
 * Expected values below are hand-derived from the CSVs (see inline arithmetic), as of 2026-11-26.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildSampleDataset,
  commitPreview,
  computePortfolio,
  countByStatus,
  previewIngestion,
  summarize,
  slugify,
  buildSnapshots,
  type Transaction,
} from '../src';

const read = (f: string) => readFileSync(fileURLToPath(new URL(`../../../samples/${f}`, import.meta.url)), 'utf8');
const AS_OF = '2026-11-26';

const ds = buildSampleDataset(
  {
    openingLotsCsv: read('opening_lots.csv'),
    transactionsCsv: read('transactions_delta.csv'),
    pricesCsv: read('security_prices.csv'),
  },
  { asOf: AS_OF },
);

function ingestAll() {
  const preview = previewIngestion([...ds.openingRows, ...ds.deltaRows], new Set());
  const txs = commitPreview(preview, 1);
  return { preview, txs };
}
const id = (name: string) => slugify(name);

describe('samples/*.csv parse cleanly', () => {
  it('builds 9 accounts, 10 prices and 7 delta rows with no parse errors', () => {
    expect(ds.errors).toEqual([]);
    expect(ds.accounts).toHaveLength(9);
    expect(ds.prices).toHaveLength(10);
    expect(ds.deltaRows).toHaveLength(7);
    expect(ds.deltaRows.every((r) => r.tx !== null)).toBe(true);
  });

  it('commits every row as NEW on a fresh database', () => {
    const { preview } = ingestAll();
    expect(countByStatus(preview)).toEqual({ new: preview.length, duplicate: 0, invalid: 0 });
  });
});

describe('ledger replay of the sample dataset', () => {
  const { txs } = ingestAll();
  const model = computePortfolio(ds.accounts, txs, ds.prices, AS_OF);
  const cash = (name: string) => model.state.cashByAccount[id(name)];

  it('derives exact account cash balances', () => {
    expect(cash('Mudit Employer 401(k)')).toBeCloseTo(4250.0, 2);
    // 11,800 opening + 8,960 AAPL sale + 10,825 MSFT sale + 182.40 VTI dividend
    expect(cash('Mudit Individual Brokerage')).toBeCloseTo(31767.4, 2);
    // 48,500 opening + 5,000 ACH deposit
    expect(cash('Mudit High-Yield Cash Reserve')).toBeCloseTo(53500.0, 2);
    expect(cash('Mudit Rollover IRA')).toBeCloseTo(1950.0, 2);
    expect(cash('Aditi Roth IRA')).toBeCloseTo(2150.0, 2);
    // 8,400 opening + 6,410 TSLA sale - 2,130 NVDA buy - 3,500 margin draw
    expect(cash('Aditi Individual Brokerage')).toBeCloseTo(9180.0, 2);
    expect(cash('Aditi Household Cash Reserve')).toBeCloseTo(32400.0, 2);
    expect(cash('Arth 529 College Savings')).toBeCloseTo(3800.0, 2);
    expect(cash('Arth UTMA Custodial Brokerage')).toBeCloseTo(2950.0, 2);
  });

  it('ingests the Aditi MARGIN_DRAW as a -3,500.00 cash impact', () => {
    const draw = txs.find((t) => t.tx_type === 'MARGIN_DRAW')!;
    expect(draw.account_id).toBe(id('Aditi Individual Brokerage'));
    expect(draw.cash_impact).toBe(-3500);
  });

  it('realizes the AAPL trim as a Long-Term gain', () => {
    // 40 sh * (224.00 - 186.40) = 1,504.00; lot opened 2024-01-18 (> 365d)
    expect(model.ytdDisposals).toHaveLength(1);
    const d = model.ytdDisposals[0];
    expect(d.ticker).toBe('AAPL');
    expect(d.holding_term).toBe('LONG');
    expect(d.realized_gl).toBe(1504);
    const s = summarize(model, { owner: 'ALL', category: 'ALL' });
    expect(s.realized_lt).toBe(1504);
    expect(s.realized_st).toBe(0);
    expect(s.realized_net).toBe(1504);
  });

  it('surfaces sells that have no matching lot as ledger warnings (never fabricates basis)', () => {
    expect(model.state.warnings).toHaveLength(2);
    expect(model.state.warnings.join('\n')).toMatch(/Oversold TSLA in aditi-individual-brokerage/);
    expect(model.state.warnings.join('\n')).toMatch(/Oversold MSFT in mudit-individual-brokerage/);
  });

  it('finds TLH candidates NVDA and ARKK (Non-Retirement loss lots only)', () => {
    expect(model.tlhCandidates.map((l) => `${l.owner}:${l.ticker}`)).toEqual([
      'Aditi:ARKK', // 150 * (51.40 - 62.90) = -1,725.00
      'Mudit:NVDA', // 120 * (141.25 - 149.80) = -1,026.00
      'Aditi:NVDA', //  15 * (141.25 - 142.00) =    -11.25
    ]);
    expect(new Set(model.tlhCandidates.map((l) => l.ticker))).toEqual(new Set(['NVDA', 'ARKK']));
    expect(model.tlhCandidates.map((l) => l.unrealized_gl)).toEqual([-1725, -1026, -11.25]);
  });

  it("flags Mudit's NVDA lot for the 30-day cross-account wash window from Aditi's 2026-07-02 purchase", () => {
    const flags = model.washFlags.filter((f) => f.kind === 'TLH_RISK');
    expect(flags).toHaveLength(1);
    const f = flags[0];
    expect(f.ticker).toBe('NVDA');
    expect(f.account_id).toBe(id('Mudit Individual Brokerage'));
    expect(f.replacements).toHaveLength(1);
    expect(f.replacements[0]).toMatchObject({
      owner: 'Aditi',
      account_id: id('Aditi Individual Brokerage'),
      tx_date: '2026-07-02',
      tx_type: 'BUY',
    });
    const lot = model.lots.find((l) => l.account_id === id('Mudit Individual Brokerage') && l.ticker === 'NVDA')!;
    expect(lot.wash_sale_risk).toBe(true);
    // Purchase is 18d from the lot's 2026-06-14 acquisition, but far from today:
    expect(f.window).toBe('LOT_DATE');
    expect(f.clear_date).toBeUndefined();
    // ARKK has no same-ticker purchase anywhere in the household.
    expect(model.lots.find((l) => l.ticker === 'ARKK')!.wash_sale_risk).toBe(false);
    expect(model.washFlags.filter((w) => w.kind === 'REALIZED')).toHaveLength(0);
  });

  it('values equities from sample prices (Arth household slice)', () => {
    // 140*294.50 + 180*72.40 + 32*546.30 + 35*238.10
    const s = summarize(model, { owner: 'Arth', category: 'ALL' });
    expect(s.equities).toBeCloseTo(80077.1, 2);
    expect(s.cash).toBeCloseTo(6750, 2);
  });

  it('records an initial valuation snapshot for each owner/category with accounts', () => {
    const snaps = buildSnapshots(model, AS_OF);
    expect(snaps.length).toBe(5); // Mudit R/NR, Aditi R/NR, Arth Education
    const total = snaps.reduce((s, r) => s + r.cash + r.equities, 0);
    expect(total).toBeCloseTo(summarize(model, { owner: 'ALL', category: 'ALL' }).net_value, 2);
  });
});

describe('re-ingesting samples/transactions_delta.csv', () => {
  const { txs } = ingestAll();
  const existing = new Set(txs.map((t) => t.tx_fingerprint));
  const before = computePortfolio(ds.accounts, txs, ds.prices, AS_OF);

  it('flags 100% of rows SKIP (Duplicate) with zero balance drift', () => {
    const again = buildSampleDataset(
      { openingLotsCsv: read('opening_lots.csv'), transactionsCsv: read('transactions_delta.csv'), pricesCsv: read('security_prices.csv') },
      { asOf: AS_OF },
    );
    const preview = previewIngestion(again.deltaRows, existing);
    expect(preview).toHaveLength(7);
    expect(preview.every((r) => r.status === 'SKIP_DUPLICATE')).toBe(true);
    expect(preview.every((r) => r.label === 'SKIP (Duplicate)')).toBe(true);

    const committed: Transaction[] = commitPreview(preview, 1000);
    expect(committed).toHaveLength(0);

    const after = computePortfolio(ds.accounts, [...txs, ...committed], ds.prices, AS_OF);
    expect(after.state.cashByAccount).toEqual(before.state.cashByAccount);
    expect(after.lots).toEqual(before.lots);
  });

  it('also skips duplicates when the whole file set is re-ingested', () => {
    const preview = previewIngestion([...ds.openingRows, ...ds.deltaRows], existing);
    expect(countByStatus(preview)).toEqual({ new: 0, duplicate: preview.length, invalid: 0 });
  });
});
