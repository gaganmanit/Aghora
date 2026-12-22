import { bpsPct, can, ERROR_MESSAGES, formatINR, type CommissionStatus, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BadgeCheck, Banknote, Coins } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, DataTable, Dialog, Field, FootCell, Input, StatusBadge, Tabs, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from './CashBankSelect';
import { CommissionBadge } from './parts';
import { COMMISSIONS_KEY, SALES_ROOT, type Commission } from './types';

type Tab = 'open' | CommissionStatus | 'all';

function samePayable(a: Commission, b: Commission | undefined, partnerId?: string): boolean {
  return !!b && a.id === b.id && a.bookingId === b.bookingId && a.bookingNo === b.bookingNo
    && a.bookingStage === b.bookingStage && a.basePaise === b.basePaise && a.bps === b.bps
    && a.amountPaise === b.amountPaise && a.tdsPaise === b.tdsPaise && a.netPaise === b.netPaise
    && (a.cancelledVoucherId ?? null) === (b.cancelledVoucherId ?? null)
    && b.status === 'approved' && !b.voucherId
    && (!a.channelPartnerId || a.channelPartnerId === b.channelPartnerId)
    && (!partnerId || partnerId === b.channelPartnerId)
    && (!a.projectId || a.projectId === b.projectId);
}

function CancelledVoucher({ c, allowed }: { c: Commission; allowed: boolean }) {
  return allowed && c.cancelledVoucherId ? (
    <Link to="/vouchers/$id" params={{ id: c.cancelledVoucherId }} className="inline-block text-label text-blue-700 hover:underline" onClick={(e) => e.stopPropagation()}>
      Cancelled voucher
    </Link>
  ) : null;
}

/**
 * Commission payable/paid ledger: accrued on booking, eligible once the agreement is executed,
 * approved by an owner or manager (posts the expense and payable, less TDS), then paid by a voucher.
 */
