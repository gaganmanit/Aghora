import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, CalendarDays, CircleSlash, Clock3, FilePen, FolderKanban, MapPin, PackageCheck, Pencil, Printer, ReceiptIndianRupee, Truck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { CommentDialog } from '../../components/CommentDialog';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Button,
  buttonClass,
  Callout,
  Card,
  DataTable,
  DetailList,
  DocPageSkeleton,
  FootCell,
  formatDate,
  PageHeader,
  StatusBadge,
  toast,
  type Column,
} from '../../components/ui';
import { useWorkflowActions, useWorkflowContext } from '../../components/WorkflowActions';
import { bpsLabel } from '../../masterData';
import { stateLabel } from '../../states';
import { amendmentLines, PendingAmendment, PoAmendDialog } from './PoAmendment';
import { PoForm, PoTotals } from './PoForm';
import { PoShareButton, PoSentNote } from './PoShare';
import { pctOf, PoStatusBadge, ProgressBar, QtyOf, VerificationBadge } from './parts';
import { isOverdue } from './PurchaseOrdersPage';
import { refreshProcurement } from './refresh';
import { poKey, PURCHASE_ORDERS_PATH, qtyUnit, type PoDetail, type PoLine } from './types';

const PO_STEPS = { approve: 'Approved and issued', cancel: 'Cancelled', amend: 'Change proposed', amend_approve: 'Change approved', amend_reject: 'Change rejected' };
const poStatusOf = (s: string) => (s === 'posted' ? 'issued' : s);
const lineTax = (l: PoLine) => (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

/**
 * One purchase order: workflow buttons (approve issues it), key facts, lines with a receipt
 * bar each, totals, deliveries and bills against it, terms and the history. A supervisor's
 * copy has quantities only.
 */
export function PoDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: poKey(id), queryFn: () => api<PoDetail>(`/api/purchase-orders/${id}`) });
  const me = useMe().data;
  if (q.error && (!q.data || (q.error instanceof ApiError && [401, 403, 404].includes(q.error.status)))) return <DocLoadError error={q.error} backTo={PURCHASE_ORDERS_PATH} backLabel="All orders" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <>
    {q.error && <Callout tone="warning" className="mb-5" title="Could not refresh this purchase order"
      action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Check order again</Button>}>
      Your open order entries are kept.
    </Callout>}
    <PoView key={q.data.id} po={q.data} />
  </>;
}

