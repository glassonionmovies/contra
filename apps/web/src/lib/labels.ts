/**
 * lib/labels.ts — Display labels and colors for owners, categories, and tax treatments.
 */
import type { Category, Owner, TaxTreatment } from '@contra/core';

export const ownerLabel = (o: Owner | 'ALL') => (o === 'ALL' ? 'All Family' : o === 'Arth' ? 'Arth (16)' : o);

export const CATEGORY_COLOR: Record<Category, string> = {
  Retirement: '#5145E9',
  'Non-Retirement': '#0EA5A4',
  Education: '#F59E0B',
};

export const CATEGORY_TONE: Record<Category, 'indigo' | 'cash' | 'amber'> = {
  Retirement: 'indigo',
  'Non-Retirement': 'cash',
  Education: 'amber',
};

export const TAX_LABEL: Record<TaxTreatment, string> = {
  TAX_FREE: 'Tax-Free',
  PRE_TAX: 'Pre-Tax',
  TAXABLE: 'Taxable',
};

export const TAX_DESC: Record<TaxTreatment, string> = {
  TAX_FREE: 'Post-tax · Roth / 529',
  PRE_TAX: 'To be taxed on withdrawal',
  TAXABLE: 'Brokerage / Cash',
};

export const TAX_COLOR: Record<TaxTreatment, string> = {
  TAX_FREE: '#059669',
  PRE_TAX: '#D97706',
  TAXABLE: '#5145E9',
};

export const TAX_TONE: Record<TaxTreatment, 'pos' | 'amber' | 'gray'> = {
  TAX_FREE: 'pos',
  PRE_TAX: 'amber',
  TAXABLE: 'gray',
};
