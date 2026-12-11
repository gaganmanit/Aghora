import { can, DOC_STATUSES, formatINR, type DocStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DataTable, type Column } from '../../components/DataTable';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnPrimary, inputClass } from '../../components/ui';
import { byId, projectLabel, useParties, useProjects } from '../../masterData';
import { BILL_LISTS_KEY, type BillSummary } from './types';

const money = (p: number | undefined) => (p === undefined ? '' : formatINR(p));

/** Purchase bills, newest first, filtered by status (server) and project / supplier (here). */
export function BillsPage() {
  const me = useMe().data;
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [partyId, setPartyId] = useState('');
  const list = useQuery({
    queryKey: [...BILL_LISTS_KEY, { status }],
    queryFn: () => api<BillSummary[]>(`/api/purchase-bills${status ? `?status=${status}` : ''}`),
  });
  const projectRows = useProjects().data ?? [];
  const projects = byId(projectRows);
  const suppliers = (useParties().data ?? []).filter((p) => p.type === 'vendor' || p.type === 'contractor');
  const rows = (list.data ?? []).filter((b) => (!projectId || b.projectId === projectId) && (!partyId || b.partyId === partyId));

  const columns: Column<BillSummary>[] = [
    { header: 'Bill date', cell: (b) => b.billDate },
    {
      header: 'Bill no.',
      cell: (b) => (
        <Link to="/bills/$id" params={{ id: b.id }} className="font-medium underline">
          {b.billNo}
        </Link>
      ),
    },
    { header: 'Supplier', cell: (b) => b.partyName },
    { header: 'Project', cell: (b) => (b.projectId && projects.get(b.projectId) ? projectLabel(projects.get(b.projectId)!) : '') },
    { header: 'Entry', cell: (b) => b.docNo ?? '' },
    { header: 'Total', numeric: true, cell: (b) => money(b.totalPaise) },
    { header: 'Payable', numeric: true, cell: (b) => money(b.payablePaise) },
    { header: 'Status', cell: (b) => <StatusBadge status={b.status} /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Purchase bills</h1>
        {me && can(me.role, 'bills.create') && (
          <Link to="/bills/new" className={`${btnPrimary} inline-flex items-center`}>
            New bill
          </Link>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-3 md:max-w-3xl">
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Status</span>
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value as DocStatus | '')}>
            <option value="">All statuses</option>
            {DOC_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s[0]!.toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Project</span>
          <select className={inputClass} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">All projects</option>
            {projectRows.map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Supplier</span>
          <select className={inputClass} value={partyId} onChange={(e) => setPartyId(e.target.value)}>
            <option value="">All suppliers</option>
            {suppliers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBanner error={list.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={rows} rowKey={(b) => b.id} empty="No bills match." />}
    </div>
  );
}
