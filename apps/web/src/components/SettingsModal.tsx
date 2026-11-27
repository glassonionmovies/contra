/**
 * components/SettingsModal.tsx — Account settings manager: edit any account's Name, Key (id),
 * Owner, Category, Tax Tag, or Notes, delete accounts, or add new accounts directly.
 * Renaming an account's Key migrates all of its transactions and recomputes their fingerprints
 * so a new account with the previous name/key can be ingested separately without merging.
 */
import { useMemo, useState } from 'react';
import {
  CATEGORIES,
  OWNERS,
  TAX_TREATMENTS,
  inferTaxTreatment,
  slugify,
  type Account,
  type Category,
  type Owner,
  type TaxTreatment,
} from '@contra/core';
import { useContra } from '../db/store';
import { ownerLabel, TAX_LABEL } from '../lib/labels';
import { Badge, Button, Field, Modal } from './ui';

function AccountRow({
  account,
  txCount,
  takenIds,
}: {
  account: Account;
  txCount: number;
  takenIds: ReadonlySet<string>;
}) {
  const { actions, notify } = useContra();
  const [name, setName] = useState(account.name);
  const [key, setKey] = useState(account.id);
  const [owner, setOwner] = useState<Owner>(account.owner);
  const [category, setCategory] = useState<Category>(account.category);
  const [tax, setTax] = useState<TaxTreatment>(account.tax_treatment);
  const [notes, setNotes] = useState(account.notes ?? '');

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
            {OWNERS.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}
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
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              if (!window.confirm(`Delete "${account.name}" and all ${txCount} of its transactions? This cannot be undone.`)) return;
              actions.deleteAccount(account.id);
              notify(`Deleted account “${account.name}”`);
            }}
          >
            Delete
          </Button>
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
  const { data, actions, notify } = useContra();
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newOwner, setNewOwner] = useState<Owner>('Mudit');
  const [newCat, setNewCat] = useState<Category>('Non-Retirement');
  const [newTax, setNewTax] = useState<TaxTreatment>('TAXABLE');

  const txCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of data.transactions) m.set(t.account_id, (m.get(t.account_id) ?? 0) + 1);
    return m;
  }, [data.transactions]);

  const takenIds = useMemo(() => new Set(data.accounts.map((a) => a.id)), [data.accounts]);
  const cleanNewKey = slugify(newKey || newName);
  const newKeyConflict = cleanNewKey.length > 0 && takenIds.has(cleanNewKey);

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Settings — Accounts"
      subtitle="Rename accounts or change their key (id) so a new brokerage export with the same name can be ingested separately without merging."
    >
      <div className="space-y-4 p-5">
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
                placeholder="e.g. Mudit Robinhood Joint"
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
              <select className="input py-1.5 text-xs" value={newOwner} onChange={(e) => setNewOwner(e.target.value as Owner)}>
                {OWNERS.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}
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
                    owner: newOwner,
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
