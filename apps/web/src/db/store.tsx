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
  deriveOwners,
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
  deleteSnapshotDate,
  deleteTransactions,
  exportDb,
  getSql,
  insertAccounts,
  insertTransactions,
  openDb,
  readAll,
  renameOwnerInDb,
  setAppSetting,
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
import {
  fetchFinnhubPrices,
  getAutoRefreshMin,
  getFinnhubKey,
  setAutoRefreshMin as persistAutoRefreshMin,
  setFinnhubKey as persistFinnhubKey,
} from '../lib/price-fetcher';
import openingLotsCsv from '../../../../samples/opening_lots.csv?raw';
import transactionsCsv from '../../../../samples/transactions_delta.csv?raw';
import pricesCsv from '../../../../samples/security_prices.csv?raw';

const VAULT_KEY = 'contra.vault.v1';
const RELOAD_KEY = 'contra.reload.db.v1';
const EMPTY: DbData = { accounts: [], transactions: [], prices: [], snapshots: [], holdingsTruth: [], settings: {} };

export type Toast = { id: number; msg: string; tone: 'ok' | 'warn' | 'err' };

export interface LoadReport {
  accounts: number;
  newTransactions: number;
  skipped: number;
  prices: number;
  warnings: string[];
}

export interface PriceRefreshState {
  loading: boolean;
  progress: { done: number; total: number } | null;
  lastRefreshedAt: string | null;
  autoIntervalMin: number;
  hasApiKey: boolean;
  /** Epoch ms when each ticker last received a live Finnhub quote in this session. */
  fetchedAtByTicker: Record<string, number>;
}