export function CommissionLedger({ partnerId, rows: given }: { partnerId?: string; rows?: Commission[] }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>(partnerId ? 'all' : 'open');
  const [paying, setPaying] = useState<Commission | null>(null);
  const key = [...COMMISSIONS_KEY, partnerId ?? ''];
  const list = useQuery({ queryKey: key, queryFn: () => api<Commission[]>(`/api/commissions${partnerId ? `?channelPartnerId=${partnerId}` : ''}`), enabled: !given || !!paying, refetchOnWindowFocus: 'always' });
  const all = given ?? list.data ?? [];
  const inTab = (c: Commission, t: Tab) => (t === 'all' ? true : t === 'open' ? ['eligible', 'approved'].includes(c.status) : c.status === t);
  const rows = all.filter((c) => inTab(c, tab));
  const count = (t: Tab) => all.filter((c) => inTab(c, t)).length;
  const canApprove = !!me && can(me.role, 'bookings.approve');
  const canPay = !!me && can(me.role, 'vouchers.create');
  const canReadVoucher = !!me && (can(me.role, 'vouchers.create') || can(me.role, 'reports.view'));
  const approve = useMutation({
    mutationFn: (c: Commission) => api(`/api/commissions/${c.id}/approve`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success('Commission approved and booked as payable');
    },
  });
  const sum = (f: (c: Commission) => number) => rows.reduce((s, c) => s + f(c), 0);

  const columns: Column<Commission>[] = [
    {
      header: 'Booking',
      cell: (c) => (
        <div className="min-w-32">
          <Link to="/bookings/$id" params={{ id: c.bookingId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline" onClick={(e) => e.stopPropagation()}>
            {c.bookingNo}
          </Link>
          <p className="text-label text-slate-500">
            {c.clientName}
            {c.unitNo ? ` · ${c.unitNo}` : ''}
          </p>
          {c.bookingStage === 'cancelled' && <p className="text-label font-medium text-amber-800">Booking cancelled</p>}
          <CancelledVoucher c={c} allowed={canReadVoucher} />
        </div>
      ),
    },
    ...(partnerId
      ? []
      : [
          {
            header: 'Partner',
            cell: (c: Commission) =>
              c.channelPartnerId ? (
                <Link to="/channel-partners/$id" params={{ id: c.channelPartnerId }} className="whitespace-nowrap text-slate-800 hover:text-blue-700 hover:underline" onClick={(e) => e.stopPropagation()}>
                  {c.partnerName}
                </Link>
              ) : (
                c.partnerName
              ),
          },
        ]),
    { header: 'On value', numeric: true, hideOnSmall: true, cell: (c) => <span className="text-slate-600">{formatINR(c.basePaise)}</span> },
    { header: 'Commission', numeric: true, cell: (c) => <span className="text-slate-900">{formatINR(c.amountPaise)}</span>, className: 'whitespace-nowrap' },
    { header: 'TDS', numeric: true, hideOnSmall: true, cell: (c) => <span className="text-slate-600">{formatINR(c.tdsPaise)}</span> },
    { header: 'Net', numeric: true, cell: (c) => <span className="font-semibold text-slate-900">{formatINR(c.netPaise)}</span> },
    {
      header: 'Status',
      cell: (c) => (
        <div className="space-y-1">
          <CommissionBadge status={c.status} size="sm" />
          {c.voucherId && (
            <Link to="/vouchers/$id" params={{ id: c.voucherId }} className="flex items-center gap-1.5 text-label text-blue-700 hover:underline" onClick={(e) => e.stopPropagation()}>
              {c.voucherNo ?? 'Payment voucher'}
              {c.voucherStatus && c.voucherStatus !== 'posted' && <StatusBadge status={c.voucherStatus} size="sm" />}
            </Link>
          )}
        </div>
      ),
    },
    {
      header: 'Action',
      srOnlyHeader: true,
      width: '1px',
      cell: (c) =>
        c.status === 'eligible' && canApprove ? (
          <Button
            size="sm"
            variant="secondary"
            icon={BadgeCheck}
            disabled={c.partnerKyc !== undefined && c.partnerKyc !== 'posted'}
            title={c.partnerKyc !== undefined && c.partnerKyc !== 'posted' ? 'Verify the partner’s KYC first' : undefined}
            loading={approve.isPending && approve.variables?.id === c.id}
            onClick={(e) => {
              e.stopPropagation();
              approve.mutate(c);
            }}
          >
            Approve
          </Button>
        ) : c.status === 'approved' && !c.voucherId && canPay && c.bookingStage === 'pre_booking' ? (
          <p className="max-w-48 text-label text-amber-800">{ERROR_MESSAGES.SIGNED_COPY_REQUIRED}</p>
        ) : c.status === 'approved' && !c.voucherId && canPay ? (
          <Button
            size="sm"
            icon={Banknote}
            onClick={(e) => {
              e.stopPropagation();
              setPaying(c);
              void list.refetch();
            }}
          >
            Pay
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <Tabs
        label="Commission status"
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'open', label: 'To act on', count: count('open') },
          { id: 'accrued', label: 'Accrued', count: count('accrued') },
          { id: 'eligible', label: 'Eligible', count: count('eligible') },
          { id: 'approved', label: 'Approved', count: count('approved') },
          { id: 'paid', label: 'Paid', count: count('paid') },
          { id: 'all', label: 'All', count: count('all') },
        ]}
      />
      <ErrorBanner error={list.error ?? approve.error} />
      <DataTable
        label="Commissions"
        columns={columns}
        rows={rows}
        rowKey={(c) => c.id}
        loading={!given && list.isPending}
        bare={!!given}
        horizontalScroll={!!given}
        empty={{ icon: Coins, title: tab === 'open' ? 'Nothing to approve or pay' : 'No commissions here', description: 'A commission accrues when a partner’s buyer books; it is approved once the agreement is executed.' }}
        foot={
          rows.length > 1 ? (
            <tr>
              <FootCell colSpan={partnerId ? 1 : 2}>Total</FootCell>
              <FootCell numeric hideOnSmall />
              <FootCell numeric>{formatINR(sum((c) => c.amountPaise))}</FootCell>
              <FootCell numeric hideOnSmall>
                {formatINR(sum((c) => c.tdsPaise))}
              </FootCell>
              <FootCell numeric>{formatINR(sum((c) => c.netPaise))}</FootCell>
              <FootCell colSpan={2} />
            </tr>
          ) : undefined
        }
        mobileCard={(c) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{partnerId ? c.clientName : c.partnerName}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {c.bookingNo} · {bpsPct(c.bps)} of {formatINR(c.basePaise)}
                </p>
                {c.bookingStage === 'cancelled' && <p className="text-label font-medium text-amber-800">Booking cancelled</p>}
                <CancelledVoucher c={c} allowed={canReadVoucher} />
              </div>
              <CommissionBadge status={c.status} size="sm" />
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-slate-600 tabular-nums">
                Net <span className="font-semibold text-slate-900">{formatINR(c.netPaise)}</span> after TDS {formatINR(c.tdsPaise)}
              </p>
              {columns.at(-1)!.cell(c)}
            </div>
          </div>
        )}
      />
      {paying && <PayDialog c={paying} latest={all.find((c) => c.id === paying.id)} checked={list.data?.find((c) => c.id === paying.id)}
        queryKey={key} partnerId={partnerId} checking={list.fetchStatus !== 'idle'} failed={list.isError} canPay={canPay} canReadVoucher={canReadVoucher}
        check={() => { void list.refetch(); }} onClose={() => setPaying(null)} />}
    </div>
  );
}

