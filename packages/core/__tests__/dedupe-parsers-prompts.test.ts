/**
 * dedupe-parsers-prompts.test.ts — SHA-256 vectors, fingerprint determinism, duplicate rejection,
 * CSV/JSON parsing, reconciliation and prompt watermarks.
 */
import { describe, expect, it } from 'vitest';
import {
  buildHoldingsPrompt,
  buildHoldingsSeedPrompt,
  buildMasterIngestPrompt,
  buildMultiOpeningTransactions,
  buildPricePrompt,
  buildSplitPrompt,
  buildTransactionPrompt,
  computeFingerprint,
  computePortfolio,
  fixed2,
  fixed6,
  nextAvailableFingerprint,
  parseHoldingsInput,
  parsePricesInput,
  parseSplitsInput,
  parseTransactionsInput,
  previewIngestion,
  reconcileAccount,
  sha256Hex,
  buildOpeningTransactions,
  commitPreview,
  type Account,
} from '../src';

describe('sha256', () => {
  it('matches NIST vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(sha256Hex('é€😀')).toHaveLength(64);
  });
});

describe('fingerprint', () => {
  const base = { account_id: 'acct', tx_date: '2026-11-18', tx_type: 'BUY' as const, ticker: 'aapl', shares: 10, cash_impact: -2471 };
  it('formats fixed6/fixed2 without negative zero', () => {
    expect(fixed6(10)).toBe('10.000000');
    expect(fixed2(-2471)).toBe('-2471.00');
    expect(fixed2(-0.001)).toBe('0.00');
  });
  it('equals SHA256 of the pipe-joined canonical string', () => {
    expect(computeFingerprint(base, 0)).toBe(sha256Hex('acct|2026-11-18|BUY|AAPL|10.000000|-2471.00|0'));
  });
  it('differs by batch_seq_index and by every field', () => {
    const f0 = computeFingerprint(base, 0);
    expect(computeFingerprint(base, 1)).not.toBe(f0);
    expect(computeFingerprint({ ...base, shares: 11 }, 0)).not.toBe(f0);
    expect(computeFingerprint({ ...base, tx_date: '2026-11-19' }, 0)).not.toBe(f0);
  });
});

describe('ingestion preview', () => {
  const ctx = { validAccountIds: new Set(['acct']), defaultAccountId: 'acct' };
  const csv = [
    'tx_date,tx_type,ticker,shares,price_per_share,fees,cash_impact,notes',
    '2026-11-18,BUY,AAPL,10,247.10,0,-2471.00,',
    '2026-11-18,BUY,AAPL,10,247.10,0,-2471.00,second identical fill',
    '2026-11-19,SELL,MSFT,5,512.30,0,2561.50,',
  ].join('\n');

  it('keeps legitimate identical same-day trades via batch_seq_index', () => {
    const p = previewIngestion(parseTransactionsInput(csv, ctx), new Set());
    expect(p.map((r) => r.status)).toEqual(['NEW', 'NEW', 'NEW']);
    expect(p[0].fingerprint).not.toBe(p[1].fingerprint);
    expect([p[0].batch_seq_index, p[1].batch_seq_index]).toEqual([0, 1]);
  });

  it('flags an overlapping re-paste as SKIP (Duplicate) and only commits genuinely new rows', () => {
    const first = commitPreview(previewIngestion(parseTransactionsInput(csv, ctx), new Set()), 1);
    const existing = new Set(first.map((t) => t.tx_fingerprint));
    const overlap = csv + '\n2026-11-20,DIVIDEND,AAPL,0,0,0,12.50,';
    const p = previewIngestion(parseTransactionsInput(overlap, ctx), existing);
    expect(p.map((r) => r.label)).toEqual(['SKIP (Duplicate)', 'SKIP (Duplicate)', 'SKIP (Duplicate)', 'NEW']);
    expect(commitPreview(p, 10)).toHaveLength(1);
  });

  it('a re-paste with one more identical fill adds only that fill', () => {
    const one = csv.split('\n').filter((l, i) => i !== 2).join('\n');
    const first = commitPreview(previewIngestion(parseTransactionsInput(one, ctx), new Set()), 1);
    const p = previewIngestion(parseTransactionsInput(csv, ctx), new Set(first.map((t) => t.tx_fingerprint)));
    expect(p.map((r) => r.status)).toEqual(['SKIP_DUPLICATE', 'NEW', 'SKIP_DUPLICATE']);
  });

  it('marks bad rows INVALID with reasons', () => {
    const p = previewIngestion(parseTransactionsInput('tx_date,tx_type,ticker,shares\n2026-13-45,BUY,AAPL,1\n2026-01-01,JUGGLE,AAPL,1\n2026-01-01,BUY,,1', ctx), new Set());
    expect(p.every((r) => r.status === 'INVALID')).toBe(true);
    expect(p[0].errors.join()).toMatch(/tx_date/);
    expect(p[1].errors.join()).toMatch(/tx_type/);
    expect(p[2].errors.join()).toMatch(/ticker/);
  });

  it('nextAvailableFingerprint skips taken sequence numbers', () => {
    const tx = { account_id: 'acct', tx_date: '2026-01-01', tx_type: 'FEE' as const, ticker: null, shares: 0, cash_impact: -5 };
    const taken = new Set([computeFingerprint(tx, 0), computeFingerprint(tx, 1)]);
    expect(nextAvailableFingerprint(tx, taken).seq).toBe(2);
  });
});

