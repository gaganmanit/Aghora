import { DEFAULT_QUOTE_TERMS, DEFAULT_WORKS_TERMS } from '@aghora/shared';
import type { SpecRow } from './types';

/** Only remove explicit list prefixes, never decimals or signed adjustments. */
export const proposalTerms = (terms: string | null, works = false) =>
  (terms?.trim() || (works ? DEFAULT_WORKS_TERMS : DEFAULT_QUOTE_TERMS)).split('\n').map(line => line.replace(/^\s*(?:\d+[.)]|•)\s+/, '').trim()).filter(Boolean);

/** Rate cards may use multiple lines under the same specification heading. */
export function specification(specs: SpecRow[], label: string) {
  return specs.filter(row => row.label === label).map(row => row.value).join('\n') || '—';
}
