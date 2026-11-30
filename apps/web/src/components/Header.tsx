/**
 * components/Header.tsx — Sticky compact header: logo, Prices badge, vault status pill, primary
 * actions (Snapshot / Ingest / Vault) and the Owner × Category segmented filter strip.
 */
import { CATEGORIES, type Category, type Owner } from '@contra/core';
import { useContra } from '../db/store';
import { fmtDate } from '../lib/format';
import { ownerLabel } from '../lib/labels';
import { IconCamera, IconHelp, IconIngest, IconRefresh, IconSettings, IconShield, IconVault, LogoMark } from './icons';
import { Badge, Button, Segmented } from './ui';

export function StatusBadges() {
  const { data, asOf, dirty, autosave, priceRefresh, actions } = useContra();
  const latest = data.prices.map((p) => p.price_date).filter((d) => d <= asOf).sort().pop();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="inline-flex items-center gap-1">
        <Badge tone={latest ? 'indigo' : 'amber'} title="Most recent security price date in the database">
          Prices: {latest ? fmtDate(latest) : 'none loaded'}
          {priceRefresh.lastRefreshedAt ? ` · ${priceRefresh.lastRefreshedAt}` : ''}
        </Badge>
        {data.accounts.length > 0 && (
          <button
            type="button"
            aria-label="Refresh live prices"
            title={
              priceRefresh.loading && priceRefresh.progress
                ? `Fetching ${priceRefresh.progress.done}/${priceRefresh.progress.total}…`
                : priceRefresh.hasApiKey
                  ? `Refresh live prices${priceRefresh.autoIntervalMin > 0 ? ` · auto every ${priceRefresh.autoIntervalMin}m` : ''}`
                  : 'Add Finnhub API key in Settings to refresh live prices'
            }
            disabled={priceRefresh.loading}
            onClick={() => void actions.refreshLivePrices()}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-line bg-white text-muted transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-primary disabled:opacity-60"
          >
            <IconRefresh width={12} height={12} className={priceRefresh.loading ? 'animate-spin text-primary' : ''} />
          </button>
        )}
      </div>
      <Badge tone="pos" title="Local SQLite (WASM), optional AES-GCM-256 encrypted vault, no personal identifiers stored">
        <IconShield width={12} height={12} /> SQLite • AES-GCM Vault • PII-Free
      </Badge>
      {dirty && (
        <Badge tone="amber" title={autosave ? 'Re-encrypting to browser vault…' : 'Not saved to the vault or exported yet'}>
          {autosave ? 'Saving…' : 'Unsaved changes'}
        </Badge>
      )}
    </div>
  );
}

export function Header({ onIngest, onVault, onSettings, onHelp }: { onIngest: () => void; onVault: () => void; onSettings: () => void; onHelp: () => void }) {
  const { filter, setFilter, actions, notify, data, owners } = useContra();
  const ownerOpts = [{ value: 'ALL' as const, label: 'All Family' }, ...owners.map((o) => ({ value: o as Owner | 'ALL', label: ownerLabel(o) }))];
  const catOpts = [{ value: 'ALL' as const, label: 'All Categories' }, ...CATEGORIES.map((c) => ({ value: c as Category | 'ALL', label: c }))];
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/80" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="mx-auto max-w-[1320px] px-4 sm:px-6">
        <div className="flex items-center gap-2 py-2.5 sm:gap-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <LogoMark />
            <div className="min-w-0 leading-tight">
              <h1 className="text-[16px] font-extrabold tracking-tight sm:text-[17px]">Contra</h1>
              <p className="hidden text-[11px] text-muted sm:block">Context Around Transactions</p>
            </div>
          </div>
          <div className="ml-3 hidden md:block">
            <StatusBadges />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Button
              className="px-2.5 sm:px-3.5"
              aria-label="Record snapshot"
              disabled={data.accounts.length === 0}
              onClick={() => {
                const n = actions.recordSnapshot();
                notify(`Snapshot recorded (${n} owner/category checkpoints).`);
              }}
            >
              <IconCamera /> <span className="hidden sm:inline">Snapshot</span>
            </Button>
            <Button variant="primary" className="px-2.5 sm:px-3.5" onClick={onIngest} aria-label="Ingest and prompts">
              <IconIngest /> <span className="hidden sm:inline">Ingest / Prompts</span>
              <span className="sm:hidden">Ingest</span>
            </Button>
            <Button className="px-2.5 sm:px-3.5" onClick={onVault} aria-label="Vault and database file">
              <IconVault /> <span className="hidden sm:inline">Vault / .db</span>
              <span className="hidden min-[400px]:inline sm:hidden">Vault</span>
            </Button>
            <Button className="px-2.5 sm:px-3.5" onClick={onSettings} aria-label="Account settings" title="Settings">
              <IconSettings /> <span className="hidden lg:inline">Settings</span>
            </Button>
            <Button className="px-2 sm:px-2.5" onClick={onHelp} aria-label="Help and quick start guide" title="Help & Quick Start">
              <IconHelp />
            </Button>
          </div>
        </div>
        <div className="no-scrollbar -mx-4 flex touch-pan-x items-center gap-2 overflow-x-auto px-4 pb-2.5 sm:mx-0 sm:px-0">
          <Segmented label="Owner filter" value={filter.owner} options={ownerOpts} onChange={(owner) => setFilter({ ...filter, owner })} />
          <Segmented label="Category filter" value={filter.category} options={catOpts} onChange={(category) => setFilter({ ...filter, category })} />
        </div>
      </div>
    </header>
  );
}
