import { formatINR } from '@aghora/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Banknote, HandCoins, Scale, Wallet } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Avatar, Badge, Callout, DataTable, FootCell, formatRupees, PageHeader, StatCard, type Column } from '../../components/ui';
import type { Party } from '../masters/types';
import { LabourTabs } from './LabourTabs';
import type { LabourBalance } from './types';

type Row = { party: Party; balance?: LabourBalance; error?: unknown };

/** What the company owes each labourer: wages posted, paid, advances, balance. Office roles only. */
export function BalancesPage() {
  const labourers = useQuery({ queryKey: ['parties', 'labour'], queryFn: () => api<Party[]>('/api/parties?type=labour') });
  const people = labourers.data ?? [];
  const balances = useQueries({
    queries: people.map((p) => ({ queryKey: ['labour-balance', p.id], queryFn: () => api<LabourBalance>(`/api/labour/${p.id}/balance`) })),
  });
  const rows: Row[] = people.map((p, i) => ({ party: p, balance: balances[i]?.data, error: balances[i]?.error }));
  const money = (r: Row, pick: (b: LabourBalance) => number) => (r.balance ? formatINR(pick(r.balance)) : r.error ? 'Error' : '…');
  const cell = (r: Row, pick: (b: LabourBalance) => number) => (
    <span className={r.balance && pick(r.balance) === 0 ? 'text-slate-400' : undefined}>{money(r, pick)}</span>
  );
  const loaded = rows.length > 0 && rows.every((r) => r.balance);
  const total = (pick: (b: LabourBalance) => number) => rows.reduce((s, r) => s + (r.balance ? pick(r.balance) : 0), 0);

  const columns: Column<Row>[] = [
    {
      header: 'Labourer',
      cell: (r) => (
        <div className="flex items-center gap-3">
          <Avatar name={r.party.name} />
          <div className="min-w-0">
            <p className="font-medium text-slate-900">
              {r.party.name}
              {!r.party.active && (
                <Badge size="sm" className="ml-2 align-middle">
                  Inactive
                </Badge>
              )}
            </p>
            {r.party.trade && <p className="text-label text-slate-500">{r.party.trade}</p>}
          </div>
        </div>
      ),
    },
    { header: 'Wages posted', numeric: true, cell: (r) => cell(r, (b) => b.wagesPostedPaise) },
    { header: 'Paid', numeric: true, cell: (r) => cell(r, (b) => b.paidPaise) },
    { header: 'Advances', numeric: true, cell: (r) => cell(r, (b) => b.advancesPaise) },
    {
      header: 'Balance due',
      numeric: true,
      cell: (r) => (
        <strong className={r.balance && r.balance.balancePaise < 0 ? 'text-amber-700' : r.balance?.balancePaise === 0 ? 'font-normal text-slate-400' : 'text-slate-900'}>{money(r, (b) => b.balancePaise)}</strong>
      ),
    },
  ];

  return (
    <div className="space-y-4 md:space-y-5">
      <PageHeader title="Labour" description="What each labourer has earned, been paid and is owed." tabs={<LabourTabs className="mb-0" />} flush />
      <ErrorBanner error={labourers.error} />
      {/* Pass 10, 3.8 (research L2): the time limits the wages_unpaid alert follows. */}
      <Callout tone="info">
        Pay a weekly or fortnightly sheet within two days of its last day, a monthly one by the 7th of the next month, and a labourer who leaves within two working days. Code on Wages 2019, section 17. CA to confirm.
      </Callout>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <StatCard label="Wages posted" icon={Banknote} tone="violet" loading={!loaded && rows.length > 0} value={formatRupees(total((b) => b.wagesPostedPaise))} sub="On posted wage sheets" />
        <StatCard label="Paid" icon={Wallet} tone="green" loading={!loaded && rows.length > 0} value={formatRupees(total((b) => b.paidPaise))} sub="Wage payments" />
        <StatCard label="Advances" icon={HandCoins} tone="amber" loading={!loaded && rows.length > 0} value={formatRupees(total((b) => b.advancesPaise))} sub="Not yet recovered" />
        <StatCard label="Balance due" icon={Scale} tone="blue" loading={!loaded && rows.length > 0} value={formatRupees(total((b) => b.balancePaise))} sub={`To ${rows.filter((r) => (r.balance?.balancePaise ?? 0) > 0).length} labourers`} />
      </div>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.party.id}
        loading={labourers.isPending}
        empty={{ icon: Scale, title: 'No labourers yet.', description: 'Add labourers under Masters to track their wages and advances.' }}
        foot={
          loaded ? (
            <tr>
              <FootCell>Total</FootCell>
              <FootCell numeric>{formatINR(total((b) => b.wagesPostedPaise))}</FootCell>
              <FootCell numeric>{formatINR(total((b) => b.paidPaise))}</FootCell>
              <FootCell numeric>{formatINR(total((b) => b.advancesPaise))}</FootCell>
              <FootCell numeric>{formatINR(total((b) => b.balancePaise))}</FootCell>
            </tr>
          ) : undefined
        }
        mobileCard={(r) => (
          <div className="flex items-center gap-3">
            <Avatar name={r.party.name} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-slate-900">{r.party.name}</p>
              <p className="text-label text-slate-500 tabular-nums">
                Posted {money(r, (b) => b.wagesPostedPaise)} · Paid {money(r, (b) => b.paidPaise)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-micro tracking-wide text-slate-500 uppercase">Due</p>
              <p className="font-semibold text-slate-900 tabular-nums">{money(r, (b) => b.balancePaise)}</p>
            </div>
          </div>
        )}
      />
    </div>
  );
}
