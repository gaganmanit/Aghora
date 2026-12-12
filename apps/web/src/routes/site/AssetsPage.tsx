import { can, type AssetCondition } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArchiveX, CalendarClock, Plus, Wrench } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, TabLinks, Tabs, type Column } from '../../components/ui';
import { useSites } from './parts';
import { ASSETS_PATH, listKey, type AssetRow } from './types';

export function AssetTabs() {
  return (
    <TabLinks
      label="Site assets"
      links={[
        { to: ASSETS_PATH, label: 'Register', icon: Wrench, exact: true },
        { to: `${ASSETS_PATH}/write-offs`, label: 'Write-offs', icon: ArchiveX },
      ]}
    />
  );
}

type Tab = '' | 'due' | AssetCondition;

/** Tools and machinery at sites: who holds what, its condition, and when it was last seen. */
export function AssetsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('asset'), queryFn: () => api<AssetRow[]>('/api/assets') });
  const sites = useSites().data ?? [];
  const canAdd = !!me && can(me.role, 'assets.manage');
  const office = me?.role !== 'supervisor';
  const live = (list.data ?? []).filter((a) => (!projectId || a.projectId === projectId) && matches(q, a.tag, a.name, a.custodianName, a.serialNo, a.makeModel));
  const inTab = (a: AssetRow, t: Tab) => (t === 'due' ? a.verificationDue : a.condition === t);
  const rows = live.filter((a) => (tab ? inTab(a, tab) : a.condition !== 'written_off'));
  const count = (t: Tab) => (list.data ? live.filter((a) => inTab(a, t)).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'In use', count: list.data ? live.filter((a) => a.condition !== 'written_off').length : undefined },
    { id: 'due' as Tab, label: 'Check-in due', count: count('due') },
    { id: 'under_repair' as Tab, label: 'Under repair', count: count('under_repair') },
    { id: 'damaged' as Tab, label: 'Damaged', count: count('damaged') },
    { id: 'written_off' as Tab, label: 'Written off', count: count('written_off') },
  ];

  const columns: Column<AssetRow>[] = [
    {
      header: 'Tag',
      cell: (a) => (
        <Link to="/assets/$id" params={{ id: a.id }} className="font-mono text-[13px] font-medium whitespace-nowrap text-slate-900 hover:text-blue-700 hover:underline">
          {a.tag}
        </Link>
      ),
    },
    {
      header: 'Asset',
      cell: (a) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">
            {a.name}
            {a.qty > 1 && <span className="ml-1.5 font-normal text-slate-500">× {a.qty}</span>}
          </p>
          <p className="text-label text-slate-500">{[a.category === 'machinery' ? 'Machinery' : 'Tool', a.makeModel].filter(Boolean).join(' · ')}</p>
        </div>
      ),
    },
    { header: 'Site', cell: (a) => <span className="font-medium whitespace-nowrap text-slate-700">{a.projectCode}</span> },
    { header: 'With', cell: (a) => <span className="text-slate-700">{a.custodianName}</span> },
    {
      header: 'Last seen',
      hideOnSmall: true,
      cell: (a) =>
        a.condition === 'written_off' ? (
          <span className="text-slate-300">—</span>
        ) : (
          <span className="whitespace-nowrap">
            {a.lastVerifiedOn ? formatDate(a.lastVerifiedOn) : <span className="text-slate-400">Never</span>}
            {a.verificationDue && (
              <Badge tone="amber" size="sm" className="ml-2">
                Due
              </Badge>
            )}
          </span>
        ),
    },
    ...(office ? [{ header: 'Book cost', numeric: true, cell: (a: AssetRow) => <Money paise={a.costPaise} muted /> }] : []),
    { header: 'Condition', cell: (a) => <StatusBadge status={a.condition} /> },
  ];

  const newButton = canAdd && (
    <Link to="/assets/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      Add asset
    </Link>
  );

  return (
    <div>
      <PageHeader title="Site assets" description="Tools and machinery by tag: where they are, who holds them and when they were last checked." actions={newButton} tabs={<AssetTabs />} />
      <Tabs label="Condition" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Asset register"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={list.isPending}
        onRowClick={(a) => void navigate({ to: '/assets/$id', params: { id: a.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search tag, name, serial or holder" label="Search assets" />
            {sites.length > 1 && (
              <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {sites.map((p) => (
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
            ? { icon: Wrench, title: 'No assets match', description: 'Try another tab, site or search.' }
            : { icon: Wrench, title: 'No assets registered', description: 'Register tools and machinery with a tag so their custody and condition can be tracked.', action: newButton }
        }
        mobileCard={(a) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">
                {a.name}
                {a.qty > 1 && <span className="font-normal text-slate-500"> × {a.qty}</span>}
              </p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                <span className="font-mono">{a.tag}</span> · {a.projectCode} · {a.custodianName}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <StatusBadge status={a.condition} size="sm" />
              {a.verificationDue && (
                <Badge tone="amber" size="sm">
                  <CalendarClock className="size-3" aria-hidden="true" /> Check-in due
                </Badge>
              )}
            </div>
          </div>
        )}
      />
    </div>
  );
}

