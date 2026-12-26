import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarDays, CircleSlash, ClipboardPlus, FileText, FolderKanban, IndianRupee, PackageCheck, ReceiptText, ShoppingCart, Trash2, Truck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { todayIst } from '../../workflow';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { CommentDialog } from '../../components/CommentDialog';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, Callout, Card, ConfirmDialog, DataTable, DetailList, DocPageSkeleton, Field, Input, FootCell, formatDate, PageHeader, StatusBadge, toast, type Column } from '../../components/ui';
import { grnStatus } from './GrnsPage';
import { refreshProcurement } from './refresh';
import { DELIVERIES_PATH, grnKey, qtyUnit, type GrnDetail, type GrnLine } from './types';

const GRN_STEPS = { submit: 'Received and posted', discard: 'Discarded', cancel: 'Cancelled' };

/** One delivery at site: what came against which order, what was refused and why, photos, history. */
export function GrnDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: grnKey(id), queryFn: () => api<GrnDetail>(`/api/grns/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={DELIVERIES_PATH} backLabel="All deliveries" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <GrnView key={`${me.id}:${id}`} g={q.data} />;
}

function GrnView({ g }: { g: GrnDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [discarding, setDiscarding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const isDraft = g.status === 'draft';
  // The owner undoes a posted delivery entered wrongly (the API refuses once it is billed or used).
  const mayCancel = g.status === 'posted' && me.role === 'owner';
  const mayAct = isDraft && (g.createdBy === me.id || can(me.role, 'grn.create'));
  const hasMoney = g.acceptedValuePaise !== undefined;
  // Pass 9, 1.5: recorded without an order; it waits for the office's order before it can be posted.
  const waiting = isDraft && g.purchaseOrderId === null;
  // Pass 9, 1.6: the accountant enters the supplier's bill straight from a posted delivery.
  const mayBill = g.status === 'posted' && !!g.purchaseOrderId && can(me.role, 'bills.create');
  const fileInputId = `grn-file-${g.id}`;

  const refresh = () => refreshProcurement(qc);
  const futureDraft = isDraft && g.grnDate > todayIst();
  const [actualDate, setActualDate] = useState('');
  const correct = useMutation({
    mutationFn: () => api<GrnDetail>(`/api/grns/${g.id}`, {
      method: 'PATCH', headers: { 'if-match': JSON.stringify(g.updatedAt) }, body: { grnDate: actualDate, expectedGrnDate: g.grnDate },
    }),
    onSuccess: async saved => {
      qc.setQueryData(grnKey(g.id), saved);
      setActualDate('');
      await refresh();
      toast.success('Delivery date corrected');
    },
  });
  const post = useMutation({
    mutationFn: () => api<GrnDetail>(`/api/grns/${g.id}/submit`, { method: 'POST', headers: { 'if-match': JSON.stringify(g.updatedAt) }, body: { expectedGrnDate: g.grnDate } }),
    onSuccess: async (saved) => {
      qc.setQueryData(grnKey(g.id), saved);
      await refresh();
      toast.success(`Delivery ${saved.docNo ?? ''} recorded`);
    },
  });
  // A timed-out write may already have committed. Only a successful read can
  // clear the failed action. Never resubmit, discard or correct on a guess.
  const recheck = useMutation({
    mutationFn: () => qc.refetchQueries({ queryKey: grnKey(g.id), exact: true }, { throwOnError: true }),
    onSuccess: () => {
      correct.reset();
      post.reset();
    },
  });
  const needsCheck = isDraft && (post.isError || correct.isError);
  const discard = useMutation({
    mutationFn: () => api<GrnDetail>(`/api/grns/${g.id}/discard`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await refresh();
      toast.success('Draft discarded');
      void navigate({ to: DELIVERIES_PATH });
    },
  });

  const cancel = useMutation({
    mutationFn: (reason: string) => api<GrnDetail>(`/api/grns/${g.id}/cancel`, { method: 'POST', body: { reason } }),
    onSuccess: async (saved) => {
      qc.setQueryData(grnKey(g.id), saved);
      await refresh();
      setCancelling(false);
      toast.success(`Delivery ${saved.docNo ?? ''} cancelled`);
    },
  });

  const columns: Column<GrnLine>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">{l.description}</p>
          <p className="mt-0.5 text-label text-slate-500">
            {l.orderedQty === null ? 'No order yet' : `Ordered ${qtyUnit(l.orderedQty, l.unit)} · earlier ${qtyUnit(l.previouslyAcceptedQty ?? '0', l.unit)}`}
          </p>
          {qualityText(l) && <p className="mt-0.5 text-label text-slate-600">{qualityText(l)}</p>}
        </div>
      ),
    },
    { header: 'Came', numeric: true, cell: (l) => qtyUnit(l.receivedQty, l.unit) },
    {
      header: 'Rejected',
      cell: (l) =>
        Number(l.rejectedQty) > 0 ? (
          <span className="block min-w-32">
            <span className="font-medium text-amber-800 tabular-nums">{qtyUnit(l.rejectedQty, l.unit)}</span>
            <span className="block text-label text-slate-500">{l.rejectReason}</span>
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    { header: 'Accepted', numeric: true, cell: (l) => <span className="font-semibold text-slate-900">{qtyUnit(l.acceptedQty, l.unit)}</span> },
    ...(hasMoney
      ? [
          { header: 'PO rate', numeric: true, cell: (l: GrnLine) => formatINR(l.ratePaise ?? 0) },
          { header: 'Value', numeric: true, cell: (l: GrnLine) => <span className="font-medium text-slate-900">{formatINR(l.valuePaise ?? 0)}</span> },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={DELIVERIES_PATH}>All deliveries</BackLink>}
        title={g.docNo ? `Delivery ${g.docNo}` : 'Draft delivery'}
        badge={<StatusBadge status={grnStatus(g.status)} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{g.vendorName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(g.grnDate)}</span>
            <span aria-hidden="true">·</span>
            <span>{g.projectCode}</span>
          </>
        }
        actions={
          mayAct ? (
            <>
              <Button variant="danger-soft" icon={Trash2} disabled={post.isPending || correct.isPending || needsCheck} onClick={() => setDiscarding(true)}>
                Discard
              </Button>
              {!waiting && (
                <Button icon={PackageCheck} disabled={futureDraft || correct.isPending || needsCheck} loading={post.isPending} onClick={() => post.mutate()}>
                  Record delivery
                </Button>
              )}
            </>
          ) : mayCancel || mayBill ? (
            <>
              {mayCancel && (
                <Button variant="danger-soft" icon={CircleSlash} onClick={() => setCancelling(true)}>
                  Cancel delivery
                </Button>
              )}
              {mayBill && (
                <Link to="/bills/new" search={{ poId: g.purchaseOrderId! }} className={buttonClass()}>
                  <ReceiptText className="size-4" aria-hidden="true" />
                  Enter supplier's bill
                </Link>
              )}
            </>
          ) : undefined
        }
      />
      {waiting && (
        <section role="status" aria-label="Waiting for an order" className="mb-5">
        <Callout
          tone="warning"
          title="Waiting for an order"
          action={
            can(me.role, 'purchase.manage') && (
              <Link to="/purchase-orders/from-delivery/$grnId" params={{ grnId: g.id }} className={buttonClass({ size: 'sm' })}>
                <ClipboardPlus className="size-4" aria-hidden="true" />
                Make the order from this delivery
              </Link>
            )
          }
        >
          <p>This delivery came without an order. The office makes the order from it; once that order is approved, the delivery can be recorded into stock.</p>
        </Callout>
        </section>
      )}
      {futureDraft && (
        <div className="mb-5 space-y-3">
          <Callout tone="warning" title="Delivery dated in the future">
            {g.createdBy === me.id && can(me.role, 'grn.create')
              ? 'Enter the actual date received. Saving the date keeps the draft and photos together.'
              : 'Ask the draft creator to correct the delivery date before posting.'}
          </Callout>
          {g.createdBy === me.id && can(me.role, 'grn.create') && (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Actual date received">
                <Input type="date" max={todayIst()} value={actualDate} disabled={correct.isPending} onChange={e => setActualDate(e.target.value)} />
              </Field>
              <Button variant="secondary" disabled={!actualDate || actualDate > todayIst() || needsCheck} loading={correct.isPending} onClick={() => correct.mutate()}>
                Save corrected date
              </Button>
            </div>
          )}
        </div>
      )}
      {needsCheck && (
        <div className="mb-5 space-y-3">
          <ErrorBanner error={post.error ?? correct.error} />
          <Button variant="secondary" loading={recheck.isPending} onClick={() => recheck.mutate()}>Check saved delivery</Button>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Purchase order',
                  icon: ShoppingCart,
                  value: g.purchaseOrderId ? (
                    <Link to="/purchase-orders/$id" params={{ id: g.purchaseOrderId }} className="tabular-nums hover:text-blue-700 hover:underline">
                      {g.poNo}
                    </Link>
                  ) : (
                    <span className="text-slate-500">None yet</span>
                  ),
                },
                { label: 'Vendor', icon: Truck, value: g.vendorName },
                { label: 'Site', icon: FolderKanban, value: `${g.projectCode} ${g.projectName}` },
                { label: 'Date received', icon: CalendarDays, value: formatDate(g.grnDate) },
                { label: 'Challan / vehicle', icon: FileText, value: [g.challanNo, g.vehicleNo].filter(Boolean).join(' · ') || <span className="text-slate-400">Not given</span> },
                hasMoney && g.status === 'posted' && { label: 'Accepted value', icon: IndianRupee, value: formatINR(g.acceptedValuePaise!), sub: 'At the order rates, before GST' },
                g.createdByName && { label: 'Recorded by', icon: UserRound, value: `${g.createdByName}${g.createdByRole ? ` (${g.createdByRole})` : ''}` },
                g.notes && { label: 'Note', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{g.notes}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title={<span id="gl-h">Items</span>} description={`${g.lines.length} ${g.lines.length === 1 ? 'item' : 'items'}`} aria-labelledby="gl-h">
            <DataTable
              bare
              label="Delivery items"
              columns={columns}
              rows={g.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                hasMoney ? (
                  <tr>
                    <FootCell colSpan={5}>Accepted value</FootCell>
                    <FootCell numeric>{formatINR(g.lines.reduce((s, l) => s + (l.valuePaise ?? 0), 0))}</FootCell>
                  </tr>
                ) : undefined
              }
              mobileCard={(l) => (
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-[15px] font-medium text-slate-900">{l.description}</p>
                    <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{qtyUnit(l.acceptedQty, l.unit)}</span>
                  </div>
                  <p className="text-label text-slate-500">
                    Came {qtyUnit(l.receivedQty, l.unit)} · {l.orderedQty === null ? 'no order yet' : `ordered ${qtyUnit(l.orderedQty, l.unit)}`}
                  </p>
                  {qualityText(l) && <p className="text-label text-slate-600">{qualityText(l)}</p>}
                  {Number(l.rejectedQty) > 0 && (
                    <p className="text-label font-medium text-amber-800">
                      {qtyUnit(l.rejectedQty, l.unit)} rejected: {l.rejectReason}
                    </p>
                  )}
                </div>
              )}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          {g.attachments && (
            <Card title={<span id="gp-h">Photos</span>} aria-labelledby="gp-h" bodyClassName="space-y-4 p-4 md:p-5">
              <AttachmentList files={g.attachments} empty="No photos of this delivery." />
              {mayAct && <FileCapture docType="grn" docId={g.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: grnKey(g.id) })} />}
            </Card>
          )}
          <DocHistory title="History" history={g.history} created={{ at: g.createdAt, by: g.createdByName }} stepLabels={GRN_STEPS} statusOf={grnStatus} />
        </div>
      </div>
      {cancelling && (
        <CommentDialog
          title="Cancel this delivery?"
          description="The goods leave site stock, the order shows them as not received, and the stock entry is reversed. Not possible once the goods are billed or used."
          label="Reason"
          confirmLabel="Cancel delivery"
          required
          pending={cancel.isPending}
          onClose={() => setCancelling(false)}
          onConfirm={(reason) => cancel.mutate(reason)}
        >
          <ErrorBanner error={cancel.error} />
        </CommentDialog>
      )}
      {discarding && (
        <ConfirmDialog
          title="Discard this draft?"
          description="The draft delivery and its photos are removed. Nothing is posted."
          confirmLabel="Discard draft"
          danger
          pending={discard.isPending}
          onConfirm={() => discard.mutate()}
          onClose={() => setDiscarding(false)}
        />
      )}
    </div>
  );
}

/** Pass 13, 1.6: "Fictional Steel · Fe 500D · batch H-2231 · certificate on file", or null. */
function qualityText(l: GrnLine): string | null {
  const parts = [l.brand, l.grade, l.batch ? `batch ${l.batch}` : null].filter(Boolean) as string[];
  if (l.certificateFileId) parts.push('certificate on file');
  else if (l.noCertificateReason) parts.push(`no certificate: ${l.noCertificateReason}`);
  else if (l.needsCertificate) parts.push('certificate to add');
  return parts.length ? parts.join(' · ') : null;
}