describe('parsers', () => {
  it('normalizes signs, US dates, $ amounts, JSON and code fences', () => {
    const ctx = { validAccountIds: new Set(['acct']), defaultAccountId: 'acct' };
    const rows = parseTransactionsInput('```csv\ndate,type,symbol,qty,price,amount\n11/18/2026,Bought,aapl,10,$247.10,"$2,471.00"\n```', ctx);
    expect(rows[0].tx).toMatchObject({ tx_date: '2026-11-18', tx_type: 'BUY', ticker: 'AAPL', cash_impact: -2471 });
    const json = parseTransactionsInput(JSON.stringify({ transactions: [{ tx_date: '2026-01-02', tx_type: 'MARGIN_DRAW', cash_impact: 500 }] }), ctx);
    expect(json[0].tx).toMatchObject({ tx_type: 'MARGIN_DRAW', cash_impact: -500, ticker: null });
  });

  it('parses prices from CSV (with/without header), JSON array and ticker map', () => {
    expect(parsePricesInput('ticker,price,updated_date\nAAPL,238.10,2026-11-26', '2026-01-01').rows).toEqual([{ ticker: 'AAPL', price: 238.1, price_date: '2026-11-26' }]);
    expect(parsePricesInput('AAPL,238.10\nMSFT,$442', '2026-11-26').rows).toHaveLength(2);
    expect(parsePricesInput('[{"symbol":"VTI","price":294.5}]', '2026-11-26').rows[0]).toMatchObject({ ticker: 'VTI', price_date: '2026-11-26' });
    expect(parsePricesInput('{"VOO": 546.3}', '2026-11-26').rows[0]).toMatchObject({ ticker: 'VOO', price: 546.3 });
    expect(parsePricesInput('AAPL,abc', '2026-11-26').errors).toHaveLength(1);
  });
});

describe('holdings baseline & reconciliation', () => {
  const acct: Account[] = [{ id: 'x', owner: 'Aditi', category: 'Non-Retirement', tax_treatment: 'TAXABLE', name: 'Aditi X', notes: null, created_at: '2026-01-01' }];
  const seed = parseHoldingsInput('ticker,shares,cost_basis_per_share,acquired_date\nVTI,10,200,2024-01-02\nCASH,500,1,2026-11-26', '2026-11-26');

  it('seeds OPENING_LOT rows plus opening cash', () => {
    expect(seed.errors).toEqual([]);
    const txs = buildOpeningTransactions('x', seed, '2026-11-26');
    expect(txs).toHaveLength(2);
    expect(txs[0]).toMatchObject({ ticker: null, cash_impact: 500 });
    expect(txs[1]).toMatchObject({ ticker: 'VTI', shares: 10, price_per_share: 200, tx_date: '2024-01-02' });
  });

  it('produces adjustments that bring derived state to actual', () => {
    const txs = commitPreview(previewIngestion(buildOpeningTransactions('x', seed, '2026-11-26').map((tx) => ({ tx, errors: [] })), new Set()), 1);
    const model = computePortfolio(acct, txs, [], '2026-11-26');
    const actual = parseHoldingsInput('ticker,shares,cost_basis_per_share,acquired_date\nVTI,12,210,2025-01-02\nCASH,450,1,2026-11-26', '2026-11-26');
    const r = reconcileAccount(model, 'x', actual, '2026-11-26');
    expect(r.in_balance).toBe(false);
    expect(r.cash_diff).toBe(-50);
    expect(r.rows[0]).toMatchObject({ ticker: 'VTI', diff: 2 });
    const next = commitPreview(previewIngestion(r.adjustments.map((tx) => ({ tx, errors: [] })), new Set(txs.map((t) => t.tx_fingerprint))), 100);
    const after = computePortfolio(acct, [...txs, ...next], [], '2026-11-26');
    expect(reconcileAccount(after, 'x', actual, '2026-11-26').in_balance).toBe(true);
  });
});

