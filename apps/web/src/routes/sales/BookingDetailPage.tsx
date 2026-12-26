import { ADVANCE_TRIGGERS, bpsPct, BOOKING_RECEIPT_KINDS, can, ERROR_MESSAGES, formatINR, RERA_RECEIPT_NOTICE, TDS_2025_NOTE, tdsSectionLabel, TIER_LABEL, type BookingReceiptKind, type ReceiptTdsSection, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Building2,
  CalendarCheck,
  CalendarClock,
  ChartPie,
  ChevronDown,
  CircleX,
  FileSignature,
  FileText,
  Handshake,
  Home,
  IndianRupee,
  MessageCircle,
  MoreHorizontal,
  Printer,
  Receipt,
  Repeat,
  ScrollText,
  Stamp,
  UserRound,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { OfficeDetail } from '../../components/OfficeDetail';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  BackLink,
  Button,
  buttonClass,
  Callout,
  Card,
  cn,
  DetailList,
  Dialog,
  DocPageSkeleton,
  DropdownMenu,
  Field,
  formatDate,
  formatIstDate,
  formatDateShort,
  Input,
  PageHeader,
  SegmentedTabs,
  Select,
  StatusBadge,
  Textarea,
  toast,
  type MenuItem,
} from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from './CashBankSelect';
import { InstrumentField, instrumentError, instrumentOf } from '../vouchers/fields';
import { SignedAgreementCard, SignedAgreementDialog } from './SignedAgreement';
import { SiteVisitPhotos } from './LeadPhotos';
import { DoneWhen, StageSiteLinkDialog } from './StageSiteLink';
import { AfterJobCard, ClientReferrals } from './AfterJob';
import { BookingExtras } from './BookingExtras';
import { PaidForBuyer } from './PaidForBuyer';
import { BookingChoices } from './BookingChoices';
import { BookingDates } from './BookingDates';
import { BookingCredits } from './BookingCredits';
import { FinalAccount } from './FinalAccount';
import { BookingHandoverPapers } from '../quality/HandoverPapers';
import { ReceiptCashWarning } from './ReceiptCashWarning';
import { BeforeErpAdvances, BeforeErpStageNote } from './BeforeErp';
import { ProjectSetupCard } from './ProjectSetup';
import { reminderHref, useReminder, useStagePayments } from './ClientStatement';
import { BookingStageBadge, CommissionBadge, Fact, Meter } from './parts';
import { bookingKey, BOOKINGS_PATH, SALES_ROOT, sqft, type BookingDetail, type BookingStageRow } from './types';

import { BookingMoneyCheck, BookingMoneyFeedback, readBookingMoneyRequest, useBookingMoneyRequest } from './bookingMoneyRecovery';
import { BillingModeCard, SITE_SOURCE_LABEL, StageTrigger, StageTriggerDialog, WorksBillsCard } from '../works/BillingMode';
import type { WorksBookingDetail, WorksStageRow } from '../works/billTypes';

const RECEIPT_LABEL: Record<BookingReceiptKind, string> = { token: 'Token / booking amount', payment: 'Stage payment', advance_adjustment: 'Advance adjusted', pass_through: 'For stamp duty / registry' };

export function BookingDetailPage({ id }: { id: string }) {
  return <OfficeDetail section={BOOKINGS_PATH} record={bookingKey(id)}><BookingRecord id={id} /></OfficeDetail>;
}

function BookingRecord({ id }: { id: string }) {
  const q = useQuery({ queryKey: bookingKey(id), queryFn: async () => {
    const saved = await api<BookingDetail>(`/api/bookings/${id}`);
    if (saved.id !== id) throw new ApiError(409, 'BOOKING_MISMATCH', RECOVERY.unexpectedReply('booking'));
    return saved;
  }, retry: false });
  const [deniedAt, setDeniedAt] = useState(0);
  const denied = q.error instanceof ApiError && [401, 403, 404].includes(q.error.status);
  useEffect(() => { if (denied) setDeniedAt(q.errorUpdatedAt); }, [denied, q.errorUpdatedAt]);
  const me = useMe().data;
  if (denied || deniedAt > 0 && q.dataUpdatedAt <= deniedAt || q.error && !q.data) return <DocLoadError error={q.error ?? new ApiError(403, 'BOOKING_UNAVAILABLE', 'Check access to this booking.')} backTo={BOOKINGS_PATH} backLabel="All bookings" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <><ErrorBanner error={q.error} />{q.error && <Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Check booking again</Button>}<BookingView key={q.data.id} b={q.data} writable={!q.error && !q.isFetching} /></>;
}

