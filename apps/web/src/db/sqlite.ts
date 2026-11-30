/**
 * db/sqlite.ts — sql.js (WASM SQLite) lifecycle, schema bootstrap and typed CRUD helpers.
 * Persisted inputs only (accounts, transactions, security_prices, valuation_snapshots);
 * lots/disposals/cash are always derived by @contra/core and never written here.
 */
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from 'sql.js';
import wasmBase64 from 'virtual:sqljs-wasm';
import schemaSql from '@contra/core/schema.sql?raw';
import {
  base64ToBytes,
  computeFingerprint,
  fixed2,
  fixed6,
  inferTaxTreatment,
  type Account,
  type Category,
  type Owner,
  type SecurityPrice,
  type TaxTreatment,
  type Transaction,
  type ValuationSnapshot,
  type NewTransaction,
} from '@contra/core';

let sqlPromise: Promise<SqlJsStatic> | null = null;

export function getSql(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    const wasmBinary = base64ToBytes(wasmBase64);
    sqlPromise = initSqlJs({ wasmBinary: wasmBinary.buffer as ArrayBuffer });
  }
  return sqlPromise;
}

function bootstrap(db: Database): Database {
  db.run('PRAGMA foreign_keys = ON;');
  db.exec(schemaSql);
  // Seamless migration for existing .db files / vaults created before `tax_treatment` existed.
  const cols = rows<{ name: string }>(db, 'PRAGMA table_info(accounts)').map((c) => c.name);
  if (cols.length > 0 && !cols.includes('tax_treatment')) {
    db.run("ALTER TABLE accounts ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT 'TAXABLE'");
    const existing = rows<{ id: string; name: string; category: Category }>(db, 'SELECT id, name, category FROM accounts');
    const st = db.prepare('UPDATE accounts SET tax_treatment = ? WHERE id = ?');
    for (const a of existing) st.run([inferTaxTreatment(a.name, a.category), a.id]);
    st.free();
  }
  // Seamless migration: drop legacy hardcoded CHECK (owner IN (...)) constraint so any household member name works.
  const ddl = rows<{ sql: string }>(db, "SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")[0]?.sql ?? '';
  if (/CHECK\s*\(\s*owner\s+IN/i.test(ddl)) {
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN');
    try {
      db.run(`CREATE TABLE accounts_new (
        id            TEXT PRIMARY KEY,
        owner         TEXT NOT NULL,
        category      TEXT NOT NULL CHECK (category IN ('Retirement', 'Non-Retirement', 'Education')),
        tax_treatment TEXT NOT NULL DEFAULT 'TAXABLE' CHECK (tax_treatment IN ('PRE_TAX', 'TAX_FREE', 'TAXABLE')),
        name          TEXT NOT NULL,
        notes         TEXT,
        created_at    TEXT NOT NULL
      )`);
      db.run('INSERT INTO accounts_new SELECT id, owner, category, tax_treatment, name, notes, created_at FROM accounts');
      db.run('DROP TABLE accounts');
      db.run('ALTER TABLE accounts_new RENAME TO accounts');
      db.run('COMMIT');
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }
  return db;
}

export async function createDb(): Promise<Database> {
  const SQL = await getSql();
  return bootstrap(new SQL.Database());
}

const SQLITE_MAGIC = 'SQLite format 3\u0000';

export function isSqliteBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  return true;
}

export async function openDb(bytes: Uint8Array): Promise<Database> {
  if (!isSqliteBytes(bytes)) throw new Error('That file is not a SQLite database.');
  const SQL = await getSql();
  const db = bootstrap(new SQL.Database(bytes));
  // Validate expected tables are readable.
  readAll(db);
  return db;
}

export function exportDb(db: Database): Uint8Array {
  return db.export();
}

function rows<T>(db: Database, sql: string): T[] {
  const res = db.exec(sql);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((v) => Object.fromEntries(columns.map((c, i) => [c, v[i]])) as T);
}

export interface HoldingTruth {
  account_id: string;
  ticker: string;
  target_shares: number;
  as_of_date: string;
}

export interface DbData {
  accounts: Account[];
  transactions: Transaction[];
  prices: SecurityPrice[];
  snapshots: ValuationSnapshot[];
  holdingsTruth: HoldingTruth[];
  settings: Record<string, string>;
}

export function readAll(db: Database): DbData {
  const settingRows = rows<{ key: string; value: string }>(db, 'SELECT key, value FROM app_settings');
  const settings: Record<string, string> = {};
  for (const r of settingRows) settings[r.key] = r.value;
  return {
    accounts: rows<Account>(db, 'SELECT id, owner, category, tax_treatment, name, notes, created_at FROM accounts ORDER BY rowid'),
    transactions: rows<Transaction>(
      db,
      `SELECT id, account_id, tx_date, tx_type, ticker, shares, price_per_share, fees, cash_impact,
              lot_method, tx_fingerprint, notes FROM transactions ORDER BY tx_date, id`,
    ),
    prices: rows<SecurityPrice>(db, 'SELECT ticker, price_date, price FROM security_prices'),
    snapshots: rows<ValuationSnapshot>(
      db,
      'SELECT snap_date, owner, category, cash, equities FROM valuation_snapshots ORDER BY snap_date',
    ),
    holdingsTruth: rows<HoldingTruth>(
      db,
      'SELECT account_id, ticker, target_shares, as_of_date FROM holdings_truth ORDER BY account_id, ticker',
    ),
    settings,
  };
}

export function setAppSetting(db: Database, key: string, value: string | null): void {
  if (value === null || value === '') {
    const st = db.prepare('DELETE FROM app_settings WHERE key = ?');
    st.run([key]);
    st.free();
  } else {
    const st = db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)');
    st.run([key, value]);
    st.free();
  }
}

