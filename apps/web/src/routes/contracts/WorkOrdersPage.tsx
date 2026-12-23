import { can, CONTRACT_MODEL_LABEL } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileSignature, Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, Select, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { ProgressBar } from '../purchase/parts';
import { WoStatusBadge } from './parts';
import { WO_LISTS_KEY, WORK_ORDERS_PATH, woDisplayStatus, type WoSummary } from './types';
import { WoForm } from './WoForm';

type Tab = '' | 'draft' | 'awaiting' | 'issued' | 'closed';
const TAB_OF = (w: WoSummary): Tab => {
  const s = woDisplayStatus(w);
  if (s === 'submitted' || s === 'verified') return 'awaiting';
  if (s === 'cancelled' || s === 'closed') return 'closed';
  return s as Tab;
};

/** Work orders to contractors: drafts, those awaiting approval, issued (open) and closed. */
export function WorkOrdersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: [...WO_LISTS_KEY, {}],
    queryFn: () => api<WoSummary[]>('/api/work-orders'),
  });
  const projects = useProjects().data ?? [];
  const office = me?.role !== 'supervisor';
  const [tab, setTab] = useState<Tab>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const canCreate = !!me && can(me.role, 'contracts.manage');
  const filtered = (list.data ?? []).filter((w) => (!projectId || w.projectId === projectId) && matches(q, w.docNo, w.title, w.contractorName, w.projectCode));
  const rows = filtered.filter((w) => !tab || TAB_OF(w) === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((w) => TAB_OF(w) === t).length : undefined);
  const tabs = [
    {
      id: '' as Tab,
      label: 'All',
      count: list.data ? filtered.length : undefined,
    },
    ...(office
      ? [
          { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
          {
            id: 'awaiting' as Tab,
            label: 'Awaiting approval',
            count: count('awaiting'),
          },
        ]
      : []),
    { id: 'issued' as Tab, label: 'Open', count: count('issued') },
    { id: 'closed' as Tab, label: 'Closed', count: count('closed') },
  ];

  const columns: Column<WoSummary>[] = [
    {
      header: 'Date',
      width: '112px',
      cell: (w) => <span className="whitespace-nowrap tabular-nums">{formatDate(w.woDate)}</span>,
    },
    {
      header: 'Work order',
      cell: (w) => (
        <div className="max-w-[22rem] min-w-56">
          <Link to="/work-orders/$id" params={{ id: w.id }} className="block truncate font-medium text-slate-900 hover:text-blue-700 hover:underline" title={w.title}>
            {w.title}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">
            {w.docNo ?? 'Not issued'} · {CONTRACT_MODEL_LABEL[w.contractModel]}
          </p>
        </div>
      ),
    },
    {
      header: 'Contractor',
      cell: (w) => <span className="block max-w-[14rem] min-w-36 truncate font-medium text-slate-700">{w.contractorName}</span>,
    },
    {
      header: 'Site',
      hideOnSmall: true,
      cell: (w) => (
        <span title={w.projectName} className="font-medium text-slate-700">
          {w.projectCode}
        </span>
      ),
    },
    {
      header: 'Measured',
      cell: (w) =>
        w.status === 'posted' && w.measuredPct !== undefined ? (
          <div className="flex w-28 items-center gap-2">
            <ProgressBar pct={w.measuredPct} label={`${w.title} measured`} />
            <span className="w-9 shrink-0 text-right text-label text-slate-500 tabular-nums">{w.measuredPct}%</span>
          </div>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    ...(office
      ? [
          {
            header: 'Value',
            numeric: true,
            cell: (w: WoSummary) => <Money paise={w.valuePaise ?? 0} className="font-medium" />,
          },
          {
            header: 'Billed',
            numeric: true,
            hideOnSmall: true,
            cell: (w: WoSummary) => <Money paise={w.billedGrossPaise ?? 0} muted={!w.billedGrossPaise} />,
          },
        ]
      : []),
    { header: 'Status', cell: (w) => <WoStatusBadge wo={w} /> },
  ];

  const newButton = (office || canCreate) && (
    <>
      {office && (
        <Link to="/retention-held" className={buttonClass({ variant: 'secondary' })}>
          <ShieldCheck className="size-4" aria-hidden="true" />
          Retention held
        </Link>
      )}
      {canCreate && (
        <Link to="/work-orders/new" className={buttonClass()}>
          <Plus className="size-4" aria-hidden="true" />
          New work order
        </Link>
      )}
    </>
  );

  return (
    <div>
      <PageHeader
        title="Work orders"
        description={office ? 'Orders to contractors: scope from their rate card, retention, advance and milestones.' : 'Issued orders on your sites. Record measurements against them.'}
        actions={newButton}
      />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Work orders"
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        loading={list.isPending}
        onRowClick={(w) => void navigate({ to: '/work-orders/$id', params: { id: w.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search order, title, contractor or site" label="Search work orders" />
            <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          q || tab || projectId
            ? {
                icon: FileSignature,
                title: 'No work orders match',
                description: 'Try another tab, site or search.',
              }
            : {
                icon: FileSignature,
                title: 'No work orders yet',
                description: office ? 'Raise one from a contractor’s rate card.' : 'The office has not issued an order on your sites yet.',
                action: newButton,
              }
        }
        mobileCard={(w) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">{w.title}</p>
                <p className="mt-0.5 truncate text-label text-slate-500">
                  {w.contractorName} · {w.projectCode} · {w.docNo ?? 'Not issued'}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                {office && <Money paise={w.valuePaise ?? 0} className="text-[15px] font-semibold text-slate-900" />}
                <WoStatusBadge wo={w} size="sm" />
              </div>
            </div>
            {w.status === 'posted' && w.measuredPct !== undefined && <ProgressBar pct={w.measuredPct} label={`${w.title} measured`} />}
          </div>
        )}
      />
    </div>
  );
}

/** /work-orders/new, optionally ?contractorId= from the contractor's page. */
export function NewWorkOrderPage({ contractorId }: { contractorId?: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={WORK_ORDERS_PATH}>All work orders</BackLink>}
        title="New work order"
        description="Scope and rates come from the contractor's rate card. The order is issued when the owner approves it."
      />
      <WoForm contractorId={contractorId} onSaved={(w) => void navigate({ to: '/work-orders/$id', params: { id: w.id } })} onCancel={() => void navigate({ to: WORK_ORDERS_PATH })} />
    </div>
  );
}