type Modal = null | 'agreement' | 'hold' | 'register' | 'cancel' | 'receipt' | 'adjust' | { demand: BookingStageRow };

function BookingView({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  const today = todayIst();
  const live = b.stage !== 'cancelled';
  const pre = b.stage === 'pre_booking';
  const holdExpired = pre && !!b.holdUntil && b.holdUntil < today;
  const canManage = can(me.role, 'bookings.manage');
  const canApprove = can(me.role, 'bookings.approve');
  const canReceive = can(me.role, 'vouchers.create');
  const canDemand = can(me.role, 'bills.create');
  const canLink = canDemand || can(me.role, 'crm.manage');
  const [linking, setLinking] = useState<BookingStageRow | null>(null);
  // Pass 12, 2.1: a works booking's stages are done by site records, and it may be billed by measurement.
  const works = b.quotation?.kind === 'works';
  const wb = b as unknown as WorksBookingDetail;
  const byMeasurement = works && wb.billing?.mode === 'measurement';
  // Re-review N-1: a signed final account by trade bills the rest of the job, so no stage is demanded.
  const finalSigned = works && !!wb.billing?.finalAccountSigned;
  const [triggering, setTriggering] = useState<WorksStageRow | null>(null);
  const m = b.money;
  const nextStage = b.stages.find((s) => s.state === 'pending');
  // Pass 8, 2.4: offered only when a demand is overdue (the server answers NOTHING_OVERDUE otherwise).
  const stagePay = useStagePayments(b.id, live && m.demandedPaise > 0);
  const remind = useReminder(b.id, !!stagePay.data?.rows.some((r) => r.overdue));
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };

  const more: MenuItem[] = [
    ...(pre && b.unitId && canManage ? [{ label: 'Extend the hold', icon: CalendarClock, onSelect: () => setModal('hold') }] : []),
    ...(live && b.kind === 'unit' && b.stage === 'booked' && !b.registeredOn && canApprove ? [{ label: 'Record sale deed registration', icon: Stamp, onSelect: () => setModal('register') }] : []),
    ...(live && canReceive && m.advanceHeldPaise > 0 && m.outstandingPaise > 0 ? [{ label: 'Adjust advance against demands', icon: Repeat, onSelect: () => setModal('adjust') }] : []),
    { label: b.stage === 'booked' ? (b.kind === 'unit' ? 'Allotment letter' : 'Contract summary') : 'Booking form', icon: Printer, to: `/bookings/${b.id}/print` },
    ...(live && !b.registeredOn && canApprove ? [{ type: 'separator' as const }, { label: 'Cancel booking', icon: CircleX, danger: true, onSelect: () => setModal('cancel') }] : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={BOOKINGS_PATH}>All bookings</BackLink>}
        title={`Booking ${b.bookingNo}`}
        badge={<BookingStageBadge stage={b.stage} holdUntil={b.holdUntil} registeredOn={b.registeredOn} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{b.client.name}</span>
            <span aria-hidden="true">·</span>
            <span>{b.kind === 'turnkey' ? (b.quotation?.kind === 'works' ? 'Trade works' : `Turnkey house${b.tier ? `, ${TIER_LABEL[b.tier]}` : ''}`) : `Unit ${b.unit?.unitNo} · ${b.unit?.unitType}`}</span>
            <span aria-hidden="true">·</span>
            <span>
              {b.project.code} {b.project.name}
            </span>
          </>
        }
        actions={
          <>
            {b.quotation?.kind === 'works' && b.stage !== 'cancelled' && (
              <Link to="/jobs/$id" params={{ id: b.id }} className={buttonClass({ variant: 'secondary' })}>
                Job: lines and measurements
              </Link>
            )}
            {b.kind === 'turnkey' && b.quotationId && (
              <Link to="/quotations/$id/agreement" params={{ id: b.quotationId }} className={buttonClass({ variant: 'secondary' })}>
                <FileSignature className="size-4" aria-hidden="true" />
                View agreement
              </Link>
            )}
            <DropdownMenu
              label="More actions"
              items={more}
              trigger={(p) => (
                <button type="button" {...p} className={buttonClass({ variant: 'secondary' })}>
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                  More
                  <ChevronDown className="size-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
            />
            {canReceive && readBookingMoneyRequest(me.id, b.id, 'receipt') && <Button variant="secondary" onClick={() => setModal('receipt')}>Check receipt request</Button>}
            {canReceive && readBookingMoneyRequest(me.id, b.id, 'adjust') && <Button variant="secondary" onClick={() => setModal('adjust')}>Check advance adjustment request</Button>}
            {live && canReceive && (
              <Button variant={pre && canApprove ? 'secondary' : 'primary'} icon={IndianRupee} onClick={() => setModal('receipt')}>
                Record receipt
              </Button>
            )}
            {pre && canApprove && (
              <Button icon={FileSignature} onClick={() => setModal('agreement')}>
                {b.kind === 'turnkey' ? 'Record signed agreement' : 'Execute agreement'}
              </Button>
            )}
          </>
        }
      />

      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {holdExpired && (
          <Callout tone="danger" title={`The hold lapsed on ${formatDate(b.holdUntil!)}`}>
            <p>Execute the agreement, extend the hold, or cancel the booking to free unit {b.unit?.unitNo}.</p>
          </Callout>
        )}
        {pre && !holdExpired && (
          <Callout tone="warning" title="Pre-booking">
            <p>
              {b.holdUntil ? `Unit held until ${formatDate(b.holdUntil)}. ` : ''}Stage demands can be raised now; a partner’s commission becomes payable once the agreement is executed.
            </p>
          </Callout>
        )}
        {b.stage === 'cancelled' && (
          <Callout tone="danger" title={`Cancelled${b.cancelledAt ? ` on ${formatIstDate(b.cancelledAt)}` : ''}`}>
            <p>{b.cancelReason}</p>
          </Callout>
        )}
        {b.registeredOn && (
          <Callout tone="success" title={`Sale deed registered on ${formatDate(b.registeredOn)}`}>
            <p>Unit {b.unit?.unitNo} is sold.</p>
          </Callout>
        )}
      </div>

      <section aria-label="Money" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Money label="Contract, incl. GST" value={m.contractTotalPaise} sub={`${formatINR(m.agreementValuePaise).replace(/\.00$/, '')} + GST ${bpsPct(b.gstBps)}`} />
        <Money label="Demanded" value={m.demandedPaise} sub={`${b.stages.filter((s) => s.state !== 'pending').length} of ${b.stages.length} stages`}>
          <Meter value={m.demandedPaise} total={m.contractTotalPaise} label="Demanded of the contract" />
        </Money>
        <Money label="Collected" value={m.collectedPaise} sub={m.advanceHeldPaise > 0 ? `${formatINR(m.advanceHeldPaise)} advance held` : 'Receipts posted'} tone="green">
          <Meter value={m.collectedPaise} total={m.contractTotalPaise} tone="green" label="Collected of the contract" />
        </Money>
        <Money label="Due now" value={m.outstandingPaise} sub={m.outstandingPaise > 0 ? 'Demanded, not yet received' : 'Nothing due'} tone={m.outstandingPaise > 0 ? 'amber' : undefined} />
      </section>
      {!!b.buyersMoney?.chargesPaise && (
        <p className="-mt-2 mb-5 text-sm text-slate-600">
          {b.buyersMoney.heldPaise >= 0 ? `Buyer's money held: ${formatINR(b.buyersMoney.heldPaise)}` : `Paid ahead for the buyer: ${formatINR(-b.buyersMoney.heldPaise)}`} (stamp duty and registry, not part of the price)
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          {b.stage !== 'cancelled' && <ProjectSetupCard projectId={b.projectId} />}
          {works && wb.billing && <BillingModeCard bookingId={b.id} billing={wb.billing} canManage={live && canManage && writable} />}
          <Card
            flush
            title="Payment schedule"
            description={finalSigned ? 'The final account by trade is signed: it bills the rest of the job.' : nextStage ? `Next to demand: ${nextStage.name}` : 'Every stage has been demanded.'}
            actions={
              <div className="flex flex-wrap gap-2">
                {remind.data && (
                  <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={reminderHref(remind.data)} target="_blank" rel="noopener noreferrer">
                    <MessageCircle className="size-4" aria-hidden="true" />
                    Remind on WhatsApp
                  </a>
                )}
                <Link to="/bookings/$id/statement" params={{ id: b.id }} search={{ clientId: b.client.id, projectId: b.projectId }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                  <FileText className="size-4" aria-hidden="true" />
                  Statement
                </Link>
                {b.kind === 'turnkey' && b.stage === 'booked' && can(me.role, 'reports.view') && (
                  <Link to="/bookings/$id/wip" params={{ id: b.id }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                    <ChartPie className="size-4" aria-hidden="true" />
                    Work in progress
                  </Link>
                )}
              </div>
            }
          >
            <ol aria-label="Payment stages" className="divide-y divide-slate-100">
              {b.stages.map((s) => {
                const ws = s as unknown as WorksStageRow;
                const runningBills = byMeasurement && !(ws.worksTrigger && ADVANCE_TRIGGERS.includes(ws.worksTrigger));
                return (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 md:px-5">
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-label font-semibold ring-1 ring-inset',
                      s.invoiceStatus === 'posted' ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : s.state !== 'pending' ? 'bg-blue-50 text-blue-700 ring-blue-200' : 'bg-white text-slate-500 ring-slate-300',
                    )}
                  >
                    {s.lineNo}
                  </span>
                  <div className="min-w-[12rem] flex-1">
                    <p className="font-medium text-slate-900">{s.name}</p>
                    <p className="text-label text-slate-500 tabular-nums">
                      {bpsPct(s.bps)} · {formatINR(s.amountPaise)} + GST {formatINR(s.gstPaise)}
                      {s.dueDate ? ` · due ${formatDate(s.dueDate)}` : ''}
                    </p>
                    {ws.siteDone !== undefined && (
                      <p className={cn('text-label', ws.siteDone ? 'text-emerald-700' : 'text-slate-500')} title={ws.siteDone ? (ws.siteDone.source === 'milestone' ? 'Work-order stage marked done' : ws.siteDone.source === 'inspection' ? 'Passed inspection' : `Shown by the ${SITE_SOURCE_LABEL[ws.siteDone.source]}`) : undefined}>
                        {ws.siteDone ? `Done on site ${formatDateShort(ws.siteDone.date)}${works ? ` (${SITE_SOURCE_LABEL[ws.siteDone.source]})` : ''}` : 'Not done on site yet'}
                      </p>
                    )}
                    {works ? (
                      <StageTrigger stage={ws} onEdit={live && canLink && writable && s.state === 'pending' ? () => setTriggering(ws) : undefined} />
                    ) : (
                      s.siteDone !== undefined && <DoneWhen stage={s} onEdit={live && canLink && s.state === 'pending' ? () => setLinking(s) : undefined} />
                    )}
                    {s.beforeErp && <BeforeErpStageNote entry={s.beforeErp} />}
                  </div>
                  <div className="ml-11 flex flex-wrap items-center gap-3 sm:ml-0">
                    {s.invoiceId ? (
                      <Link to="/invoices/$id" params={{ id: s.invoiceId }} className="flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline">
                        <FileText className="size-4" aria-hidden="true" />
                        {s.invoiceNo ?? 'Draft invoice'}
                      </Link>
                    ) : null}
                    {s.invoiceStatus && <StatusBadge status={s.invoiceStatus} size="sm" />}
                    {s.state === 'pending' && finalSigned ? (
                      <span className="text-label text-slate-500">On the final account</span>
                    ) : s.state === 'pending' && runningBills ? (
                      <span className="text-label text-slate-500">Billed by running bills</span>
                    ) : s.state === 'pending' && live && canDemand ? (
                      <Button size="sm" variant={s === nextStage ? 'primary' : 'secondary'} icon={Receipt} onClick={() => setModal({ demand: s })}>
                        Raise demand
                      </Button>
                    ) : !s.invoiceStatus && !s.beforeErp ? (
                      <span className="text-label text-slate-400">Not demanded</span>
                    ) : null}
                  </div>
                </li>
                );
              })}
            </ol>
          </Card>

          {works && (byMeasurement || !!wb.worksBills?.length) && <WorksBillsCard bookingId={b.id} bills={wb.worksBills ?? []} canRaise={live && byMeasurement && canDemand && writable} />}
          <BookingExtras b={b} writable={writable} />
          {/* Pass 13, 2.8: stamp duty and registry paid for the buyer, outside the price. */}
          <PaidForBuyer b={b} writable={writable} />
          <BookingCredits b={b} writable={writable} />
          <FinalAccount b={b} writable={writable} />
          <BookingHandoverPapers bookingId={b.id} />
          <BookingChoices b={b} writable={writable} />

          <Card flush aria-label="Receipts" title="Receipts" description="Each becomes a voucher for the accountant to check and post.">
            {b.receipts.length === 0 ? (
              !b.beforeErp?.length && <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No money recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {b.receipts.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-5">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">{RECEIPT_LABEL[r.kind]}</p>
                      <p className="text-label text-slate-500 tabular-nums">
                        {formatDate(r.date)} ·{' '}
                        <Link to="/vouchers/$id" params={{ id: r.voucherId }} className="text-blue-700 hover:underline">
                          {r.voucherNo ?? 'Draft voucher'}
                        </Link>
                        {r.instrumentRef && <> · ref. <span className="font-mono">{r.instrumentRef}</span></>}
                        {!!r.tdsPaise && <> · TDS {formatINR(r.tdsPaise)} under {r.tdsSection ? tdsSectionLabel(r.tdsSection) : 'a section not recorded'}</>}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-semibold text-slate-900 tabular-nums">{formatINR(r.amountPaise)}</span>
                      <StatusBadge status={r.voucherStatus} size="sm" />
                      {r.voucherStatus === 'posted' && r.kind !== 'advance_adjustment' && (
                        <Link to="/bookings/$id/receipts/$receiptId/print" params={{ id: b.id, receiptId: r.id }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                          <Printer className="size-4" aria-hidden="true" />
                          Receipt
                        </Link>
                      )}
                    </div>
                    {['draft', 'submitted', 'verified'].includes(r.voucherStatus) && r.kind !== 'advance_adjustment' && <ReceiptCashWarning bookingId={b.id} voucherId={r.voucherId} />}
                  </li>
                ))}
              </ul>
            )}
            <BeforeErpAdvances b={b} />
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          {b.kind === 'turnkey' && (
            <SignedAgreementCard
              booking={b}
              canWithdraw={live && me.role === 'owner' && writable}
              canRecord={live && canApprove && writable}
              onRecord={() => setModal('agreement')}
              onChanged={(notice) => done(notice ?? 'Signed copy withdrawn. The booking waits for the signed agreement.')}
            />
          )}
          <BookingDates b={b} writable={writable} />
          <Card flush>
            <DetailList
              columns={2}
              items={[
                { label: b.kind === 'unit' ? 'Buyer' : 'Client', icon: UserRound, value: b.client.name, sub: [b.client.phone, b.client.pan && `PAN ${b.client.pan}`].filter(Boolean).join(' · ') || undefined, wide: true },
                b.kind === 'unit' && b.unit
                  ? { label: 'Unit', icon: Building2, value: `${b.unit.unitNo} · ${b.unit.unitType}`, sub: `${sqft(b.unit.areaSqft)}${b.unit.floor ? ` · floor ${b.unit.floor}` : ''}${b.unit.facing ? ` · ${b.unit.facing}` : ''}` }
                  : { label: 'Site', icon: Home, value: b.project.name, sub: b.project.siteAddress },
                { label: 'Booked on', icon: CalendarCheck, value: formatDate(b.bookingDate), sub: b.agreementDate ? `Agreement ${formatDate(b.agreementDate)}` : b.holdUntil ? `Held until ${formatDate(b.holdUntil)}` : undefined },
                b.tokenAmountPaise ? { label: 'Token agreed', icon: IndianRupee, value: formatINR(b.tokenAmountPaise).replace(/\.00$/, '') } : null,
                b.lead && { label: 'Lead', icon: ScrollText, value: <Link to="/leads/$id" params={{ id: b.lead.id }} className="text-blue-700 hover:underline">{b.lead.leadNo}</Link>, sub: b.lead.name },
                b.quotation && {
                  label: 'Quotation',
                  icon: FileText,
                  value: (
                    <Link to="/quotations/$id" params={{ id: b.quotation.id }} className="text-blue-700 hover:underline">
                      {b.quotation.docNo}
                      {b.quotation.version > 1 ? ` v${b.quotation.version}` : ''}
                    </Link>
                  ),
                  sub: b.quotation.kind === 'works' ? 'Trade works' : sqft(b.quotation.builtUpSqft),
                },
                b.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap">{b.notes}</span> },
              ]}
            />
          </Card>

          {/* Pass 13, 2.6: the leads this client sent us, and the ask for a referral after the job. */}
          <ClientReferrals clientId={b.client.id} />
          <AfterJobCard bookingId={b.id} />
          <SiteVisitPhotos files={b.leadAttachments ?? []} />

          {b.channelPartner && (
            <Card title="Channel partner" actions={b.commission ? <CommissionBadge status={b.commission.status} size="sm" /> : undefined}>
              <Link to="/channel-partners/$id" params={{ id: b.channelPartner.id }} className="flex items-center gap-2 font-medium text-slate-900 hover:text-blue-700">
                <Handshake className="size-4 text-slate-400" aria-hidden="true" />
                {b.channelPartner.name}
                {b.channelPartner.firmName && <span className="font-normal text-slate-500">· {b.channelPartner.firmName}</span>}
              </Link>
              {b.commission && (
                <dl className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
                  <Fact label={`Commission ${bpsPct(b.commission.bps)}`}>{formatINR(b.commission.amountPaise)}</Fact>
                  <Fact label={`TDS ${bpsPct(b.commission.tdsBps)} (194H)`}>− {formatINR(b.commission.tdsPaise)}</Fact>
                  <Fact label="Net payable">{formatINR(b.commission.netPaise)}</Fact>
                </dl>
              )}
            </Card>
          )}
        </div>
      </div>

      {modal === 'agreement' && b.kind === 'turnkey' && (
        <SignedAgreementDialog booking={b} onClose={() => setModal(null)} onDone={() => done('Signed agreement recorded')} />
      )}
      {modal === 'agreement' && b.kind === 'unit' && (
        <DateDialog
          title="Execute the agreement?"
          description={`Unit ${b.unit?.unitNo} moves from held to booked.`}
          label="Agreement date"
          min={b.bookingDate}
          confirm="Execute agreement"
          path={`/api/bookings/${b.id}/agreement`}
          field="agreementDate"
          onClose={() => setModal(null)}
          onDone={() => done('Agreement executed')}
        />
      )}
      {modal === 'hold' && (
        <DateDialog
          title="Extend the hold"
          description={`Unit ${b.unit?.unitNo} stays held for ${b.client.name} until this date.`}
          label="Hold until"
          initial={b.holdUntil && b.holdUntil > today ? b.holdUntil : today}
          min={b.bookingDate}
          confirm="Extend hold"
          path={`/api/bookings/${b.id}/hold`}
          field="holdUntil"
          onClose={() => setModal(null)}
          onDone={() => done('Hold extended')}
        />
      )}
      {modal === 'register' && (
        <DateDialog
          title="Sale deed registered?"
          description={`Unit ${b.unit?.unitNo} is marked sold.`}
          label="Registered on"
          min={b.agreementDate ?? b.bookingDate}
          confirm="Mark sold"
          path={`/api/bookings/${b.id}/register`}
          field="registeredOn"
          note
          onClose={() => setModal(null)}
          onDone={() => done('Sale registered')}
        />
      )}
      {modal && typeof modal === 'object' && (
        <DateDialog
          title={`Raise the ${modal.demand.name} demand`}
          description={`A draft tax invoice for ${formatINR(modal.demand.amountPaise)} + GST ${formatINR(modal.demand.gstPaise)} goes to the invoice approvals.`}
          label="Demand date"
          min={b.bookingDate}
          confirm="Create demand"
          path={`/api/bookings/${b.id}/stages/${modal.demand.id}/demand`}
          field="invoiceDate"
          due
          askWhy={modal.demand.siteDone === null}
          onClose={() => setModal(null)}
          onDone={() => done(`${modal.demand.name} demand raised as a draft invoice`)}
        />
      )}
      {triggering && <StageTriggerDialog bookingId={b.id} stage={triggering} onClose={() => setTriggering(null)} />}
      {linking && <StageSiteLinkDialog bookingId={b.id} projectId={b.projectId} stage={linking} onClose={() => setLinking(null)} />}
      {modal === 'cancel' && <CancelDialog b={b} onClose={() => setModal(null)} onDone={() => done('Booking cancelled')} />}
      {modal === 'receipt' && <ReceiptDialog b={b} writable={writable} onClose={() => setModal(null)} onDone={() => done('Receipt sent to the accountant as a draft voucher')} />}
      {modal === 'adjust' && <AdjustDialog b={b} writable={writable} onClose={() => setModal(null)} onDone={() => done('Adjustment sent as a draft journal')} />}
    </div>
  );
}

function Money({ label, value, sub, tone, children }: { label: string; value: number; sub: string; tone?: 'green' | 'amber'; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
      <p className="text-label font-medium text-slate-500">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold tracking-tight tabular-nums', tone === 'green' ? 'text-emerald-700' : tone === 'amber' ? 'text-amber-700' : 'text-slate-900')}>
        {formatINR(value).replace(/\.00$/, '')}
      </p>
      {children && <div className="mt-2">{children}</div>}
      <p className="mt-1.5 text-label text-slate-500">{sub}</p>
    </div>
  );
}

export function DateDialog({
  title,
  description,
  label,
  initial,
  min,
  confirm,
  path,
  field,
  note,
  due,
  askWhy,
  onClose,
  onDone,
}: {
  title: string;
  description: string;
  label: string;
  initial?: string;
  min?: string;
  confirm: string;
  path: string;
  field: string;
  note?: boolean;
  due?: boolean;
  /** The site has not recorded the stage as done: ask why it is demanded now (Pass 7, 2.5). */
  askWhy?: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [date, setDate] = useState(initial ?? todayIst());
  const [dueDate, setDue] = useState('');
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const bad = min && date < min ? `Cannot be before ${formatDate(min)}` : dueDate && dueDate < date ? 'The due date cannot be before the demand' : null;
  const whyMissing = !!askWhy && why.trim().length < 5;
  const save = useMutation({
    mutationFn: () => api(path, { method: 'POST', body: { [field]: date, ...(note ? { note: text.trim() || null } : {}), ...(due ? { dueDate: dueDate || null } : {}), ...(askWhy ? { earlyReason: why.trim() } : {}) } }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!date || !!bad || whyMissing} onClick={() => save.mutate()}>
            {confirm}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} shownBelow={askWhy ? ['STAGE_NOT_DONE_ON_SITE'] : undefined} />
        {askWhy && (
          <>
            <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{ERROR_MESSAGES.STAGE_NOT_DONE_ON_SITE}</p>
            <Field label="Why raise it now?" required hint="At least 5 characters. It goes on the invoice notes and the lead's history.">
              <Textarea aria-label="Why raise it now?" rows={2} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} />
            </Field>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={label} error={bad && !dueDate ? bad : undefined}>
            <Input type="date" value={date} min={min} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {due && (
            <Field label="Payment due by" hint="Optional" error={bad && dueDate ? bad : undefined}>
              <Input type="date" value={dueDate} min={date} onChange={(e) => setDue(e.target.value)} />
            </Field>
          )}
        </div>
        {note && (
          <Field label="Note (optional)">
            <Input value={text} maxLength={300} placeholder="e.g. Registry no. and sub-registrar office" onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function CancelDialog({ b, onClose, onDone }: { b: BookingDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/bookings/${b.id}/cancel`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title={`Cancel ${b.bookingNo}?`}
      description={`${b.unit ? `Unit ${b.unit.unitNo} becomes available again. ` : ''}Money received stays in the client’s ledger to refund or adjust; a partner’s unpaid commission is cancelled.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Keep booking
          </Button>
          <Button variant="danger" loading={save.isPending} disabled={!reason.trim()} onClick={() => save.mutate()}>
            Cancel booking
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Reason">
          <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function ReceiptDialog({ b, writable, onClose, onDone }: { b: BookingDetail; writable: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const tokenFirst = b.stage === 'pre_booking' && b.money.demandedPaise === 0;
  const [kind, setKind] = useState<'token' | 'payment' | 'pass_through'>(tokenFirst ? 'token' : 'payment');
  // Pass 13, 2.8: the buyer's money for stamp duty and registry, once the booking has such a charge.
  const kinds = BOOKING_RECEIPT_KINDS.filter((k): k is 'token' | 'payment' | 'pass_through' => k !== 'advance_adjustment' && (k !== 'pass_through' || !!b.buyersMoney?.chargesPaise));
  const pass = kind === 'pass_through';
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState<number | null>(tokenFirst ? b.tokenAmountPaise : b.money.outstandingPaise || null);
  const [narration, setNarration] = useState('');
  const [tds, setTds] = useState<number | null>(null);
  const [section, setSection] = useState<ReceiptTdsSection | ''>('');
  const [instrument, setInstrument] = useState('');
  const [tried, setTried] = useState(false);
  const flow = useBookingMoneyRequest(b, 'receipt', writable, onDone);
  const tdsProblem = !tds ? null : !(tds > 0) ? 'Enter the TDS amount' : amount && tds >= amount ? ERROR_MESSAGES.TDS_TOO_HIGH : !section ? 'Choose the section' : null;
  const instrumentProblem = instrumentError(instrument);
  // Pass 8, 2.5: money for a development project that lands outside its RERA account.
  const reraMiss = b.project.type === 'development' && !!b.project.reraAccountId && !!account && account !== b.project.reraAccountId;
  const ok = !!account && !!amount && amount > 0 && !!date && !tdsProblem && !instrumentProblem;
  return (
    <Dialog title="Record money received" description={`From ${b.client.name} for ${b.bookingNo}. Attach the bank slip or cheque on the voucher before it is submitted.`} size="md" onClose={onClose}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <BookingMoneyCheck flow={flow} />
        {!flow.privateDraft && !flow.found && !flow.blocked && (!flow.key || flow.absent || flow.saving) && <Button icon={IndianRupee} loading={flow.saving} disabled={!flow.canSend || !flow.original && !ok} onClick={() => {
          setTried(true); if (flow.original || ok) flow.submit({ kind, date, cashBankAccountId: account, amountPaise: amount!, narration: narration.trim() || null, ...(tds && section ? { tdsPaise: tds, tdsSection: section } : {}), ...(instrumentOf(instrument) ? { instrumentRef: instrumentOf(instrument) } : {}) });
        }}>{flow.key && (!flow.saving || flow.retrying) ? 'Retry receipt request' : 'Create receipt'}</Button>}
      </>}>
      <div className="space-y-4">
        <BookingMoneyFeedback flow={flow} />
        {flow.showFields && <fieldset disabled={flow.frozen} className="space-y-4">
          <SegmentedTabs label="Kind" value={kind} onChange={(k) => { setKind(k); if (k === 'pass_through') { setTds(null); setSection(''); setAmount(b.buyersMoney?.owedPaise || null); } }} tabs={kinds.map(k => ({ id: k, label: RECEIPT_LABEL[k] }))} />
          <p className="-mt-2 text-label text-slate-500">{kind === 'token' ? 'Held as a client advance until adjusted against stage demands.' : pass ? "Kept apart in Buyers' money (2190) and paid out to the office. Not part of the price and no GST." : 'Credited to the client’s account against demands raised.'}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount" error={tried && !(amount && amount > 0) ? 'Enter the amount' : undefined}><MoneyInput aria-label="Amount" value={amount} onChange={setAmount} invalid={tried && !(amount && amount > 0)} /></Field>
            <Field label="Date"><Input type="date" value={date} max={todayIst()} onChange={e => setDate(e.target.value)} /></Field>
            <Field label="Into" className="sm:col-span-2" error={tried && !account ? 'Choose the cash or bank account' : undefined}><CashBankSelect value={account} onChange={setAccount} invalid={tried && !account} /></Field>
            {reraMiss && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:col-span-2">{RERA_RECEIPT_NOTICE}</p>}
            <InstrumentField value={instrument} onChange={e => setInstrument(e.target.value)} error={instrumentProblem ?? undefined} />
            <Field label="Narration (optional)"><Input value={narration} maxLength={300} placeholder="e.g. NEFT from HDFC" onChange={e => setNarration(e.target.value)} /></Field>
            {!pass && <Field label="TDS deducted by the client" hint="Optional. Enter it when the bank got less because the client deducted TDS." error={tds ? tdsProblem ?? undefined : undefined}>
              <MoneyInput aria-label="TDS deducted by the client" value={tds} onChange={setTds} invalid={!!tds && !!tdsProblem} />
            </Field>}
            {!!tds && (
              <Field label="TDS section" hint={TDS_2025_NOTE}>
                <Select aria-label="TDS section" value={section} onChange={e => setSection(e.target.value as ReceiptTdsSection | '')}>
                  <option value="">Choose…</option>
                  <option value="194-IA">194-IA · buying property</option>
                  <option value="194C">194C · construction work</option>
                </Select>
              </Field>
            )}
            {!!tds && !!amount && !tdsProblem && (
              <p className="text-label text-slate-600 sm:col-span-2">
                Bank gets {formatINR(amount - tds)}; {formatINR(tds)} goes to TDS receivable. The client is credited {formatINR(amount)}.
              </p>
            )}
          </div>
        </fieldset>}
      </div>
    </Dialog>
  );
}

function AdjustDialog({ b, writable, onClose, onDone }: { b: BookingDetail; writable: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const max = Math.min(b.money.advanceHeldPaise, b.money.outstandingPaise);
  const [amount, setAmount] = useState<number | null>(max);
  const [date, setDate] = useState(todayIst());
  const flow = useBookingMoneyRequest(b, 'adjust', writable, onDone);
  const bad = !amount || amount <= 0 ? 'Enter the amount' : amount > max ? `At most ${formatINR(max)}` : null;
  return (
    <Dialog title="Adjust the advance" description={`${formatINR(b.money.advanceHeldPaise)} of token money is held; ${formatINR(b.money.outstandingPaise)} is demanded and due. A journal moves the advance against the demands.`} onClose={onClose}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <BookingMoneyCheck flow={flow} />
        {!flow.privateDraft && !flow.found && !flow.blocked && (!flow.key || flow.absent || flow.saving) && <Button icon={Repeat} loading={flow.saving} disabled={!flow.canSend || !flow.original && !!bad} onClick={() => flow.submit({ kind: 'advance_adjustment', date, amountPaise: amount! })}>{flow.key && (!flow.saving || flow.retrying) ? 'Retry adjustment request' : 'Create journal'}</Button>}
      </>}>
      <div className="space-y-3">
        <BookingMoneyFeedback flow={flow} />
        {flow.showFields && <fieldset disabled={flow.frozen} className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount" error={amount ? bad ?? undefined : undefined}><MoneyInput aria-label="Amount" value={amount} onChange={setAmount} /></Field>
          <Field label="Date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        </fieldset>}
      </div>
    </Dialog>
  );
}
