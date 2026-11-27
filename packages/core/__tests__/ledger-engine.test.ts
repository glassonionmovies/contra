/**
 * ledger-engine.test.ts — Lot replay (FIFO/LIFO/SPEC_ID), partial sales, DRIP, splits, holding
 * terms, margin cash, TLH eligibility and wash-sale detection.
 */
import { describe, expect, it } from 'vitest';
import {
  computePortfolio,
  holdingTerm,
  replayLedger,
  summarize,
  type Account,
  type SecurityPrice,
  type Transaction,
} from '../src';

const accounts: Account[] = [
  { id: 'm-nr', owner: 'Mudit', category: 'Non-Retirement', tax_treatment: 'TAXABLE', name: 'Mudit NR', notes: null, created_at: '2025-01-01' },
  { id: 'a-nr', owner: 'Aditi', category: 'Non-Retirement', tax_treatment: 'TAXABLE', name: 'Aditi NR', notes: null, created_at: '2025-01-01' },
  { id: 'm-ira', owner: 'Mudit', category: 'Retirement', tax_treatment: 'PRE_TAX', name: 'Mudit IRA', notes: null, created_at: '2025-01-01' },
];

function ledger() {
  let n = 0;
  const rows: Transaction[] = [];
  const add = (o: Partial<Transaction> & Pick<Transaction, 'account_id' | 'tx_date' | 'tx_type'>) => {
    n++;
    rows.push({
      id: n, ticker: null, shares: 0, price_per_share: 0, fees: 0, cash_impact: 0, lot_method: 'FIFO',
      tx_fingerprint: `fp${n}`, notes: null, ...o,
    });
    return n;
  };
  return { rows, add };
}
const px = (ticker: string, price: number, price_date = '2026-06-01'): SecurityPrice => ({ ticker, price, price_date });

function twoLotBase() {
  const l = ledger();
  l.add({ account_id: 'm-nr', tx_date: '2025-01-02', tx_type: 'BUY', ticker: 'XYZ', shares: 100, price_per_share: 10, cash_impact: -1000 });
  l.add({ account_id: 'm-nr', tx_date: '2025-06-01', tx_type: 'BUY', ticker: 'XYZ', shares: 50, price_per_share: 12, cash_impact: -600 });
  return l;
}

describe('lot matching', () => {
  it('FIFO partial sale spans lots and splits Long vs Short term', () => {
    const l = twoLotBase();
    l.add({ account_id: 'm-nr', tx_date: '2026-03-01', tx_type: 'SELL', ticker: 'XYZ', shares: 120, price_per_share: 15, cash_impact: 1800 });
    const s = replayLedger(accounts, l.rows);
    expect(s.cashByAccount['m-nr']).toBe(200);
    expect(s.disposals).toHaveLength(2);
    expect(s.disposals[0]).toMatchObject({ shares_sold: 100, cost_basis_total: 1000, proceeds_total: 1500, realized_gl: 500, holding_term: 'LONG' });
    expect(s.disposals[1]).toMatchObject({ shares_sold: 20, cost_basis_total: 240, proceeds_total: 300, realized_gl: 60, holding_term: 'SHORT' });
    expect(s.lots.find((x) => x.id === 2)!.remaining_shares).toBe(30);
    expect(s.lots.find((x) => x.id === 1)!.remaining_shares).toBe(0);
  });

  it('LIFO consumes the newest lot first', () => {
    const l = twoLotBase();
    l.add({ account_id: 'm-nr', tx_date: '2026-03-01', tx_type: 'SELL', ticker: 'XYZ', shares: 60, price_per_share: 15, cash_impact: 900, lot_method: 'LIFO' });
    const s = replayLedger(accounts, l.rows);
    expect(s.disposals.map((d) => [d.tax_lot_id, d.shares_sold, d.realized_gl])).toEqual([
      [2, 50, 150],
      [1, 10, 50],
    ]);
  });

  it('SPEC_ID honors named lots, then falls back to FIFO', () => {
    const l = twoLotBase();
    l.add({ account_id: 'm-nr', tx_date: '2026-03-01', tx_type: 'SELL', ticker: 'XYZ', shares: 30, price_per_share: 15, cash_impact: 450, lot_method: 'SPEC_ID', notes: 'SPEC:2025-06-01' });
    let s = replayLedger(accounts, l.rows);
    expect(s.disposals).toHaveLength(1);
    expect(s.disposals[0]).toMatchObject({ tax_lot_id: 2, cost_basis_total: 360, realized_gl: 90 });

    const l2 = twoLotBase();
    l2.add({ account_id: 'm-nr', tx_date: '2026-03-01', tx_type: 'SELL', ticker: 'XYZ', shares: 60, price_per_share: 15, cash_impact: 900, lot_method: 'SPEC_ID', notes: 'SPEC:2025-06-01=20' });
    s = replayLedger(accounts, l2.rows);
    expect(s.disposals.map((d) => [d.tax_lot_id, d.shares_sold])).toEqual([[2, 20], [1, 40]]);
  });

  it('warns (and never invents basis) when selling more than held', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2025-01-02', tx_type: 'BUY', ticker: 'XYZ', shares: 10, price_per_share: 10, cash_impact: -100 });
    l.add({ account_id: 'm-nr', tx_date: '2026-01-02', tx_type: 'SELL', ticker: 'XYZ', shares: 15, price_per_share: 10, cash_impact: 150 });
    const s = replayLedger(accounts, l.rows);
    expect(s.warnings).toHaveLength(1);
    expect(s.disposals).toHaveLength(1);
    expect(s.disposals[0].shares_sold).toBe(10);
  });
});

