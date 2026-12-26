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

/**
 * "2026-12-05" → "05-Dec-2026": the dd-mmm-yyyy the GST offline tool reads, for GSTR-1 CSVs
 * (review N-4). Anything else is returned as given.
 */
export function formatPortalDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}`;
}

/**
 * The India date (YYYY-MM-DD) of an instant: "2026-12-12T19:00:00Z" (00:30 on 13 Dec in India) →
 * "2026-12-13". A plain date is returned as it is; anything unreadable too. Use it, never
 * `.slice(0, 10)` of a timestamp, which gives the UTC day (wrong before 05:30 in India).
 */
export function istDateOf(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return new Date(at + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * The day in India of an instant: "2026-12-12T19:00:00Z" (00:30 on 13 Dec in India) →
 * "13 Dec 2026". A plain date ("2026-12-12") is shown as it is.
 */
export function formatIstDate(iso: string | null | undefined): string {
  if (!iso) return '';
  return formatDate(istDateOf(iso));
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
