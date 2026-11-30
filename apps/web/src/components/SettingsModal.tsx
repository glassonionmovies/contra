/**
 * components/SettingsModal.tsx — Account settings manager: edit any account's Name, Key (id),
 * Owner, Category, Tax Tag, or Notes, delete accounts, or add new accounts directly.
 * Renaming an account's Key migrates all of its transactions and recomputes their fingerprints
 * so a new account with the previous name/key can be ingested separately without merging.
 */
import { useMemo, useState } from 'react';
import {
  CATEGORIES,
  TAX_TREATMENTS,
  inferTaxTreatment,
  slugify,
  type Account,
  type Category,
  type Owner,
  type TaxTreatment,
} from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate, usd } from '../lib/format';
import { ownerLabel, TAX_LABEL } from '../lib/labels';
import { AUTO_REFRESH_OPTIONS, getFinnhubKey } from '../lib/price-fetcher';
import { Badge, Button, Field, Modal } from './ui';

function HouseholdMembersSection() {
  const { owners, data, actions, notify } = useContra();
  const [newMember, setNewMember] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const acctCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of data.accounts) m.set(a.owner, (m.get(a.owner) ?? 0) + 1);
    return m;
  }, [data.accounts]);

  return (
    <section className="space-y-3 rounded-xl border border-line bg-white p-4">
      <div>
        <h3 className="text-sm font-bold text-ink">Household Members</h3>
        <p className="mt-0.5 text-xs text-muted">
          Customize who owns accounts in your household (e.g. yourself, partner, kids). Renaming a member updates all their accounts &amp; snapshots automatically.
        </p>
      </div>
      <div className="space-y-2">
        {owners.map((m) => {
          const count = acctCounts.get(m) ?? 0;
          const isEditing = editing === m;
          return (
            <div key={m} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-slate-50/70 px-3 py-2 text-xs">
              {isEditing ? (
                <div className="flex flex-1 flex-wrap items-center gap-2">
                  <input
                    className="input max-w-xs py-1 text-xs"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditing(null);
                      if (e.key === 'Enter' && draft.trim()) {
                        try {
                          actions.renameOwner(m, draft.trim());
                          notify(`Renamed "${m}" → "${draft.trim()}"`);
                          setEditing(null);
                        } catch (err) {
                          notify((err as Error).message, 'err');
                        }
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!draft.trim()}
                    onClick={() => {
                      try {
                        actions.renameOwner(m, draft.trim());
                        notify(`Renamed "${m}" → "${draft.trim()}"`);
                        setEditing(null);
                      } catch (err) {
                        notify((err as Error).message, 'err');
                      }
                    }}
                  >
                    Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">{m}</span>
                    <Badge tone="gray">{count} account{count === 1 ? '' : 's'}</Badge>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditing(m);
                        setDraft(m);
                      }}
                    >
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={count > 0 || owners.length <= 1}
                      title={count > 0 ? 'Reassign or delete accounts owned by this member first' : owners.length <= 1 ? 'Keep at least one member' : `Remove ${m}`}
                      onClick={() => {
                        try {
                          actions.removeOwner(m);
                          notify(`Removed "${m}"`);
                        } catch (err) {
                          notify((err as Error).message, 'err');
                        }
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <input
          className="input max-w-xs py-1.5 text-xs"
          placeholder="Add member (e.g. Alex, Partner, Child)"
          value={newMember}
          onChange={(e) => setNewMember(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newMember.trim()) {
              try {
                actions.addOwner(newMember.trim());
                notify(`Added "${newMember.trim()}" to Household Members`);
                setNewMember('');
              } catch (err) {
                notify((err as Error).message, 'err');
              }
            }
          }}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={!newMember.trim()}
          onClick={() => {
            try {
              actions.addOwner(newMember.trim());
              notify(`Added "${newMember.trim()}" to Household Members`);
              setNewMember('');
            } catch (err) {
              notify((err as Error).message, 'err');
            }
          }}
        >
          Add Member
        </Button>
      </div>
    </section>
  );
}

function AccountRow({
  account,
  txCount,
  takenIds,
}: {
  account: Account;
  txCount: number;
  takenIds: ReadonlySet<string>;
}) {
  const { owners, actions, notify } = useContra();
  const [name, setName] = useState(account.name);
  const [key, setKey] = useState(account.id);
  const [owner, setOwner] = useState<Owner>(account.owner);
  const [category, setCategory] = useState<Category>(account.category);
  const [tax, setTax] = useState<TaxTreatment>(account.tax_treatment);
  const [notes, setNotes] = useState(account.notes ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const cleanKey = slugify(key);
  const keyChanged = cleanKey !== account.id;
  const dirty =
    name.trim() !== account.name ||
    keyChanged ||
    owner !== account.owner ||
    category !== account.category ||
    tax !== account.tax_treatment ||
    (notes.trim() || null) !== (account.notes ?? null);

  const keyConflict = keyChanged && takenIds.has(cleanKey);
  const valid = name.trim().length > 0 && cleanKey.length > 0 && !keyConflict;

  return (
    <div className="rounded-xl border border-line bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <Field label="Account Name" className="lg:col-span-2">
          <input className="input py-1.5 text-xs" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Account Key (id)" className="lg:col-span-2">
          <div className="flex gap-1.5">
            <input
              className={`input py-1.5 font-mono text-xs ${keyConflict ? 'border-neg text-neg' : ''}`}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              spellCheck={false}
            />
            {slugify(name) !== cleanKey && (
              <Button size="sm" variant="ghost" title="Set key from account name" onClick={() => setKey(slugify(name))}>
                Sync
              </Button>
            )}
          </div>
          {keyConflict && <p className="mt-1 text-[11px] text-neg">Key “{cleanKey}” is already used by another account.</p>}
          {!keyConflict && keyChanged && (
            <p className="mt-1 text-[11px] text-amber-700">
              Will migrate {txCount} transaction{txCount === 1 ? '' : 's'} to key <code>{cleanKey}</code>.
            </p>
          )}
        </Field>
        <Field label="Owner">
          <select className="input py-1.5 text-xs" value={owner} onChange={(e) => setOwner(e.target.value as Owner)}>
            {owners.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}
          </select>
        </Field>
        <Field label="Category">
          <select className="input py-1.5 text-xs" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Tax Tag" className="lg:col-span-2">
          <select className="input py-1.5 text-xs" value={tax} onChange={(e) => setTax(e.target.value as TaxTreatment)}>
            {TAX_TREATMENTS.map((t) => <option key={t} value={t}>{TAX_LABEL[t]}</option>)}
          </select>
        </Field>
        <Field label="Notes" className="sm:col-span-2 lg:col-span-4">
          <input className="input py-1.5 text-xs" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional (no PII)" />
        </Field>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <Badge tone="gray">{txCount} transaction{txCount === 1 ? '' : 's'}</Badge>
        <div className="flex items-center gap-2">
          {confirmDelete ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  try {
                    actions.deleteAccount(account.id);
                    notify(`Deleted account “${account.name}” (${txCount} transactions removed)`);
                  } catch (e) {
                    notify(`Could not delete account: ${(e as Error).message}`, 'err');
                  }
                }}
              >
                Confirm delete ({txCount} tx)
              </Button>
            </>
          ) : (
            <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={!dirty || !valid}
            onClick={() => {
              try {
                actions.updateAccount(account.id, {
                  id: cleanKey,
                  name: name.trim(),
                  owner,
                  category,
                  tax_treatment: tax,
                  notes: notes.trim() || null,
                });
                setKey(cleanKey);
                notify(`Saved “${name.trim()}”${keyChanged ? ` (key → ${cleanKey})` : ''}`);
              } catch (e) {
                notify((e as Error).message, 'err');
              }
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

export function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, owners, actions, notify, priceRefresh } = useContra();
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newOwner, setNewOwner] = useState<Owner>(() => owners[0] ?? 'Primary');
  const [newCat, setNewCat] = useState<Category>('Non-Retirement');
  const [newTax, setNewTax] = useState<TaxTreatment>('TAXABLE');
  const [finnhubKey, setFinnhubKeyState] = useState(() => data.settings.finnhub_api_key ?? getFinnhubKey());

  const txCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of data.transactions) m.set(t.account_id, (m.get(t.account_id) ?? 0) + 1);
    return m;
  }, [data.transactions]);

  const takenIds = useMemo(() => new Set(data.accounts.map((a) => a.id)), [data.accounts]);
  const snapshotList = useMemo(() => {
    const byDate = new Map<string, { date: string; cash: number; equities: number; segments: number }>();
    for (const s of data.snapshots) {
      const cur = byDate.get(s.snap_date) ?? { date: s.snap_date, cash: 0, equities: 0, segments: 0 };
      cur.cash += s.cash;
      cur.equities += s.equities;
      cur.segments += 1;
      byDate.set(s.snap_date, cur);
    }
    return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  }, [data.snapshots]);
  const cleanNewKey = slugify(newKey || newName);
  const newKeyConflict = cleanNewKey.length > 0 && takenIds.has(cleanNewKey);

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Settings"
      subtitle="Manage household members, live price feeds, valuation snapshots, and accounts."
    >
      <div className="space-y-4 p-5">
        <HouseholdMembersSection />

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
          <div>
            <h3 className="text-sm font-bold text-ink">Refresh UI (Keep Current Data)</h3>
            <p className="mt-0.5 text-xs text-muted">
              Reloads the app to pick up UI updates while preserving your current in-memory database automatically — no export/import needed.
            </p>
          </div>
          <Button variant="primary" size="sm" onClick={() => actions.reloadKeepingData()}>
            Refresh App
          </Button>
        </section>

        <section className="space-y-2.5 rounded-xl border border-line bg-white p-4">
          <div>
            <h3 className="text-sm font-bold text-ink">Live Price Feed — Finnhub (Optional, Free)</h3>
            <p className="mt-0.5 text-xs text-muted">
              Free key from <b>finnhub.io/register</b> (60 quotes/min). Stored only in this browser; only public ticker symbols are sent when you click <b>Fetch Live Prices</b>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              aria-label="Finnhub API key"
              className="input max-w-xs py-1.5 font-mono text-xs"
              placeholder="Paste Finnhub API key"
              value={finnhubKey}
              onChange={(e) => setFinnhubKeyState(e.target.value)}
            />
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                actions.saveFinnhubKey(finnhubKey);
                notify(finnhubKey.trim() ? 'Finnhub API key saved locally' : 'Finnhub API key cleared');
              }}
            >
              Save Key
            </Button>
            {finnhubKey && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  actions.saveFinnhubKey('');
                  setFinnhubKeyState('');
                  notify('Finnhub API key cleared');
                }}
              >
                Clear
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-xs">
            <span className="font-semibold text-muted">Auto-refresh interval:</span>
            <select
              aria-label="Auto-refresh interval"
              className="input w-auto py-1 text-xs"
              value={priceRefresh.autoIntervalMin}
              onChange={(e) => {
                const m = Number(e.target.value);
                actions.setAutoRefreshMin(m);
                notify(m === 0 ? 'Auto-refresh turned off' : `Prices will auto-refresh every ${m} min while tab is open`);
              }}
            >
              {AUTO_REFRESH_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? 'Off (manual only)' : `Every ${m} minute${m === 1 ? '' : 's'}`}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-muted">Pauses automatically when tab is hidden · Finnhub free tier allows 60 calls/min.</span>
          </div>
        </section>

        <section className="rounded-xl border border-line bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-ink">Valuation Snapshots ({snapshotList.length})</h3>
              <p className="mt-0.5 text-xs text-muted">
                Saved checkpoints used in Portfolio Valuation History. Delete any erroneous or outdated snapshot date.
              </p>
            </div>
          </div>
          {snapshotList.length === 0 ? (
            <p className="mt-3 text-xs text-muted">No snapshots recorded yet. Press Snapshot in the top bar to save one.</p>
          ) : (
            <div className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line text-xs">
              {snapshotList.map((s) => (
                <div key={s.date} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div>
                    <span className="font-bold">{fmtDate(s.date)}</span>
                    <span className="ml-2 text-muted">
                      Net <b className="text-ink">{usd(s.cash + s.equities)}</b> · Eq {usd(s.equities)} · {s.cash < 0 ? 'Margin' : 'Cash'} {usd(s.cash)}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      if (!window.confirm(`Delete the ${fmtDate(s.date)} valuation snapshot?`)) return;
                      actions.deleteSnapshotDate(s.date);
                      notify(`Deleted snapshot for ${fmtDate(s.date)}`);
                    }}
                  >
                    Delete
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>

        {data.accounts.length === 0 ? (
          <p className="rounded-xl border border-line bg-slate-50 p-4 text-xs text-muted">No accounts yet. Add one below or load sample data.</p>
        ) : (
          <div className="space-y-3">
            {data.accounts.map((a) => (
              <AccountRow key={a.id} account={a} txCount={txCounts.get(a.id) ?? 0} takenIds={takenIds} />
            ))}
          </div>
        )}

        <section className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4">
          <h3 className="text-sm font-bold">Add New Account</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <Field label="Account Name" className="lg:col-span-2">
              <input
                className="input py-1.5 text-xs"
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setNewTax(inferTaxTreatment(e.target.value, newCat));
                }}
                placeholder="e.g. Individual Brokerage"
              />
            </Field>
            <Field label="Account Key (optional)" className="lg:col-span-2">
              <input
                className={`input py-1.5 font-mono text-xs ${newKeyConflict ? 'border-neg text-neg' : ''}`}
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder={slugify(newName) || 'auto-from-name'}
                spellCheck={false}
              />
              {newKeyConflict && <p className="mt-1 text-[11px] text-neg">Key “{cleanNewKey}” already exists.</p>}
            </Field>
            <Field label="Owner">
              <select className="input py-1.5 text-xs" value={owners.includes(newOwner) ? newOwner : (owners[0] ?? 'Primary')} onChange={(e) => setNewOwner(e.target.value as Owner)}>
                {owners.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}
              </select>
            </Field>
            <Field label="Category">
              <select
                className="input py-1.5 text-xs"
                value={newCat}
                onChange={(e) => {
                  const c = e.target.value as Category;
                  setNewCat(c);
                  setNewTax(inferTaxTreatment(newName, c));
                }}
              >
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Tax Tag" className="lg:col-span-2">
              <select className="input py-1.5 text-xs" value={newTax} onChange={(e) => setNewTax(e.target.value as TaxTreatment)}>
                {TAX_TREATMENTS.map((t) => <option key={t} value={t}>{TAX_LABEL[t]}</option>)}
              </select>
            </Field>
            <div className="flex items-end justify-end sm:col-span-2 lg:col-span-4">
              <Button
                variant="primary"
                size="sm"
                disabled={!newName.trim() || !cleanNewKey || newKeyConflict}
                onClick={() => {
                  const id = actions.addAccount({
                    id: cleanNewKey,
                    name: newName.trim(),
                    owner: owners.includes(newOwner) ? newOwner : (owners[0] ?? 'Primary'),
                    category: newCat,
                    tax_treatment: newTax,
                  });
                  notify(`Created account “${newName.trim()}” (${id})`);
                  setNewName('');
                  setNewKey('');
                }}
              >
                + Add Account
              </Button>
            </div>
          </div>
        </section>
      </div>
    </Modal>
  );
}