describe('holding period', () => {
  it('<= 365 days is SHORT, > 365 is LONG', () => {
    expect(holdingTerm('2025-01-01', '2026-01-01')).toBe('SHORT'); // exactly 365
    expect(holdingTerm('2025-01-01', '2026-01-02')).toBe('LONG');
    expect(holdingTerm('2024-02-29', '2025-02-28')).toBe('SHORT');
  });
});

describe('DRIP and SPLIT', () => {
  it('DRIP opens a lot; a 4-for-1 split scales shares and divides basis', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2025-01-10', tx_type: 'BUY', ticker: 'SPL', shares: 100, price_per_share: 50, cash_impact: -5000 });
    l.add({ account_id: 'm-nr', tx_date: '2025-04-10', tx_type: 'DRIP', ticker: 'SPL', shares: 2, price_per_share: 52 });
    l.add({ account_id: 'm-nr', tx_date: '2025-08-01', tx_type: 'SPLIT', ticker: 'SPL', shares: 4 });
    l.add({ account_id: 'm-nr', tx_date: '2025-09-01', tx_type: 'BUY', ticker: 'SPL', shares: 10, price_per_share: 14, cash_impact: -140 });
    const s = replayLedger(accounts, l.rows);
    const [a, b, c] = s.lots;
    expect(a).toMatchObject({ remaining_shares: 400, cost_basis_per_share: 12.5 });
    expect(b).toMatchObject({ remaining_shares: 8, cost_basis_per_share: 13 });
    expect(c).toMatchObject({ remaining_shares: 10, cost_basis_per_share: 14 }); // post-split buy untouched
    expect(s.cashByAccount['m-nr']).toBe(-5140);
  });

  it('BUY fees are capitalized into cost basis', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'FEE', shares: 10, price_per_share: 100, fees: 10, cash_impact: -1010 });
    expect(replayLedger(accounts, l.rows).lots[0].cost_basis_per_share).toBe(101);
  });
});

describe('margin / negative cash', () => {
  it('negative cash deducts from net account value and is reported as margin debit', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2026-01-02', tx_type: 'OPENING_LOT', cash_impact: 1000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-02-01', tx_type: 'BUY', ticker: 'MRG', shares: 100, price_per_share: 50, cash_impact: -5000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-03-01', tx_type: 'MARGIN_INTEREST', cash_impact: -25 });
    const model = computePortfolio(accounts, l.rows, [px('MRG', 55)], '2026-06-01');
    expect(model.state.cashByAccount['m-nr']).toBe(-4025);
    const s = summarize(model, { owner: 'ALL', category: 'ALL' });
    expect(s.cash).toBe(-4025);
    expect(s.margin_debit).toBe(4025);
    expect(s.equities).toBe(5500);
    expect(s.net_value).toBe(1475);
  });
});

