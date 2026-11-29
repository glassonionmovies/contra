/**
 * components/ui.tsx — Design-system primitives: Button, Badge, Segmented, Tabs, Modal, Drawer,
 * CopyButton, Field. Visual rules come from docs/DESIGN_SYSTEM.md tokens (index.css).
 */
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { copyText } from '../lib/format';
import { IconCheck, IconCopy, IconX } from './icons';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  const v: Record<Variant, string> = {
    primary: 'bg-primary text-white hover:bg-primary-hover shadow-sm disabled:bg-slate-300',
    secondary: 'bg-white text-ink border border-line hover:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-white',
    ghost: 'text-muted hover:bg-slate-100 hover:text-ink disabled:text-slate-300',
    danger: 'bg-white text-neg border border-red-200 hover:bg-red-50 disabled:text-slate-400',
  };
  const s = size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-[13px]';
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-colors ${v[variant]} ${s} ${className}`}
    />
  );
}

export type BadgeTone = 'pos' | 'neg' | 'indigo' | 'amber' | 'gray' | 'cash';
export function Badge({ tone = 'gray', children, title, className = '' }: { tone?: BadgeTone; children: ReactNode; title?: string; className?: string }) {
  const t: Record<BadgeTone, string> = {
    pos: 'bg-emerald-50 text-pos ring-emerald-200',
    neg: 'bg-red-50 text-neg ring-red-200',
    indigo: 'bg-indigo-50 text-primary ring-indigo-200',
    amber: 'bg-amber-50 text-amber-700 ring-amber-200',
    gray: 'bg-slate-100 text-muted ring-slate-200',
    cash: 'bg-sky-50 text-sky-700 ring-sky-200',
  };
  return (
    <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${t[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  value, options, onChange, label, className = '',
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`inline-flex shrink-0 rounded-lg border border-line bg-slate-100/70 p-0.5 ${className}`}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              on ? 'bg-white text-primary shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Tabs<T extends string>({
  value, options, onChange, label,
}: {
  value: T;
  options: { value: T; label: string; badge?: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="no-scrollbar flex touch-pan-x gap-1 overflow-x-auto border-b border-line">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            type="button"
            aria-selected={on}
            onClick={() => onChange(o.value)}
            className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-[13px] font-semibold transition-colors ${
              on ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {o.label}
            {o.badge}
          </button>
        );
      })}
    </div>
  );
}

function useOverlay(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
}

export function Modal({
  open, onClose, title, subtitle, children, wide = false,
}: { open: boolean; onClose: () => void; title: string; subtitle?: string; children: ReactNode; wide?: boolean }) {
  useOverlay(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="anim-fade absolute inset-0 bg-slate-900/40" onClick={onClose} />
      <div
        className={`anim-pop relative flex max-h-[94dvh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:max-h-[90dvh] sm:rounded-2xl ${
          wide ? 'sm:max-w-5xl' : 'sm:max-w-xl'
        }`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold tracking-tight">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted hover:bg-slate-100">
            <IconX />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function Drawer({
  open, onClose, title, subtitle, children,
}: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode }) {
  useOverlay(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true">
      <div className="anim-fade absolute inset-0 bg-slate-900/40" onClick={onClose} />
      <aside
        className="anim-slide absolute inset-y-0 right-0 flex w-full max-w-4xl flex-col bg-app shadow-2xl sm:rounded-l-2xl"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line bg-white px-4 py-3.5 sm:rounded-tl-2xl sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold tracking-tight">{title}</h2>
            {subtitle && <div className="mt-1 flex flex-wrap items-center gap-1.5">{subtitle}</div>}
          </div>
          <button onClick={onClose} aria-label="Close drawer" className="rounded-lg p-1.5 text-muted hover:bg-slate-100">
            <IconX />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">{children}</div>
      </aside>
    </div>
  );
}

export function CopyButton({
  text, label, onCopied, variant = 'secondary',
}: { text: string | (() => string); label: string; onCopied?: () => void; variant?: Variant }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant={variant}
      size="sm"
      onClick={async () => {
        const ok = await copyText(typeof text === 'function' ? text() : text);
        if (ok) {
          setDone(true);
          onCopied?.();
          setTimeout(() => setDone(false), 1600);
        }
      }}
    >
      {done ? <IconCheck className="text-pos" /> : <IconCopy />}
      {done ? 'Copied' : label}
    </Button>
  );
}

export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-10 text-center text-[13px] text-muted">{children}</div>;
}