describe('prompt generator', () => {
  it('price prompt lists unique sorted tickers and the CSV header', () => {
    const p = buildPricePrompt(['VTI', 'aapl', 'AAPL'], '2026-11-26');
    expect(p).toContain('AAPL, VTI');
    expect(p).toContain('ticker,price,updated_date');
    expect(p).toContain('2026-11-26');
  });
  it('transaction prompt injects watermark when targeting an account and avoids forced cutoffs for all-accounts mode', () => {
    const accts = [
      { id: 'mi', owner: 'Mudit' as const, category: 'Non-Retirement' as const, name: 'Mudit Individual Brokerage', watermark: '2026-11-18' },
      { id: 'ar', owner: 'Arth' as const, category: 'Education' as const, name: 'Arth 529', watermark: null },
    ];
    const targeted = buildTransactionPrompt(accts, 'mi');
    expect(targeted).toContain('The system already has transactions through 2026-11-18 for Mudit Individual Brokerage; extract activity on or after 2026-11-18');
    expect(targeted).toContain('use "mi" for every row');
    expect(targeted).not.toContain('Arth 529');

    const all = buildTransactionPrompt(accts);
    expect(all).toContain('do NOT filter by date');
    expect(all).toContain('mi (Mudit Individual Brokerage');
    expect(all).toContain('ITRF');
    expect(all).toContain('ACATI');
    expect(all).toContain('account_id,tx_date,tx_type,ticker,shares,price_per_share,fees,cash_impact,notes');

    expect(buildTransactionPrompt(accts, 'ar')).toContain('NO transactions for Arth 529');
    expect(buildTransactionPrompt([])).toContain('Extract ALL transactions');
  });
  it('holdings prompt supports any file format and multiple accounts without saying screenshot', () => {
    const p = buildHoldingsSeedPrompt('Aditi', 'Aditi Roth IRA', 'Retirement');
    expect(p).toContain('account_id,ticker,shares,cost_basis_per_share,acquired_date');
    expect(p).toContain('CASH,');
    expect(p.toLowerCase()).not.toContain('screenshot for');
    const multi = buildHoldingsPrompt([
      { id: 'mudit-401k', owner: 'Mudit', name: 'Mudit 401(k)', category: 'Retirement' },
      { id: 'arth-utma', owner: 'Arth', name: 'Arth UTMA', category: 'Education' },
    ]);
    expect(multi).toContain('mudit-401k');
    expect(multi).toContain('arth-utma');
    expect(multi).toContain('one or multiple accounts');
    expect(buildHoldingsPrompt([])).toContain('No accounts are configured');
  });

  it('parses and builds multi-account holdings CSVs', () => {
    const csv = [
      'account_id,ticker,shares,cost_basis_per_share,acquired_date',
      'a1,VTI,10,200,2024-01-02',
      'a1,CASH,500,1,2026-11-26',
      'a2,VOO,5,500,2025-02-01',
      'a2,CASH,-100,1,2026-11-26',
    ].join('\n');
    const parsed = parseHoldingsInput(csv, '2026-11-26');
    expect(parsed.errors).toEqual([]);
    expect(parsed.lots).toHaveLength(2);
    expect(parsed.cashRows).toHaveLength(2);
    const txs = buildMultiOpeningTransactions(parsed, (r) => r ?? null, '2026-11-26');
    expect(txs).toHaveLength(4);
    expect(txs.filter((t) => t.account_id === 'a1')).toHaveLength(2);
    expect(txs.filter((t) => t.account_id === 'a2')).toHaveLength(2);
  });

  it('split prompt and parser handle forward and reverse splits', () => {
    const prompt = buildSplitPrompt(['vgt', 'AMZN', 'CHK'], '2020-01-01', '2026-11-27');
    expect(prompt).toContain('AMZN, CHK, VGT');
    expect(prompt).toContain('ticker,split_date,ratio');
    expect(prompt).toContain('2020-01-01');

    const csv = [
      'ticker,split_date,ratio',
      'VGT,2026-04-21,8-for-1',
      'AMZN,2022-06-06,20',
      'CHK,2020-04-15,1-for-200',
    ].join('\n');
    const parsed = parseSplitsInput(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { ticker: 'VGT', split_date: '2026-04-21', ratio: 8 },
      { ticker: 'AMZN', split_date: '2022-06-06', ratio: 20 },
      { ticker: 'CHK', split_date: '2020-04-15', ratio: 0.005 },
    ]);
  });

  it('master ingest prompt injects accounts, watermarks, reconciliation check, and optional expected totals', () => {
    const prompt = buildMasterIngestPrompt({
      asOfDate: '2026-11-29',
      owner: 'Aditi',
      provider: 'Fidelity',
      expectedTotals: 'Individual TOD: $397,097.12 | Roth IRA: $52,573.15',
      accounts: [
        {
          id: 'aditi-fidelity-individual',
          owner: 'Aditi',
          name: 'Aditi Fidelity Individual',
          category: 'Non-Retirement',
          tax_treatment: 'TAXABLE',
          watermark: '2026-11-29',
        },
      ],
    });
    expect(prompt).toContain('aditi-fidelity-individual');
    expect(prompt).toContain('latest tx 2026-11-29');
    expect(prompt).toContain('Target owner: Aditi');
    expect(prompt).toContain('Brokerage / provider: Fidelity');
    expect(prompt).toContain('Individual TOD: $397,097.12');
    expect(prompt).toContain('Reconciliation Summary Table');
    expect(prompt).toContain('SPAXX');
    expect(prompt).toContain('ticker,price,updated_date');
    expect(prompt).toContain('account_id,ticker,shares,cost_basis_per_share,acquired_date');
    expect(prompt).toContain('account_id,tx_date,tx_type,ticker,shares,price_per_share,fees,cash_impact,notes');
  });
});
