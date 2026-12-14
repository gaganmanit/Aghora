import { formatINR, WASTAGE_REASON_LABEL } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarDays, FolderKanban, HandCoins, IndianRupee, Package, Pencil, TriangleAlert, UserRound } from 'lucide-react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, buttonClass, Callout, Card, DetailList, DocPageSkeleton, formatDate, PageHeader, StatusBadge } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { PhotosCard } from './parts';
import { docKey, qtyUnit, STOCK_CONTROL_PATH, type WastageDetail } from './types';

const STEPS = { submit: 'Sent for approval', approve: 'Approved and posted', reject: 'Sent back', cancel: 'Cancelled and reversed', discard: 'Discarded' };

export function WastageDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('wastage', id), queryFn: () => api<WastageDetail>(`/api/wastage/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={STOCK_CONTROL_PATH} backLabel="Stock control" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <WastageView w={q.data} />;
}

function WastageView({ w }: { w: WastageDetail }) {
  const me = useMe().data!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const inputId = `wst-file-${w.id}`;
  const mine = w.createdBy === me.id;
  const draft = w.status === 'draft';
  const { buttons, feedback } = useWorkflowActions({
    docType: 'wastage',
    doc: w,
    submitRevision: w.updatedAt,
    onError: error => {
      if (error instanceof ApiError && error.code === 'WASTAGE_CHANGED') {
        void qc.invalidateQueries({ queryKey: docKey('wastage', w.id), exact: true });
      }
    },
    attachmentInputId: inputId,
    attachmentHint: { title: 'Add a photo first.', body: 'A photo of the damaged or missing material is needed before the log goes for approval.' },
    labels: { submit: 'Send for approval', approve: 'Approve and post' },
    dialogs: { cancel: { title: 'Cancel this wastage?', description: 'The stock goes back and the cost entry is reversed. An open recovery from the contractor is waived.', label: 'Reason', confirm: 'Cancel wastage', comment: true } },
    onDone: (a) => {
      if (a === 'discard') void navigate({ to: STOCK_CONTROL_PATH });
    },
  });
  const money = w.valuePaise !== undefined;

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={STOCK_CONTROL_PATH}>Stock control</BackLink>}
        title={`${qtyUnit(w.qty, w.uom)} ${w.itemName}`}
        badge={<StatusBadge status={w.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{w.docNo ?? 'Not numbered yet'}</span>
            <span aria-hidden="true">·</span>
            <span>{WASTAGE_REASON_LABEL[w.reason]}</span>
            <span aria-hidden="true">·</span>
            <span>{w.projectCode}</span>
          </>
        }
        actions={
          <>
            {draft && mine && (
              <Link to="/stock-control/wastage/$id/edit" params={{ id: w.id }} className={buttonClass({ variant: 'secondary' })}>
                <Pencil className="size-4" aria-hidden="true" /> Edit
              </Link>
            )}
            {buttons}
          </>
        }
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {w.status === 'submitted' && Number(w.qty) > Number(w.onHandQty) && (
        <Callout tone="warning" icon={TriangleAlert} className="mb-5" title="Not enough stock now">
          Only {qtyUnit(w.onHandQty, w.uom)} is on hand at {w.projectCode}; approval will fail until stock is received or the quantity is corrected.
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Material', icon: Package, value: `${w.itemName} (${w.itemCode})`, sub: `${qtyUnit(w.onHandQty, w.uom)} on hand now` },
                { label: 'Site', icon: FolderKanban, value: `${w.projectCode} ${w.projectName}` },
                { label: 'Date', icon: CalendarDays, value: formatDate(w.wastageDate) },
                money && {
                  label: w.valueIsEstimate ? 'Value (estimate)' : 'Value posted',
                  icon: IndianRupee,
                  value: formatINR(w.valuePaise ?? 0),
                  sub: w.valueIsEstimate ? 'At the current average cost; fixed on approval' : `Dr 5610 Material Wastage, Cr site stock${w.unitCostPaise ? ` at ${formatINR(w.unitCostPaise)} / ${w.uom}` : ''}`,
                },
                { label: 'Contractor responsible', icon: UserRound, value: w.contractorName ?? <span className="text-slate-400">None</span> },
                w.createdByName && { label: 'Logged by', icon: UserRound, value: `${w.createdByName}${w.createdByRole ? ` (${w.createdByRole})` : ''}` },
                { label: 'What happened', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{w.note}</span>, wide: true },
              ]}
            />
          </Card>
          {w.recovery && (
            <Card title="Recovery from the contractor" description="Deducted from their next RA bill.">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex size-9 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
                    <HandCoins className="size-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-medium text-slate-900">{w.contractorName}</p>
                    <p className="text-label text-slate-500">
                      {w.recovery.status === 'recovered'
                        ? `Deducted in ${w.recovery.raBillRef} on ${formatDate(w.recovery.recoveredOn!)}`
                        : w.recovery.status === 'waived'
                          ? `Waived: ${w.recovery.waiveReason}`
                          : 'Waiting for the next RA bill'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {w.recovery.amountPaise !== undefined && <span className="text-base font-semibold text-slate-900 tabular-nums">{formatINR(w.recovery.amountPaise)}</span>}
                  <StatusBadge status={w.recovery.status} />
                </div>
              </div>
            </Card>
          )}
        </div>
        <div className="min-w-0 space-y-5">
          <PhotosCard docType="wastage" docId={w.id} files={w.attachments} canAdd={draft && mine} inputId={inputId} queryKey={docKey('wastage', w.id)} empty="No photo yet. One is needed before approval." />
          <DocHistory title="History" history={w.history} created={{ at: w.createdAt, by: w.createdByName }} stepLabels={STEPS} />
        </div>
      </div>
    </div>
  );
}