function PoView({ po }: { po: PoDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const ctx = useWorkflowContext();
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [amending, setAmending] = useState(false);
  const office = me.role !== 'supervisor';
  const hasMoney = po.totalPaise !== undefined;
  const isDraft = po.status === 'draft';
  const isCreator = po.createdBy === me.id;
  const issued = po.status === 'posted';
  const open = issued && (po.receiptStatus === 'open' || po.receiptStatus === 'partial');
  const overdue = isOverdue(po);
  const limit = ctx.ownerApprovalThresholdPaise;
  const needsOwner = hasMoney && (po.status === 'submitted' || po.status === 'verified') && (limit == null || po.totalPaise! > limit);
  const workflow = useWorkflowActions({
    docType: 'purchase_order',
    onDone: () => { void refreshProcurement(qc); },
    doc: { ...po, amountPaise: po.totalPaise },
    // Cancelling is refused once anything is received or billed; short-close is the way then.
    only: po.receipts.length > 0 || (po.bills?.length ?? 0) > 0 ? ['submit', 'verify', 'approve', 'reject', 'discard'] : undefined,
    labels: { approve: 'Approve and issue', cancel: 'Cancel order' },
    dialogs: {
      cancel: { title: 'Cancel this order?', label: 'Reason', description: 'Nothing has been received or billed against it. The vendor should be told.', confirm: 'Cancel order', comment: true },
    },
  });

  const shortClose = useMutation({
    mutationFn: (reason: string) => api<PoDetail>(`/api/purchase-orders/${po.id}/short-close`, { method: 'POST', body: { reason } }),
    onSuccess: async (saved) => {
      qc.setQueryData(poKey(po.id), saved);
      await refreshProcurement(qc);
      setClosing(false);
      toast.success(`Order ${po.docNo} short-closed`);
    },
  });

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={PURCHASE_ORDERS_PATH}>All orders</BackLink>} title="Edit purchase order" description="Changes replace the draft's details and lines." />
        <PoForm po={po} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<PoLine>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{l.description}</p>
          <p className="mt-0.5 text-label text-slate-500">
            {[l.itemCode, l.hsnSac && `HSN ${l.hsnSac}`, l.indentNo && `Indent ${l.indentNo}`].filter(Boolean).join(' · ')}
          </p>
        </div>
      ),
    },
    { header: 'Ordered', numeric: true, cell: (l) => <span className="whitespace-nowrap">{qtyUnit(l.qty, l.unit)}</span> },
    ...(hasMoney
      ? [
          { header: 'Rate', numeric: true, cell: (l: PoLine) => formatINR(l.ratePaise ?? 0) },
          {
            header: 'Amount',
            numeric: true,
            cell: (l: PoLine) => (
              <span className="inline-flex flex-col items-end">
                <span className="font-medium text-slate-900">{formatINR((l.taxablePaise ?? 0) + lineTax(l))}</span>
                <span className="text-label text-slate-500">
                  {formatINR(lineTax(l))} GST @ {bpsLabel(l.gstBps)}
                </span>
              </span>
            ),
          },
        ]
      : []),
    ...(issued || po.receiptStatus !== 'open'
      ? [
          {
            header: 'Received at site',
            cell: (l: PoLine) => (
              <div className="w-36 space-y-1.5">
                <QtyOf part={l.receivedQty} whole={l.qty} unit={l.unit} />
                <ProgressBar pct={pctOf(l.receivedQty, l.qty)} extraPct={pctOf(l.rejectedQty, l.qty)} label={`${l.description} received`} />
                {(Number(l.rejectedQty) > 0 || (l.billedQty !== undefined && Number(l.billedQty) > 0)) && (
                  <p className="text-label text-slate-500">
                    {[Number(l.rejectedQty) > 0 && <span key="r" className="text-amber-700">{qtyUnit(l.rejectedQty, l.unit)} rejected</span>, l.billedQty !== undefined && Number(l.billedQty) > 0 && <span key="b">{qtyUnit(l.billedQty, l.unit)} billed</span>]
                      .filter(Boolean)
                      .flatMap((x, i) => (i ? [' · ', x] : [x]))}
                  </p>
                )}
              </div>
            ),
          },
        ]
      : []),
  ];
  const sum = (pick: (l: PoLine) => number) => po.lines.reduce((s, l) => s + pick(l), 0);
  const mayReceive = open && can(me.role, 'grn.create');
  // Pass 9, 1.6: goods received and not yet billed; the accountant enters the supplier's bill from here.
  const mayBill = issued && can(me.role, 'bills.create') && po.lines.some((l) => l.billedQty !== undefined && Number(l.receivedQty) > Number(l.billedQty));
  const mayShortClose = open && (me.role === 'owner' || me.role === 'manager');
  // An issued order that is not short-closed can be changed; the change waits for approval.
  const mayAmend = issued && hasMoney && po.receiptStatus !== 'short_closed' && !po.pendingAmendment && can(me.role, 'purchase.manage');
  const amended = amendmentLines(po);

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={PURCHASE_ORDERS_PATH}>All orders</BackLink>}
        title={po.docNo ? `Purchase order ${po.docNo}` : isDraft ? 'Draft purchase order' : 'Purchase order (not issued yet)'}
        badge={<PoStatusBadge po={po} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{po.vendorName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(po.poDate)}</span>
            <span aria-hidden="true">·</span>
            <span>{po.projectCode}</span>
          </>
        }
        actions={
          <>
            {isDraft && isCreator && office && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit draft
              </Button>
            )}
            {mayAmend && (
              <Button variant="secondary" icon={FilePen} onClick={() => setAmending(true)}>
                Change order
              </Button>
            )}
            {mayShortClose && (
              <Button variant="secondary" icon={CircleSlash} onClick={() => setClosing(true)}>
                Short-close
              </Button>
            )}
            {issued && hasMoney && can(me.role, 'purchase.manage') && <PoShareButton po={po} />}
            {issued && office && (
              <Link to="/purchase-orders/$id/print" params={{ id: po.id }} className={buttonClass({ variant: 'secondary' })}>
                <Printer className="size-4" aria-hidden="true" />
                Print
              </Link>
            )}
            {office && workflow.buttons}
            {mayBill && (
              <Link to="/bills/new" search={{ poId: po.id }} className={buttonClass({ variant: mayReceive ? 'secondary' : 'primary' })}>
                <ReceiptIndianRupee className="size-4" aria-hidden="true" />
                Enter supplier's bill
              </Link>
            )}
            {mayReceive && (
              <Link to="/deliveries/new" search={{ poId: po.id }} className={buttonClass()}>
                <PackageCheck className="size-4" aria-hidden="true" />
                Record delivery
              </Link>
            )}
          </>
        }
      />
      {office && workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}

      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {po.pendingAmendment && office && <PendingAmendment po={po} />}
        {issued && office && <PoSentNote po={po} />}
        {!issued && po.status !== 'cancelled' && po.vendor.verificationStatus && po.vendor.verificationStatus !== 'verified' && (
          <Callout tone="warning" title={`${po.vendorName} is not verified`}>
            <p>
              This order cannot be approved until an owner or manager verifies the vendor.{' '}
              <Link to="/vendors/$id" params={{ id: po.vendorId }} className="font-medium underline">
                Open the vendor
              </Link>
            </p>
          </Callout>
        )}
        {needsOwner && (
          <Callout tone="info" title="Owner approval needed">
            <p>
              {limit == null ? 'Every purchase order is approved by the owner (no limit is set for managers).' : `The total is above the ${formatINR(limit)} limit for managers, so only the owner can approve it.`}
            </p>
          </Callout>
        )}
        {overdue && (
          <Callout tone="danger" title="Delivery overdue">
            <p>Expected by {formatDate(po.expectedDate!)}; {po.receiptStatus === 'partial' ? 'only part has arrived' : 'nothing has arrived yet'}.</p>
          </Callout>
        )}
        {po.receiptStatus === 'short_closed' && po.shortCloseReason && (
          <Callout tone="info" title="Short-closed">
            <p>{po.shortCloseReason}</p>
          </Callout>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Vendor',
                  icon: Truck,
                  value: office ? (
                    <Link to="/vendors/$id" params={{ id: po.vendorId }} className="hover:text-blue-700 hover:underline">
                      {po.vendorName}
                    </Link>
                  ) : (
                    po.vendorName
                  ),
                  sub:
                    po.vendor.gstin !== undefined ? (
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {po.vendor.gstin ?? 'Unregistered'}
                        {po.vendor.verificationStatus && <VerificationBadge status={po.vendor.verificationStatus} size="sm" />}
                      </span>
                    ) : (
                      po.vendor.phone
                    ),
                },
                { label: 'Deliver to', icon: FolderKanban, value: `${po.site.code} ${po.site.name}`, sub: po.site.siteAddress ?? undefined },
                { label: 'Order date', icon: CalendarDays, value: formatDate(po.poDate) },
                { label: 'Expected delivery', icon: CalendarClock, value: po.expectedDate ? formatDate(po.expectedDate) : <span className="text-slate-400">Not set</span>, sub: overdue ? 'Overdue' : undefined },
                hasMoney && { label: 'Place of supply', icon: MapPin, value: stateLabel(po.placeOfSupply), sub: po.interState ? 'Inter-state, IGST' : 'Intra-state, CGST + SGST' },
                po.vendor.creditDays != null && { label: 'Credit', icon: Clock3, value: `${po.vendor.creditDays} days` },
                po.createdByName && { label: 'Raised by', icon: UserRound, value: `${po.createdByName}${po.createdByRole ? ` (${po.createdByRole})` : ''}` },
                po.notes && office && { label: 'Note for the approver', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{po.notes}</span>, wide: true },
              ]}
            />
          </Card>

          <Card flush title={<span id="po-l-h">Items</span>} description={`${po.lines.length} ${po.lines.length === 1 ? 'line' : 'lines'}`} aria-labelledby="po-l-h">
            <DataTable
              bare
              label="Order items"
              columns={columns}
              rows={po.lines}
              rowKey={(l) => l.id}
              foot={
                hasMoney ? (
                  <tr>
                    <FootCell colSpan={3}>Total</FootCell>
                    <FootCell numeric>{formatINR(sum((l) => (l.taxablePaise ?? 0) + lineTax(l)))}</FootCell>
                    {(issued || po.receiptStatus !== 'open') && <FootCell />}
                  </tr>
                ) : undefined
              }
              mobileCard={(l) => (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-slate-900">{l.description}</p>
                      <p className="text-label text-slate-500">
                        {qtyUnit(l.qty, l.unit)}
                        {hasMoney ? ` @ ${formatINR(l.ratePaise ?? 0)} + ${bpsLabel(l.gstBps)} GST` : ''}
                      </p>
                    </div>
                    {hasMoney && <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{formatINR((l.taxablePaise ?? 0) + lineTax(l))}</span>}
                  </div>
                  {issued && (
                    <div className="space-y-1">
                      <p className="text-label text-slate-500">
                        Received <QtyOf part={l.receivedQty} whole={l.qty} unit={l.unit} />
                        {Number(l.rejectedQty) > 0 && <span className="text-amber-700"> · {qtyUnit(l.rejectedQty, l.unit)} rejected</span>}
                      </p>
                      <ProgressBar pct={pctOf(l.receivedQty, l.qty)} extraPct={pctOf(l.rejectedQty, l.qty)} label={`${l.description} received`} />
                    </div>
                  )}
                </div>
              )}
            />
            {hasMoney && (
              <div className="flex justify-end border-t border-slate-200 p-4 md:p-5">
                <PoTotals
                  totals={{ taxablePaise: po.taxablePaise!, cgstPaise: po.cgstPaise!, sgstPaise: po.sgstPaise!, igstPaise: po.igstPaise!, roundOffPaise: po.roundOffPaise!, totalPaise: po.totalPaise! }}
                  interState={po.interState}
                />
              </div>
            )}
          </Card>

          {amended.length > 0 && (
            <Card title="Changes" description="Each change was approved before it applied.">
              <ul className="space-y-1.5 text-sm text-slate-700">
                {amended.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Card>
          )}

          {po.terms && (
            <Card title="Terms">
              <p className="text-sm whitespace-pre-wrap text-slate-700">{po.terms}</p>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-5">
          {(issued || po.receipts.length > 0) && (
            <Card title="Deliveries" description={po.receipts.length ? `${po.receipts.length} at site` : undefined} bodyClassName="p-0">
              {po.receipts.length === 0 ? (
                <p className="px-4 py-4 text-sm text-slate-500 md:px-5">Nothing received yet.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {po.receipts.map((r) => (
                    <li key={r.id}>
                      <Link to="/deliveries/$id" params={{ id: r.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-600 ring-1 ring-teal-100">
                            <PackageCheck className="size-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0">
                            <span className="block font-medium whitespace-nowrap text-slate-900 tabular-nums">{r.docNo ?? 'Draft delivery'}</span>
                            <span className="block truncate text-label text-slate-500 tabular-nums">
                              {formatDate(r.grnDate)}
                              {r.acceptedValuePaise !== undefined && r.status === 'posted' ? ` · ${formatINR(r.acceptedValuePaise)} accepted` : ''}
                            </span>
                            {r.challanNo && <span className="block truncate text-label text-slate-500">Challan {r.challanNo}</span>}
                          </span>
                        </span>
                        {r.status !== 'posted' && <StatusBadge status={r.status} size="sm" />}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {po.bills && (issued || po.bills.length > 0) && (
            <Card title="Bills" description={po.bills.length ? undefined : 'Bills entered against this order show here.'} bodyClassName="p-0">
              {po.bills.length > 0 && (
                <ul className="divide-y divide-slate-100">
                  {po.bills.map((b) => (
                    <li key={b.id}>
                      <Link to="/bills/$id" params={{ id: b.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 ring-1 ring-amber-100">
                            <ReceiptIndianRupee className="size-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate font-medium text-slate-900">{b.billNo}</span>
                            <span className="block text-label text-slate-500 tabular-nums">{formatDate(b.billDate)}</span>
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className="text-sm font-medium text-slate-900 tabular-nums">{formatINR(b.totalPaise)}</span>
                          <StatusBadge status={b.status} size="sm" />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          <DocHistory title="Timeline" history={po.history} created={{ at: po.createdAt, by: po.createdByName }} stepLabels={PO_STEPS} statusOf={poStatusOf} />
        </div>
      </div>

      {amending && <PoAmendDialog po={po} onClose={() => setAmending(false)} />}
      {closing && (
        <CommentDialog
          title="Short-close this order?"
          description="No more deliveries will be taken against it. What has arrived stays received and can still be billed."
          label="Reason"
          confirmLabel="Short-close"
          required
          pending={shortClose.isPending}
          onClose={() => setClosing(false)}
          onConfirm={(reason) => shortClose.mutate(reason)}
        >
          <ErrorBanner error={shortClose.error} />
        </CommentDialog>
      )}
    </div>
  );
}
