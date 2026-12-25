import { can, HINDRANCE_LABEL, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, CircleAlert, CircleCheck, ClipboardList, HardHat, Pencil, Scale, Truck, Wrench } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { CommentDialog } from '../../components/CommentDialog';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, Callout, Card, cn, DataTable, DocPageSkeleton, formatDate, PageHeader, StatCard, toast, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { formatIstDateTime } from '../../workflow';
import { qtyUnit } from '../contracts/parts';
import { DprForm } from './DprForm';
import { AlignmentBadge, DprStatusBadge, hoursText, varianceText, WeatherChip } from './parts';
import { DPR_LISTS_KEY, DPR_PATH, DPR_SUMMARY_KEY, dprKey, type DprAlignment, type DprDetail, type DprHindrance, type DprWorkRow } from './types';

const DPR_STEPS = { approve: 'Reviewed' };
const dprStatusOf = (s: string) => (s === 'posted' ? 'reviewed' : s);

/** One daily report: people, work, material and the contractor alignment, blockers (resolvable), photos, review and history. */
export function DprDetailPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const [denial, setDenial] = useState<{ id: string; error: ApiError } | null>(null);
  const deniedError = denial?.id === id ? denial.error : null;
  const q = useQuery({
    queryKey: dprKey(id),
    refetchOnWindowFocus: 'always',
    enabled: !deniedError,
    queryFn: async () => {
      const report = await api<DprDetail>(`/api/dpr/${id}`);
      if (report.id !== id) throw new ApiError(502, 'DPR_ID_MISMATCH', RECOVERY.unexpectedReply('report'));
      return report;
    },
  });
  const me = useMe().data;
  const sameReport = q.data?.id === id ? q.data : undefined;
  const hardDenial = q.error instanceof ApiError && [401, 403, 404].includes(q.error.status) ? q.error : null;
  useEffect(() => {
    if (!hardDenial) return;
    // A later transient error must not revive data denied by the server.
    setDenial({ id, error: hardDenial });
    qc.removeQueries({ queryKey: dprKey(id), exact: true });
  }, [id, hardDenial, qc]);
  if (deniedError) return <DocLoadError error={deniedError} backTo={DPR_PATH} backLabel="Daily reports" />;
  if (q.error && (!sameReport || hardDenial)) return <DocLoadError error={q.error} backTo={DPR_PATH} backLabel="Daily reports" />;
  if (q.data && !sameReport) return <DocLoadError error={new ApiError(502, 'DPR_ID_MISMATCH', RECOVERY.unexpectedReply('report'))} backTo={DPR_PATH} backLabel="Daily reports" />;
  if (!sameReport || !me) return <DocPageSkeleton />;
  return (
    <div>
      {q.error && (
        <Callout tone="warning" role="alert" title="Could not refresh this report" className="mb-5" action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch({ cancelRefetch: false })}>Retry report check</Button>}>
          The last loaded report remains open. Retry checks the saved report without saving your entries.
        </Callout>
      )}
      <DprView key={id} d={sameReport} attendanceUnavailable={sameReport.status === 'draft' && !!q.error} />
    </div>
  );
}

