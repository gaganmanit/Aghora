import { can, CONTRACT_MODEL_LABEL, formatINR, CONFLICT_MESSAGES, tdsSectionLabel } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  BadgePercent,
  Calculator,
  CalendarDays,
  CircleCheck,
  CircleSlash,
  FileSignature,
  Flag,
  FolderKanban,
  Handshake,
  IndianRupee,
  Landmark,
  Pencil,
  Printer,
  Ruler,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { CommentDialog } from '../../components/CommentDialog';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Badge,
  Button,
  buttonClass,
  Callout,
  Card,
  DataTable,
  DetailList,
  Dialog,
  DocPageSkeleton,
  Field,
  FootCell,
  formatDate,
  formatIstDate,
  Input,
  PageHeader,
  StatCard,
  StatusBadge,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { WorkOrderHolds } from './WorkOrderHolds';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { bpsLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import { MbStatusBadge, pct, qtyUnit, ScopeBar, ScopeLegend, WoStatusBadge } from './parts';
import { CONTRACT_KEYS, WORK_ORDERS_PATH, woKey, type Milestone, type WoDetail, type WoItem } from './types';
import { WoForm } from './WoForm';
import { WoShareButton } from './ContractorShare';
import { PayAdvanceButton } from './PayAdvanceDialog';
import { WoBeforeErp } from './WoBeforeErp';
import { CopyClientMeasurement, JobLineNote } from './WoJobLinks';
import { OpeningAdvanceCard } from './OpeningAdvance';
import { CloseAcknowledge, FinalAccountCard, finalAccountKey } from './WoFinalAccount';
import { openVariation, VariationsCard, VaryOrderButton } from './WoVariation';

const WO_STEPS = { approve: 'Approved and issued', cancel: 'Cancelled' };
const woStatusOf = (s: string) => (s === 'posted' ? 'issued' : s);

/** One work order: approval, scope lines with measured/billed progress, milestones, sheets, bills and history. */
export function WoDetailPage({ id }: { id: string }) {
  const me = useMe().data;
  if (!me?.active) return <DocPageSkeleton />;
  const sites = me.role === 'supervisor' ? [...me.projectIds].sort() : null;
  return <OrderReview key={JSON.stringify([id, me.id, me.role, sites])} id={id} sites={sites} />;
}

function OrderReview({ id, sites }: { id: string; sites: string[] | null }) {
  const [editing, setEditing] = useState<WoDetail | null>(null);
  const [notice, setNotice] = useState<ApiError | null>(null);
  const q = useQuery({
    queryKey: woKey(id),
    refetchOnMount: 'always',
    queryFn: async () => {
      const row = await api<WoDetail>(`/api/work-orders/${id}`, { cache: 'no-store' });
      if (row.id !== id || !row.updatedAt) throw new ApiError(409, 'WO_CHANGED', CONFLICT_MESSAGES.WO_CHANGED);
      if (sites && (!sites.includes(row.projectId) || row.status !== 'posted' || row.valuePaise !== undefined)) {
        throw new ApiError(403, 'WO_ACCESS_CHANGED', 'This work order is outside your current site assignment.');
      }
      return row;
    },
    retry: false,
  });
  const onConflict = (error: unknown) => {
    if (!(error instanceof ApiError)) return;
    if (error.code === 'WO_CHANGED') {
      setNotice(error);
      void q.refetch();
    } else if ([401, 403, 404].includes(error.status) || error.code === 'WO_OPERATOR_CHANGED') setNotice(error);
  };
  const denied = notice && notice.code !== 'WO_CHANGED';
  // Keep the editor mounted on read failure. It conceals local values until the original operator rechecks access.
  if (denied || (q.error && !editing))
    return <DocLoadError error={denied ? notice : q.error} backTo={WORK_ORDERS_PATH} backLabel="All work orders" />;
  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={WORK_ORDERS_PATH}>All work orders</BackLink>} title="Edit work order" description="Changes replace the draft's details, scope lines and milestones." />
        <WoForm wo={editing} currentWo={q.data} readError={q.error} onSaved={() => setEditing(null)} onCancel={() => setEditing(null)} />
      </div>
    );
  }
  if (!q.data || !q.isFetchedAfterMount) return <DocPageSkeleton />;
  if (sites && (!sites.includes(q.data.projectId) || q.data.status !== 'posted' || q.data.valuePaise !== undefined))
    return <DocLoadError error={new ApiError(403, 'WO_ACCESS_CHANGED', 'Check your site assignment and open the work order again.')} backTo={WORK_ORDERS_PATH} backLabel="All work orders" />;
  // A new version closes all old approval, closure and milestone dialogs. The editor above keeps its own basis.
  return <>
    {notice && <Callout title="Work order changed" role="alert" tone="warning">
      Check the current scope, rates and terms before continuing. No decision was submitted on the new version.
    </Callout>}
    <WoView key={q.data.updatedAt} wo={q.data} edit={() => setEditing(q.data)} onConflict={onConflict} />
  </>;
}

