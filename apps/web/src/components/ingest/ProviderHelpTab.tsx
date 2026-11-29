/**
 * components/ingest/ProviderHelpTab.tsx — Tab 4 of Ingest / Prompts: step-by-step brokerage export
 * guides for Robinhood, Webull, Fidelity, Merrill, and Vanguard (Holdings, Transactions, & gotchas).
 */
import { useState } from 'react';
import { Badge, Segmented } from '../ui';

type ProviderId = 'robinhood' | 'webull' | 'fidelity' | 'merrill' | 'vanguard';

interface ProviderGuide {
  id: ProviderId;
  name: string;
  portal: string;
  holdingsSteps: string[];
  transactionsSteps: string[];
  tips: string[];
}

const PROVIDERS: ProviderGuide[] = [
  {
    id: 'robinhood',
    name: 'Robinhood',
    portal: 'robinhood.com or Robinhood Mobile',
    holdingsSteps: [
      'Open Account → Investing (or your latest Monthly Statement PDF under Reports and Statements) to capture current share counts, average cost, and cash/margin balance.',
      'Or feed your full Activity Report CSV into the Holdings Prompt — the LLM will FIFO-replay open lots and net cash.',
    ],
    transactionsSteps: [
      'Go to Account → Reports and Statements → Generate Report.',
      'Select each account separately (Individual, Joint, Roth IRA, Traditional IRA) and download the Activity CSV.',
      'Paste the CSV + Contra’s Transaction Prompt into your LLM tool.',
    ],
    tips: [
      'Separate accounts upfront: never mix Roth/Traditional IRA rows into your taxable brokerage account.',
      'Stock splits (SPL): Robinhood lists only bonus shares (ratio − 1). Run the Split Prompt in Actions → Stock Splits after import to verify exact multipliers (e.g. 8-for-1, 20-for-1).',
      'ACAT transfers (ACATI) arrive with $0 cost basis — fill in original purchase date & basis in the Actions tab.',
    ],
  },
  {
    id: 'webull',
    name: 'Webull',
    portal: 'app.webull.com or Webull Desktop',
    holdingsSteps: [
      'Go to Account → Positions and export CSV (or take a screenshot).',
      'Alternatively, download your latest Monthly Account Statement PDF under Menu → Documents / Statements → Account Statements (includes exact shares, cost basis, and cash/margin).',
    ],
    transactionsSteps: [
      'For buys & sells: Account → Orders → Filled → set date range → Export (CSV).',
      'For dividends, ACH deposits, transfers & margin interest: Webull’s Orders CSV omits cash events, so also attach your Account Statements (PDF) or export Transfers & Dividends.',
    ],
    tips: [
      'If you hold both a Webull Individual Brokerage and a Webull IRA, switch accounts in the top-left of Webull and export each separately.',
      'Seed Holdings Baseline first to establish Holdings Truth, then upload Transactions (use “Replace opening baseline & commit” if loading full history).',
    ],
  },
  {
    id: 'fidelity',
    name: 'Fidelity',
    portal: 'fidelity.com (Brokerage/IRA/529) & netbenefits.fidelity.com (401k)',
    holdingsSteps: [
      'Fidelity.com: Accounts & Trade → Portfolio → Positions → click the Download (↓) icon in the top-right (one CSV covers all Fidelity accounts at once).',
      'NetBenefits (401k): Account → Balances / Investments → export CSV or grab your latest Quarterly Statement PDF.',
    ],
    transactionsSteps: [
      'Fidelity.com: Accounts & Trade → Portfolio → Activity & Orders → History → choose date range (up to 90 days / YTD / year-by-year) → Download (↓).',
      'NetBenefits (401k): Transaction History → select date range → Download CSV (includes payroll contributions, employer match, and recordkeeping fees).',
    ],
    tips: [
      'Core money market funds (SPAXX, FDRXX, FCASH) should be treated as CASH, not equity lots.',
      '529 & 401(k) collective investment trusts (e.g. NH1000908) don’t trade on public exchanges — keep their NAV updated manually or via statement CSV.',
      'Avoid double-counting: if you seed a current-date Positions baseline, leave “Skip pre-baseline rows” checked when uploading older YTD history.',
    ],
  },
  {
    id: 'merrill',
    name: 'Merrill',
    portal: 'olui2.fs.ml.com (Merrill Edge / Merrill Lynch)',
    holdingsSteps: [
      'Go to Accounts → Holdings → select an account (or All Accounts) → click Export (CSV / Excel) in the upper-right of the holdings table.',
      'For lot-level cost basis, open the Unrealized Gain/Loss view and export that CSV instead.',
    ],
    transactionsSteps: [
      'Go to Accounts → Activity → choose your account and date range (up to 18–24 months per export) → click Export to CSV.',
      'For older years, download Annual / Monthly Statements (PDF) under Accounts → Statements & Documents.',
    ],
    tips: [
      'Treat cash sweep / money market positions (e.g. Bank Deposit Program, TTTXX, BLF sweep) as CASH.',
      'Create separate Contra accounts for Merrill Edge Brokerage vs. Merrill IRA / Roth IRA so tax tags (Taxable / Pre-Tax / Tax-Free) stay accurate.',
    ],
  },
  {
    id: 'vanguard',
    name: 'Vanguard',
    portal: 'investor.vanguard.com',
    holdingsSteps: [
      'Go to My Accounts → Balances & Holdings (or Download Center) → export Positions CSV, or capture your Cost Basis / Unrealized Gains view for exact lot dates.',
      'Include your Vanguard Federal Money Market / Settlement Fund (VMFXX) balance as the CASH row.',
    ],
    transactionsSteps: [
      'Go to My Accounts → Transaction History → click Download (or My Accounts → Download Center).',
      'Choose Spreadsheet-compatible CSV, select the account(s) and date range (up to 18 months per download; repeat for older years), and click Download.',
    ],
    tips: [
      'Vanguard’s Download Center CSV bundles holdings at the top and transactions below in the same file — your LLM can extract both cleanly if you run the Holdings prompt and Transaction prompt against it.',
      'Treat VMFXX (Settlement Fund) sweeps as CASH so buys/dividends don’t create artificial VMFXX lots.',
    ],
  },
];

