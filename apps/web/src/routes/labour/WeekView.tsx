import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Users } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Card, cn, EmptyState, formatDate, IconButton, Skeleton } from '../../components/ui';
import { shiftDays, todayIst } from '../../workflow';
import type { AttendanceCell, AttendanceGrid } from './types';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WORD: Record<AttendanceCell['status'], string> = { P: 'present', H: 'half day', A: 'absent' };
const TONE: Record<AttendanceCell['status'], string> = {
  P: 'bg-emerald-100 text-emerald-800',
  H: 'bg-amber-100 text-amber-900',
  A: 'bg-red-50 text-red-700',
};

/** The Monday on or before `date` (YYYY-MM-DD). */
export function mondayOf(date: string): string {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return shiftDays(date, -weekday);
}

/** Days worked (P = 1, H = 0.5) and overtime hours over a labourer's marked days. */
export function weekTotals(days: Record<string, AttendanceCell>): { days: number; ot: number } {
  let half = 0;
  let otTenths = 0;
  for (const c of Object.values(days)) {
    half += c.status === 'P' ? 2 : c.status === 'H' ? 1 : 0;
    otTenths += Math.round(Number(c.otHours) * 10);
  }
  return { days: half / 2, ot: otTenths / 10 };
}

const shortDate = (iso: string) => formatDate(iso).replace(/ \d{4}$/, '');

/** Pass 12, 3.4: " (half on JOB-B)" or " (paid on P-1)" for a day split between two jobs. */
export const shareText = (c: Pick<AttendanceCell, 'halfOn' | 'paidOn'>) => (c.halfOn ? ` (half on ${c.halfOn.projectCode})` : c.paidOn ? ` (paid on ${c.paidOn.projectCode})` : '');

/**
 * Pass 9, 4.2 (research L2): one row per labourer for a Monday-to-Sunday week, a mark per day,
 * days worked and overtime hours. It reads the attendance range the day screen already uses and
 * shows no rate or money for any role, so the supervisor can answer "how many days do I have?".
 */
export function WeekView({ projectId, initialMonday, today = todayIst() }: { projectId: string; initialMonday?: string; today?: string }) {
  const [monday, setMonday] = useState(() => initialMonday ?? mondayOf(today));
  const sunday = shiftDays(monday, 6);
  const dates = DAY_NAMES.map((_, i) => shiftDays(monday, i));
  const q = useQuery({
    queryKey: ['attendance-week', projectId, monday],
    queryFn: () => api<AttendanceGrid>(`/api/projects/${projectId}/attendance?from=${monday}&to=${sunday}`),
    enabled: !!projectId,
  });
  const thisWeek = mondayOf(today);
  const rows = (q.data?.labourers ?? []).map((l) => ({ id: l.partyId, name: l.name, marks: l.days, totals: weekTotals(l.days) }));
  const worked = rows.filter((r) => Object.keys(r.marks).length > 0);
  return (
    <section aria-labelledby="week-title" className="space-y-3">
      <div className="flex items-center gap-2">
        <IconButton icon={ChevronLeft} label="Previous week" variant="secondary" className="size-12 md:size-10" onClick={() => setMonday(shiftDays(monday, -7))} />
        <div className="min-w-0 flex-1 text-center">
          <h2 id="week-title" className="text-base font-semibold text-slate-900">
            {monday === thisWeek ? 'This week' : 'Week'}
          </h2>
          <p className="text-label text-slate-500 tabular-nums">
            {formatDate(monday)} to {formatDate(sunday)}
          </p>
        </div>
        <IconButton icon={ChevronRight} label="Next week" variant="secondary" className="size-12 md:size-10" disabled={monday >= thisWeek} onClick={() => setMonday(shiftDays(monday, 7))} />
      </div>
      <ErrorBanner error={q.error} />
      {q.isPending && <Skeleton className="h-40 w-full rounded-xl" />}
      {q.isSuccess && worked.length === 0 && <EmptyState bordered icon={Users} title="No attendance marked this week." description="Marks appear here as they are saved on the day screen." />}
      {worked.length > 0 && (
        <Card flush>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Days worked per labourer, {formatDate(monday)} to {formatDate(sunday)}</caption>
              <thead>
                <tr className="border-b border-slate-200 text-micro text-slate-500">
                  <th scope="col" className="px-3 py-2 text-left font-medium">Labourer</th>
                  {dates.map((d, i) => (
                    <th key={d} scope="col" className="w-8 px-0.5 py-2 text-center font-medium" title={formatDate(d)}>
                      <span className="block">{DAY_NAMES[i]!.slice(0, 2)}</span>
                      <span className="block tabular-nums text-slate-400">{Number(d.slice(8))}</span>
                    </th>
                  ))}
                  <th scope="col" className="px-2 py-2 text-right font-medium">Days</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">OT h</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {worked.map((r) => (
                  <tr key={r.id} aria-label={r.name}>
                    <th scope="row" className="max-w-[7.5rem] truncate px-3 py-2.5 text-left font-medium text-slate-900">{r.name}</th>
                    {dates.map((d, i) => {
                      const c = r.marks[d];
                      return (
                        <td key={d} className="px-0.5 py-2 text-center" aria-label={`${DAY_NAMES[i]} ${shortDate(d)}: ${c ? `${WORD[c.status]}${shareText(c)}` : 'not marked'}`}>
                          <span className={cn('inline-flex size-7 items-center justify-center rounded-md text-xs font-bold', c ? TONE[c.status] : 'text-slate-300', c && (c.halfOn || c.paidOn) && 'ring-1 ring-amber-400')} aria-hidden="true">
                            {c ? c.status : '·'}
                          </span>
                        </td>
                      );
                    })}
                    <td className="px-2 py-2 text-right font-semibold tabular-nums text-slate-900" aria-label="Days worked">{r.totals.days}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600" aria-label="Overtime hours">{r.totals.ot}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-100 px-3 py-2 text-micro text-slate-500">P is a full day, H half a day. Days already on a wage sheet are counted too. A ringed mark is a day split with another job: it is paid once, on the first job.</p>
        </Card>
      )}
    </section>
  );
}
