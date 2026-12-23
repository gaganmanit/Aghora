import { RERA_QUARTER_RE, reraQuarterDates, reraQuarterOf } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Download, Printer } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { downloadCsv } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, ButtonContent, buttonClass, Callout, Card, formatDate, LoadingState, LogoMark, Select } from '../../components/ui';
import { todayIst } from '../../workflow';

/** GET /api/projects/:id/rera-quarter (Pass 9, 2.7). */
export interface ReraQuarter {
  projectCode: string;
  projectName: string;
  reraNo: string | null;
  quarter: string;
  from: string;
  to: string;
  rows: Array<{ unitType: string; total: number; booked: number; bookedInQuarter: number; available: number }>;
  totals: { total: number; booked: number; bookedInQuarter: number; available: number };
  note: string;
}

const reraQuarterKey = (projectId: string, quarter: string) => ['projects', projectId, 'rera-quarter', quarter] as const;
const fetchQuarter = (projectId: string, quarter: string) => api<ReraQuarter>(`/api/projects/${projectId}/rera-quarter?${new URLSearchParams({ quarter })}`);

/** "2026-Q3" → "Q3 of 2026-27". */
export const quarterLabel = (quarter: string) => {
  const [y, q] = quarter.split('-Q');
  return `Q${q} of ${y}-${String((Number(y) + 1) % 100).padStart(2, '0')}`;
};

/** The quarter before the one a date falls in: the last one to report. */
export function previousQuarter(today: string): string {
  const [y, q] = reraQuarterOf(today).split('-Q').map(Number) as [number, number];
  return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
}

/** The print route's search: a quarter like 2026-Q3, else the last one to report. */
export const validateQuarterSearch = (s: Record<string, unknown>): { quarter: string } => ({
  quarter: typeof s.quarter === 'string' && RERA_QUARTER_RE.test(s.quarter) ? s.quarter : previousQuarter(todayIst()),
});

/** The last eight quarters, newest first, starting with the current one. */
function recentQuarters(today: string): string[] {
  const out = [reraQuarterOf(today)];
  while (out.length < 8) out.push(previousQuarter(reraQuarterDates(out.at(-1)!)!.from));
  return out;
}

const HEADER = ['Unit type', 'Total', 'Booked at quarter end', 'Booked in the quarter', 'Available'];

