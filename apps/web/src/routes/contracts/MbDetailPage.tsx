import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarDays, FileSignature, FolderKanban, Handshake, Lock, Pencil, UserRound } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Badge, Button, Callout, Card, DataTable, DetailList, DocPageSkeleton, formatDate, PageHeader, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { formatIstDateTime } from '../../workflow';
import { MbForm } from './MbForm';
import { dimsText, MbStatusBadge, qtyUnit, SignedQty } from './parts';
import { MEASUREMENTS_PATH, mbKey, type MbAbstract, type MbDetail, type MbLine } from './types';

const MB_STEPS = { approve: 'Verified and locked' };
const mbStatusOf = (s: string) => (s === 'posted' ? 'verified_mb' : s);

/** One measurement sheet: rows, abstract against the order, site photos, verification and history. */
export function MbDetailPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: mbKey(id),
    queryFn: () => api<MbDetail>(`/api/measurements/${id}`),
  });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={MEASUREMENTS_PATH} backLabel="Measurement book" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <MbView mb={q.data} />;
}

function MbView({ mb }: { mb: MbDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  const [editing, setEditing] = useState(false);
  const isDraft = mb.status === 'draft';
  const mine = mb.createdBy === me.id;
  const over = mb.abstract.filter((a) => a.exceeds);
  const workflow = useWorkflowActions({
    docType: 'measurement',
    doc: mb,
    attachmentInputId: fileInputId,
    labels: { approve: 'Verify and lock', submit: 'Submit for verification' },
    dialogs: {
      approve:
        over.length > 0
          ? {
              title: 'Verify beyond the contract quantity?',
              description: `${over.map((o) => o.description).join(', ')} would be measured past the work-order quantity. Say why it is accepted; the sheet is then locked.`,
              label: 'Why is the excess accepted?',
              confirm: 'Verify and lock',
              comment: true,
              required: true,
            }
          : {
              title: 'Verify and lock this sheet?',
              description: 'Check the rows against the site and the photos. Once verified, the sheet is locked and its quantities can be billed.',
              confirm: 'Verify and lock',
              comment: false,
            },
    },
  });

  if (editing) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow={<BackLink to={MEASUREMENTS_PATH}>Measurement book</BackLink>} title="Edit measurement" description="Changes replace the draft's rows." />
        <MbForm mb={mb} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const office = me.role !== 'supervisor';
  const columns: Column<MbLine>[] = [
    {
      header: '#',
      width: '44px',
      cell: (l) => <span className="text-slate-500 tabular-nums">{l.lineNo}</span>,
    },
    {
      header: 'Item and location',
      cell: (l) => (
        <div className="min-w-56">
          <p className="font-medium text-slate-900">
            {l.deduction && (
              <Badge tone="red" size="sm" className="mr-1.5 align-[1px]">
                Deduction
              </Badge>
            )}
            {l.itemDescription}
          </p>
          <p className="mt-0.5 text-label text-slate-500">{[l.location, l.description].filter(Boolean).join(' · ') || '—'}</p>
        </div>
      ),
    },
    {
      header: 'Measured',
      cell: (l) => <span className="whitespace-nowrap text-slate-700 tabular-nums">{dimsText(l.measureType, l)}</span>,
    },
    {
      header: 'Quantity',
      numeric: true,
      cell: (l) => <SignedQty qty={l.qty} unit={l.uom} className="font-medium" />,
    },
  ];
  const absColumns: Column<MbAbstract>[] = [
    {
      header: 'Item of work',
      cell: (a) => (
        <span className="flex min-w-48 items-center gap-2 font-medium text-slate-900">
          {a.description}
          {a.exceeds && (
            <Badge tone="amber" size="sm">
              Beyond contract
            </Badge>
          )}
        </span>
      ),
    },
    {
      header: 'Contract',
      numeric: true,
      cell: (a) => <span className="whitespace-nowrap">{qtyUnit(a.contractQty, a.uom)}</span>,
    },
    {
      header: 'Previous',
      numeric: true,
      cell: (a) => <span className="whitespace-nowrap text-slate-600">{qtyUnit(a.previousQty, a.uom)}</span>,
    },
    {
      header: 'This sheet',
      numeric: true,
      cell: (a) => <SignedQty qty={a.thisQty} unit={a.uom} className="font-semibold" />,
    },
    {
      header: 'Cumulative',
      numeric: true,
      cell: (a) => <span className={a.exceeds ? 'font-semibold whitespace-nowrap text-amber-800' : 'whitespace-nowrap'}>{qtyUnit(a.cumulativeQty, a.uom)}</span>,
    },
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={MEASUREMENTS_PATH}>Measurement book</BackLink>}
        title={mb.docNo ? `Measurement ${mb.docNo}` : isDraft ? 'Draft measurement' : `Measurement of ${formatDate(mb.mbDate)}`}
        badge={<MbStatusBadge mb={mb} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{mb.woTitle}</span>
            <span aria-hidden="true">·</span>
            <span>{mb.contractorName}</span>
            <span aria-hidden="true">·</span>
            <span>{formatDate(mb.mbDate)}</span>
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
        {mb.status === 'posted' && (
          <Callout tone="info" icon={Lock} title={mb.raBillId ? (mb.raBillNo ? `Billed on ${mb.raBillNo}` : 'On an RA bill in approval') : 'Verified and locked'}>
            <p>
              {mb.verifiedAt ? `Verified ${formatIstDateTime(mb.verifiedAt)}. ` : ''}
              {mb.raBillId ? 'Its quantities are paid on that bill.' : 'Its quantities go on the next RA bill for this order.'}{' '}
              {mb.raBillId && office && (
                <Link to="/ra-bills/$id" params={{ id: mb.raBillId }} className="font-medium underline">
                  Open the bill
                </Link>
              )}
            </p>
          </Callout>
        )}
        {mb.status === 'submitted' && over.length > 0 && (
          <Callout tone="warning" title="Measured beyond the contract quantity">
            <p>{over.map((o) => o.description).join(', ')}: the verifier is asked to record why the excess is accepted.</p>
          </Callout>
        )}
        {isDraft && mine && mb.attachments.length === 0 && (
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
                  label: 'Work order',
                  icon: FileSignature,
                  value: (
                    <Link to="/work-orders/$id" params={{ id: mb.workOrderId }} className="hover:text-blue-700 hover:underline">
                      {mb.woNo ?? 'Work order'}
                    </Link>
                  ),
                  sub: mb.woTitle,
                },
                {
                  label: 'Contractor',
                  icon: Handshake,
                  value: mb.contractorName,
                },
                {
                  label: 'Site',
                  icon: FolderKanban,
                  value: `${mb.projectCode} ${mb.projectName}`,
                },
                {
                  label: 'Measured on',
                  icon: CalendarDays,
                  value: formatDate(mb.mbDate),
                },
                mb.createdByName && {
                  label: 'Recorded by',
                  icon: UserRound,
                  value: `${mb.createdByName}${mb.createdByRole ? ` (${mb.createdByRole})` : ''}`,
                },
                mb.notes && { label: 'Note', value: mb.notes, wide: true },
              ]}
            />
          </Card>

          <Card flush title="Measurements" description={`${mb.lines.length} ${mb.lines.length === 1 ? 'row' : 'rows'}${mb.lines.some((l) => l.deduction) ? ', deductions in red' : ''}`}>
            <DataTable
              bare
              label="Measurement rows"
              columns={columns}
              rows={mb.lines}
              rowKey={(l) => l.id}
              mobileCard={(l) => (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-slate-900">
                      {l.lineNo}. {l.itemDescription}
                    </p>
                    <p className="text-label text-slate-500">{[l.location, l.description].filter(Boolean).join(' · ') || '—'}</p>
                    <p className="mt-0.5 text-label text-slate-600 tabular-nums">
                      {l.deduction ? 'Deduction · ' : ''}
                      {dimsText(l.measureType, l)}
                    </p>
                  </div>
                  <SignedQty qty={l.qty} unit={l.uom} className="shrink-0 font-semibold" />
                </div>
              )}
            />
          </Card>

          <Card flush title="Abstract" description="Verified before this sheet, this sheet and the running total against the work order.">
            <DataTable
              bare
              label="Abstract"
              columns={absColumns}
              rows={mb.abstract}
              rowKey={(a) => a.woItemId}
              mobileCard={(a) => (
                <div className="space-y-1.5">
                  <p className="flex items-center gap-2 text-[15px] font-medium text-slate-900">
                    {a.description}
                    {a.exceeds && (
                      <Badge tone="amber" size="sm">
                        Beyond contract
                      </Badge>
                    )}
                  </p>
                  <p className="text-label text-slate-600 tabular-nums">
                    Previous {qtyUnit(a.previousQty, a.uom)} + this <SignedQty qty={a.thisQty} unit={a.uom} className="font-semibold" /> = {qtyUnit(a.cumulativeQty, a.uom)} of{' '}
                    {qtyUnit(a.contractQty, a.uom)}
                  </p>
                </div>
              )}
            />
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card title="Site photos" bodyClassName="space-y-4 p-4 md:p-5">
            <AttachmentList files={mb.attachments} empty="No photos yet." />
            {isDraft && mine && <FileCapture docType="measurement" docId={mb.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: mbKey(mb.id) })} />}
          </Card>
          <DocHistory title="Timeline" history={mb.history} created={{ at: mb.createdAt, by: mb.createdByName }} stepLabels={MB_STEPS} statusOf={mbStatusOf} />
        </div>
      </div>
    </div>
  );
}
