import { MEASURE_TYPE_OF_UNIT, TRADE_LABEL, TRADE_UNIT_LABEL } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarDays, ClipboardSignature, FolderKanban, Lock, MapPin, Pencil, UserRound } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Badge, Button, Callout, Card, DetailList, DocPageSkeleton, formatDate, PageHeader, StatusBadge } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { formatIstDateTime } from '../../workflow';
import { dimsText } from '../contracts/parts';
import { JobMeasurementForm } from './JobMeasurementForm';
import { OVER_NOTE, qtyText, qtyUnitText } from './parts';
import { SignedCopy } from './SignedCopy';
import { scopeKey, sheetKey, type JobScope, type JobSheet } from './types';

const STEPS = { approve: 'Verified and locked' };
const statusOf = (s: string) => (s === 'posted' ? 'verified_mb' : s);

/** Pass 12, 1.4 and 1.5: one client measurement sheet, its rows by job line, photos, workflow and signed copy. */
export function JobMeasurementPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: sheetKey(id), queryFn: () => api<JobSheet>(`/api/job-measurements/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo="/jobs" backLabel="Jobs" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <SheetView sheet={q.data} />;
}

function EditSheet({ sheet, onDone }: { sheet: JobSheet; onDone: () => void }) {
  const scope = useQuery({ queryKey: scopeKey(sheet.bookingId), queryFn: () => api<JobScope>(`/api/jobs/${sheet.bookingId}/scope`) });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow={<BackLink to={`/jobs/${sheet.bookingId}`}>The job</BackLink>} title="Edit measurement" description="Changes replace the draft's rows." />
      {scope.error ? <DocLoadError error={scope.error} backTo="/jobs" backLabel="Jobs" /> : !scope.data ? <DocPageSkeleton /> : <JobMeasurementForm scope={scope.data} sheet={sheet} onSaved={onDone} onCancel={onDone} />}
    </div>
  );
}

function SheetView({ sheet: s }: { sheet: JobSheet }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  const [editing, setEditing] = useState(false);
  const isDraft = s.status === 'draft';
  const mine = s.createdBy === me.id;
  const over = s.lines.filter((l) => l.over);
  const workflow = useWorkflowActions({
    docType: 'job_measurement',
    doc: s,
    attachmentInputId: fileInputId,
    labels: { approve: 'Verify and lock', submit: 'Submit for verification' },
    dialogs: {
      approve:
        over.length > 0
          ? {
              title: 'Verify past the agreed quantity?',
              description: `${over.map((l) => `${l.description}: ${qtyText(l.toDateQty)} of ${qtyUnitText(l.agreedQty, l.unit)}`).join('; ')}. Say why it is accepted, and add an extra for the excess.`,
              label: 'Why is the excess accepted?',
              confirm: 'Verify and lock',
              comment: true,
              required: true,
            }
          : {
              title: 'Verify and lock this sheet?',
              description: "Check the rows against the site and the photos. Once verified, the sheet is locked and gets its JM number.",
              confirm: 'Verify and lock',
              comment: false,
            },
    },
  });

  if (editing) return <EditSheet sheet={s} onDone={() => setEditing(false)} />;

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={`/jobs/${s.bookingId}`}>The job</BackLink>}
        title={s.docNo ? `Measurement ${s.docNo}` : isDraft ? 'Draft client measurement' : `Client measurement of ${formatDate(s.measuredOn)}`}
        badge={<StatusBadge status={statusOf(s.status)} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{s.clientName}</span>
            <span aria-hidden="true">·</span>
            <span>{s.bookingNo}</span>
            <span aria-hidden="true">·</span>
            <span>{formatDate(s.measuredOn)}</span>
          </>
        }
        actions={
          <>
            {isDraft && mine && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit draft
              </Button>
            )}
            {workflow.buttons}
          </>
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {s.status === 'posted' && (
          <Callout tone="info" icon={Lock} title="Verified and locked">
            <p>{s.verifiedAt ? `Verified ${formatIstDateTime(s.verifiedAt)}. ` : ''}A verified sheet is never edited; only the owner can cancel it.</p>
          </Callout>
        )}
        {s.status === 'submitted' && over.length > 0 && (
          <Callout tone="warning" title="Measured past the agreed quantity">
            <p>
              {over.map((l) => `${l.description}: ${qtyText(l.toDateQty)} of ${qtyUnitText(l.agreedQty, l.unit)}`).join('; ')}. The verifier is asked why the excess is accepted.
            </p>
          </Callout>
        )}
        {isDraft && mine && s.attachments.length === 0 && (
          <Callout tone="warning" title="Add a site photo">
            <p>A sheet is submitted with at least one photo of the measured work.</p>
          </Callout>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Job',
                  icon: ClipboardSignature,
                  value: (
                    <Link to="/jobs/$id" params={{ id: s.bookingId }} className="hover:text-blue-700 hover:underline">
                      {s.clientName} · {s.bookingNo}
                    </Link>
                  ),
                },
                { label: 'Site', icon: FolderKanban, value: `${s.projectCode} ${s.projectName}` },
                s.siteAddress && { label: 'Address', icon: MapPin, value: s.siteAddress },
                { label: 'Measured on', icon: CalendarDays, value: formatDate(s.measuredOn) },
                s.createdByName && { label: 'Recorded by', icon: UserRound, value: `${s.createdByName}${s.createdByRole ? ` (${s.createdByRole})` : ''}` },
                s.note && { label: 'Note', value: s.note, wide: true },
              ]}
            />
          </Card>

          <ul aria-label="Lines measured" className="space-y-3">
            {s.lines.map((l) => {
              const rows = s.rows.filter((r) => r.jobLineId === l.jobLineId);
              const type = MEASURE_TYPE_OF_UNIT[l.unit];
              return (
                <li key={l.jobLineId} aria-label={`Line ${l.lineNo}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card md:p-5">
                  <p className="text-micro font-medium tracking-wide text-slate-500 uppercase">
                    Line {l.lineNo} · {TRADE_LABEL[l.trade]}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[15px] font-semibold text-slate-900">
                    {l.description}
                    {l.over && (
                      <Badge tone="amber" size="sm">
                        Over quoted
                      </Badge>
                    )}
                  </p>
                  <ol aria-label={`Rows of line ${l.lineNo}`} className="mt-2 divide-y divide-slate-100 text-sm">
                    {rows.map((r) => (
                      <li key={r.rowNo} className="flex items-start justify-between gap-3 py-1.5">
                        <span className="min-w-0">
                          <span className={r.deduction ? 'text-red-700' : 'text-slate-800'}>
                            {r.deduction ? 'Less: ' : ''}
                            {r.place ?? 'Row ' + r.rowNo}
                          </span>
                          <span className="block text-label text-slate-500 tabular-nums">{dimsText(type, r)}</span>
                        </span>
                        <span className="shrink-0 font-medium tabular-nums">
                          {qtyText(r.qty)} {TRADE_UNIT_LABEL[l.unit]}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <dl className="mt-2 grid grid-cols-2 gap-2 border-t border-slate-200 pt-2 text-label sm:grid-cols-4">
                    <Fact label="Agreed">{qtyUnitText(l.agreedQty, l.unit)}</Fact>
                    <Fact label="Before">{qtyUnitText(l.previousQty, l.unit)}</Fact>
                    <Fact label="This sheet">{qtyUnitText(l.thisQty, l.unit)}</Fact>
                    <Fact label="To date">{qtyUnitText(l.toDateQty, l.unit)}</Fact>
                  </dl>
                  {l.over && <p className="mt-1.5 text-label font-medium text-amber-800">{OVER_NOTE}</p>}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="min-w-0 space-y-5">
          {s.status === 'posted' && (
            <Card title="Client's signed copy" bodyClassName="p-4 md:p-5">
              <SignedCopy sheet={s} office={me.role !== 'supervisor'} />
            </Card>
          )}
          <Card title="Site photos" bodyClassName="space-y-4 p-4 md:p-5">
            <AttachmentList files={s.attachments} empty="No photos yet." />
            {isDraft && mine && <FileCapture docType="job_measurement" docId={s.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: sheetKey(s.id) })} />}
          </Card>
          <DocHistory title="Timeline" history={s.history} created={{ at: s.createdAt, by: s.createdByName }} stepLabels={STEPS} statusOf={statusOf} />
        </div>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-micro font-medium tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900 tabular-nums">{children}</dd>
    </div>
  );
}
