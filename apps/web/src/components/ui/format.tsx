import { formatINR } from '@aghora/shared';
import { cn } from './cn';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-12" → "12 Dec 2026"; anything else is returned as given. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** "2026-12-12" → "12 Dec" (lists where the year is obvious). */
export function formatDateShort(iso: string | null | undefined): string {
  return formatDate(iso).replace(/ \d{4}$/, '');
}

/** Whole rupees, Indian grouping: 12345678 paise → "₹1,23,457". */
export function formatRupees(paise: number): string {
  return formatINR(Math.round(paise / 100) * 100).replace(/\.00$/, '');
}

/** An amount in ₹ with tabular figures; `muted` greys out zero. */
export function Money({ paise, className, muted = false }: { paise: number | null | undefined; className?: string; muted?: boolean }) {
  if (paise === null || paise === undefined) return <span className="text-slate-400">—</span>;
  return <span className={cn('tabular-nums', muted && paise === 0 && 'text-slate-400', className)}>{formatINR(paise)}</span>;
}
