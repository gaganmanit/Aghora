import { formatINR } from '@aghora/shared';

/** ₹ amount for notification and escalation text: whole rupees drop the paise (₹1,00,000, ₹1,770.50). */
export const rupeesText = (paise: number): string => formatINR(paise).replace(/\.00$/, '');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-12-20 → 20 Dec 2026, as dates read everywhere else in the app. */
export const dateText = (iso: string | null): string => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : iso;
};