export function insertAccounts(db: Database, accounts: readonly Account[]): number {
  const st = db.prepare(
    'INSERT OR IGNORE INTO accounts (id, owner, category, tax_treatment, name, notes, created_at) VALUES (?,?,?,?,?,?,?)',
  );
  let n = 0;
  for (const a of accounts) {
    const tax = a.tax_treatment ?? inferTaxTreatment(a.name, a.category);
    st.run([a.id, a.owner, a.category, tax, a.name, a.notes, a.created_at]);
    n += db.getRowsModified();
  }
  st.free();
  return n;
}

export function updateAccountTaxTreatment(db: Database, accountId: string, taxTreatment: TaxTreatment): void {
  const st = db.prepare('UPDATE accounts SET tax_treatment = ? WHERE id = ?');
  st.run([taxTreatment, accountId]);
  st.free();
}

export interface AccountPatch {
  id: string;
  name: string;
  owner: Owner;
  category: Category;
  tax_treatment: TaxTreatment;
  notes: string | null;
}

/**
 * Update an account's metadata and optionally rename its primary key (`id`).
 * When `id` changes, migrates all `transactions.account_id` references and recomputes their
 * deterministic `tx_fingerprint` so future overlapping imports still deduplicate cleanly and
 * the old key can be reused for a separate account without colliding.
 */
export function updateAccount(db: Database, oldId: string, patch: AccountPatch): void {
  const newId = patch.id.trim();
  const newName = patch.name.trim();
  if (!newId) throw new Error('Account key cannot be empty.');
  if (!newName) throw new Error('Account name cannot be empty.');

  const all = readAll(db);
  if (newId !== oldId && all.accounts.some((a) => a.id === newId)) {
    throw new Error(`Account key "${newId}" is already in use.`);
  }

  if (newId === oldId) {
    const st = db.prepare(
      'UPDATE accounts SET name = ?, owner = ?, category = ?, tax_treatment = ?, notes = ? WHERE id = ?',
    );
    st.run([newName, patch.owner, patch.category, patch.tax_treatment, patch.notes, oldId]);
    st.free();
    return;
  }

  // Recompute deterministic fingerprints under the new account_id before mutating.
  const acctTxs = all.transactions.filter((t) => t.account_id === oldId);
  const seqMap = new Map<string, number>();
  const rehashed = acctTxs.map((t) => {
    const updated = { ...t, account_id: newId };
    const k = `${updated.account_id}|${updated.tx_date}|${updated.tx_type}|${(updated.ticker ?? '').toUpperCase()}|${fixed6(updated.shares)}|${fixed2(updated.cash_impact)}`;
    const seq = seqMap.get(k) ?? 0;
    seqMap.set(k, seq + 1);
    return { id: t.id, fingerprint: computeFingerprint(updated, seq) };
  });

  db.run('PRAGMA foreign_keys = OFF;');
  db.run('BEGIN TRANSACTION;');
  try {
    const stAcct = db.prepare(
      'UPDATE accounts SET id = ?, name = ?, owner = ?, category = ?, tax_treatment = ?, notes = ? WHERE id = ?',
    );
    stAcct.run([newId, newName, patch.owner, patch.category, patch.tax_treatment, patch.notes, oldId]);
    stAcct.free();

    const stTx = db.prepare('UPDATE transactions SET account_id = ?, tx_fingerprint = ? WHERE id = ?');
    for (const r of rehashed) stTx.run([newId, r.fingerprint, r.id]);
    stTx.free();

    db.run('COMMIT;');
  } catch (e) {
    db.run('ROLLBACK;');
    throw e;
  } finally {
    db.run('PRAGMA foreign_keys = ON;');
  }
}

export function deleteAccount(db: Database, accountId: string): void {
  db.run('BEGIN TRANSACTION;');
  try {
    for (const sql of [
      'DELETE FROM holdings_truth WHERE account_id = ?',
      'DELETE FROM tax_lots WHERE account_id = ?',
      'DELETE FROM transactions WHERE account_id = ?',
      'DELETE FROM accounts WHERE id = ?',
    ]) {
      const st = db.prepare(sql);
      st.run([accountId]);
      st.free();
    }
    db.run('COMMIT;');
  } catch (e) {
    db.run('ROLLBACK;');
    throw e;
  }
}

