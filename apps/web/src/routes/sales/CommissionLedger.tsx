import { bpsPct, can, formatINR, type CommissionStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BadgeCheck, Banknote, Coins } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, DataTable, Dialog, Field, FootCell, Input, StatusBadge, Tabs, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from './CashBankSelect';
import { CommissionBadge } from './parts';
import { COMMISSIONS_KEY, SALES_ROOT, type Commission } from './types';

type Tab = 'open' | CommissionStatus | 'all';

/**
 * Commission payable/paid ledger: accrued on booking, eligible once the agreement is executed,
 * approved by an owner or manager (posts the expense and payable, less TDS), then paid by a voucher.
 */
export function CommissionLedger({ partnerId, rows: given }: { partnerId?: string; rows?: Commission[] }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>(partnerId ? 'all' : 'open');
  const [paying, setPaying] = useState<Commission | null>(null);
  const list = useQuery({ queryKey: [...COMMISSIONS_KEY, partnerId ?? ''], queryFn: () => api<Commission[]>(`/api/commissions${partnerId ? `?channelPartnerId=${partnerId}` : ''}`), enabled: !given });
  const all = given ?? list.data ?? [];
  const inTab = (c: Commission, t: Tab) => (t === 'all' ? true : t === 'open' ? ['eligible', 'approved'].includes(c.status) : c.status === t);
  const rows = all.filter((c) => inTab(c, tab));
  const count = (t: Tab) => all.filter((c) => inTab(c, t)).length;
  const canApprove = !!me && can(me.role, 'bookings.approve');
  const canPay = !!me && can(me.role, 'vouchers.create');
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
        ) : c.status === 'approved' && !c.voucherId && canPay ? (
          <Button
            size="sm"
            icon={Banknote}
            onClick={(e) => {
              e.stopPropagation();
              setPaying(c);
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
      {paying && <PayDialog c={paying} onClose={() => setPaying(null)} />}
    </div>
  );
}

function PayDialog({ c, onClose }: { c: Commission; onClose: () => void }) {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const pay = useMutation({
    mutationFn: () => api<{ voucherId: string }>(`/api/commissions/${c.id}/pay`, { method: 'POST', body: { date, cashBankAccountId: account } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success('Payment voucher created for the accountant');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Pay ${c.partnerName ?? 'the partner'} ${formatINR(c.netPaise)}`}
      description={`Commission ${formatINR(c.amountPaise)} on ${c.bookingNo}, less TDS ${formatINR(c.tdsPaise)}. A draft payment voucher clears the payable; attach the bank advice before submitting it.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Banknote} disabled={!account} loading={pay.isPending} onClick={() => pay.mutate()}>
            Create payment
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={pay.error} />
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