function PayDialog({ c, latest, checked, queryKey, partnerId, checking, failed, canPay, canReadVoucher, check, onClose }: {
  c: Commission; latest?: Commission; checked?: Commission; queryKey: readonly string[]; partnerId?: string;
  checking: boolean; failed: boolean; canPay: boolean; canReadVoucher: boolean; check: () => void; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const [operatorId] = useState(() => qc.getQueryData<SessionUser>(['me'])?.id);
  const busy = useRef(false);
  const sameOperator = !!operatorId && qc.getQueryData<SessionUser>(['me'])?.id === operatorId;
  const invalidated = qc.getQueryState(queryKey)?.isInvalidated ?? true;
  const available = !checking && !failed && !invalidated && canPay && sameOperator && samePayable(c, latest)
    && samePayable(c, checked, partnerId);
  const shown = latest && !samePayable(c, latest) ? latest : checked ?? latest ?? c;
  const alreadyPaid = !checking && !failed && sameOperator && shown.status === 'paid';
  const feedback = checking ? 'Checking the payable…'
    : failed ? 'The payable could not be checked. Check again before proceeding.'
    : !sameOperator ? RECOVERY.otherLogin('commission payment')
    : alreadyPaid ? 'This commission has already been paid.'
    : 'The commission changed or is no longer available. Close this dialog and review the ledger before creating a payment.';
  const pay = useMutation({
    mutationFn: async () => {
      const state = qc.getQueryState<Commission[]>(queryKey);
      const actor = qc.getQueryData<SessionUser>(['me']);
      if (!actor || !operatorId || actor.id !== operatorId || !can(actor.role, 'vouchers.create') || state?.status !== 'success' || state.fetchStatus !== 'idle'
        || state.isInvalidated || !samePayable(c, state.data?.find((row) => row.id === c.id), partnerId) || !samePayable(c, latest)) {
        throw new ApiError(409, 'COMMISSION_CHANGED', CONFLICT_MESSAGES.COMMISSION_CHANGED);
      }
      return api<{ voucherId: string }>(`/api/commissions/${c.id}/pay`, { method: 'POST', body: {
        date, cashBankAccountId: account,
        expected: { operatorId, bookingId: c.bookingId, bookingStage: c.bookingStage, netPaise: c.netPaise, cancelledVoucherId: c.cancelledVoucherId ?? null },
      } });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success('Payment voucher created for the accountant');
      onClose();
    },
    onSettled: () => { busy.current = false; },
  });
  return (
    <Dialog
      title={alreadyPaid ? `Paid · ${shown.partnerName ?? 'Partner'} · ${formatINR(shown.netPaise)}` : `Pay ${shown.partnerName ?? 'the partner'} ${formatINR(shown.netPaise)}`}
      description={`Commission ${formatINR(shown.amountPaise)} on ${shown.bookingNo}, less TDS ${formatINR(shown.tdsPaise)}.${available ? ' Create a draft payment voucher and attach bank advice before submitting it. Posting it clears the payable.' : ''}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Banknote} disabled={!account || !date || !available} loading={pay.isPending} onClick={() => {
            if (busy.current) return;
            busy.current = true;
            pay.mutate();
          }}>
            Create payment
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {shown.bookingStage === 'cancelled' && <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><p className="font-semibold">Booking cancelled</p>{!alreadyPaid && <p>Review this payable before proceeding.</p>}</div>}
        <CancelledVoucher c={shown} allowed={canReadVoucher} />
        {!available && <p role="status" className="text-sm text-slate-600">{feedback}</p>}
        <Button variant="secondary" size="sm" loading={checking} disabled={pay.isPending} onClick={check}>Check payable</Button>
        <ErrorBanner error={pay.error} shownBelow={!available ? ['COMMISSION_CHANGED'] : undefined} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Pay from">
            <CashBankSelect value={account} onChange={setAccount} />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