/** Inserts rows whose fingerprint is not already stored (UNIQUE guard is the last line of defense). */
export function insertTransactions(
  db: Database,
  txs: readonly (NewTransaction & { tx_fingerprint: string })[],
): number {
  const st = db.prepare(
    `INSERT OR IGNORE INTO transactions
     (account_id, tx_date, tx_type, ticker, shares, price_per_share, fees, cash_impact, lot_method, tx_fingerprint, notes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  );
  let n = 0;
  for (const t of txs) {
    const params: SqlValue[] = [
      t.account_id, t.tx_date, t.tx_type, t.ticker, t.shares, t.price_per_share, t.fees,
      t.cash_impact, t.lot_method, t.tx_fingerprint, t.notes,
    ];
    st.run(params);
    n += db.getRowsModified();
  }
  st.free();
  return n;
}

export function upsertPrices(db: Database, prices: readonly SecurityPrice[]): number {
  const st = db.prepare('INSERT OR REPLACE INTO security_prices (ticker, price_date, price) VALUES (?,?,?)');
  for (const p of prices) st.run([p.ticker, p.price_date, p.price]);
  st.free();
  return prices.length;
}

export function upsertSnapshots(db: Database, snaps: readonly ValuationSnapshot[]): number {
  const st = db.prepare(
    'INSERT OR REPLACE INTO valuation_snapshots (snap_date, owner, category, cash, equities) VALUES (?,?,?,?,?)',
  );
  for (const s of snaps) st.run([s.snap_date, s.owner, s.category, s.cash, s.equities]);
  st.free();
  return snaps.length;
}

export function deleteSnapshotDate(db: Database, snapDate: string): number {
  const st = db.prepare('DELETE FROM valuation_snapshots WHERE snap_date = ?');
  st.run([snapDate]);
  const n = db.getRowsModified();
  st.free();
  return n;
}

export function updateTransactionBasis(db: Database, txId: number, pricePerShare: number, txDate: string): void {
  const st = db.prepare('UPDATE transactions SET price_per_share = ?, tx_date = ? WHERE id = ?');
  st.run([pricePerShare, txDate, txId]);
  st.free();
}

export function updateTransactionSplit(db: Database, txId: number, ratio: number, txDate: string): void {
  const st = db.prepare('UPDATE transactions SET shares = ?, tx_date = ? WHERE id = ?');
  st.run([ratio, txDate, txId]);
  st.free();
}

export function upsertHoldingsTruth(db: Database, items: readonly HoldingTruth[]): number {
  const st = db.prepare(
    'INSERT OR REPLACE INTO holdings_truth (account_id, ticker, target_shares, as_of_date) VALUES (?,?,?,?)',
  );
  for (const h of items) st.run([h.account_id, h.ticker.toUpperCase(), h.target_shares, h.as_of_date]);
  st.free();
  return items.length;
}

export function deleteHoldingTruth(db: Database, accountId: string, ticker: string): void {
  const st = db.prepare('DELETE FROM holdings_truth WHERE account_id = ? AND ticker = ?');
  st.run([accountId, ticker.toUpperCase()]);
  st.free();
}

export function deleteAccountOpeningLots(db: Database, accountIds: readonly string[]): number {
  if (!accountIds.length) return 0;
  const st = db.prepare("DELETE FROM transactions WHERE account_id = ? AND tx_type = 'OPENING_LOT'");
  let n = 0;
  for (const id of accountIds) {
    st.run([id]);
    n += db.getRowsModified();
  }
  st.free();
  return n;
}

export function deleteTransactions(db: Database, ids: readonly number[]): number {
  if (!ids.length) return 0;
  const st = db.prepare('DELETE FROM transactions WHERE id = ?');
  let n = 0;
  for (const id of ids) {
    st.run([id]);
    n += db.getRowsModified();
  }
  st.free();
  return n;
}

export function renameOwnerInDb(db: Database, oldName: string, newName: string): void {
  const from = oldName.trim();
  const to = newName.trim();
  if (!from || !to || from === to) return;
  db.run('BEGIN');
  try {
    const st1 = db.prepare('UPDATE accounts SET owner = ? WHERE owner = ?');
    st1.run([to, from]);
    st1.free();
    const st2 = db.prepare('UPDATE valuation_snapshots SET owner = ? WHERE owner = ?');
    st2.run([to, from]);
    st2.free();
    db.run('COMMIT');
  } catch (e) {
    db.run('ROLLBACK');
    throw e;
  }
}

export function clearAll(db: Database): void {
  db.run('DELETE FROM lot_disposals; DELETE FROM tax_lots; DELETE FROM holdings_truth; DELETE FROM transactions; DELETE FROM security_prices; DELETE FROM valuation_snapshots; DELETE FROM accounts;');
}