describe('wash sales (±30 days, any household account)', () => {
  function lossScenario(replacement: boolean) {
    const l = ledger();
    const lotBuy = l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    if (replacement) l.add({ account_id: 'a-nr', tx_date: '2026-03-01', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-03-10', tx_type: 'SELL', ticker: 'WSH', shares: 10, price_per_share: 80, cash_impact: 800 });
    return { rows: l.rows, lotBuy };
  }

  it("flags a loss SELL when ANOTHER owner's account bought the ticker within 30 days", () => {
    const { rows } = lossScenario(true);
    const model = computePortfolio(accounts, rows, [], '2026-06-01');
    expect(model.state.disposals[0].realized_gl).toBe(-200);
    expect(model.state.disposals[0].is_wash_sale).toBe(true);
    const f = model.washFlags.find((x) => x.kind === 'REALIZED')!;
    expect(f.replacements[0]).toMatchObject({ owner: 'Aditi', tx_date: '2026-03-01' });
    expect(f.loss).toBe(-200);
    expect(summarize(model, { owner: 'ALL', category: 'ALL' }).wash_disallowed).toBe(-200);
  });

  it('counts DRIP within the window and also purchases AFTER the sale', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-03-10', tx_type: 'SELL', ticker: 'WSH', shares: 10, price_per_share: 80, cash_impact: 800 });
    l.add({ account_id: 'm-ira', tx_date: '2026-04-09', tx_type: 'DRIP', ticker: 'WSH', shares: 0.5, price_per_share: 81 }); // +30d
    expect(computePortfolio(accounts, l.rows, [], '2026-06-01').state.disposals[0].is_wash_sale).toBe(true);
    const l2 = ledger();
    l2.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l2.add({ account_id: 'm-nr', tx_date: '2026-03-10', tx_type: 'SELL', ticker: 'WSH', shares: 10, price_per_share: 80, cash_impact: 800 });
    l2.add({ account_id: 'm-ira', tx_date: '2026-04-10', tx_type: 'DRIP', ticker: 'WSH', shares: 0.5, price_per_share: 81 }); // +31d
    expect(computePortfolio(accounts, l2.rows, [], '2026-06-01').state.disposals[0].is_wash_sale).toBe(false);
  });

  it('does not flag when no replacement exists, nor for the lot’s own purchase, nor for gains', () => {
    const { rows } = lossScenario(false);
    expect(computePortfolio(accounts, rows, [], '2026-06-01').washFlags).toHaveLength(0);
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'a-nr', tx_date: '2026-03-01', tx_type: 'BUY', ticker: 'WSH', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-03-10', tx_type: 'SELL', ticker: 'WSH', shares: 10, price_per_share: 120, cash_impact: 1200 });
    expect(computePortfolio(accounts, l.rows, [], '2026-06-01').washFlags).toHaveLength(0);
  });
});

describe('TLH candidates', () => {
  it('only Non-Retirement open loss lots with a known price qualify', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'LOS', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'm-ira', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'LOS', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'm-nr', tx_date: '2026-01-05', tx_type: 'BUY', ticker: 'NOP', shares: 10, price_per_share: 100, cash_impact: -1000 });
    const model = computePortfolio(accounts, l.rows, [px('LOS', 90)], '2026-06-01');
    expect(model.tlhCandidates).toHaveLength(1);
    expect(model.tlhCandidates[0]).toMatchObject({ account_id: 'm-nr', ticker: 'LOS', unrealized_gl: -100, term: 'SHORT' });
    expect(model.lots.find((x) => x.ticker === 'NOP')).toMatchObject({ has_price: false, unrealized_gl: 0, tlh_eligible: false });
  });

  it('flags harvest-date wash risk from a purchase in the last 30 days and gives a clear date', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2025-10-05', tx_type: 'BUY', ticker: 'LOS', shares: 10, price_per_share: 100, cash_impact: -1000 });
    l.add({ account_id: 'a-nr', tx_date: '2026-05-20', tx_type: 'BUY', ticker: 'LOS', shares: 1, price_per_share: 92, cash_impact: -92 });
    const model = computePortfolio(accounts, l.rows, [px('LOS', 90)], '2026-06-01');
    const lot = model.lots.find((x) => x.account_id === 'm-nr')!;
    expect(lot.wash_sale_risk).toBe(true);
    expect(lot.wash).toMatchObject({ window: 'HARVEST_DATE', clear_date: '2026-06-20' });
  });
});

describe('YTD realized', () => {
  it('excludes disposals from prior years', () => {
    const l = ledger();
    l.add({ account_id: 'm-nr', tx_date: '2024-01-05', tx_type: 'BUY', ticker: 'OLD', shares: 20, price_per_share: 10, cash_impact: -200 });
    l.add({ account_id: 'm-nr', tx_date: '2025-12-30', tx_type: 'SELL', ticker: 'OLD', shares: 10, price_per_share: 15, cash_impact: 150 });
    l.add({ account_id: 'm-nr', tx_date: '2026-02-01', tx_type: 'SELL', ticker: 'OLD', shares: 10, price_per_share: 16, cash_impact: 160 });
    const model = computePortfolio(accounts, l.rows, [], '2026-06-01');
    expect(model.ytdDisposals).toHaveLength(1);
    expect(summarize(model, { owner: 'ALL', category: 'ALL' }).realized_lt).toBe(60);
  });
});
