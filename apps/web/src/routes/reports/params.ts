import { formatINR } from '@aghora/shared';
import { shiftDays, todayIst } from '../../workflow';
import { REPORT_TABS, type ReportSearch } from './types';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const FY = /^\d{2}-\d{2}$/;

/** Reads the URL's search params defensively: anything malformed is dropped. */
export function validateSearch(raw: Record<string, unknown>): ReportSearch {
  const str = (k: string) => (typeof raw[k] === 'string' && raw[k] ? (raw[k] as string) : undefined);
  const date = (k: string) => {
    const v = str(k);
    return v && DATE.test(v) ? v : undefined;
  };
  const month = str('month');
  const fy = str('fy');
  const tab = REPORT_TABS.find((t) => t.id === raw.tab)?.id;
  return {
    tab,
    from: date('from'),
    to: date('to'),
    month: month && MONTH.test(month) ? month : undefined,
    accountId: str('accountId'),
    partyId: str('partyId'),
    projectId: str('projectId'),
    // Pass 10, 1.9: the small supplier dues as on 31 March.
    asOf: tab === 'msme' && raw.asOf === 'year-end' ? 'year-end' : date('asOf'),
    fy: fy && FY.test(fy) && (Number(fy.slice(0, 2)) + 1) % 100 === Number(fy.slice(3)) ? fy : undefined,
    // The router reads ?quarter=3 as the number 3.
    quarter: ['1', '2', '3', '4'].includes(String(raw.quarter ?? '')) ? String(raw.quarter) : undefined,
  };
}

/** 1 April of the Indian financial year containing `date`. */
export function fyStart(date: string): string {
  const y = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
}

const lastDayOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** The month before the one containing `date`, as YYYY-MM. */
export function previousMonth(date: string): string {
  return shiftDays(`${date.slice(0, 7)}-01`, -1).slice(0, 7);
}

export interface Range {
  from: string;
  to: string;
}

export function quickRanges(today = todayIst()): { label: string; range: Range }[] {
  const prev = previousMonth(today);
  return [
    {
      label: 'This month',
      range: { from: `${today.slice(0, 7)}-01`, to: today },
    },
    { label: 'Last month', range: { from: `${prev}-01`, to: lastDayOf(prev) } },
    { label: 'This FY', range: { from: fyStart(today), to: today } },
  ];
}

/** The chosen range, or the current Indian FY to date. */
export function rangeOf(s: ReportSearch, today = todayIst()): Range {
  return { from: s.from ?? fyStart(today), to: s.to ?? today };
}

export const monthOf = (s: ReportSearch, today = todayIst()) => s.month ?? previousMonth(today);

/** A running or closing balance as "₹1,200.00 Dr" (debit positive); nil shows no suffix. */
export function drCr(paise: number): string {
  return `${formatINR(Math.abs(paise))}${paise > 0 ? ' Dr' : paise < 0 ? ' Cr' : ''}`;
}

/** Margin in basis points as a percentage with two decimals; "—" when unknown. */
export const marginPct = (bps: number | null) => (bps === null ? '—' : `${(bps / 100).toFixed(2)}%`);

/** YYYY-MM-DD as DD-MM-YYYY. */
export const showDate = (d: string) => d.split('-').reverse().join('-');

/** Query string of a report request. */
export function qs(params: Record<string, string | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) u.set(k, v);
  return u.toString();
}
