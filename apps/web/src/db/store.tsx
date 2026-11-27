/**
 * db/store.tsx — React context owning the in-memory sql.js database, derived portfolio model,
 * shared segmented filter, encrypted browser vault, and every mutation (all go through SQLite).
 * Cash, lots and disposals are recomputed from the ledger on each change — never stored.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Database } from 'sql.js';
import {
  ALL_FILTER,
  base64ToBytes,
  buildSampleDataset,
  buildSeedDataset,
  buildSnapshots,
  bytesToBase64,
  commitPreview,
  computePortfolio,
  decryptBytes,
  encryptBytes,
  inferTaxTreatment,
  isVaultText,
  nextAvailableFingerprint,
  parseVault,
  previewIngestion,
  serializeVault,
  slugify,
  todayIso,
  type Account,
  type Filter,
  type IncomingRow,
  type IngestionPreviewRow,
  type NewTransaction,
  type ParsedPriceRow,
  type PortfolioModel,
  type TaxTreatment,
} from '@contra/core';
import {
  clearAll,
  createDb,
  deleteAccount,
  deleteAccountOpeningLots,
  deleteHoldingTruth,
  deleteTransactions,
  exportDb,
  getSql,
  insertAccounts,
  insertTransactions,
  openDb,
  readAll,
  updateAccount,
  updateAccountTaxTreatment,
  updateTransactionBasis,
  updateTransactionSplit,
  upsertHoldingsTruth,
  upsertPrices,
  upsertSnapshots,
  type AccountPatch,
  type DbData,
  type HoldingTruth,
} from './sqlite';
import openingLotsCsv from '../../../../samples/opening_lots.csv?raw';
import transactionsCsv from '../../../../samples/transactions_delta.csv?raw';
import pricesCsv from '../../../../samples/security_prices.csv?raw';

const VAULT_KEY = 'contra.vault.v1';
const RELOAD_KEY = 'contra.reload.db.v1';
const EMPTY: DbData = { accounts: [], transactions: [], prices: [], snapshots: [], holdingsTruth: [] };

export type Toast = { id: number; msg: string; tone: 'ok' | 'warn' | 'err' };

export interface LoadReport {
  accounts: number;
  newTransactions: number;
  skipped: number;
  prices: number;
  warnings: string[];
}

export interface ContraStore {
  status: 'loading' | 'locked' | 'ready' | 'error';
  error: string | null;
  data: DbData;
  asOf: string;
  model: PortfolioModel;
  filter: Filter;
  setFilter: (f: Filter) => void;
  existingFingerprints: Set<string>;
  hasVault: boolean;
  vaultSavedAt: string | null;
  dirty: boolean;
  autosave: boolean;
  toasts: Toast[];
  notify: (msg: string, tone?: Toast['tone']) => void;
  actions: {
    loadSample: () => LoadReport;
    loadExtendedDemo: () => LoadReport;
    recordSnapshot: () => number;
    addAccount: (a: Pick<Account, 'owner' | 'category' | 'name'> & { id?: string; tax_treatment?: TaxTreatment }) => string;
    updateAccount: (oldId: string, patch: AccountPatch) => void;
    deleteAccount: (accountId: string) => void;
    setAccountTaxTreatment: (accountId: string, taxTreatment: TaxTreatment) => void;
    commitTransactions: (rows: readonly IngestionPreviewRow[]) => number;
    replaceOpeningLotsAndCommit: (accountIds: readonly string[], rows: readonly IngestionPreviewRow[]) => { removedOpening: number; committed: number };
    addManualTransaction: (tx: NewTransaction) => void;
    updateTransactionBasis: (txId: number, pricePerShare: number, txDate: string) => void;
    updateTransactionSplit: (txId: number, ratio: number, txDate: string) => void;
    upsertHoldingsTruth: (items: readonly HoldingTruth[]) => number;
    deleteHoldingTruth: (accountId: string, ticker: string) => void;
    deleteTransactions: (ids: readonly number[]) => number;
    applyPrices: (rows: readonly ParsedPriceRow[], recordSnapshot: boolean) => void;
    exportDbBytes: () => Uint8Array;
    importDbBytes: (bytes: Uint8Array) => Promise<void>;
    saveVault: (pass?: string) => Promise<void>;
    unlockVault: (pass: string) => Promise<void>;
    deleteVault: () => void;
    exportEncrypted: (pass: string) => Promise<string>;
    importEncrypted: (text: string, pass: string) => Promise<void>;
    clearAllData: () => void;
    startFresh: () => Promise<void>;
    reloadKeepingData: () => void;
  };
}

const Ctx = createContext<ContraStore | null>(null);

export function useContra(): ContraStore {
  const v = useContext(Ctx);
  if (!v) throw new Error('useContra must be used inside <ContraProvider>');
  return v;
}

export function ContraProvider({ children }: { children: ReactNode }) {
  const dbRef = useRef<Database | null>(null);
  const passRef = useRef<string | null>(null);
  const booted = useRef(false);
  const toastId = useRef(0);
  const [status, setStatus] = useState<ContraStore['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DbData>(EMPTY);
  const [filter, setFilter] = useState<Filter>(ALL_FILTER);
  const [dirty, setDirty] = useState(false);
  const [hasVault, setHasVault] = useState(false);
  const [vaultSavedAt, setVaultSavedAt] = useState<string | null>(null);
  const [autosave, setAutosave] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const asOf = useMemo(() => todayIso(), []);

  const model = useMemo(
    () => computePortfolio(data.accounts, data.transactions, data.prices, asOf),
    [data, asOf],
  );
  const existingFingerprints = useMemo(() => new Set(data.transactions.map((t) => t.tx_fingerprint)), [data.transactions]);

  const notify = useCallback((msg: string, tone: Toast['tone'] = 'ok') => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);

  const swapDb = useCallback((db: Database, markDirty: boolean) => {
    dbRef.current?.close();
    dbRef.current = db;
    setData(readAll(db));
    setDirty(markDirty);
  }, []);

  // ---- boot -------------------------------------------------------------------------------
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    (async () => {
      try {
        const rawVault = localStorage.getItem(VAULT_KEY);
        if (rawVault && isVaultText(rawVault)) {
          setHasVault(true);
          setVaultSavedAt(parseVault(rawVault).created_at);
        }
        const handoff = sessionStorage.getItem(RELOAD_KEY);
        if (handoff) {
          sessionStorage.removeItem(RELOAD_KEY);
          const payload = JSON.parse(handoff) as { db: string; dirty?: boolean };
          swapDb(await openDb(base64ToBytes(payload.db)), !!payload.dirty);
          setStatus('ready');
          notify('App refreshed — your data was preserved');
          return;
        }
        if (rawVault && isVaultText(rawVault)) {
          await getSql();
          setStatus('locked');
        } else {
          swapDb(await createDb(), false);
          setStatus('ready');
        }
      } catch (e) {
        setError((e as Error).message);
        setStatus('error');
      }
    })();
  }, [swapDb, notify]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  // ---- mutations --------------------------------------------------------------------------
  const mutate = useCallback(<T,>(fn: (db: Database) => T): T => {
    const db = dbRef.current;
    if (!db) throw new Error('Database not ready');
    const out = fn(db);
    setData(readAll(db));
    setDirty(true);
    return out;
  }, []);

  const snapshotInto = useCallback(
    (db: Database) => {
      const d = readAll(db);
      const m = computePortfolio(d.accounts, d.transactions, d.prices, asOf);
      return upsertSnapshots(db, buildSnapshots(m, asOf));
    },
    [asOf],
  );

  const ingestRows = useCallback((db: Database, rows: IncomingRow[]) => {
    const existing = new Set(readAll(db).transactions.map((t) => t.tx_fingerprint));
    const preview = previewIngestion(rows, existing);
    const committed = commitPreview(preview, 0);
    insertTransactions(db, committed);
    return { added: committed.length, skipped: preview.length - committed.length };
  }, []);

  const diagnostics = useCallback(
    (db: Database): string[] => {
      const d = readAll(db);
      return computePortfolio(d.accounts, d.transactions, d.prices, asOf).state.warnings;
    },
    [asOf],
  );

  const loadSample = useCallback((): LoadReport => {
    const ds = buildSampleDataset({ openingLotsCsv, transactionsCsv, pricesCsv }, { asOf });
    if (ds.errors.length) throw new Error(ds.errors.slice(0, 3).join('; '));
    return mutate((db) => {
      const accounts = insertAccounts(db, ds.accounts);
      const { added, skipped } = ingestRows(db, [...ds.openingRows, ...ds.deltaRows]);
      upsertPrices(db, ds.prices);
      snapshotInto(db);
      return { accounts, newTransactions: added, skipped, prices: ds.prices.length, warnings: diagnostics(db) };
    });
  }, [asOf, mutate, ingestRows, snapshotInto, diagnostics]);

  const loadExtendedDemo = useCallback((): LoadReport => {
    const seed = buildSeedDataset(asOf);
    return mutate((db) => {
      const accounts = insertAccounts(db, seed.accounts);
      const { added, skipped } = ingestRows(
        db,
        seed.transactions.map((t) => ({ tx: { ...t }, errors: [] })),
      );
      upsertPrices(db, seed.prices);
      upsertSnapshots(db, seed.snapshots);
      snapshotInto(db);
      return { accounts, newTransactions: added, skipped, prices: seed.prices.length, warnings: diagnostics(db) };
    });
  }, [asOf, mutate, ingestRows, snapshotInto, diagnostics]);

  const actions: ContraStore['actions'] = useMemo(
    () => ({
      loadSample,
      loadExtendedDemo,
      recordSnapshot: () => mutate((db) => snapshotInto(db)),
      addAccount: (a) =>
        mutate((db) => {
          const taken = new Set(readAll(db).accounts.map((x) => x.id));
          const requested = a.id ? slugify(a.id) : '';
          const base = requested || slugify(a.name) || 'account';
          let id = base;
          for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
          insertAccounts(db, [
            {
              id,
              owner: a.owner,
              category: a.category,
              tax_treatment: a.tax_treatment ?? inferTaxTreatment(a.name, a.category),
              name: a.name,
              notes: null,
              created_at: todayIso(),
            },
          ]);
          return id;
        }),
      updateAccount: (oldId, patch) => mutate((db) => updateAccount(db, oldId, patch)),
      deleteAccount: (accountId) => mutate((db) => deleteAccount(db, accountId)),
      setAccountTaxTreatment: (accountId, taxTreatment) =>
        mutate((db) => updateAccountTaxTreatment(db, accountId, taxTreatment)),
      commitTransactions: (rows) =>
        mutate((db) => {
          const committed = commitPreview(rows, 0);
          return insertTransactions(db, committed);
        }),
      replaceOpeningLotsAndCommit: (accountIds, rows) =>
        mutate((db) => {
          const removedOpening = deleteAccountOpeningLots(db, accountIds);
          const committedRows = commitPreview(rows, 0);
          const committed = insertTransactions(db, committedRows);
          return { removedOpening, committed };
        }),
      addManualTransaction: (tx) =>
        mutate((db) => {
          const existing = new Set(readAll(db).transactions.map((t) => t.tx_fingerprint));
          const { fingerprint } = nextAvailableFingerprint(tx, existing);
          insertTransactions(db, [{ ...tx, tx_fingerprint: fingerprint }]);
        }),
      updateTransactionBasis: (txId, pricePerShare, txDate) =>
        mutate((db) => updateTransactionBasis(db, txId, pricePerShare, txDate)),
      updateTransactionSplit: (txId, ratio, txDate) =>
        mutate((db) => updateTransactionSplit(db, txId, ratio, txDate)),
      upsertHoldingsTruth: (items) => mutate((db) => upsertHoldingsTruth(db, items)),
      deleteHoldingTruth: (accountId, ticker) => mutate((db) => deleteHoldingTruth(db, accountId, ticker)),
      deleteTransactions: (ids) => mutate((db) => deleteTransactions(db, ids)),
      applyPrices: (rows, rec) =>
        mutate((db) => {
          upsertPrices(db, rows.map((r) => ({ ticker: r.ticker, price_date: r.price_date, price: r.price })));
          if (rec) snapshotInto(db);
        }),
      exportDbBytes: () => {
        if (!dbRef.current) throw new Error('Database not ready');
        return exportDb(dbRef.current);
      },
      importDbBytes: async (bytes) => swapDb(await openDb(bytes), true),
      saveVault: async (pass) => {
        if (!dbRef.current) throw new Error('Database not ready');
        const effective = pass || passRef.current;
        if (!effective) throw new Error('Enter an encryption passphrase (min 8 characters).');
        const env = await encryptBytes(exportDb(dbRef.current), effective, 'sqlite-db');
        localStorage.setItem(VAULT_KEY, serializeVault(env));
        passRef.current = effective;
        setAutosave(true);
        setHasVault(true);
        setVaultSavedAt(env.created_at);
        setDirty(false);
      },
      unlockVault: async (pass) => {
        const raw = localStorage.getItem(VAULT_KEY);
        if (!raw) throw new Error('No vault saved in this browser.');
        const bytes = await decryptBytes(parseVault(raw), pass);
        swapDb(await openDb(bytes), false);
        passRef.current = pass;
        setAutosave(true);
        setStatus('ready');
      },
      deleteVault: () => {
        localStorage.removeItem(VAULT_KEY);
        passRef.current = null;
        setAutosave(false);
        setHasVault(false);
        setVaultSavedAt(null);
      },
      exportEncrypted: async (pass) => {
        if (!dbRef.current) throw new Error('Database not ready');
        return serializeVault(await encryptBytes(exportDb(dbRef.current), pass, 'sqlite-db'));
      },
      importEncrypted: async (text, pass) => {
        const bytes = await decryptBytes(parseVault(text), pass);
        swapDb(await openDb(bytes), true);
      },
      clearAllData: () => mutate((db) => clearAll(db)),
      startFresh: async () => {
        swapDb(await createDb(), false);
        passRef.current = null;
        setAutosave(false);
        setStatus('ready');
      },
      reloadKeepingData: () => {
        if (dbRef.current) {
          const b64 = bytesToBase64(exportDb(dbRef.current));
          sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ db: b64, dirty }));
        }
        setDirty(false);
        window.location.reload();
      },
    }),
    [loadSample, loadExtendedDemo, mutate, snapshotInto, swapDb, dirty],
  );

  // Debounced re-encrypt after the vault has been unlocked/saved this session.
  useEffect(() => {
    if (!dirty || !passRef.current || status !== 'ready') return;
    const t = setTimeout(() => {
      actions.saveVault(passRef.current!).catch((e) => notify(`Autosave failed: ${(e as Error).message}`, 'err'));
    }, 1500);
    return () => clearTimeout(t);
  }, [dirty, data, status, actions, notify]);

  const value: ContraStore = {
    status, error, data, asOf, model, filter, setFilter, existingFingerprints,
    hasVault, vaultSavedAt, dirty, autosave, toasts, notify, actions,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
