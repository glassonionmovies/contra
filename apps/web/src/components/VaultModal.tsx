/**
 * components/VaultModal.tsx — "Vault / .db": export/import the raw SQLite `.db`, AES-GCM-256
 * encrypted file export/import, and the encrypted browser (localStorage) vault.
 */
import { useRef, useState } from 'react';
import { VaultError, isVaultText } from '@contra/core';
import { isSqliteBytes } from '../db/sqlite';
import { useContra } from '../db/store';
import { downloadBytes, fmtDate, readFileBytes } from '../lib/format';
import { Badge, Button, Modal } from './ui';

const MIN_PASS = 8;

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line p-4">
      <h3 className="text-sm font-bold">{title}</h3>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>
    </section>
  );
}

export function VaultModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { actions, notify, data, hasVault, vaultSavedAt, autosave, dirty } = useContra();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingEnc, setPendingEnc] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stamp = new Date().toISOString().slice(0, 10);
  const passOk = pass.length >= MIN_PASS;
  const canSaveVault = passOk || autosave;

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      notify(ok);
    } catch (e) {
      notify(e instanceof VaultError || e instanceof Error ? e.message : 'Something went wrong', 'err');
    } finally {
      setBusy(false);
    }
  };

  const confirmReplace = () => data.accounts.length === 0 || window.confirm('This replaces the data currently in memory. Continue?');

  const onFile = async (file: File) => {
    const bytes = await readFileBytes(file);
    if (!confirmReplace()) return;
    if (isSqliteBytes(bytes)) {
      await run(() => actions.importDbBytes(bytes), `Imported ${file.name}`);
      return;
    }
    const text = new TextDecoder().decode(bytes);
    if (isVaultText(text)) {
      if (passOk) await run(() => actions.importEncrypted(text, pass), `Decrypted and imported ${file.name}`);
      else {
        setPendingEnc(text);
        notify('Encrypted vault file detected — enter its passphrase, then press “Decrypt & import”.', 'warn');
      }
      return;
    }
    notify('Unrecognized file. Choose a SQLite .db or a Contra encrypted .json vault.', 'err');
  };

  return (
    <Modal open={open} onClose={onClose} title="Vault / .db" subtitle="Everything stays on this device. Export for Google Drive / iCloud, or keep an encrypted copy in this browser.">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge tone="indigo">{data.accounts.length} accounts</Badge>
          <Badge tone="gray">{data.transactions.length} transactions</Badge>
          <Badge tone="gray">{new Set(data.prices.map((p) => p.ticker)).size} priced tickers</Badge>
          {dirty ? <Badge tone="amber">{autosave ? 'Saving…' : 'Unsaved changes'}</Badge> : <Badge tone="pos">Saved / unchanged</Badge>}
        </div>

        <Section title="SQLite .db file" hint="Portable binary readable by any SQLite tool. Not encrypted — keep it somewhere private.">
          <Button disabled={busy} onClick={() => downloadBytes(`contra-${stamp}.db`, actions.exportDbBytes(), 'application/vnd.sqlite3')}>Export .db</Button>
          <Button disabled={busy} onClick={() => fileRef.current?.click()}>Import .db / encrypted file…</Button>
          <input ref={fileRef} type="file" accept=".db,.sqlite,.sqlite3,.json,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onFile(f); }} />
        </Section>

        <section className="space-y-3 rounded-xl border border-line p-4">
          <div>
            <h3 className="text-sm font-bold">AES-GCM-256 Encrypted Vault</h3>
            <p className="mt-0.5 text-xs text-muted">
              PBKDF2-SHA256 · 150,000 iterations. Passphrase is never stored — lose it and the vault cannot be recovered.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              autoComplete="new-password"
              className="input max-w-xs"
              placeholder={`Enter passphrase (min ${MIN_PASS} chars)`}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              aria-label="Encryption passphrase"
            />
            {passOk ? (
              <Badge tone="pos">Passphrase ready</Badge>
            ) : autosave ? (
              <Badge tone="indigo">Vault unlocked (autosave on)</Badge>
            ) : (
              <span className="text-xs text-muted">
                {pass.length > 0 ? `${MIN_PASS - pass.length} more character${MIN_PASS - pass.length === 1 ? '' : 's'} needed` : `Type ≥ ${MIN_PASS} characters to enable saving`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              disabled={busy || !canSaveVault}
              onClick={() => run(() => actions.saveVault(pass || undefined), 'Saved to encrypted browser vault')}
            >
              {autosave && !passOk ? 'Save to vault now' : 'Save to browser vault'}
            </Button>
            <Button
              disabled={busy || !passOk}
              onClick={() => run(async () => downloadBytes(`contra-${stamp}.encrypted.json`, await actions.exportEncrypted(pass), 'application/json'), 'Encrypted file exported')}
            >
              Encrypt &amp; export file
            </Button>
            {pendingEnc && (
              <Button variant="primary" disabled={busy || !pass} onClick={() => run(async () => { await actions.importEncrypted(pendingEnc, pass); setPendingEnc(null); }, 'Decrypted and imported')}>
                Decrypt &amp; import
              </Button>
            )}
            {hasVault && (
              <Button disabled={busy || !pass} onClick={() => confirmReplace() && run(() => actions.unlockVault(pass), 'Loaded from browser vault')}>
                Load from vault
              </Button>
            )}
            {hasVault && (
              <Button variant="danger" disabled={busy} onClick={() => window.confirm('Delete the encrypted vault stored in this browser?') && (actions.deleteVault(), notify('Browser vault deleted'))}>
                Delete vault
              </Button>
            )}
          </div>
          {hasVault && (
            <p className="text-[11px] text-muted">
              Browser vault last saved {vaultSavedAt ? fmtDate(vaultSavedAt.slice(0, 10)) : ''}. {autosave ? 'Autosave is active for this session.' : 'Enter your passphrase to load or overwrite it.'}
            </p>
          )}
        </section>

        <Section title="Danger zone">
          <Button variant="danger" disabled={busy || data.accounts.length === 0} onClick={() => window.confirm('Erase every account, transaction, price and snapshot in memory?') && (actions.clearAllData(), notify('All data cleared'))}>Clear all data</Button>
        </Section>
      </div>
    </Modal>
  );
}