export function ProviderHelpTab() {
  const [selected, setSelected] = useState<ProviderId>('robinhood');
  const guide = PROVIDERS.find((p) => p.id === selected) ?? PROVIDERS[0];

  return (
    <div className="space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold">Brokerage Export Guides</h3>
          <p className="mt-0.5 text-xs text-muted">
            What to download from each provider before running Contra’s Holdings or Transaction prompts.
          </p>
        </div>
        <Segmented
          label="Select brokerage provider"
          value={selected}
          onChange={setSelected}
          options={PROVIDERS.map((p) => ({ value: p.id, label: p.name }))}
        />
      </div>

      <div className="rounded-xl border border-line bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <h4 className="text-base font-bold">{guide.name}</h4>
          <Badge tone="indigo">{guide.portal}</Badge>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-line bg-slate-50/70 p-3.5">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">1 · Holdings Baseline (Current Truth)</p>
            <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-ink">
              {guide.holdingsSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>

          <div className="rounded-xl border border-line bg-slate-50/70 p-3.5">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">2 · Transactions (History &amp; Tax Lots)</p>
            <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-ink">
              {guide.transactionsSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
          <p className="text-xs font-bold text-amber-900">Tips &amp; Gotchas</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-relaxed text-amber-900">
            {guide.tips.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      </div>

      <p className="text-xs text-muted">
        <b>Recommended workflow for any provider:</b> Create account(s) in <b>Settings</b> → seed <b>3 · Holdings Baseline</b> (sets Holdings Truth) → upload <b>2 · Transactions</b> → check <b>Actions</b> for splits or $0 transfer basis → refresh prices.
      </p>
    </div>
  );
}