export interface ContraStore {
  status: 'loading' | 'locked' | 'ready' | 'error';
  error: string | null;
  data: DbData;
  /** Active household members (configured in Settings + any owners present in accounts). */
  owners: string[];
  asOf: string;
  model: PortfolioModel;
  filter: Filter;
  setFilter: (f: Filter) => void;
  existingFingerprints: Set<string>;
  hasVault: boolean;
  vaultSavedAt: string | null;
  dirty: boolean;
  autosave: boolean;
  priceRefresh: PriceRefreshState;
  toasts: Toast[];
  notify: (msg: string, tone?: Toast['tone']) => void;
  actions: {
    loadSample: () => LoadReport;
    loadExtendedDemo: () => LoadReport;
    recordSnapshot: () => number;
    deleteSnapshotDate: (snapDate: string) => number;
    addAccount: (a: Pick<Account, 'owner' | 'category' | 'name'> & { id?: string; tax_treatment?: TaxTreatment }) => string;
    updateAccount: (oldId: string, patch: AccountPatch) => void;
    deleteAccount: (accountId: string) => void;
    setAccountTaxTreatment: (accountId: string, taxTreatment: TaxTreatment) => void;
    addOwner: (name: string) => void;
    renameOwner: (oldName: string, newName: string) => void;
    removeOwner: (name: string) => void;
    commitTransactions: (rows: readonly IngestionPreviewRow[]) => number;
    replaceOpeningLotsAndCommit: (accountIds: readonly string[], rows: readonly IngestionPreviewRow[]) => { removedOpening: number; committed: number };
    addManualTransaction: (tx: NewTransaction) => void;
    updateTransactionBasis: (txId: number, pricePerShare: number, txDate: string) => void;
    updateTransactionSplit: (txId: number, ratio: number, txDate: string) => void;
    upsertHoldingsTruth: (items: readonly HoldingTruth[]) => number;
    deleteHoldingTruth: (accountId: string, ticker: string) => void;
    deleteTransactions: (ids: readonly number[]) => number;
    applyPrices: (rows: readonly ParsedPriceRow[], recordSnapshot: boolean) => void;
    refreshLivePrices: (opts?: { silent?: boolean }) => Promise<boolean>;
    markLiveTickersFetched: (tickers: readonly string[]) => void;
    saveFinnhubKey: (key: string) => void;
    setAutoRefreshMin: (min: number) => void;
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
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<{ done: number; total: number } | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [fetchedAtByTicker, setFetchedAtByTicker] = useState<Record<string, number>>({});
  const [autoIntervalMin, setAutoIntervalMinState] = useState<number>(() => getAutoRefreshMin());
  const [hasApiKey, setHasApiKey] = useState<boolean>(() => getFinnhubKey().length > 0);
  const refreshBusyRef = useRef(false);
  const asOf = useMemo(() => todayIso(), []);

  const model = useMemo(
    () => computePortfolio(data.accounts, data.transactions, data.prices, asOf),
    [data, asOf],
  );
  const existingFingerprints = useMemo(() => new Set(data.transactions.map((t) => t.tx_fingerprint)), [data.transactions]);
  const owners = useMemo(() => {
    let configured: string[] = [];
    if (data.settings.household_members) {
      try {
        const parsed = JSON.parse(data.settings.household_members);
        if (Array.isArray(parsed)) configured = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
      } catch {
        configured = [];
      }
    }
    const merged = deriveOwners(data.accounts, configured);
    return merged.length > 0 ? merged : ['Primary', 'Partner'];
  }, [data.accounts, data.settings.household_members]);

  const notify = useCallback((msg: string, tone: Toast['tone'] = 'ok') => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);

  const swapDb = useCallback((db: Database, markDirty: boolean) => {
    dbRef.current?.close();
    dbRef.current = db;
    const next = readAll(db);
    setData(next);
    setDirty(markDirty);
    // Sync Finnhub key & auto-refresh interval from the loaded vault/DB into local state & localStorage.
    if (next.settings.finnhub_api_key) {
      persistFinnhubKey(next.settings.finnhub_api_key);
      setHasApiKey(true);
    }
    if (next.settings.auto_refresh_min !== undefined) {
      const m = Number(next.settings.auto_refresh_min);
      if (Number.isFinite(m) && m >= 0) {
        persistAutoRefreshMin(m);
        setAutoIntervalMinState(m);
      }
    }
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

  const markLiveTickersFetched = useCallback((tickers: readonly string[]) => {
    if (!tickers.length) return;
    const now = Date.now();
    setFetchedAtByTicker((prev) => {
      const next = { ...prev };
      for (const t of tickers) next[t.toUpperCase()] = now;
      return next;
    });
  }, []);

  const refreshLivePrices = useCallback(
    async (opts: { silent?: boolean } = {}): Promise<boolean> => {
      if (refreshBusyRef.current) return false;
      const key = getFinnhubKey();
      if (!key) {
        if (!opts.silent) notify('Add a free Finnhub API key in Settings to enable live price refresh.', 'warn');
        return false;
      }
      const tickers = [...new Set(model.lots.map((l) => l.ticker))].sort();
      if (tickers.length === 0) return false;

      refreshBusyRef.current = true;
      setRefreshLoading(true);
      setRefreshProgress({ done: 0, total: tickers.length });
      try {
        const res = await fetchFinnhubPrices(tickers, key, asOf, (done, total) => setRefreshProgress({ done, total }));
        if (res.error) {
          if (!opts.silent) notify(res.error, 'err');
          return false;
        }
        if (res.rows.length > 0) {
          mutate((db) => {
            upsertPrices(db, res.rows.map((r) => ({ ticker: r.ticker, price_date: r.price_date, price: r.price })));
          });
          markLiveTickersFetched(res.rows.map((r) => r.ticker));
          setLastRefreshedAt(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
        }
        if (!opts.silent) {
          notify(
            `Updated ${res.rows.length} live price${res.rows.length === 1 ? '' : 's'}${res.skipped.length ? ` · ${res.skipped.length} non-public skipped` : ''}`,
          );
        }
        return res.rows.length > 0;
      } finally {
        refreshBusyRef.current = false;
        setRefreshLoading(false);
        setRefreshProgress(null);
      }
    },
    [model.lots, asOf, mutate, notify],
  );

  const actions: ContraStore['actions'] = useMemo(
    () => ({
      loadSample,
      loadExtendedDemo,
      recordSnapshot: () => mutate((db) => snapshotInto(db)),
      deleteSnapshotDate: (snapDate) => mutate((db) => deleteSnapshotDate(db, snapDate)),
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
      addOwner: (name) => {
        const clean = name.trim();
        if (!clean) throw new Error('Member name cannot be empty');
        if (owners.some((o) => o.toLowerCase() === clean.toLowerCase())) {
          throw new Error(`"${clean}" is already in Household Members`);
        }
        const next = [...owners, clean];
        mutate((db) => setAppSetting(db, 'household_members', JSON.stringify(next)));
      },
      renameOwner: (oldName, newName) => {
        const from = oldName.trim();
        const to = newName.trim();
        if (!to) throw new Error('Member name cannot be empty');
        if (from === to) return;
        if (owners.some((o) => o !== from && o.toLowerCase() === to.toLowerCase())) {
          throw new Error(`"${to}" is already in Household Members`);
        }
        const next = owners.map((o) => (o === from ? to : o));
        mutate((db) => {
          renameOwnerInDb(db, from, to);
          setAppSetting(db, 'household_members', JSON.stringify(next));
        });
        setFilter((f) => (f.owner === from ? { ...f, owner: to } : f));
      },
      removeOwner: (name) => {
        if (data.accounts.some((a) => a.owner === name)) {
          throw new Error(`Reassign or delete accounts owned by "${name}" first`);
        }
        if (owners.length <= 1) {
          throw new Error('Keep at least one household member');
        }
        const next = owners.filter((o) => o !== name);
        mutate((db) => setAppSetting(db, 'household_members', JSON.stringify(next)));
        setFilter((f) => (f.owner === name ? { ...f, owner: 'ALL' } : f));
      },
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
      refreshLivePrices,
      markLiveTickersFetched,
      saveFinnhubKey: (key) => {
        const clean = key.trim();
        persistFinnhubKey(clean);
        setHasApiKey(clean.length > 0);
        if (dbRef.current) mutate((db) => setAppSetting(db, 'finnhub_api_key', clean || null));
      },
      setAutoRefreshMin: (min) => {
        persistAutoRefreshMin(min);
        setAutoIntervalMinState(min);
        if (dbRef.current) mutate((db) => setAppSetting(db, 'auto_refresh_min', String(min)));
      },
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
    [loadSample, loadExtendedDemo, mutate, snapshotInto, swapDb, dirty, refreshLivePrices, owners, data.accounts],
  );

  // Automatic periodic live price refresh when a Finnhub key is configured and the tab is visible.
  useEffect(() => {
    if (status !== 'ready' || !hasApiKey || autoIntervalMin <= 0 || model.lots.length === 0) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshLivePrices({ silent: true });
    }, autoIntervalMin * 60_000);
    return () => window.clearInterval(id);
  }, [status, hasApiKey, autoIntervalMin, model.lots.length, refreshLivePrices]);

  // Debounced re-encrypt after the vault has been unlocked/saved this session.
  useEffect(() => {
    if (!dirty || !passRef.current || status !== 'ready') return;
    const t = setTimeout(() => {
      actions.saveVault(passRef.current!).catch((e) => notify(`Autosave failed: ${(e as Error).message}`, 'err'));
    }, 1500);
    return () => clearTimeout(t);
  }, [dirty, data, status, actions, notify]);

  const priceRefresh: PriceRefreshState = {
    loading: refreshLoading,
    progress: refreshProgress,
    lastRefreshedAt,
    autoIntervalMin,
    hasApiKey,
    fetchedAtByTicker,
  };

  const value: ContraStore = {
    status, error, data, owners, asOf, model, filter, setFilter, existingFingerprints,
    hasVault, vaultSavedAt, dirty, autosave, priceRefresh, toasts, notify, actions,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
