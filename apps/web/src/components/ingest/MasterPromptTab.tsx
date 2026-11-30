/**
 * components/ingest/MasterPromptTab.tsx — All-in-one Master Prompt generator that injects Contra's
 * current accounts, tax tags, watermarks, zero-PII rules, brokerage gotchas, and mandatory overall
 * balance reconciliation so any external LLM returns step-by-step paste instructions + verified CSVs.
 */
import { useMemo, useState } from 'react';
import {
  buildMasterIngestPrompt,
  summarizeAccounts,
  type AccountWatermark,
  type Owner,
} from '@contra/core';
import { useContra } from '../../db/store';
import { ownerLabel } from '../../lib/labels';
import { Badge, Button, CopyButton, Field } from '../ui';

const PROVIDERS = ['', 'Fidelity', 'Webull', 'Robinhood', 'Merrill', 'Vanguard'] as const;

export function MasterPromptTab() {
  const { model, data, owners, asOf, notify } = useContra();
  const [owner, setOwner] = useState<Owner | ''>('');
  const [provider, setProvider] = useState<string>('');
  const [expectedTotals, setExpectedTotals] = useState('');
  const [showPreview, setShowPreview] = useState(false);

  const accountsWithWatermarks: AccountWatermark[] = useMemo(
    () =>
      summarizeAccounts(model, data.transactions).map((a) => ({
        id: a.account.id,
        owner: a.account.owner,
        category: a.account.category,
        tax_treatment: a.account.tax_treatment,
        name: a.account.name,
        watermark: a.watermark,
      })),
    [model, data.transactions],
  );

  const promptText = useMemo(
    () =>
      buildMasterIngestPrompt({
        accounts: accountsWithWatermarks,
        asOfDate: asOf,
        owners,
        owner,
        provider,
        expectedTotals,
      }),
    [accountsWithWatermarks, asOf, owners, owner, provider, expectedTotals],
  );

  return (
    <div className="space-y-5 p-5">
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-ink">All-in-One Master Prompt</h3>
              <Badge tone="indigo">{accountsWithWatermarks.length} account{accountsWithWatermarks.length === 1 ? '' : 's'} synced</Badge>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-700">
              Use this when pasting statements (PDF), positions/tax-lot CSVs, or screenshots into ChatGPT, Claude, or Gemini.
              It instructs the LLM to strip all PII, combine tax lots + live screenshots without double-counting, <b>reconcile against your brokerage&apos;s overall account totals</b>, and return step-by-step Contra paste instructions + ready-to-paste CSVs.
            </p>
          </div>
          <CopyButton
            label="Copy Master Prompt"
            variant="primary"
            text={() => promptText}
            onCopied={() => notify('Master Prompt copied — paste into your LLM along with your statements/screenshots')}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Family member (optional)">
          <select className="input" value={owner} onChange={(e) => setOwner(e.target.value as Owner | '')}>
            <option value="">Any / Multi-owner</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {ownerLabel(o)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Brokerage / provider (optional)">
          <select className="input" value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="">Any brokerage</option>
            {PROVIDERS.filter(Boolean).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field label="Expected brokerage totals to match (optional — recommended)">
        <textarea
          className="input h-20 text-xs"
          value={expectedTotals}
          onChange={(e) => setExpectedTotals(e.target.value)}
          placeholder={'e.g.\nIndividual TOD: $397,097.12\nRoth IRA: $52,573.15\nSelf-Employed 401k: $329,981.81'}
        />
        <p className="mt-1 text-xs text-muted">
          Paste the account total(s) shown on your brokerage dashboard so the LLM reconciles its math against them before generating CSVs.
        </p>
      </Field>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-slate-50/70 p-3 text-xs">
          <p className="font-bold text-ink">1. Reconciles Overall Math</p>
          <p className="mt-1 text-muted">Checks Equity + Cash/Margin against brokerage totals and flags any gap &gt; $1 before outputting CSVs.</p>
        </div>
        <div className="rounded-xl border border-line bg-slate-50/70 p-3 text-xs">
          <p className="font-bold text-ink">2. Gives Step-by-Step Guide</p>
          <p className="mt-1 text-muted">Tells you which accounts to create/reuse in Settings and the exact tab order to paste Prices, Baseline &amp; Transactions.</p>
        </div>
        <div className="rounded-xl border border-line bg-slate-50/70 p-3 text-xs">
          <p className="font-bold text-ink">3. Handles Broker Quirks</p>
          <p className="mt-1 text-muted">Converts SPAXX/VMFXX to CASH, keeps granular tax lots, fixes Robinhood splits, and strips all PII.</p>
        </div>
      </div>

      <div className="rounded-xl border border-line bg-white">
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className="text-xs font-semibold text-muted">
            Prompt preview ({promptText.length.toLocaleString()} chars · includes {accountsWithWatermarks.length} Contra account{accountsWithWatermarks.length === 1 ? '' : 's'})
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? 'Hide preview' : 'Show preview'}
            </Button>
            <CopyButton
              label="Copy"
              text={() => promptText}
              onCopied={() => notify('Master Prompt copied')}
            />
          </div>
        </div>
        {showPreview && (
          <pre className="max-h-80 overflow-auto border-t border-line bg-slate-50 p-4 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-700">
            {promptText}
          </pre>
        )}
      </div>
    </div>
  );
}
