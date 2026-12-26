import { BUDGET_HEAD_LABEL, BUDGET_HEADS, type BudgetHead } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Calculator, FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { monthLabel } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, cn, Dialog, Field, formatDate, formatRupees, Input, toast } from '../../components/ui';
import { ModuleTilesCard, useModuleSummaries } from '../../dashboards/modules';
import type { Analytics, BudgetRow } from './types';

/** 12-week closing cash as an area line, with a zero line when it dips below; hover reads a week. */
export function ForecastChart({ weeks, opening, openingLabel = 'Cash and bank today' }: { openingLabel?: string; weeks: Analytics['forecast']['weeks']; opening: number }) {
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
            <p className="font-semibold">{openingLabel} · {formatRupees(opening)}</p>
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

/** "Not in the budget: line 3, Skirting (no cost rate)", or null when every line is in. */
export function notInBudgetText(lines: ReadonlyArray<{ lineNo: number; description: string }> | undefined): string | null {
  if (!lines?.length) return null;
  return `Not in the budget: ${lines.map((l) => `line ${l.lineNo}, ${l.description} (no cost rate)`).join('; ')}`;
}

/** The owner sets a project's budget by cost head; heads left at zero are cleared. */
export function BudgetDialog({ row, onClose }: { row: BudgetRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<BudgetHead, number | null>>(Object.fromEntries(row.heads.map((h) => [h.head, h.budgetPaise || null])) as Record<BudgetHead, number | null>);
  const [note, setNote] = useState('');
  const total = BUDGET_HEADS.reduce((t, h) => t + (values[h] ?? 0), 0);
  // Pass 12, 4.6: a works job's lines with no cost rate are left out of the budget and named.
  const [leftOut, setLeftOut] = useState<string | null>(null);
  // Pass 8, 4.7: the accepted quotation's cost × built-up area, split by the Settings split.
  const fill = useMutation({
    mutationFn: () => api<BudgetRow>(`/api/projects/${row.projectId}/budget/from-quotation`, { method: 'POST', body: { replace: row.hasBudget } }),
    onSuccess: async (fresh) => {
      setValues(Object.fromEntries(fresh.heads.map((h) => [h.head, h.budgetPaise || null])) as Record<BudgetHead, number | null>);
      setLeftOut(notInBudgetText(fresh.notInBudget));
      await qc.invalidateQueries({ queryKey: ['analytics'] });
      toast.success(`Budget filled from the quotation for ${row.projectCode}`);
    },
  });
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
      description="The cost budget by head for the whole project. Actuals include posted project costs, wastage and credits."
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
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2.5">
          <p className="min-w-0 flex-1 text-label text-slate-600">The quotation's cost rate × built-up area (or our cost rate of a works job's lines × their agreed quantity), split by the Budget split in Settings.</p>
          <Button size="sm" variant="secondary" icon={FileSpreadsheet} loading={fill.isPending} disabled={run.isPending} onClick={() => fill.mutate()}>
            {row.hasBudget ? "Replace with the quotation's cost" : 'Fill budget from the quotation'}
          </Button>
        </div>
        <ErrorBanner error={fill.error} />
        {leftOut && (
          <Callout tone="warning">
            <p>{leftOut}</p>
          </Callout>
        )}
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

/** Analytics' module tiles (contracts, DPR, stores, quality, sales, JV land); modules the user may not read are left out. */
export function ModuleTiles() {
  const { data, loading } = useModuleSummaries();
  return <ModuleTilesCard summaries={data} loading={loading} title="Other modules" description="Current company figures. The project and date filters do not apply to these tiles." />;
}

export const monthRows = (a: Analytics) => a.cashflow.months.map((m) => ({ label: monthLabel(m.month), inflow: m.inflowPaise, outflow: m.outflowPaise }));

/**
 * Where a project's cost is heading: actual cost, what open orders and unbilled work still
 * commit, the expected cost, and the margin against the live bookings' agreement value.
 */
export function CostOutlook({ row, className }: { row: BudgetRow; className?: string }) {
  if (row.projectedCostPaise === undefined) return null;
  const committed = (row.committedMaterialPaise ?? 0) + (row.committedSubcontractPaise ?? 0);
  const margin = row.expectedMarginPaise ?? null;
  const items: Array<[label: string, value: string, hint: string, tone?: string]> = [
    ['Actual', formatRupees(row.actualPaise), 'Posted so far'],
    ['Committed', formatRupees(committed), 'Ordered or given out, not yet billed'],
    ['Expected cost', formatRupees(row.projectedCostPaise), 'Actual plus committed'],
    ['Contract value', row.contractValuePaise == null ? 'No booking yet' : formatRupees(row.contractValuePaise), row.extrasAgreedPaise ? `Agreed with the client, including ${formatRupees(row.extrasAgreedPaise)} of agreed extras` : 'Agreed with the client'],
    ['Expected margin', margin === null ? 'Not known' : formatRupees(margin), 'Contract value less expected cost', margin !== null && margin < 0 ? 'text-red-700' : undefined],
  ];
  return (
    <dl role="group" aria-label="Cost outlook" className={cn('grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 xl:grid-cols-5', className)}>
      {items.map(([label, value, hint, tone]) => (
        <div key={label} title={hint} className="min-w-0">
          <dt className="text-label text-slate-500">{label}</dt>
          <dd className={cn('mt-0.5 font-semibold tabular-nums text-slate-900', tone)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Pass 8, 4.7 (research AN2): money received from the client against money paid out for the
 * site. A negative position means the company is funding the site.
 */
export function CashPosition({ row, className }: { row: BudgetRow; className?: string }) {
  if (row.cashPositionPaise === undefined) return null;
  const position = row.cashPositionPaise;
  const items: Array<[label: string, value: string, tone?: string]> = [
    ['Received from client', formatRupees(row.clientReceivedPaise ?? 0)],
    ['Paid out', formatRupees(row.paidOutPaise ?? 0)],
    ['Cash position', position < 0 ? `We are funding ${formatRupees(-position)}` : `${formatRupees(position)} ahead`, position < 0 ? 'text-red-700' : 'text-emerald-700'],
  ];
  return (
    <div className={className}>
      <dl role="group" aria-label="Client money against spend" className="grid grid-cols-1 gap-x-4 gap-y-3 text-sm min-[420px]:grid-cols-3">
        {items.map(([label, value, tone]) => (
          <div key={label} className="min-w-0">
            <dt className="text-label text-slate-500">{label}</dt>
            <dd className={cn('mt-0.5 font-semibold tabular-nums text-slate-900', tone)}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-1.5 text-label text-slate-500">Overheads without a project are not counted.</p>
    </div>
  );
}
