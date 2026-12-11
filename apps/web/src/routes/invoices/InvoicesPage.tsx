import { can, type DocStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocStatusTabs, matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  buttonClass,
  DataTable,
  formatDate,
  Money,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  TableToolbar,
  type Column,
} from '../../components/ui';
import { byId, useParties, useProjects } from '../../masterData';
import { INVOICE_LISTS_KEY, type InvoiceSummary } from './types';

/** Sales invoices, newest first, with status tabs, project / client filters and search. */
export function InvoicesPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [partyId, setPartyId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: [...INVOICE_LISTS_KEY, {}], queryFn: () => api<InvoiceSummary[]>('/api/sales-invoices') });
  const projectRows = useProjects().data ?? [];
  const projects = byId(projectRows);
  const clients = (useParties().data ?? []).filter((p) => p.type === 'client');
  const canCreate = !!me && can(me.role, 'bills.create');

  const filtered = (list.data ?? []).filter(
    (i) => (!projectId || i.projectId === projectId) && (!partyId || i.partyId === partyId) && matches(q, i.docNo, i.partyName),
  );
  const rows = filtered.filter((i) => !status || i.status === status);
  const filtering = !!(status || projectId || partyId || q);

  const columns: Column<InvoiceSummary>[] = [
    { header: 'Date', cell: (i) => <span className="whitespace-nowrap tabular-nums">{formatDate(i.invoiceDate)}</span>, width: '120px' },
    {
      header: 'Invoice no.',
      cell: (i) => (
        <Link to="/invoices/$id" params={{ id: i.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {i.docNo ?? <span className="text-slate-400 italic">Draft</span>}
        </Link>
      ),
    },
    { header: 'Client', cell: (i) => <span className="line-clamp-1 max-w-[18rem] font-medium text-slate-900">{i.partyName}</span> },
    {
      header: 'Project',
      cell: (i) => {
        const p = projects.get(i.projectId);
        return p ? (
          <span className="whitespace-nowrap">
            <span className="font-medium text-slate-700">{p.code}</span>
            <span className="hidden text-slate-500 xl:inline"> · {p.name}</span>
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        );
      },
    },
    { header: 'Total', numeric: true, cell: (i) => <Money paise={i.totalPaise} className="font-medium" /> },
    { header: 'Status', cell: (i) => <StatusBadge status={i.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Sales invoices"
        description="GST tax invoices raised to clients, by project."
        actions={
          canCreate && (
            <Link to="/invoices/new" className={buttonClass()}>
              <Plus className="size-4" aria-hidden="true" />
              New invoice
            </Link>
          )
        }
      />
      <DocStatusTabs value={status} onChange={setStatus} rows={list.data ? filtered : undefined} />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Sales invoices"
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        loading={list.isPending}
        onRowClick={(i) => void navigate({ to: '/invoices/$id', params: { id: i.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search invoice no. or client" label="Search invoices" />
            <Select aria-label="Project" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {projectRows.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
            <Select aria-label="Client" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">All clients</option>
              {clients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          filtering
            ? { icon: FileText, title: 'No invoices match', description: 'Try a different status, filter or search.' }
            : {
                icon: FileText,
                title: 'No invoices yet',
                description: 'Raise running-account and final bills to your clients.',
                action: canCreate && (
                  <Link to="/invoices/new" className={buttonClass()}>
                    <Plus className="size-4" aria-hidden="true" />
                    New invoice
                  </Link>
                ),
              }
        }
        mobileCard={(i) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{i.partyName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500 tabular-nums">
                {i.docNo ?? 'Draft'} · {formatDate(i.invoiceDate)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Money paise={i.totalPaise} className="text-[15px] font-semibold text-slate-900" />
              <StatusBadge status={i.status} size="sm" />
            </div>
          </div>
        )}
      />
    </div>
  );
}
