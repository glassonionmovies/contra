/**
 * components/WelcomeModal.tsx — First-visit Welcome & Quick-Start Guide modal with a persisted
 * "Don't show again" toggle (localStorage). Re-openable anytime from the Header Help (?) button.
 */
import { useState } from 'react';
import { IconShield } from './icons';
import { Badge, Button, Modal } from './ui';

export const WELCOME_DISMISSED_KEY = 'contra.welcome.dismissed.v1';

export function isWelcomeDismissed(): boolean {
  try {
    return localStorage.getItem(WELCOME_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setWelcomeDismissed(dismissed: boolean): void {
  try {
    if (dismissed) localStorage.setItem(WELCOME_DISMISSED_KEY, '1');
    else localStorage.removeItem(WELCOME_DISMISSED_KEY);
  } catch {
    // ignore storage errors in private browsing
  }
}

export function WelcomeModal({
  open,
  onClose,
  onOpenSettings,
  onOpenIngest,
}: {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenIngest: () => void;
}) {
  const [dontShowAgain, setDontShowAgain] = useState(() => isWelcomeDismissed());

  const handleClose = () => {
    setWelcomeDismissed(dontShowAgain);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Welcome to Contra"
      subtitle="Context Around Transactions — private, browser-only family wealth & tax-lot analytics."
    >
      <div className="space-y-4 p-4 sm:p-5">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs leading-relaxed text-emerald-950">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="pos">
              <IconShield width={12} height={12} /> 100% Local &amp; Zero-PII
            </Badge>
            <span className="font-semibold">No backend server. Your data never leaves your device.</span>
          </div>
          <p className="mt-1.5 text-emerald-900">
            Contra runs a full SQLite database directly inside your browser (WebAssembly) with optional{' '}
            <b>AES-GCM-256</b> encrypted backups. Never store account numbers, SSNs, or logins — only tickers, lots, and
            clean account nicknames.
          </p>
        </div>

        <div className="space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wide text-muted">How to Get Started (4 Steps)</h3>
          <ol className="space-y-2.5 text-xs leading-relaxed text-ink">
            <li className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="font-bold">1. Set up your Household Members &amp; Accounts</p>
              <p className="mt-0.5 text-muted">
                Open <b>Settings</b> to customize your family members (e.g. yourself, partner, kids) and accounts — or
                click <b>Load Sample Household</b> on the home screen to explore first.
              </p>
            </li>
            <li className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="font-bold">2. Import your Brokerages with the ★ Master Prompt</p>
              <p className="mt-0.5 text-muted">
                Click <b>Ingest / Prompts → ★ Master Prompt</b>, copy it into ChatGPT, Claude, or Gemini alongside any
                brokerage PDF statements, CSVs, or screenshots, and paste the verified zero-PII CSVs back into tabs 1–3.
              </p>
            </li>
            <li className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="font-bold">3. Analyze Equities, Tax-Loss Harvesting &amp; Wash Sales</p>
              <p className="mt-0.5 text-muted">
                Use <b>Equities</b> for cross-account concentration, <b>Value Added</b> for weekly/quarterly
                contributions, <b>Tax Harvesting</b> for TLH candidates + 30-day household wash-sale checks + 1-click{' '}
                <b>Export Taxable Lots CSV (for LLM)</b>, and optional free <b>Finnhub</b> live prices in Settings.
              </p>
            </li>
            <li className="rounded-xl border border-line bg-slate-50/70 p-3">
              <p className="font-bold">4. Back up &amp; Share Across Devices</p>
              <p className="mt-0.5 text-muted">
                Open <b>Vault / .db</b> to save an encrypted browser vault or export a single{' '}
                <code>.contra.enc</code> file to a shared iCloud / Google Drive folder so you and your partner can stay
                in sync on desktop or mobile.
              </p>
            </li>
          </ol>
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-muted select-none">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-line accent-primary"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
            />
            Don&apos;t show this again on startup
          </label>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              onClick={() => {
                handleClose();
                onOpenSettings();
              }}
            >
              Open Settings
            </Button>
            <Button
              size="sm"
              onClick={() => {
                handleClose();
                onOpenIngest();
              }}
            >
              Ingest / Prompts
            </Button>
            <Button variant="primary" size="sm" onClick={handleClose}>
              Get Started
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
