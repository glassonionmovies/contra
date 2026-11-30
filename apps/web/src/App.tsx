/**
 * App.tsx — Page shell: sticky header + filters, Section A (portfolio analytics), Section B
 * (accounts & tax analytics), modals, vault lock screen, empty-state banner and toasts.
 */
import { useState } from 'react';
import { ContraProvider, useContra } from './db/store';
import { AccountsSection } from './components/AccountsSection';
import { ActionsSection, computeActionItems } from './components/ActionsSection';
import { CapitalFlowSection } from './components/CapitalFlowSection';
import { AssetDonut, HouseholdBars } from './components/charts/AllocationCharts';
import { EquitiesSection } from './components/EquitiesSection';
import { HistoryChart } from './components/charts/HistoryChart';
import { Header, StatusBadges } from './components/Header';
import { IngestModal } from './components/ingest/IngestModal';
import { KpiGrid } from './components/KpiGrid';
import { PriceAlertBanner } from './components/PriceAlertBanner';
import { EmptyState } from './components/SampleLoader';
import { TaxSection } from './components/TaxSection';
import { Badge, Button, Tabs } from './components/ui';
import { SettingsModal } from './components/SettingsModal';
import { VaultModal } from './components/VaultModal';
import { WelcomeModal, isWelcomeDismissed } from './components/WelcomeModal';
import { LogoMark } from './components/icons';
import { summarize, summarizeEquities } from '@contra/core';

function LockScreen() {
  const { actions, notify } = useContra();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await actions.unlockVault(pass);
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <form className="card w-full max-w-sm space-y-4 p-6" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="flex items-center gap-2.5"><LogoMark /><h1 className="text-lg font-extrabold">Unlock Contra</h1></div>
        <p className="text-[13px] text-muted">An AES-GCM-256 encrypted vault is saved in this browser. Enter your passphrase to decrypt it locally.</p>
        <input autoFocus type="password" className="input" placeholder="Passphrase" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="Vault passphrase" />
        <Button variant="primary" className="w-full" disabled={!pass || busy} onClick={() => void submit()}>{busy ? 'Decrypting…' : 'Unlock'}</Button>
        <button type="button" className="w-full text-xs text-muted underline" onClick={() => void actions.startFresh()}>Start with an empty database instead (vault is kept)</button>
      </form>
    </div>
  );
}

function Toasts() {
  const { toasts } = useContra();
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`anim-pop pointer-events-auto max-w-md rounded-xl px-4 py-2.5 text-[13px] font-medium text-white shadow-lg ${t.tone === 'err' ? 'bg-neg' : t.tone === 'warn' ? 'bg-amber-600' : 'bg-slate-900'}`}>
          {t.msg}
        </div>
      ))}
    </div>
  );
}

function Dashboard() {
  const { data, model, filter, asOf } = useContra();
  const [ingest, setIngest] = useState(false);
  const [vault, setVault] = useState(false);
  const [settings, setSettings] = useState(false);
  const [help, setHelp] = useState(() => !isWelcomeDismissed());
  const [tab, setTab] = useState<'accounts' | 'equities' | 'flow' | 'tax' | 'actions'>('accounts');
  const tlh = summarize(model, filter).tlh_count;
  const equityCount = summarizeEquities(model, filter).length;
  const actionCount = computeActionItems(model, data, filter, asOf).counts.total;
  const empty = data.accounts.length === 0;

  return (
    <div className="min-h-dvh pb-16">
      <Header
        onIngest={() => setIngest(true)}
        onVault={() => setVault(true)}
        onSettings={() => setSettings(true)}
        onHelp={() => setHelp(true)}
      />
      <main className="mx-auto max-w-[1320px] space-y-5 px-4 py-5 sm:px-6">
        <div className="md:hidden"><StatusBadges /></div>
        {empty ? (
          <EmptyState onIngest={() => setIngest(true)} />
        ) : (
          <>
            <PriceAlertBanner onUpdatePrices={() => setIngest(true)} />
            <section aria-label="Portfolio analytics" className="space-y-4">
              <KpiGrid />
              <div className="grid gap-4 lg:grid-cols-2">
                <AssetDonut />
                <HouseholdBars />
              </div>
            </section>
            <section aria-label="Accounts and tax analytics" className="pt-2">
              <Tabs
                label="Portfolio views"
                value={tab}
                onChange={setTab}
                options={[
                  { value: 'accounts', label: 'Accounts & Holdings' },
                  { value: 'equities', label: 'Equities', badge: equityCount > 0 ? <Badge tone="indigo">{equityCount}</Badge> : undefined },
                  { value: 'flow', label: 'Value Added' },
                  { value: 'tax', label: 'Tax Harvesting & YTD Trades', badge: tlh > 0 ? <Badge tone="amber">{tlh}</Badge> : undefined },
                  { value: 'actions', label: 'Actions', badge: actionCount > 0 ? <Badge tone="neg">{actionCount}</Badge> : undefined },
                ]}
              />
              {tab === 'accounts' ? (
                <AccountsSection />
              ) : tab === 'equities' ? (
                <EquitiesSection />
              ) : tab === 'flow' ? (
                <CapitalFlowSection />
              ) : tab === 'tax' ? (
                <TaxSection />
              ) : (
                <ActionsSection onOpenIngest={() => setIngest(true)} onOpenTax={() => setTab('tax')} />
              )}
            </section>
            <section aria-label="Portfolio valuation history" className="pt-1">
              <HistoryChart />
            </section>
          </>
        )}
        <footer className="pt-4 text-center text-[11px] text-muted">
          Contra · zero-PII · no network calls · derived lots, cash and G/L are recomputed from your ledger on every change
        </footer>
      </main>
      <IngestModal open={ingest} onClose={() => setIngest(false)} />
      <VaultModal open={vault} onClose={() => setVault(false)} />
      <SettingsModal open={settings} onClose={() => setSettings(false)} />
      <WelcomeModal
        open={help}
        onClose={() => setHelp(false)}
        onOpenSettings={() => setSettings(true)}
        onOpenIngest={() => setIngest(true)}
      />
    </div>
  );
}

function Shell() {
  const { status, error } = useContra();
  if (status === 'loading') return <div className="flex min-h-dvh items-center justify-center text-sm text-muted">Loading database…</div>;
  if (status === 'error') return <div className="flex min-h-dvh items-center justify-center p-6 text-sm text-neg">Could not start: {error}</div>;
  if (status === 'locked') return <LockScreen />;
  return <Dashboard />;
}

export default function App() {
  return (
    <ContraProvider>
      <Shell />
      <Toasts />
    </ContraProvider>
  );
}
