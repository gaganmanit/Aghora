import { useRouterState } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { cn } from './ui/cn';
import { formatRupees } from './ui/format';

/** Basis points as a percentage, e.g. 8650 → "86.5%". */
export const bpsPct = (bps: number | null | undefined, digits = 0) => (bps === null || bps === undefined ? '—' : `${(bps / 100).toFixed(digits)}%`);

/** "2026-11" → "Nov 26". */
export function monthLabel(ym: string, withYear = true): string {
  const [y, m] = ym.split('-');
  const name = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1] ?? ym;
  return withYear ? `${name} ${y?.slice(2)}` : name;
}

/** Compact rupees for chart labels: ₹4.2 Cr, ₹38.5 L, ₹12.4 K. */
export function compactRupees(paise: number): string {
  const r = Math.abs(paise) / 100;
  const sign = paise < 0 ? '−' : '';
  if (r >= 1e7) return `${sign}₹${(r / 1e7).toFixed(r >= 1e8 ? 0 : 1)} Cr`;
  if (r >= 1e5) return `${sign}₹${(r / 1e5).toFixed(r >= 1e6 ? 0 : 1)} L`;
  if (r >= 1e3) return `${sign}₹${(r / 1e3).toFixed(0)} K`;
  return `${sign}₹${r.toFixed(0)}`;
}

/** A search param of the current URL as a string (routes without validateSearch). */
export function useSearchParam(key: string): string | undefined {
  return useRouterState({
    select: (s) => {
      const v = (s.location.search as Record<string, unknown>)[key];
      return v === undefined || v === null ? undefined : String(v);
    },
  });
}

/**
 * The list tab named by `?tab=` when it is one of `tabs` (a link from the dashboard opening a
 * pre-filtered list), else ''. Read once, as the initial tab.
 */
export function useTabParam<T extends string>(tabs: readonly T[]): T | '' {
  const v = useSearchParam('tab');
  return v !== undefined && (tabs as readonly string[]).includes(v) ? (v as T) : '';
}

/** A small line with an area under it; the last point is marked. Values in any unit. */
export function Sparkline({ values, className, label, tone = 'blue' }: { values: number[]; className?: string; label: string; tone?: 'blue' | 'emerald' }) {
  const id = useId();
  const w = 120;
  const h = 36;
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 4) + 2, h - 3 - (v / max) * (h - 8)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${pts[pts.length - 1]![0].toFixed(1)},${h} L${pts[0]![0].toFixed(1)},${h} Z`;
  const stroke = tone === 'blue' ? '#2563eb' : '#059669';
  const last = pts[pts.length - 1]!;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cn('h-9 w-full', className)} role="img" aria-label={label} preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.18" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={stroke} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r="2.5" fill={stroke} />
    </svg>
  );
}

/** A horizontal meter (share, progress or budget use). Over 100% shows the excess in red. */
export function Meter({ value, max, tone = 'blue', className, label }: { value: number; max: number; tone?: 'blue' | 'emerald' | 'amber' | 'red' | 'slate'; className?: string; label?: string }) {
  const pct = max > 0 ? (value / max) * 100 : 0;
  const over = pct > 100;
  const colour = over ? 'bg-red-500' : { blue: 'bg-blue-500', emerald: 'bg-emerald-500', amber: 'bg-amber-400', red: 'bg-red-500', slate: 'bg-slate-400' }[tone];
  return (
    <div
      className={cn('h-2 overflow-hidden rounded-full bg-slate-100', className)}
      role={label ? 'meter' : undefined}
      aria-label={label}
      aria-valuenow={label ? Math.round(pct) : undefined}
      aria-valuemin={label ? 0 : undefined}
      aria-valuemax={label ? 100 : undefined}
    >
      <div className={cn('h-full rounded-full transition-[width] duration-500', colour)} style={{ width: `${Math.min(100, Math.max(value > 0 ? 1.5 : 0, pct))}%` }} />
    </div>
  );
}

export interface BarSeries {
  key: string;
  label: string;
  colour: string;
}

/**
 * Grouped columns per period (e.g. inflow and outflow per month) with a zero line, value
 * axis ticks and a hover read-out; a table of the same figures is given to screen readers.
 */
export function ColumnChart<T extends { label: string } & Record<string, number | string>>({
  rows,
  series,
  height = 220,
  title,
}: {
  rows: T[];
  series: BarSeries[];
  height?: number;
  title: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const values = rows.flatMap((r) => series.map((s) => Number(r[s.key]) || 0));
  const max = Math.max(...values, 1);
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  return (
    <figure className="w-full">
      <div className="flex gap-2" style={{ height }}>
        <div className="relative w-12 shrink-0 text-right text-micro text-slate-400 tabular-nums" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - (t / top) * 100}%` }}>
              {compactRupees(t)}
            </span>
          ))}
        </div>
        <div className="relative flex-1" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <div key={t} className={cn('absolute inset-x-0 border-t', t === 0 ? 'border-slate-300' : 'border-dashed border-slate-100')} style={{ top: `${100 - (t / top) * 100}%` }} aria-hidden="true" />
          ))}
          <div className="absolute inset-0 flex items-end gap-1 sm:gap-2" aria-hidden="true">
            {rows.map((r, i) => (
              <div key={r.label} className={cn('relative flex h-full flex-1 items-end justify-center gap-0.5 rounded-t-md sm:gap-1', hover === i && 'bg-slate-50')} onMouseEnter={() => setHover(i)}>
                {series.map((s) => {
                  const v = Number(r[s.key]) || 0;
                  return <div key={s.key} className={cn('w-full max-w-5 rounded-t-[3px]', s.colour)} style={{ height: `${(v / top) * 100}%`, minHeight: v > 0 ? 2 : 0 }} />;
                })}
                {hover === i && (
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 w-max -translate-x-1/2 rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop">
                    <p className="mb-1 font-semibold">{r.label}</p>
                    {series.map((s) => (
                      <p key={s.key} className="flex items-center gap-2 tabular-nums">
                        <span className={cn('size-2 rounded-full', s.colour)} />
                        {s.label}: {formatRupees(Number(r[s.key]) || 0)}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-2 ml-14 flex gap-1 sm:gap-2" aria-hidden="true">
        {rows.map((r) => (
          <span key={r.label} className="flex-1 truncate text-center text-micro text-slate-500">
            {r.label}
          </span>
        ))}
      </div>
      <figcaption className="sr-only">{title}</figcaption>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th>Period</th>
            {series.map((s) => (
              <th key={s.key}>{s.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th>{r.label}</th>
              {series.map((s) => (
                <td key={s.key}>{formatRupees(Number(r[s.key]) || 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** Legend chips for a chart. */
export function Legend({ series, className }: { series: BarSeries[]; className?: string }) {
  return (
    <span className={cn('flex flex-wrap items-center gap-x-4 gap-y-1', className)}>
      {series.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', s.colour)} aria-hidden="true" /> {s.label}
        </span>
      ))}
    </span>
  );
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

/** Reads a chosen file as text (CSV, JSON). */
export function readText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

/** Downloads rows as a CSV file (values quoted where needed). */
export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number | null>>) {
  const q = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [header, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Paise as rupees with 2 decimals for CSV exports. */
export const csvRupees = (paise: number) => (paise / 100).toFixed(2);
