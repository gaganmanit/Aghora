import { BUDGET_HEAD_LABEL, BUDGET_HEADS, type BudgetHead } from '@aghora/shared';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { Blocks, Calculator } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { compactRupees, monthLabel } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Card, cn, Dialog, Field, formatDate, formatRupees, Input, toast } from '../../components/ui';
import type { Analytics, BudgetRow } from './types';

/** 12-week closing cash as an area line, with a zero line when it dips below; hover reads a week. */
export function ForecastChart({ weeks, opening }: { weeks: Analytics['forecast']['weeks']; opening: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const w = 600;
  const h = 200;
  const pad = { l: 8, r: 8, t: 12, b: 24 };
  const values = [opening, ...weeks.map((x) => x.closingPaise)];
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const x = (i: number) => pad.l + (i / (values.length - 1)) * (w - pad.l - pad.r);
  const y = (v: number) => pad.t + ((max - v) / span) * (h - pad.t - pad.b);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(values.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const dips = min < 0;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-[200px] w-full" role="img" aria-label="Cash forecast for the next 12 weeks" preserveAspectRatio="none" onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id="fc-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1={pad.l} x2={w - pad.r} y1={y(0)} y2={y(0)} stroke={dips ? '#ef4444' : '#cbd5e1'} strokeDasharray={dips ? '4 4' : undefined} vectorEffect="non-scaling-stroke" />
        <path d={area} fill="url(#fc-fill)" />
        <path d={line} fill="none" stroke="#2563eb" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {values.map((v, i) => (
          <g key={i}>
            <rect x={x(i) - (w / values.length) / 2} y={0} width={w / values.length} height={h} fill="transparent" onMouseEnter={() => setHover(i)} />
            {(hover === i || i === values.length - 1) && <circle cx={x(i)} cy={y(v)} r="3.5" fill={v < 0 ? '#ef4444' : '#2563eb'} stroke="white" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          </g>
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-micro text-slate-500" aria-hidden="true">
        <span>Today</span>
        <span>{formatDate(weeks[5]?.weekStart)}</span>
        <span>{formatDate(weeks[11]?.weekStart)}</span>
      </div>
      {hover !== null && (
        <div className="pointer-events-none absolute top-2 left-2 rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-pop">
          {hover === 0 ? (
            <p className="font-semibold">Cash and bank today: {formatRupees(opening)}</p>
          ) : (
            <>
              <p className="font-semibold">Week of {formatDate(weeks[hover - 1]!.weekStart)}</p>
              <p className="tabular-nums">In {formatRupees(weeks[hover - 1]!.receiptsPaise)} · Out {formatRupees(weeks[hover - 1]!.paymentsPaise)}</p>
              <p className="tabular-nums">Closing {formatRupees(weeks[hover - 1]!.closingPaise)}</p>
            </>
          )}
        </div>
      )}
      <table className="sr-only">
        <caption>Forecast closing cash by week</caption>
        <tbody>
          {weeks.map((wk) => (
            <tr key={wk.weekStart}>
              <th>{wk.weekStart}</th>
              <td>{formatRupees(wk.receiptsPaise)} in</td>
              <td>{formatRupees(wk.paymentsPaise)} out</td>
              <td>{formatRupees(wk.closingPaise)} closing</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The owner sets a project's budget by cost head; heads left at zero are cleared. */
export function BudgetDialog({ row, onClose }: { row: BudgetRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<BudgetHead, number | null>>(Object.fromEntries(row.heads.map((h) => [h.head, h.budgetPaise || null])) as Record<BudgetHead, number | null>);
  const [note, setNote] = useState('');
  const total = BUDGET_HEADS.reduce((t, h) => t + (values[h] ?? 0), 0);
  const run = useMutation({
    mutationFn: () => api(`/api/projects/${row.projectId}/budget`, { method: 'PUT', body: { lines: BUDGET_HEADS.map((head) => ({ head, amountPaise: values[head] ?? 0 })), note: note.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['analytics'] });
      toast.success(`Budget saved for ${row.projectCode}`);
      onClose();
    },
  });
  return (
    <Dialog
      title={`Budget · ${row.projectCode} ${row.projectName}`}
      icon={Calculator}
      size="md"
      description="The cost budget by head for the whole project. Actuals come from approved entries tagged to the project; wastage is the value of stock written off."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={run.isPending} disabled={BUDGET_HEADS.some((h) => Number.isNaN(values[h]))} onClick={() => run.mutate()}>
            Save budget
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {row.heads.map((h) => (
          <div key={h.head} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] items-center gap-3">
            <div>
              <p className="text-sm font-medium text-slate-900">{BUDGET_HEAD_LABEL[h.head]}</p>
              <p className="text-label text-slate-500">Spent {formatRupees(h.actualPaise)}</p>
            </div>
            <MoneyInput aria-label={`${BUDGET_HEAD_LABEL[h.head]} budget`} align="right" value={values[h.head]} onChange={(v) => setValues((o) => ({ ...o, [h.head]: v }))} />
          </div>
        ))}
        <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm">
          <span className="font-semibold text-slate-900">Total budget</span>
          <span className="font-semibold text-slate-900 tabular-nums">{formatRupees(total)}</span>
        </div>
        <Field label="Note" hint="Optional, kept in the audit log">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Revised estimate after the slab change" />
        </Field>
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

const MODULES = [
  { path: '/api/contracts/summary', title: 'Contracts & sub-contracts' },
  { path: '/api/dpr/summary', title: 'Daily progress (DPR)' },
  { path: '/api/inventory/summary', title: 'Inventory' },
  { path: '/api/quality/summary', title: 'Quality & safety' },
  { path: '/api/sales/summary', title: 'Sales & bookings' },
  { path: '/api/jv/summary', title: 'Joint ventures (land)' },
] as const;

const words = (k: string) =>
  k
    .replace(/(Paise|Bps|Count)$/, '')
    .replace(/([a-z0-9])([A-Z])/g, (_, x: string, y: string) => `${x} ${y.toLowerCase()}`)
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

/** Top-level figures of a module summary: numbers, with *Paise as rupees and *Bps as a percentage. */
export function figures(data: unknown): Array<{ label: string; value: string }> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out: Array<{ label: string; value: string }> = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) out.push({ label: words(k), value: k.endsWith('Paise') ? compactRupees(v) : k.endsWith('Bps') ? `${(v / 100).toFixed(1)}%` : v.toLocaleString('en-IN') });
    else if (v && typeof v === 'object' && !Array.isArray(v) && 'count' in v && typeof (v as { count: unknown }).count === 'number') {
      const o = v as { count: number; valuePaise?: number };
      out.push({ label: words(k), value: typeof o.valuePaise === 'number' ? `${o.count} · ${compactRupees(o.valuePaise)}` : String(o.count) });
    }
  }
  return out.slice(0, 4);
}

/** Tiles from other modules' summary endpoints; a module that is missing or not allowed is left out. */
export function ModuleTiles() {
  const results = useQueries({
    queries: MODULES.map((m) => ({
      queryKey: ['analytics', 'module', m.path],
      queryFn: () => api<unknown>(m.path),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const tiles = MODULES.map((m, i) => ({ ...m, q: results[i]! })).filter((t) => t.q.isSuccess && figures(t.q.data).length > 0);
  if (tiles.length === 0) return null;
  return (
    <Card title="Other modules" description="Headline figures from each module's summary." actions={<Blocks className="size-4 text-slate-400" aria-hidden="true" />}>
      <div className={cn('grid gap-3 sm:grid-cols-2', tiles.length >= 3 && 'xl:grid-cols-3')}>
        {tiles.map((t) => (
          <div key={t.path} className="rounded-lg border border-slate-200 p-3.5">
            <p className="mb-2 text-sm font-semibold text-slate-900">{t.title}</p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
              {figures(t.q.data).map((f) => (
                <div key={f.label} className="min-w-0">
                  <dt className="truncate text-micro text-slate-500">{f.label}</dt>
                  <dd className="text-sm font-semibold text-slate-900 tabular-nums">{f.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Card>
  );
}

export const monthRows = (a: Analytics) => a.cashflow.months.map((m) => ({ label: monthLabel(m.month), inflow: m.inflowPaise, outflow: m.outflowPaise }));
