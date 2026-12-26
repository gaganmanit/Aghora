import { can, TRADE_LABEL, TRADE_UNIT_LABEL } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HardHat, IndianRupee, MapPin, NotebookPen, PackageOpen, Ruler, TriangleAlert } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { LABOUR_PATH } from '../labour/types';
import { BackLink, buttonClass, Card, DocPageSkeleton, formatDate, PageHeader, StatusBadge } from '../../components/ui';
import { doneOf, isOver, OVER_NOTE, qtyText, SignedBadge } from './parts';
import { scopeKey, sheetsKey, type JobScope, type JobSheetRow, type ScopeLine } from './types';

/**
 * Pass 12, 1.6: the Job screen. The client and the address, then one card per job line ("Interior
 * paint · 900 of 1,450 sq ft · Hall, Bedroom 1"), the agreed extras and the sheets measured so far.
 * Measure is one tap away and needs no work order. No rate, amount or bill for any role; the office
 * gets a Money link to 4.7's page (the exception).
 */
export function JobPage({ id }: { id: string }) {
  const scope = useQuery({ queryKey: scopeKey(id), queryFn: () => api<JobScope>(`/api/jobs/${id}/scope`) });
  const sheets = useQuery({ queryKey: sheetsKey(id), queryFn: () => api<JobSheetRow[]>(`/api/bookings/${id}/job-measurements`), enabled: !!scope.data });
  const me = useMe().data;
  if (scope.error) return <DocLoadError error={scope.error} backTo="/jobs" backLabel="Jobs" />;
  if (!scope.data || !me) return <DocPageSkeleton />;
  const j = scope.data;
  const big = 'min-h-11 flex-1 sm:flex-none';
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<BackLink to="/jobs">Jobs</BackLink>}
        title={j.clientName}
        meta={
          <>
            <span>
              {j.projectCode} {j.projectName}
            </span>
            <span aria-hidden="true">·</span>
            <span>{j.bookingNo}</span>
          </>
        }
      />
      {j.siteAddress && (
        <p className="-mt-3 mb-4 flex items-start gap-1.5 text-sm text-slate-600">
          <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {j.siteAddress}
        </p>
      )}
      <div className="mb-5 flex flex-wrap gap-2">
        {can(me.role, 'mb.record') && (
          <Link to="/jobs/$id/measure" params={{ id }} className={buttonClass({ className: big })}>
            <Ruler className="size-4" aria-hidden="true" />
            Measure
          </Link>
        )}
        {can(me.role, 'attendance.mark') && (
          <Link to={LABOUR_PATH} search={{ projectId: j.projectId } as never} className={buttonClass({ variant: 'secondary', className: big })}>
            <HardHat className="size-4" aria-hidden="true" />
            Attendance
          </Link>
        )}
        {can(me.role, 'dpr.create') && (
          <Link to="/dpr/new" search={{ projectId: j.projectId }} className={buttonClass({ variant: 'secondary', className: big })}>
            <NotebookPen className="size-4" aria-hidden="true" />
            Daily report
          </Link>
        )}
        {/* Pass 12, 4.7: the job's money, for the office only (the Job screen itself shows no money). */}
        {(me.role === 'owner' || me.role === 'manager' || me.role === 'accountant') && (
          <Link to="/jobs/$id/money" params={{ id }} className={buttonClass({ variant: 'secondary', className: big })}>
            <IndianRupee className="size-4" aria-hidden="true" />
            Money
          </Link>
        )}
        {/* Pass 12, 3.9: material the client supplies. */}
        <Link to="/jobs/$id/client-material" params={{ id }} className={buttonClass({ variant: 'secondary', className: big })}>
          <PackageOpen className="size-4" aria-hidden="true" />
          Client's material
        </Link>
      </div>

      <section aria-labelledby="job-lines-h" className="space-y-3">
        <h2 id="job-lines-h" className="px-1 text-base font-semibold text-slate-900">
          What the job includes
        </h2>
        <ul aria-label="Lines of the job" className="space-y-3">
          {j.lines.map((l) => (
            <LineCard key={l.jobLineId} line={l} />
          ))}
        </ul>
      </section>

      {j.extras.length > 0 && (
        <Card className="mt-5" title="Agreed extras" description="Extra work the client agreed to, beyond the quoted lines.">
          <ul className="space-y-1.5 text-sm text-slate-800">
            {j.extras.map((e) => (
              <li key={e.extraNo}>
                <span className="text-slate-500">Extra {e.extraNo}: </span>
                {e.description}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mt-5" flush title="Measurements" description="The client's measurement sheets for this job.">
        {(sheets.data ?? []).length === 0 ? (
          <p className="px-4 py-3 text-sm text-slate-500 md:px-5">{sheets.data ? 'Nothing measured yet.' : 'Loading…'}</p>
        ) : (
          <ul aria-label="Measurement sheets" className="divide-y divide-slate-100">
            {sheets.data!.map((s) => (
              <li key={s.id} className="px-4 py-3 md:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to="/job-measurements/$id" params={{ id: s.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
                    {s.docNo ?? 'Draft'} · {formatDate(s.measuredOn)}
                  </Link>
                  <StatusBadge status={s.status === 'posted' ? 'verified_mb' : s.status} size="sm" />
                  {s.status === 'posted' && <SignedBadge signed={s.signed} />}
                </div>
                {s.summary && <p className="mt-0.5 text-label text-slate-600">{s.summary}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function LineCard({ line: l }: { line: ScopeLine }) {
  const over = isOver(l.measuredQty, l.agreedQty);
  const waiting = Number(l.waitingQty) !== 0;
  const fromReports = l.fromReportsQty !== undefined && Number(l.fromReportsQty) > 0;
  return (
    <li aria-label={`Line ${l.lineNo}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
      <p className="text-micro font-medium tracking-wide text-slate-500 uppercase">
        Line {l.lineNo} · {TRADE_LABEL[l.trade]}
      </p>
      <p className="mt-1 text-[15px] text-slate-900">
        {[`${l.description} · ${doneOf(l.measuredQty, l.agreedQty, l.unit)}`, l.places.join(', ')].filter(Boolean).join(' · ')}
      </p>
      {waiting && <p className="mt-1 text-label text-slate-600">{qtyText(l.waitingQty)} {TRADE_UNIT_LABEL[l.unit]} waiting for verification</p>}
      {fromReports && (
        <p className="mt-1 text-label text-slate-600">
          About {qtyText(l.fromReportsQty!)} {TRADE_UNIT_LABEL[l.unit]} from daily reports (not measured)
        </p>
      )}
      {over && (
        <p className="mt-1.5 flex items-center gap-1.5 text-label font-medium text-amber-800">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" /> {OVER_NOTE}
        </p>
      )}
    </li>
  );
}
