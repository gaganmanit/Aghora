import { formatINR } from '@aghora/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { ErrorBanner } from '../../components/ErrorBanner';
import type { Party } from '../masters/types';
import { LabourTabs } from './LabourTabs';
import { PageHeader } from '../../components/ui/PageHeader';
import type { LabourBalance } from './types';

/** What the company owes each labourer: wages posted, paid, advances, balance. Office roles only. */
export function BalancesPage() {
  const labourers = useQuery({ queryKey: ['parties', 'labour'], queryFn: () => api<Party[]>('/api/parties?type=labour') });
  const people = labourers.data ?? [];
  const balances = useQueries({
    queries: people.map((p) => ({ queryKey: ['labour-balance', p.id], queryFn: () => api<LabourBalance>(`/api/labour/${p.id}/balance`) })),
  });
  const rows = people.map((p, i) => ({ party: p, balance: balances[i]?.data, error: balances[i]?.error }));
  const money = (r: (typeof rows)[number], pick: (b: LabourBalance) => number) => (r.balance ? formatINR(pick(r.balance)) : r.error ? 'Error' : '…');

  const columns: Column<(typeof rows)[number]>[] = [
    { header: 'Labourer', cell: (r) => (r.party.active ? r.party.name : `${r.party.name} (inactive)`) },
    { header: 'Trade', cell: (r) => r.party.trade ?? '' },
    { header: 'Wages posted', numeric: true, cell: (r) => money(r, (b) => b.wagesPostedPaise) },
    { header: 'Paid', numeric: true, cell: (r) => money(r, (b) => b.paidPaise) },
    { header: 'Advances', numeric: true, cell: (r) => money(r, (b) => b.advancesPaise) },
    { header: 'Balance due', numeric: true, cell: (r) => <strong>{money(r, (b) => b.balancePaise)}</strong> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader title="Labour" description="What each labourer has earned, been paid and is owed." tabs={<LabourTabs className="mb-0" />} flush />
      <ErrorBanner error={labourers.error} />
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.party.id} loading={labourers.isPending} empty="No labourers yet." />
    </div>
  );
}
