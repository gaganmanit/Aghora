import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ClipboardList, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useTabParam } from '../../components/charts';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, buttonClass, cn, DataTable, formatDate, formatIstDate, PageHeader, SearchInput, Select, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { IndentForm } from './IndentForm';
import { IndentStatusBadge } from './parts';
import { indentDisplayStatus, INDENT_LISTS_KEY, INDENTS_PATH, type IndentSummary } from './types';

type Tab = '' | 'draft' | 'submitted' | 'approved' | 'ordered' | 'cancelled';

const TAB_OF = (i: IndentSummary): Tab => {
  const s = indentDisplayStatus(i);
  if (s === 'partly_ordered' || s === 'approved') return 'approved';
  return s as Tab;
};

/** Site indents (material requisitions) with status tabs, a project filter and search. */
export function IndentsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>(useTabParam<Tab>(['draft', 'submitted', 'approved', 'ordered', 'cancelled']));
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: [...INDENT_LISTS_KEY, {}], queryFn: () => api<IndentSummary[]>('/api/indents') });
  const projects = useProjects().data ?? [];
  const canCreate = !!me && can(me.role, 'indents.create');
  const today = todayIst();

  const filtered = (list.data ?? []).filter((i) => (!projectId || i.projectId === projectId) && matches(q, i.docNo, i.itemsSummary, i.projectCode, i.projectName));
  const rows = filtered.filter((i) => !tab || TAB_OF(i) === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((i) => TAB_OF(i) === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting approval', count: count('submitted') },
    { id: 'approved' as Tab, label: 'To order', count: count('approved') },
    { id: 'ordered' as Tab, label: 'Ordered', count: count('ordered') },
    { id: 'cancelled' as Tab, label: 'Cancelled', count: count('cancelled') },
  ];
  const late = (i: IndentSummary) => i.requiredBy < today && (i.status === 'submitted' || (i.status === 'posted' && i.orderStatus !== 'ordered'));

  const columns: Column<IndentSummary>[] = [
    {
      header: 'Indent',
      cell: (i) => (
        <Link to="/indents/$id" params={{ id: i.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {i.docNo ?? 'Draft'}
        </Link>
      ),
    },
    { header: 'Site', cell: (i) => <span title={i.projectName} className="font-medium whitespace-nowrap text-slate-700">{i.projectCode}</span> },
    {
      header: 'Items',
      cell: (i) => (
        <span className="line-clamp-1 max-w-[22rem] text-slate-700">
          {i.itemsSummary ?? '—'}
          {i.lineCount > 1 && <span className="text-slate-400"> · {i.lineCount}</span>}
        </span>
      ),
    },
    {
      header: 'Needed by',
      cell: (i) => (
        <span className={cn('whitespace-nowrap tabular-nums', late(i) ? 'font-medium text-red-700' : 'text-slate-700')}>
          {formatDate(i.requiredBy)}
          {late(i) && <span className="ml-1.5 text-label">late</span>}
        </span>
      ),
    },
    { header: 'Raised', hideOnSmall: true, cell: (i) => <span className="whitespace-nowrap text-slate-500 tabular-nums">{formatIstDate(i.createdAt)}</span> },
    { header: 'Status', cell: (i) => <IndentStatusBadge indent={i} /> },
  ];

  const newButton = canCreate && (
    <Link to="/indents/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New indent
    </Link>
  );

  return (
    <div>
      <PageHeader title="Indents" description="Material the sites need. Approved indents become purchase orders." actions={newButton} />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Indents"
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        loading={list.isPending}
        onRowClick={(i) => void navigate({ to: '/indents/$id', params: { id: i.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search indent no., item or site" label="Search indents" />
            {projects.length > 1 && (
              <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            )}
          </TableToolbar>
        }
        empty={
          q || tab || projectId
            ? { icon: ClipboardList, title: 'No indents match', description: 'Try another tab, site or search.' }
            : { icon: ClipboardList, title: 'No indents yet', description: 'Raise an indent when a site needs material.', action: newButton }
        }
        mobileCard={(i) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{i.itemsSummary ?? 'No items'}</p>
              <p className={cn('mt-0.5 truncate text-label', late(i) ? 'text-red-700' : 'text-slate-500')}>
                {i.docNo ?? 'Draft'} · {i.projectCode} · by {formatDate(i.requiredBy)}
              </p>
            </div>
            <IndentStatusBadge indent={i} size="sm" />
          </div>
        )}
      />
    </div>
  );
}

/** /indents/new */
/** Pass 8, 1.6: `/indents/new?projectId=…&itemId=…` starts the form with that site and item. */
export interface NewIndentSearch {
  projectId?: string;
  itemId?: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validateNewIndentSearch(raw: Record<string, unknown>): NewIndentSearch {
  const id = (k: string) => (typeof raw[k] === 'string' && UUID.test(raw[k] as string) ? (raw[k] as string) : undefined);
  return { projectId: id('projectId'), itemId: id('itemId') };
}

export function NewIndentPage() {
  const navigate = useNavigate();
  const start = useSearch({ strict: false }) as NewIndentSearch;
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={INDENTS_PATH}>All indents</BackLink>} title="New indent" description="What the site needs and by when. The manager or owner approves it." />
      <IndentForm start={start} onSaved={(i) => void navigate({ to: '/indents/$id', params: { id: i.id } })} onCancel={() => void navigate({ to: INDENTS_PATH })} />
    </div>
  );
}