function WoView({ wo, edit, onConflict }: { wo: WoDetail; edit: () => void; onConflict: (error: unknown) => void }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const reviewHeaders = { 'if-match': JSON.stringify(wo.updatedAt), 'x-expected-operator-id': me.id };
  const [closing, setClosing] = useState(false);
  /** Pass 10, 3.3: the figure outstanding the owner ticked in the Close dialog. */
  const [ack, setAck] = useState<number | null>(null);
  const [achieving, setAchieving] = useState<Milestone | null>(null);
  const office = me.role !== 'supervisor';
  const hasMoney = wo.valuePaise !== undefined;
  const issued = wo.status === 'posted';
  const open = issued && wo.workStatus === 'open';
  const isDraft = wo.status === 'draft';
  const workflow = useWorkflowActions({
    docType: 'work_order',
    reviewHeaders,
    onError: onConflict,
    doc: { ...wo, amountPaise: wo.valuePaise },
    only: wo.measurements.length > 0 || (wo.raBills?.length ?? 0) > 0 ? ['submit', 'verify', 'approve', 'reject', 'discard'] : undefined,
    labels: { approve: 'Approve and issue', cancel: 'Cancel order' },
    dialogs: {
      ...(wo.hasRateOverride
        ? {
            approve: {
              title: 'Approve with changed rates?',
              description: 'Some scope lines are priced differently from the rate card. Say why the rates are accepted; it stays on the record.',
              label: 'Why are these rates accepted?',
              confirm: 'Approve and issue',
              comment: true,
              required: true,
            },
          }
        : {}),
      cancel: {
        title: 'Cancel this work order?',
        label: 'Reason',
        description: 'Nothing has been measured or billed on it. The contractor should be told.',
        confirm: 'Cancel order',
        comment: true,
      },
    },
  });
  const refresh = () => Promise.all(CONTRACT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k })));
  const close = useMutation({
    mutationFn: (reason: string) =>
      api<WoDetail>(`/api/work-orders/${wo.id}/close`, {
        method: 'POST', headers: reviewHeaders,
        body: { reason, ...(ack !== null ? { acknowledgePaise: ack } : {}) },
      }),
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'UNBILLED_MEASUREMENTS') {
        void qc.invalidateQueries({ queryKey: woKey(wo.id) });
      } else if (error instanceof ApiError && ['WO_FINAL_OWNER', 'WO_FINAL_ACK', 'ADVANCE_UNLINKED'].includes(error.code)) {
        setAck(null);
        void qc.invalidateQueries({ queryKey: finalAccountKey(wo.id) });
      } else onConflict(error);
    },
    onSuccess: async (saved) => {
      qc.setQueryData(woKey(wo.id), saved);
      await refresh();
      setClosing(false);
      toast.success(`Work order ${wo.docNo} closed`);
    },
  });

  const mayClose = open && (me.role === 'owner' || me.role === 'manager');
  const unbilled = office && issued ? wo.measurements.filter((m) => m.status === 'posted' && !m.raBillId) : [];
  const needsBilling = unbilled.length > 0;
  const billingTitle = open ? 'Verified work awaiting billing' : 'Unbilled work on a closed order';
  // Verification and bill reversal can change the sheets without a new work order revision.
  useEffect(() => {
    if (needsBilling) setClosing(false);
  }, [needsBilling]);
  const mayMeasure = open && can(me.role, 'mb.record');
  const mayBill = open && can(me.role, 'ra_bills.create');
  /** One variation at a time, on an issued open order (Pass 7, 4.3). */
  const mayVary = open && hasMoney && can(me.role, 'contracts.manage') && !openVariation(wo);
  /** One bill at a time per order: while one is in progress, point to it instead of offering a new one. */
  const openRa = wo.raBills?.find((r) => r.status === 'draft' || r.status === 'submitted' || r.status === 'verified');
  const verifiedPct = hasMoney && wo.valuePaise ? pct(wo.verifiedValuePaise ?? 0, wo.valuePaise) : undefined;

  const columns: Column<WoItem>[] = [
    {
      header: 'Scope line',
      cell: (i) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{i.description}</p>
          <JobLineNote item={i} />
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-label text-slate-500">
            {[i.sac && `SAC ${i.sac}`, i.normName && `Norm: ${i.normName}`].filter(Boolean).join(' · ')}
            {i.rateOverride && (
              <Badge tone="amber" size="sm">
                Rate changed from {formatINR(i.cardRatePaise ?? 0)}
              </Badge>
            )}
          </p>
        </div>
      ),
    },
    {
      header: 'Contract qty',
      numeric: true,
      cell: (i) => <span className="whitespace-nowrap">{qtyUnit(i.qty, i.uom)}</span>,
    },
    ...(hasMoney
      ? [
          {
            header: 'Rate',
            numeric: true,
            cell: (i: WoItem) => <span className="whitespace-nowrap">{formatINR(i.ratePaise ?? 0)}</span>,
          },
          {
            header: 'Amount',
            numeric: true,
            cell: (i: WoItem) => <span className="font-medium text-slate-900">{formatINR(i.amountPaise ?? 0)}</span>,
          },
        ]
      : []),
    ...(issued
      ? [
          {
            header: 'Progress',
            cell: (i: WoItem) => (
              <div className="w-44 space-y-1 whitespace-normal">
                <p className="text-label tabular-nums">
                  <span className={i.exceeds ? 'font-semibold text-red-700' : 'font-medium text-slate-900'}>{qtyUnit(i.verifiedQty, i.uom)}</span>
                  <span className="text-slate-500"> verified · {pct(i.verifiedQty, i.qty)}%</span>
                </p>
                <ScopeBar billed={i.billedQty} verified={i.verifiedQty} pending={i.pendingQty} whole={i.qty} label={i.description} />
                {Number(i.pendingQty) > 0 && <p className="text-label text-amber-800 tabular-nums">{qtyUnit(i.pendingQty, i.uom)} awaiting verification</p>}
                {Number(i.reportedQty) > 0 && <p className="text-label text-slate-500 tabular-nums">{qtyUnit(i.reportedQty, i.uom)} on daily reports</p>}
                {Number(i.beforeErpQty ?? 0) > 0 && <p className="text-label text-slate-500 tabular-nums">{qtyUnit(i.beforeErpQty!, i.uom)} before the ERP</p>}
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={WORK_ORDERS_PATH}>All work orders</BackLink>}
        title={wo.docNo ? `Work order ${wo.docNo}` : isDraft ? 'Draft work order' : 'Work order (not issued yet)'}
        badge={<WoStatusBadge wo={wo} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{wo.title}</span>
            <span aria-hidden="true">·</span>
            <span>{wo.contractorName}</span>
            <span aria-hidden="true">·</span>
            <span>{wo.projectCode}</span>
          </>
        }
        actions={
          <>
            {isDraft && wo.createdBy === me.id && office && (
              <Button variant="secondary" icon={Pencil} onClick={edit}>
                Edit draft
              </Button>
            )}
            {mayClose && !needsBilling && (
              <Button variant="secondary" icon={CircleSlash} onClick={() => setClosing(true)}>
                Close order
              </Button>
            )}
            {issued && office && (
              <Link to="/work-orders/$id/print" params={{ id: wo.id }} className={buttonClass({ variant: 'secondary' })}>
                <Printer className="size-4" aria-hidden="true" />
                Print
              </Link>
            )}
            {issued && office && <WoShareButton wo={wo} />}
            {issued && hasMoney && (wo.advancePaise ?? 0) > 0 && can(me.role, 'vouchers.create') && <PayAdvanceButton wo={wo} />}
            {office && workflow.buttons}
            {mayVary && <VaryOrderButton wo={wo} />}
            {mayBill && openRa && (
              <Link to="/ra-bills/$id" params={{ id: openRa.id }} className={buttonClass({ variant: mayMeasure ? 'secondary' : 'primary' })}>
                <Calculator className="size-4" aria-hidden="true" />
                Open RA bill {openRa.raSeq}
              </Link>
            )}
            {mayBill && !openRa && (
              <Link
                to="/ra-bills/new"
                search={{ workOrderId: wo.id }}
                className={buttonClass({
                  variant: mayMeasure ? 'secondary' : 'primary',
                })}
              >
                <Calculator className="size-4" aria-hidden="true" />
                New RA bill
              </Link>
            )}
            {mayMeasure && (
              <Link to="/measurements/new" search={{ workOrderId: wo.id }} className={buttonClass()}>
                <Ruler className="size-4" aria-hidden="true" />
                Record measurement
              </Link>
            )}
          </>
        }
      />
      {office && workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      {office && open && wo.milestones.length > 0 && <WorkOrderHolds id={wo.id} />}
      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {hasMoney && wo.hasRateOverride && !issued && wo.status !== 'cancelled' && (
          <Callout tone="warning" title="Rates differ from the rate card">
            <p>The approver is asked to record why the changed rates are accepted.</p>
          </Callout>
        )}
        {needsBilling && (
          <section aria-label={billingTitle}>
            <Callout tone="warning" title={billingTitle}>
              <p>
                {open
                  ? 'Review these measurements and include valid work on an RA bill before closing.'
                  : 'Review these measurements with accounts. This closed order cannot take a new RA bill.'}
              </p>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                {unbilled.map((sheet) => (
                  <li key={sheet.id}>
                    <Link to="/measurements/$id" params={{ id: sheet.id }} className="font-medium break-all underline">
                      {sheet.docNo ?? formatDate(sheet.mbDate)}
                    </Link>
                  </li>
                ))}
              </ul>
            </Callout>
          </section>
        )}
        {wo.workStatus === 'closed' && wo.closeReason && (
          <Callout tone="info" title={`Closed on ${formatIstDate(wo.closedAt)}`}>
            <p className="font-medium">Reason recorded at closure</p>
            <p>{wo.closeReason}</p>
          </Callout>
        )}
        {wo.items.some((i) => i.exceeds) && (
          <Callout tone="danger" title="Measured beyond the contract quantity">
            <p>
              {wo.items
                .filter((i) => i.exceeds)
                .map((i) => i.description)
                .join(', ')}
              : an amendment to the order may be needed.
            </p>
          </Callout>
        )}
      </div>

      {hasMoney && issued && (
        <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
          <StatCard
            label="Contract value"
            icon={FileSignature}
            tone="slate"
            value={formatINR(wo.valuePaise!)}
            sub={`${wo.items.length} scope ${wo.items.length === 1 ? 'line' : 'lines'}, before GST`}
          />
          <StatCard label="Verified to date" icon={Ruler} tone="blue" value={formatINR(wo.verifiedValuePaise ?? 0)} sub={verifiedPct !== undefined ? `${verifiedPct}% of the contract` : undefined} />
          <StatCard
            label="Billed (gross)"
            icon={Calculator}
            tone="green"
            value={formatINR(wo.billedGrossPaise ?? 0)}
            sub={`${wo.raBills?.filter((b) => b.status === 'posted').length ?? 0} RA bills posted`}
          />
          <StatCard
            label="Retention deducted"
            icon={ShieldCheck}
            tone="violet"
            value={formatINR(wo.retentionHeldPaise ?? 0)}
            sub={wo.advancePaise ? `${formatINR(wo.advanceOutstandingPaise ?? 0)} advance to recover` : `${bpsLabel(wo.retentionBps ?? 0)} of each bill`}
          />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Contractor',
                  icon: Handshake,
                  value: office ? (
                    <Link to="/contractors/$id" params={{ id: wo.contractorId }} className="hover:text-blue-700 hover:underline">
                      {wo.contractorName}
                    </Link>
                  ) : (
                    wo.contractorName
                  ),
                  sub: wo.contractor.gstin ? `GSTIN ${wo.contractor.gstin}` : (wo.contractor.phone ?? 'Not GST registered'),
                },
                {
                  label: 'Site',
                  icon: FolderKanban,
                  value: `${wo.site.code} ${wo.site.name}`,
                  sub: wo.site.siteAddress ?? undefined,
                },
                {
                  label: 'Model',
                  icon: FileSignature,
                  value: CONTRACT_MODEL_LABEL[wo.contractModel],
                  sub: office ? wo.rateCardTitle : undefined,
                },
                {
                  label: 'Order date',
                  icon: CalendarDays,
                  value: formatDate(wo.woDate),
                  sub: wo.startDate || wo.endDate ? `${wo.startDate ? formatDate(wo.startDate) : '—'} to ${wo.endDate ? formatDate(wo.endDate) : '—'}` : undefined,
                },
                hasMoney && {
                  label: 'Retention',
                  icon: ShieldCheck,
                  value: bpsLabel(wo.retentionBps ?? 0),
                  sub: 'Of the gross of each bill',
                },
                hasMoney && {
                  label: 'TDS',
                  icon: BadgePercent,
                  value: wo.tdsSection ? tdsSectionLabel(wo.tdsSection) : 'None',
                },
                hasMoney &&
                  (wo.advancePaise ?? 0) > 0 && {
                    label: 'Advance',
                    icon: Landmark,
                    value: formatINR(wo.advancePaise!),
                    sub: `${formatINR(wo.advancePaidPaise ?? 0)} paid · ${bpsLabel(wo.advanceRecoveryBps ?? 0)} of each bill · ${formatINR(wo.advanceRecoveredPaise ?? 0)} recovered`,
                  },
                wo.createdByName && {
                  label: 'Raised by',
                  icon: UserRound,
                  value: `${wo.createdByName}${wo.createdByRole ? ` (${wo.createdByRole})` : ''}`,
                },
              ]}
            />
          </Card>

          <Card flush title="Scope" titleId="wo-items-h" description={issued ? <ScopeLegend /> : `${wo.items.length} ${wo.items.length === 1 ? 'line' : 'lines'}`}>
            <DataTable
              bare
              label="Scope lines"
              columns={columns}
              rows={wo.items}
              rowKey={(i) => i.id}
              foot={
                hasMoney ? (
                  <tr>
                    <FootCell colSpan={3}>Contract value (before GST)</FootCell>
                    <FootCell numeric>{formatINR(wo.valuePaise!)}</FootCell>
                    {issued && <FootCell />}
                  </tr>
                ) : undefined
              }
              mobileCard={(i) => (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-slate-900">{i.description}</p>
                      <JobLineNote item={i} />
                      <p className="text-label text-slate-500">
                        {qtyUnit(i.qty, i.uom)}
                        {hasMoney ? ` @ ${formatINR(i.ratePaise ?? 0)}` : ''}
                      </p>
                    </div>
                    {hasMoney && <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{formatINR(i.amountPaise ?? 0)}</span>}
                  </div>
                  {issued && (
                    <div className="space-y-1">
                      <p className="text-label text-slate-500 tabular-nums">
                        {qtyUnit(i.verifiedQty, i.uom)} verified · {pct(i.verifiedQty, i.qty)}%{Number(i.pendingQty) > 0 ? ` · ${qtyUnit(i.pendingQty, i.uom)} awaiting` : ''}
                      </p>
                      <ScopeBar billed={i.billedQty} verified={i.verifiedQty} pending={i.pendingQty} whole={i.qty} label={i.description} />
                    </div>
                  )}
                </div>
              )}
            />
          </Card>

          {(wo.scope || wo.terms) && (
            <Card title="Scope and terms">
              <div className="space-y-4 text-sm whitespace-pre-wrap text-slate-700">
                {wo.scope && <p>{wo.scope}</p>}
                {wo.terms && (
                  <div>
                    <p className="mb-1 text-label font-medium text-slate-500">Terms</p>
                    <p>{wo.terms}</p>
                  </div>
                )}
              </div>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-5">
          {wo.milestones.length > 0 && (
            <Card title="Milestones" bodyClassName="p-0">
              <ol className="divide-y divide-slate-100">
                {wo.milestones.map((m) => {
                  const late = m.status === 'pending' && m.dueDate && m.dueDate < todayIst();
                  return (
                    <li key={m.id} className="flex items-start gap-3 px-4 py-3 md:px-5">
                      <span className={m.status === 'achieved' ? 'mt-0.5 text-emerald-600' : late ? 'mt-0.5 text-red-600' : 'mt-0.5 text-slate-400'}>
                        {m.status === 'achieved' ? <CircleCheck className="size-4" aria-hidden="true" /> : <Flag className="size-4" aria-hidden="true" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900">{m.name}</p>
                        <p className={late ? 'text-label font-medium text-red-700' : 'text-label text-slate-500'}>
                          {m.status === 'achieved' ? `Achieved ${formatDate(m.achievedOn)}` : m.dueDate ? `Due ${formatDate(m.dueDate)}${late ? ' · late' : ''}` : 'No due date'}
                          {m.shareBps != null ? ` · ${bpsLabel(m.shareBps)}` : ''}
                        </p>
                        {m.note && <p className="mt-0.5 text-label text-slate-600">{m.note}</p>}
                      </div>
                      {m.status === 'pending' && mayClose && (
                        <Button size="sm" variant="ghost" className="text-blue-700" onClick={() => setAchieving(m)}>
                          Mark done
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ol>
            </Card>
          )}
          {wo.variations && wo.variations.length > 0 && <VariationsCard variations={wo.variations} />}
          {issued && (
            <Card title="Measurements" description={wo.measurements.length ? undefined : 'None recorded yet.'} bodyClassName="p-0">
              {wo.measurements.length > 0 && (
                <ul className="divide-y divide-slate-100">
                  {wo.measurements.map((m) => (
                    <li key={m.id}>
                      <Link to="/measurements/$id" params={{ id: m.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-cyan-50 text-cyan-700 ring-1 ring-cyan-100">
                            <Ruler className="size-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0">
                            <span className="block font-medium whitespace-nowrap text-slate-900 tabular-nums">{m.docNo ?? 'Draft sheet'}</span>
                            <span className="block text-label text-slate-500 tabular-nums">
                              {formatDate(m.mbDate)} · {m.lineCount} {m.lineCount === 1 ? 'row' : 'rows'}
                            </span>
                          </span>
                        </span>
                        <MbStatusBadge mb={m} size="sm" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {wo.raBills && issued && (
            <Card title="RA bills" description={wo.raBills.length ? undefined : 'None yet.'} bodyClassName="p-0">
              {wo.raBills.length > 0 && (
                <ul className="divide-y divide-slate-100">
                  {wo.raBills.map((b) => (
                    <li key={b.id}>
                      <Link to="/ra-bills/$id" params={{ id: b.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 ring-1 ring-rose-100">
                            <IndianRupee className="size-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0">
                            <span className="block font-medium whitespace-nowrap text-slate-900 tabular-nums">{b.docNo ?? `RA ${b.raSeq}`}</span>
                            <span className="block text-label text-slate-500 tabular-nums">
                              {formatDate(b.billDate)} · {formatINR(b.grossPaise)} gross
                            </span>
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className="text-sm font-medium text-slate-900 tabular-nums">{formatINR(b.netPayablePaise)}</span>
                          <StatusBadge status={b.status} size="sm" />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {issued && wo.workStatus === 'open' && (me.role === 'owner' || me.role === 'manager') && wo.items.some((i) => i.jobLineId) && <CopyClientMeasurement woId={wo.id} />}
          {issued && hasMoney && <OpeningAdvanceCard wo={wo} canApply={wo.workStatus === 'open' && (me.role === 'owner' || me.role === 'accountant')} canRemove={me.role === 'owner'} />}
          {issued && office && <WoBeforeErp wo={wo} canEnter={wo.workStatus === 'open' && can(me.role, 'contracts.manage')} />}
          {issued && office && <FinalAccountCard woId={wo.id} />}
          <DocHistory title="Timeline" history={wo.history} created={{ at: wo.createdAt, by: wo.createdByName }} stepLabels={WO_STEPS} statusOf={woStatusOf} />
        </div>
      </div>

      {closing && mayClose && !needsBilling && (
        <CommentDialog
          title="Close this work order?"
          description="Closing stops new measurements and bills. Complete verification and billing first."
          label="Reason"
          confirmLabel="Close order"
          required
          pending={close.isPending}
          onClose={() => { setClosing(false); setAck(null); }}
          onConfirm={(reason) => close.mutate(reason)}
        >
          <CloseAcknowledge woId={wo.id} role={me.role} ack={ack} onAck={setAck} />
          <ErrorBanner error={close.error} />
        </CommentDialog>
      )}
      {achieving && <AchieveDialog wo={wo} reviewHeaders={reviewHeaders} onConflict={onConflict} milestone={achieving} onClose={() => setAchieving(null)} onDone={refresh} />}
    </div>
  );
}

function AchieveDialog({ wo, milestone, onClose, onDone, reviewHeaders, onConflict }: {
  wo: WoDetail;
  milestone: Milestone;
  onClose: () => void;
  onDone: () => Promise<unknown>;
  reviewHeaders: Record<string, string>;
  onConflict: (error: unknown) => void;
}) {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<WoDetail>(`/api/work-orders/${wo.id}/milestones/${milestone.id}/achieve`, {
        method: 'POST', headers: reviewHeaders,
        body: { achievedOn: date, note: note.trim() || null },
      }),
    onError: onConflict,
    onSuccess: async (saved) => {
      qc.setQueryData(woKey(wo.id), saved);
      await onDone();
      toast.success(`${milestone.name}: achieved`);
      onClose();
    },
  });
  return (
    <Dialog
      title="Mark milestone achieved"
      description={milestone.name}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Mark achieved
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} />
        <Field label="Achieved on">
          <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
