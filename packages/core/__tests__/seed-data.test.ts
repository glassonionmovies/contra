/**
 * seed-data.test.ts — The built-in demo household has every scenario the dashboard must showcase.
 */
import { describe, expect, it } from 'vitest';
import { buildSeedDataset, buildTaxableLotsCsv, buildWeeklyCapitalFlow, computePortfolio, estimateCaTaxLiability, summarize, summarizeEquities, previewIngestion, SEED_TRANSACTIONS_RAW } from '../src';

const seed = buildSeedDataset();
const model = computePortfolio(seed.accounts, seed.transactions, seed.prices, seed.asOf);
const ALL = { owner: 'ALL', category: 'ALL' } as const;

describe('seed dataset', () => {
  it('has Mudit ×4, Aditi ×4, Arth ×2 accounts and a clean ledger', () => {
    const by = (o: string) => seed.accounts.filter((a) => a.owner === o).length;
    expect([by('Mudit'), by('Aditi'), by('Arth')]).toEqual([4, 4, 2]);
    expect(model.state.warnings).toEqual([]);
    expect(seed.transactions.length).toBe(SEED_TRANSACTIONS_RAW.length);
    expect(new Set(seed.transactions.map((t) => t.tx_fingerprint)).size).toBe(seed.transactions.length);
  });

  it('shows a margin debit on Mudit brokerage that reduces net value', () => {
    const cash = model.state.cashByAccount['mudit-brokerage'];
    expect(cash).toBeLessThan(0);
    const s = summarize(model, { owner: 'Mudit', category: 'Non-Retirement' });
    expect(s.margin_debit).toBeCloseTo(-cash, 2);
    expect(s.net_value).toBeCloseTo(s.equities + cash, 2);
  });

  it('has 2026 YTD realized activity in both terms', () => {
    const s = summarize(model, ALL);
    // ST: NVDA +1,028.00 offset by the AMZN wash-sale loss -1,184.00
    expect(model.ytdDisposals.some((d) => d.holding_term === 'SHORT' && d.realized_gl > 0)).toBe(true);
    expect(s.realized_st).toBeCloseTo(-156, 2);
    expect(s.realized_lt).toBeGreaterThan(0);
    expect(s.wash_disallowed).toBeCloseTo(-1184, 2);
  });

  it('has TLH candidates including a harvest-date wash risk (Arth TSLA buy) and PYPL/INTC', () => {
    const tickers = model.tlhCandidates.map((l) => l.ticker);
    expect(tickers).toEqual(expect.arrayContaining(['TSLA', 'INTC', 'PYPL', 'AMZN']));
    const tsla = model.tlhCandidates.find((l) => l.ticker === 'TSLA')!;
    expect(tsla.wash).toMatchObject({ window: 'HARVEST_DATE', clear_date: '2026-12-13' });
    expect(tsla.wash!.replacements[0].owner).toBe('Arth');
  });

  it('has a realized cross-account wash sale (Mudit AMZN loss ← Aditi AMZN buy)', () => {
    const f = model.washFlags.find((x) => x.kind === 'REALIZED')!;
    expect(f).toMatchObject({ ticker: 'AMZN', account_id: 'mudit-brokerage', ref_date: '2026-10-22' });
    expect(f.loss).toBeCloseTo(-1184, 2);
    expect(f.replacements[0]).toMatchObject({ owner: 'Aditi', tx_date: '2026-11-05' });
  });

  it('has 4 historical snapshot dates derived from ledger replay, never from thin air', () => {
    expect(new Set(seed.snapshots.map((s) => s.snap_date)).size).toBe(4);
    expect(seed.snapshots.length).toBe(4 * 8); // 8 owner/category combos
    const sep = seed.snapshots.filter((s) => s.snap_date === '2026-09-30');
    const mudBrk = sep.find((s) => s.owner === 'Mudit' && s.category === 'Non-Retirement')!;
    const asOfSep = computePortfolio(seed.accounts, seed.transactions, seed.prices, '2026-09-30');
    expect(mudBrk.cash + mudBrk.equities).toBeCloseTo(summarize(asOfSep, { owner: 'Mudit', category: 'Non-Retirement' }).net_value, 2);
  });

  it('is idempotent on re-ingest', () => {
    const p = previewIngestion(SEED_TRANSACTIONS_RAW.map((tx) => ({ tx, errors: [] })), new Set(seed.transactions.map((t) => t.tx_fingerprint)));
    expect(p.every((r) => r.status === 'SKIP_DUPLICATE')).toBe(true);
  });

  it('aggregates equities across accounts with weights summing to 100%', () => {
    const eq = summarizeEquities(model, ALL);
    expect(eq.length).toBeGreaterThan(5);
    expect(eq.reduce((s, e) => s + e.weight, 0)).toBeCloseTo(100, 1);
    const vti = eq.find((e) => e.ticker === 'VTI')!;
    expect(vti.account_count).toBeGreaterThan(2);
    expect(vti.by_tax_treatment.TAX_FREE + vti.by_tax_treatment.PRE_TAX + vti.by_tax_treatment.TAXABLE).toBeCloseTo(vti.market_value, 2);
  });

  it('computes weekly capital flow strictly from persisted transactions', () => {
    const flow = buildWeeklyCapitalFlow(seed.accounts, seed.transactions, ALL, 'YTD', seed.asOf);
    expect(flow.points.length).toBeGreaterThan(5);
    expect(flow.totals.buys).toBeGreaterThan(0);
    expect(flow.totals.dividends).toBeGreaterThan(0);
    expect(flow.totals.fees_and_interest).toBeLessThan(0);
  });

  it('exports taxable open tax lots CSV with LLM instruction preamble and excludes retirement lots', () => {
    const exp = buildTaxableLotsCsv(model, ALL);
    expect(exp.accountCount).toBeGreaterThan(0);
    expect(exp.lotCount).toBeGreaterThan(0);
    expect(exp.csv).toContain('# LLM TAX-LOT ANALYSIS INSTRUCTIONS');
    expect(exp.csv).toContain('# YOUR TASK — IDENTIFY THE MOST IMPORTANT ACTIONS');
    expect(exp.csv).toContain('# --- DATA START ---');
    expect(exp.csv).toContain('account_id,account_name,owner,category,tax_treatment,ticker,open_date');
    const dataLines = exp.csv
      .split('\n')
      .filter((line) => line.trim() && !line.startsWith('#'));
    // header + lotCount rows
    expect(dataLines.length).toBe(exp.lotCount + 1);
    // Ensure only TAXABLE rows appear (no PRE_TAX or TAX_FREE)
    for (const row of dataLines.slice(1)) {
      expect(row).toContain(',TAXABLE,');
      expect(row).not.toContain(',PRE_TAX,');
      expect(row).not.toContain(',TAX_FREE,');
    }
  });

  it('estimates CA >$1M W-2 year-end tax liability strictly from TAXABLE accounts', () => {
    const est = estimateCaTaxLiability(model, seed.transactions, ALL);
    expect(est.year).toBe(seed.asOf.slice(0, 4));
    expect(est.taxable_account_count).toBeGreaterThan(0);
    expect(est.qualified_dividends).toBeGreaterThan(0);
    expect(est.div_int_tax).toBeGreaterThan(0);
    expect(est.total_tax).toBeCloseTo(est.cap_gains_tax + est.div_int_tax, 2);

    // Filtering to Retirement only must yield $0 taxable liability
    const retOnly = estimateCaTaxLiability(model, seed.transactions, { owner: 'ALL', category: 'Retirement' });
    expect(retOnly.taxable_account_count).toBe(0);
    expect(retOnly.total_tax).toBe(0);
  });
});
