/**
 * components/SampleLoader.tsx — One-click "Load Sample Data" (samples/*.csv) and extended demo
 * actions, shared by the Vault modal and the empty-state banner.
 */
import { useContra, type LoadReport } from '../db/store';
import { Button } from './ui';

export function useSampleLoaders() {
  const { actions, notify } = useContra();
  const report = (r: LoadReport, label: string) => {
    notify(`${label}: ${r.accounts} accounts · ${r.newTransactions} transactions · ${r.prices} prices · snapshot recorded${r.skipped ? ` · ${r.skipped} duplicates skipped` : ''}`);
    if (r.warnings.length) notify(`${r.warnings.length} ledger warning${r.warnings.length === 1 ? '' : 's'} — see Tax Harvesting tab`, 'warn');
  };
  return {
    loadSample: () => {
      try {
        report(actions.loadSample(), 'Sample data loaded');
      } catch (e) {
        notify((e as Error).message, 'err');
      }
    },
    loadDemo: () => {
      try {
        report(actions.loadExtendedDemo(), 'Extended demo loaded');
      } catch (e) {
        notify((e as Error).message, 'err');
      }
    },
  };
}

export function EmptyState({ onIngest }: { onIngest: () => void }) {
  const { loadSample, loadDemo } = useSampleLoaders();
  return (
    <section className="card mx-auto max-w-2xl p-8 text-center" aria-label="Empty database">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-primary">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" /></svg>
      </div>
      <h2 className="text-lg font-extrabold tracking-tight">Your database is empty</h2>
      <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-muted">
        Contra keeps everything on this device in a private SQLite database. Load the sample household to explore, or seed your own accounts from a positions screenshot.
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Button variant="primary" onClick={loadSample}>Load Sample Data</Button>
        <Button onClick={onIngest}>Open Ingest / Prompts</Button>
        <Button variant="ghost" onClick={loadDemo}>Load extended demo</Button>
      </div>
      <p className="mt-4 text-[11px] text-muted">Sample Data ingests <code>samples/opening_lots.csv</code>, <code>transactions_delta.csv</code> and <code>security_prices.csv</code>, then records an initial valuation snapshot.</p>
    </section>
  );
}