function DprView({ d, attendanceUnavailable }: { d: DprDetail; attendanceUnavailable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  // Pin the edit session to the version it opened; a refresh must not silently rebase local work.
  const [editing, setEditing] = useState<DprDetail | null>(null);
  const [resolving, setResolving] = useState<DprHindrance | null>(null);
  const isDraft = d.status === 'draft';
  const mine = d.createdBy === me.id;
  const flagged = d.alignment.filter((a) => a.flag !== 'ok');
  const open = d.hindrances.filter((h) => h.status === 'open');
  const mayResolve = me.role !== 'accountant' && can(me.role, 'dpr.create') && d.status !== 'cancelled';
  const workflow = useWorkflowActions({
    docType: 'dpr',
    doc: d,
    submitRevision: d.updatedAt,
    onError: error => {
      if (error instanceof ApiError && error.code === 'DPR_CHANGED') {
        void qc.invalidateQueries({ queryKey: dprKey(d.id), exact: true });
      }
    },
    attachmentInputId: fileInputId,
    // A reviewed report stays on record; the server refuses to cancel it.
    only: ['submit', 'verify', 'approve', 'reject', 'discard'],
    labels: { approve: 'Mark reviewed', submit: 'Submit for review' },
    dialogs: {
      approve: {
        title: 'Mark this report reviewed?',
        description: flagged.length
          ? `${flagged.length} material ${flagged.length === 1 ? 'line is' : 'lines are'} off the norm. Add a note for the record if you have taken it up.`
          : 'Add a note for the site if you like.',
        label: 'Review note',
        confirm: 'Mark reviewed',
        comment: true,
        required: false,
      },
    },
  });
  const resolve = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      api<DprDetail>(`/api/dpr-hindrances/${id}/resolve`, {
        method: 'POST',
        body: { note: note || null },
      }),
    onSuccess: async (saved) => {
      qc.setQueryData(dprKey(d.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: DPR_LISTS_KEY }), qc.invalidateQueries({ queryKey: DPR_SUMMARY_KEY })]);
      setResolving(null);
      toast.success('Blocker resolved');
    },
  });

  if (editing) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow={<BackLink to={DPR_PATH}>Daily reports</BackLink>} title={`Edit report: ${editing.projectCode}, ${formatDate(editing.reportDate)}`} />
        {(d.updatedAt !== editing.updatedAt || d.status !== editing.status || d.docNo !== editing.docNo) && (
          <Callout tone="warning" role="alert" title="The saved report has changed" className="mb-5">
            Your entries and photos remain in the editor, based on the version you opened. Check the saved report before continuing.
          </Callout>
        )}
        <DprForm dpr={editing} onSaved={() => setEditing(null)} onCancel={() => setEditing(null)} />
      </div>
    );
  }

  const direct = attendanceUnavailable ? [] : d.manpower.filter((m) => m.source === 'direct');
  const people = attendanceUnavailable ? d.manpower.filter(m => m.source === 'contractor') : d.manpower;
  const crews = d.manpower.filter((m) => m.source === 'contractor');
  // Pass 12, 1.7: a row picked from the job's lines says so; its quantity is a guide, not a measurement.
  const jobLineOf = (w: DprWorkRow) => {
    const j = w as DprWorkRow & { jobLineNo?: number | null };
    return j.jobLineNo ? `Job line ${j.jobLineNo} (not measured)` : null;
  };
  const workCols: Column<DprWorkRow>[] = [
    {
      header: 'Activity',
      cell: (w) => (
        <div className="min-w-52">
          <p className="font-medium text-slate-900">{w.activity}</p>
          <p className="mt-0.5 text-label text-slate-500">{[w.location, w.woNo && `${w.woNo}: ${w.woItemDescription}`, jobLineOf(w)].filter(Boolean).join(' · ') || '—'}</p>
          {w.normName && <p className="mt-0.5 text-label text-slate-500">Norm: {w.normName}</p>}
        </div>
      ),
    },
    {
      header: 'By',
      cell: (w) => <span className="whitespace-nowrap text-slate-700">{w.contractorName ?? 'Direct'}</span>,
    },
    {
      header: 'Done today',
      numeric: true,
      cell: (w) => (w.qty ? <span className="font-medium whitespace-nowrap">{qtyUnit(w.qty, w.uom ?? '')}</span> : <span className="text-slate-400">—</span>),
    },
    {
      header: 'Complete',
      numeric: true,
      hideOnSmall: true,
      cell: (w) => (w.pctComplete != null ? <span className="tabular-nums">{w.pctComplete}%</span> : <span className="text-slate-400">—</span>),
    },
  ];
  const alignCols: Column<DprAlignment>[] = [
    {
      header: 'Contractor and material',
      cell: (a) => (
        <div className="min-w-48">
          <p className="font-medium text-slate-900">{a.contractorName ?? 'Direct work'}</p>
          <p className="text-label text-slate-500">
            {a.itemName}
            {a.normNames ? ` · ${a.normNames}` : ''}
          </p>
        </div>
      ),
    },
    {
      header: 'Should use',
      numeric: true,
      cell: (a) => <span className="whitespace-nowrap text-slate-600">{Number(a.expectedQty) ? qtyUnit(a.expectedQty, a.uom) : '—'}</span>,
    },
    {
      header: 'Issued',
      numeric: true,
      cell: (a) => <span className="font-medium whitespace-nowrap">{qtyUnit(a.actualQty, a.uom)}</span>,
    },
    {
      header: 'Variance',
      numeric: true,
      cell: (a) => (
        <span className={cn('font-semibold tabular-nums', a.flag === 'over' ? 'text-red-700' : a.flag === 'under' ? 'text-amber-800' : 'text-slate-600')}>{varianceText(a.varianceBps)}</span>
      ),
    },
    { header: 'Check', cell: (a) => <AlignmentBadge flag={a.flag} hasNorm={!!a.normNames} /> },
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={DPR_PATH}>Daily reports</BackLink>}
        title={`${d.projectName} · ${formatDate(d.reportDate)}`}
        badge={<DprStatusBadge status={d.status} />}
        meta={
          <>
            <span className="tabular-nums">{d.docNo ?? 'Draft report'}</span>
            <span aria-hidden="true">·</span>
            <span>Site {d.projectCode}</span>
            <span aria-hidden="true">·</span>
            <WeatherChip weather={d.weather} />
          </>
        }
        actions={
          <>
            {isDraft && mine && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(d)}>
                Edit draft
              </Button>
            )}
            {workflow.buttons}
          </>
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      {d.status === 'posted' && d.reviewedAt && (
        <div className="-mt-1 mb-5">
          <Callout tone="success" title="Reviewed">
            <p>Reviewed {formatIstDateTime(d.reviewedAt)}. The report is locked; blockers can still be resolved.</p>
          </Callout>
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          label="People on site"
          icon={HardHat}
          tone="blue"
          value={attendanceUnavailable ? '—' : d.totalHeadcount}
          sub={attendanceUnavailable ? 'Attendance unavailable' : `${direct.reduce((s, m) => s + m.headcount, 0)} direct · ${crews.reduce((s, m) => s + m.headcount, 0)} on contractors' crews`}
        />
        <StatCard label="Activities" icon={ClipboardList} tone="slate" value={d.work.length} sub={`${d.work.filter((w) => w.qty).length} with quantities`} />
        <StatCard label="Open blockers" icon={CircleAlert} tone="amber" value={open.length} sub={hoursText(open.reduce((s, h) => s + Number(h.hoursLost ?? 0), 0)) ?? 'No hours lost'} />
        <StatCard
          label="Off the norm"
          icon={Scale}
          tone={flagged.length ? 'red' : 'green'}
          value={flagged.length}
          sub={d.alignment.length ? `of ${d.alignment.length} material checks` : 'No material checked'}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush title="Work done">
            <DataTable
              bare
              label="Work done"
              columns={workCols}
              rows={d.work}
              rowKey={(w) => String(w.lineNo)}
              empty={{
                icon: ClipboardList,
                title: 'No work reported',
                description: 'The day was held up: see the blockers.',
              }}
              mobileCard={(w) => (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-slate-900">{w.activity}</p>
                    <p className="text-label text-slate-500">{[w.contractorName ?? 'Direct', w.location, jobLineOf(w)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <span className="shrink-0 text-right text-sm font-medium text-slate-900 tabular-nums">
                    {w.qty ? qtyUnit(w.qty, w.uom ?? '') : ''}
                    {w.pctComplete != null && <span className="block text-label font-normal text-slate-500">{w.pctComplete}% done</span>}
                  </span>
                </div>
              )}
            />
          </Card>

          <Card
            flush
            title="Contractor alignment"
            description={d.alignment.some((a) => a.live) ? 'Worked out live from the draft; fixed when submitted.' : 'Material issued against what the reported work should use, by the norms.'}
          >
            <DataTable
              bare
              label="Contractor alignment"
              columns={alignCols}
              rows={d.alignment}
              rowKey={(a) => `${a.contractorId ?? '-'}-${a.itemId}`}
              empty={{
                icon: Scale,
                title: 'Nothing to check',
                description: 'Report work quantities with a material norm, and split the day’s issues by contractor.',
              }}
              mobileCard={(a) => (
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-[15px] font-medium text-slate-900">
                      {a.contractorName ?? 'Direct work'} · {a.itemName}
                    </p>
                    <AlignmentBadge flag={a.flag} hasNorm={!!a.normNames} />
                  </div>
                  <p className="text-label text-slate-600 tabular-nums">
                    Issued {qtyUnit(a.actualQty, a.uom)} vs {qtyUnit(a.expectedQty, a.uom)} by norm · {varianceText(a.varianceBps)}
                  </p>
                </div>
              )}
            />
          </Card>

          <Card title="Material">
            <div className="grid gap-4 md:grid-cols-3">
              <MatList
                title="Received"
                icon={Truck}
                empty="No deliveries."
                rows={d.received.map((r) => ({
                  key: `${r.grnId}-${r.itemId}`,
                  name: r.itemName,
                  sub: r.vendorName,
                  qty: qtyUnit(r.acceptedQty, r.uom),
                }))}
              />
              <MatList
                title="Issued to work"
                icon={Boxes}
                empty="Nothing issued."
                rows={d.issued.map((r) => ({
                  key: r.itemId,
                  name: r.itemName,
                  qty: qtyUnit(r.qty, r.uom),
                }))}
              />
              <MatList
                title="Used by"
                icon={HardHat}
                empty="Not split by contractor."
                rows={d.materials.map((m) => ({
                  key: String(m.lineNo),
                  name: m.itemName,
                  sub: m.contractorName ?? 'Direct work',
                  qty: qtyUnit(m.qty, m.uom),
                }))}
              />
            </div>
          </Card>

          {(d.machinery || d.notes) && (
            <Card title="Machinery and notes">
              <div className="space-y-3 text-sm text-slate-700">
                {d.machinery && (
                  <p className="flex items-start gap-2 whitespace-pre-wrap">
                    <Wrench className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden="true" />
                    {d.machinery}
                  </p>
                )}
                {d.notes && <p className="whitespace-pre-wrap">{d.notes}</p>}
              </div>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-5">
          <Card title="People" bodyClassName="p-0">
            <ul className="divide-y divide-slate-100 text-sm">
              {people.length === 0 && !attendanceUnavailable && <li className="px-4 py-3 text-slate-500 md:px-5">No one recorded.</li>}
              {people.map((m, i) => (
                <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5 md:px-5">
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900">{m.trade}</span>
                    <span className="block text-label text-slate-500">{m.source === 'direct' ? `Direct${m.live ? ' (attendance, live)' : ''}` : m.contractorName}</span>
                  </span>
                  <span className="text-base font-semibold text-slate-900 tabular-nums">{m.headcount}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Blockers" bodyClassName="p-0">
            {d.hindrances.length === 0 ? (
              <p className="px-4 py-3 text-sm text-slate-500 md:px-5">Nothing held work up.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {d.hindrances.map((h) => (
                  <li key={h.id} className="px-4 py-3 md:px-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                          {HINDRANCE_LABEL[h.category]}
                          {h.status === 'resolved' ? (
                            <Badge tone="green" size="sm">
                              Resolved
                            </Badge>
                          ) : (
                            <Badge tone="amber" size="sm">
                              Open
                            </Badge>
                          )}
                        </p>
                        <p className="mt-0.5 text-sm text-slate-700">{h.description}</p>
                        {hoursText(h.hoursLost) && <p className="text-label text-slate-500">{hoursText(h.hoursLost)}</p>}
                        {h.status === 'resolved' && (
                          <p className="mt-1 text-label text-emerald-800">
                            {h.resolvedAt ? `Resolved ${formatIstDateTime(h.resolvedAt)}` : 'Resolved'}
                            {h.resolutionNote ? `: ${h.resolutionNote}` : ''}
                          </p>
                        )}
                      </div>
                      {h.status === 'open' && mayResolve && d.status !== 'draft' && (
                        <Button size="sm" variant="secondary" icon={CircleCheck} onClick={() => setResolving(h)}>
                          Resolve
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Site photos" bodyClassName="space-y-4 p-4 md:p-5">
            <AttachmentList files={d.attachments} empty="No photos yet." />
            {isDraft && mine && <FileCapture docType="dpr" docId={d.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: dprKey(d.id) })} />}
          </Card>
          <DocHistory title="Timeline" history={d.history} created={{ at: d.createdAt, by: d.createdByName }} stepLabels={DPR_STEPS} statusOf={dprStatusOf} />
        </div>
      </div>

      {resolving && (
        <CommentDialog
          title="Resolve this blocker?"
          description={`${HINDRANCE_LABEL[resolving.category]}: ${resolving.description}`}
          label="How was it resolved? (optional)"
          confirmLabel="Mark resolved"
          askComment
          required={false}
          pending={resolve.isPending}
          onClose={() => setResolving(null)}
          onConfirm={(note) => resolve.mutate({ id: resolving.id, note })}
        >
          <ErrorBanner error={resolve.error} />
        </CommentDialog>
      )}
    </div>
  );
}

function MatList({ title, icon: Icon, empty, rows }: { title: string; icon: typeof Truck; empty: string; rows: Array<{ key: string; name: string; sub?: string; qty: string }> }) {
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-1.5 text-label font-medium text-slate-500">
        <Icon className="size-3.5" aria-hidden="true" />
        {title}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-400">{empty}</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {rows.map((r) => (
            <li key={r.key} className="flex items-start justify-between gap-3">
              <span className="min-w-0">
                <span className="block truncate text-slate-800">{r.name}</span>
                {r.sub && <span className="block truncate text-label text-slate-500">{r.sub}</span>}
              </span>
              <span className="shrink-0 font-medium text-slate-900 tabular-nums">{r.qty}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
