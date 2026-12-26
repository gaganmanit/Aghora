import { bpsPct, can, formatINR, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { BadgeCheck, Coins, Handshake, Plus, ShieldAlert, Users, Wallet } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, DataTable, PageHeader, SearchInput, SegmentedTabs, StatCard, TableToolbar, type Column } from '../../components/ui';
import { useSettings } from '../../masterData';
import { CommissionLedger } from './CommissionLedger';
import { usePartners, useSalesSummary } from './parts';
import { PartnerForm } from './PartnerForm';
import { compactINR, type PartnerRow } from './types';

type View = 'partners' | 'commissions';

export function KycBadge({ status, size }: { status: string; size?: 'sm' | 'md' }) {
  return status === 'posted' ? (
    <Badge tone="green" dot size={size}>
      KYC verified
    </Badge>
  ) : (
    <Badge tone="amber" dot size={size}>
      KYC pending
    </Badge>
  );
}

/** Channel partners (brokers) and the commission payable/paid ledger. */
export function PartnersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [view, setView] = useState<View>('partners');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const list = usePartners('always');
  const summaryQuery = useSalesSummary('always');
  const summary = summaryQuery.error ? undefined : summaryQuery.data;
  const defaultBps = (useSettings().data?.get('sales.commission_bps') as number | undefined) ?? 100;
  const rows = (list.data ?? []).filter((p) => matches(q, p.name, p.firmName, p.phone, p.reraNo));
  const pendingKyc = (list.data ?? []).filter((p) => p.active && p.status !== 'posted').length;

  const columns: Column<PartnerRow>[] = [
    {
      header: 'Partner',
      cell: (p) => (
        <div className="min-w-40">
          <Link to="/channel-partners/$id" params={{ id: p.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {p.name}
          </Link>
          <p className="text-label text-slate-500">{[p.firmName, p.phone].filter(Boolean).join(' · ')}</p>
        </div>
      ),
    },
    { header: 'RERA', hideOnSmall: true, cell: (p) => <span className="text-slate-600">{p.reraNo ?? '—'}</span> },
    { header: 'Rate', numeric: true, cell: (p) => <span className={p.commissionBps != null ? 'font-medium text-slate-900' : 'text-slate-500'}>{bpsPct(p.commissionBps ?? defaultBps)}</span> },
    { header: 'Leads', numeric: true, hideOnSmall: true, cell: (p) => p.leadCount },
    { header: 'Bookings', numeric: true, cell: (p) => p.bookingCount },
    { header: 'Payable', numeric: true, cell: (p) => (p.eligiblePaise + p.payablePaise ? <span className="font-medium text-amber-700">{formatINR(p.eligiblePaise + p.payablePaise)}</span> : <span className="text-slate-300">—</span>) },
    { header: 'Paid', numeric: true, hideOnSmall: true, cell: (p) => (p.paidPaise ? formatINR(p.paidPaise) : <span className="text-slate-300">—</span>) },
    {
      header: 'Status',
      cell: (p) =>
        p.active ? (
          <KycBadge status={p.status} />
        ) : (
          <Badge tone="slate" dot>
            Inactive
          </Badge>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Channel partners"
        description={`Brokers who bring buyers. Commission of ${bpsPct(defaultBps)} accrues on the agreement value; TDS under 194H is deducted when it is approved (${TDS_SECTION_393_NOTE}).`}
        actions={
          me && can(me.role, 'partners.manage') ? (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New partner
            </Button>
          ) : undefined
        }
      />
      <ErrorBanner error={summaryQuery.error} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Active partners" icon={Users} tone="blue" loading={!list.data} value={(list.data ?? []).filter((p) => p.active).length} sub={pendingKyc ? `${pendingKyc} awaiting KYC` : 'All KYC verified'} />
        <StatCard label="Accrued" icon={Coins} tone="slate" loading={!summary} value={summary ? compactINR(summary.commission.accruedPaise) : ''} sub="Bookings without agreement" />
        <StatCard label="To approve" icon={ShieldAlert} tone="amber" loading={!summary} value={summary ? compactINR(summary.commission.eligiblePaise) : ''} sub="Agreement executed" />
        <StatCard label="Approved, unpaid" icon={Wallet} tone="violet" loading={!summary} value={summary ? compactINR(summary.commission.payablePaise) : ''} sub={summary ? `${compactINR(summary.commission.paidPaise)} paid so far` : undefined} />
      </div>
      <SegmentedTabs
        className="mb-4"
        label="View"
        value={view}
        onChange={setView}
        tabs={[
          { id: 'partners', label: 'Partners', icon: Handshake },
          { id: 'commissions', label: 'Commission ledger', icon: BadgeCheck },
        ]}
      />
      {view === 'commissions' ? (
        <CommissionLedger />
      ) : (
        <>
          <ErrorBanner error={list.error} />
          <DataTable
            label="Channel partners"
            columns={columns}
            rows={rows}
            rowKey={(p) => p.id}
            loading={list.isPending}
            onRowClick={(p) => void navigate({ to: '/channel-partners/$id', params: { id: p.id } })}
            toolbar={
              <TableToolbar>
                <SearchInput value={q} onChange={setQ} placeholder="Search name, firm, phone or RERA no." label="Search partners" />
              </TableToolbar>
            }
            empty={{ icon: Handshake, title: q ? 'No partners match' : 'No channel partners yet', description: q ? 'Try another search.' : 'Add the brokers you work with; pick them on leads and bookings.' }}
            mobileCard={(p) => (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900">{p.name}</p>
                  <p className="text-label text-slate-500">
                    {p.firmName ?? p.phone} · {p.bookingCount} bookings · {bpsPct(p.commissionBps ?? defaultBps)}
                  </p>
                </div>
                {p.active ? <KycBadge status={p.status} size="sm" /> : <Badge tone="slate" size="sm">Inactive</Badge>}
              </div>
            )}
          />
        </>
      )}
      {creating && <PartnerForm onClose={() => setCreating(false)} onSaved={(p) => void navigate({ to: '/channel-partners/$id', params: { id: p.id } })} />}
    </div>
  );
}
