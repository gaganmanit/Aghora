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
import { INVOICE_LISTS_KEY, type InvoiceSummary } from './types';

/** Sales invoices, newest first, filtered by status (server) and project / client (here). */
export function InvoicesPage() {
  const me = useMe().data;
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [partyId, setPartyId] = useState('');
  const list = useQuery({
    queryKey: [...INVOICE_LISTS_KEY, { status }],
    queryFn: () => api<InvoiceSummary[]>(`/api/sales-invoices${status ? `?status=${status}` : ''}`),
  });
  const projectRows = useProjects().data ?? [];
  const projects = byId(projectRows);
  const clients = (useParties().data ?? []).filter((p) => p.type === 'client');
  const rows = (list.data ?? []).filter((i) => (!projectId || i.projectId === projectId) && (!partyId || i.partyId === partyId));

  const columns: Column<InvoiceSummary>[] = [
    { header: 'Date', cell: (i) => i.invoiceDate },
    {
      header: 'Invoice no.',
      cell: (i) => (
        <Link to="/invoices/$id" params={{ id: i.id }} className="font-medium underline">
          {i.docNo ?? 'Draft'}
        </Link>
      ),
    },
    { header: 'Client', cell: (i) => i.partyName },
    { header: 'Project', cell: (i) => (projects.get(i.projectId) ? projectLabel(projects.get(i.projectId)!) : '') },
    { header: 'Total', numeric: true, cell: (i) => (i.totalPaise === undefined ? '' : formatINR(i.totalPaise)) },
    { header: 'Status', cell: (i) => <StatusBadge status={i.status} /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Sales invoices</h1>
        {me && can(me.role, 'bills.create') && (
          <Link to="/invoices/new" className={`${btnPrimary} inline-flex items-center`}>
            New invoice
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
          <span className="mb-1 block text-sm font-medium">Client</span>
          <select className={inputClass} value={partyId} onChange={(e) => setPartyId(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBanner error={list.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={rows} rowKey={(i) => i.id} empty="No invoices match." />}
    </div>
  );
}
