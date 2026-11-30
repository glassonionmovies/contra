/**
 * components/ingest/AccountMapper.tsx — Shared inline account resolver for Transactions & Holdings
 * ingestion. Shows unrecognized brokerage/plan labels, suggests the closest existing Contra account
 * by owner/type/name tokens, and lets the user map or create each account in one click.
 */
import { useState } from 'react';
import { CATEGORIES, TAX_TREATMENTS, inferTaxTreatment, type Account, type Category, type Owner, type TaxTreatment } from '@contra/core';
import { useContra } from '../../db/store';
import { ownerLabel, TAX_LABEL } from '../../lib/labels';
import { Button } from '../ui';

export function guessOwner(label: string, owners: readonly string[]): Owner {
  const lower = label.toLowerCase();
  for (const o of owners) {
    if (o && lower.includes(o.toLowerCase())) return o;
  }
  return owners[0] ?? 'Primary';
}

export function guessCategory(label: string): Category {
  if (/401|403|ira|roth|pension|retire/i.test(label)) return 'Retirement';
  if (/529|utma|ugma|edu|college/i.test(label)) return 'Education';
  return 'Non-Retirement';
}

const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

/** Score existing accounts against an unrecognized label to propose the best match (if any). */
export function suggestAccount(label: string, accounts: readonly Account[]): Account | null {
  if (!accounts.length) return null;
  const labelToks = new Set(tokens(label));
  const lLower = label.toLowerCase();
  const has401 = /401\s*\(?k\)?/i.test(label);
  const hasRoth = /roth/i.test(label);
  const hasIra = /\bira\b/i.test(label);
  const has529 = /529/i.test(label);
  const hasUtma = /utma|ugma|custodial/i.test(label);
  const hasCash = /cash|savings|reserve|checking|hysa/i.test(label);

  let best: { acct: Account; score: number } | null = null;
  for (const a of accounts) {
    let score = 0;
    const aLower = a.name.toLowerCase();
    if (aLower.includes(lLower) || lLower.includes(aLower)) score += 6;
    if (lLower.includes(a.owner.toLowerCase())) score += 4;
    if (has401 && /401/i.test(a.name)) score += 5;
    if (hasRoth && /roth/i.test(a.name)) score += 5;
    if (hasIra && /\bira\b/i.test(a.name)) score += 3;
    if (has529 && /529/i.test(a.name)) score += 5;
    if (hasUtma && /utma|ugma|custodial/i.test(a.name)) score += 5;
    if (hasCash && /cash|reserve|savings/i.test(a.name)) score += 4;
    for (const tok of tokens(a.name)) {
      if (labelToks.has(tok)) score += 2;
    }
    if (score >= 3 && (!best || score > best.score)) best = { acct: a, score };
  }
  return best?.acct ?? null;
}

export function AccountMapper({
  unknownLabels,
  accounts,
  aliases,
  onAliasChange,
  onCreateAccount,
}: {
  unknownLabels: string[];
  accounts: readonly Account[];
  aliases: Record<string, string>;
  onAliasChange: (label: string, targetId: string) => void;
  onCreateAccount: (a: { owner: Owner; category: Category; tax_treatment: TaxTreatment; name: string }) => void;
}) {
  const { owners } = useContra();
  const [drafts, setDrafts] = useState<Record<string, { owner: Owner; category: Category; tax_treatment: TaxTreatment }>>({});
  if (unknownLabels.length === 0) return null;

  const nameOf = new Map(accounts.map((a) => [a.id, a.name] as const));
  const draftOf = (label: string) => {
    if (drafts[label]) return drafts[label];
    const cat = guessCategory(label);
    return { owner: guessOwner(label, owners), category: cat, tax_treatment: inferTaxTreatment(label, cat) };
  };

  return (
    <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
      <div>
        <p className="text-xs font-bold text-amber-900">
          Map or create {unknownLabels.length} unrecognized account{unknownLabels.length === 1 ? '' : 's'}
        </p>
        <p className="mt-0.5 text-[11px] text-amber-800">
          Accept a suggested match, pick an existing Contra account, or create it inline.
        </p>
      </div>
      <div className="space-y-2.5">
        {unknownLabels.map((label) => {
          const mapped = aliases[label] ?? '';
          const suggestion = !mapped ? suggestAccount(label, accounts) : null;
          const d = draftOf(label);
          return (
            <div
              key={label}
              className="flex flex-col gap-2 rounded-lg border border-amber-200/80 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-ink" title={label}>{label}</p>
                {mapped ? (
                  <p className="text-[11px] text-pos">Mapped → {nameOf.get(mapped)}</p>
                ) : suggestion ? (
                  <button
                    type="button"
                    className="mt-0.5 inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-indigo-100"
                    onClick={() => onAliasChange(label, suggestion.id)}
                  >
                    Use suggestion: {suggestion.name}
                  </button>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {accounts.length > 0 && (
                  <select
                    aria-label={`Map ${label} to existing account`}
                    className="input w-auto max-w-[220px] py-1.5 text-xs"
                    value={mapped}
                    onChange={(e) => onAliasChange(label, e.target.value)}
                  >
                    <option value="">Map to existing…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({ownerLabel(a.owner)})</option>
                    ))}
                  </select>
                )}
                {!mapped && (
                  <>
                    <select
                      aria-label={`Owner for ${label}`}
                      className="input w-auto py-1.5 text-xs"
                      value={d.owner}
                      onChange={(e) => setDrafts((x) => ({ ...x, [label]: { ...d, owner: e.target.value as Owner } }))}
                    >
                      {owners.map((o) => <option key={o} value={o}>{ownerLabel(o)}</option>)}
                    </select>
                    <select
                      aria-label={`Category for ${label}`}
                      className="input w-auto py-1.5 text-xs"
                      value={d.category}
                      onChange={(e) => {
                        const category = e.target.value as Category;
                        setDrafts((x) => ({ ...x, [label]: { ...d, category, tax_treatment: inferTaxTreatment(label, category) } }));
                      }}
                    >
                      {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <select
                      aria-label={`Tax treatment for ${label}`}
                      className="input w-auto py-1.5 text-xs"
                      value={d.tax_treatment}
                      onChange={(e) => setDrafts((x) => ({ ...x, [label]: { ...d, tax_treatment: e.target.value as TaxTreatment } }))}
                    >
                      {TAX_TREATMENTS.map((t) => <option key={t} value={t}>{TAX_LABEL[t]}</option>)}
                    </select>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onCreateAccount({ owner: d.owner, category: d.category, tax_treatment: d.tax_treatment, name: label })}
                    >
                      + Create
                    </Button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