function QuarterTable({ r, print = false }: { r: ReraQuarter; print?: boolean }) {
  const cell = print ? 'border border-slate-300 px-2.5 py-1.5 print:border-slate-500' : 'px-3 py-2';
  const num = `${cell} text-right tabular-nums`;
  return (
    <table aria-label="Units booked by type" className={print ? 'mt-4 w-full border-collapse text-[12.5px]' : 'w-full text-sm'}>
      <thead className={print ? 'bg-slate-100' : 'border-b border-slate-200 text-label text-slate-500'}>
        <tr>
          {HEADER.map((h, i) => (
            <th key={h} scope="col" className={`${cell} font-semibold ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody className={print ? undefined : 'divide-y divide-slate-100'}>
        {r.rows.map((row) => (
          <tr key={row.unitType}>
            <td className={`${cell} font-medium text-slate-900`}>{row.unitType}</td>
            <td className={num}>{row.total}</td>
            <td className={num}>{row.booked}</td>
            <td className={num}>{row.bookedInQuarter}</td>
            <td className={num}>{row.available}</td>
          </tr>
        ))}
      </tbody>
      <tfoot className={print ? 'font-semibold' : 'border-t border-slate-200 font-semibold'}>
        <tr>
          <td className={cell}>Total</td>
          <td className={num}>{r.totals.total}</td>
          <td className={num}>{r.totals.booked}</td>
          <td className={num}>{r.totals.bookedInQuarter}</td>
          <td className={num}>{r.totals.available}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/**
 * Pass 9, 2.7 (research J2): the quarterly list of units booked, by type, that the project's page
 * on the RERA website needs (RERA Act 2016, section 11(1)). Counts only: the filing stays on the
 * portal, and MP RERA's form and due date are for the office to confirm. Nothing for a turnkey project.
 */
export function ReraQuarterCard({ projectId }: { projectId: string }) {
  const today = todayIst();
  const [quarter, setQuarter] = useState(() => previousQuarter(today));
  const q = useQuery({ queryKey: reraQuarterKey(projectId, quarter), queryFn: () => fetchQuarter(projectId, quarter) });
  if (q.error instanceof ApiError && q.error.code === 'NOT_A_DEVELOPMENT_PROJECT') return null;
  const r = q.data;
  const csv = () => {
    if (!r) return;
    const rows = [...r.rows.map((x) => [x.unitType, x.total, x.booked, x.bookedInQuarter, x.available]), ['Total', r.totals.total, r.totals.booked, r.totals.bookedInQuarter, r.totals.available]];
    downloadCsv(`rera-units-${r.projectCode}-${r.quarter}.csv`, HEADER, rows);
  };
  return (
    <Card
      title="RERA quarterly list"
      titleId="rera-quarter"
      aria-labelledby="rera-quarter"
      description="Units booked, by type, for the project's page on the RERA website"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-40 flex-1">
            <span className="mb-1 block text-label font-medium text-slate-500">Quarter</span>
            <Select value={quarter} onChange={(e) => setQuarter(e.target.value)}>
              {recentQuarters(today).map((x) => {
                const d = reraQuarterDates(x)!;
                return <option key={x} value={x}>{`${quarterLabel(x)} (${formatDate(d.from)} to ${formatDate(d.to)})`}</option>;
              })}
            </Select>
          </label>
          <Button size="sm" variant="secondary" icon={Download} disabled={!r} onClick={csv}>Download CSV</Button>
          <Link to="/projects/$id/rera-quarter" params={{ id: projectId }} search={{ quarter }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            <ButtonContent icon={Printer} size="sm">Print</ButtonContent>
          </Link>
        </div>
        {q.error ? <ErrorBanner error={q.error} /> : !r ? <p className="text-sm text-slate-500">Loading…</p> : r.rows.length === 0 ? (
          <p className="text-sm text-slate-500">No units on this project yet.</p>
        ) : (
          <div className="-mx-1 overflow-x-auto"><QuarterTable r={r} /></div>
        )}
        {r && <p className="text-label text-slate-500">{r.note}</p>}
      </div>
    </Card>
  );
}

/** A4 page of one quarter's list, for the browser's print dialog. */
export function ReraQuarterPrintPage({ id, quarter }: { id: string; quarter: string }) {
  const q = useQuery({ queryKey: reraQuarterKey(id, quarter), queryFn: () => fetchQuarter(id, quarter) });
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <LoadingState />;
  const r = q.data;
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink to="/jv">JV land</BackLink>
        <Button icon={Printer} onClick={() => window.print()}>Print</Button>
      </div>
      <article
        aria-label="RERA quarterly list"
        className="mx-auto max-w-[210mm] rounded-sm bg-white px-[12mm] py-[11mm] text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        <header className="flex items-start gap-3 border-b-2 border-slate-900 pb-4">
          <LogoMark className="size-11 rounded-lg print:shadow-none" />
          <div>
            <h1 className="text-xl leading-tight font-bold tracking-tight">Units booked: {quarterLabel(r.quarter)}</h1>
            <p className="mt-0.5 text-slate-700">{formatDate(r.from)} to {formatDate(r.to)}</p>
            <p className="text-slate-700">
              {r.projectCode} {r.projectName}
              {r.reraNo ? ` · RERA ${r.reraNo}` : ''}
            </p>
          </div>
        </header>
        <QuarterTable r={r} print />
        <Callout tone="warning" className="mt-4">
          <p>{r.note}</p>
        </Callout>
      </article>
    </div>
  );
}
