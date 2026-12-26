import { can, type AssetCondition } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArchiveX, CalendarClock, Plus, Truck, Wrench } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, buttonClass, cn, DataTable, formatDate, formatRupees, Money, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, TabLinks, Tabs, type Column } from '../../components/ui';
import { billedText, CorrectHireDialog, HIRES_KEY, HireForm, LinkHireBillDialog, OffHireDialog, type HireRow } from './HireForm';
import { HireMeterForm } from './HireMeterForm';
import { useSites } from './parts';
import { ASSETS_PATH, listKey, type AssetRow } from './types';
import { todayIst } from '../../workflow';

export function AssetTabs() {
  return (
    <TabLinks
      label="Site assets"
      links={[
        { to: ASSETS_PATH, label: 'Register', icon: Wrench, exact: true },
        { to: `${ASSETS_PATH}/write-offs`, label: 'Write-offs', icon: ArchiveX },
        { to: `${ASSETS_PATH}/hired`, label: 'Hired', icon: Truck },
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


const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * Machinery and shuttering on hire at the sites: who supplied it, since when, and whether it has
 * gone back. The office also sees the rate and the charge so far, to check the hire bill.
 */
export function HiredPage() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const [projectId, setProjectId] = useState('');
  const [open, setOpen] = useState<'on' | 'all'>('on');
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState<HireRow | null>(null);
  const [correcting, setCorrecting] = useState<HireRow | null>(null);
  const [linking, setLinking] = useState<HireRow | null>(null);
  // Pass 13, 1.4: the day's meter reading or trips on a hire by the hour or trip.
  const [metering, setMetering] = useState<HireRow | null>(null);
  const corrector = me?.role === 'owner' || me?.role === 'manager';
  const list = useQuery({ queryKey: HIRES_KEY, queryFn: () => api<HireRow[]>('/api/equipment-hires'), refetchOnWindowFocus: 'always' });
  const sites = useSites().data ?? [];
  const rows = (list.data ?? []).filter((h) => (!projectId || h.projectId === projectId) && (open === 'all' || !h.offHire));
  const offButton = (h: HireRow) => (
    <div className="flex flex-wrap justify-end gap-1.5">
      {h.meterKind && (
        <Button size="sm" variant="secondary" aria-label={`Meter: ${h.description}`} onClick={() => setMetering(h)}>
          Meter
        </Button>
      )}
      {!h.offHire && (
        <Button size="sm" variant="secondary" aria-label={`Off hire: ${h.description}`} onClick={() => setClosing(h)}>
          Off hire
        </Button>
      )}
      {corrector && (
        <Button size="sm" variant="ghost" aria-label={`Correct: ${h.description}`} onClick={() => setCorrecting(h)}>
          {h.rateMissing ? 'Enter rate' : 'Correct'}
        </Button>
      )}
      {office && (
        <Button size="sm" variant="ghost" aria-label={`Link bill: ${h.description}`} onClick={() => setLinking(h)}>
          Link bill
        </Button>
      )}
    </div>
  );
  const columns: Column<HireRow>[] = [
    {
      header: 'Equipment',
      cell: (h) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">
            {h.description}
            {Number(h.qty) !== 1 && <span className="ml-1.5 font-normal text-slate-500">× {Number(h.qty)}</span>}
          </p>
          <p className="text-label text-slate-500">{h.partyName}</p>
        </div>
      ),
    },
    { header: 'Site', cell: (h) => <span className="font-medium whitespace-nowrap text-slate-700">{h.projectCode}</span> },
    { header: 'On hire', cell: (h) => <span className="whitespace-nowrap">{formatDate(h.onHire)}</span> },
    {
      header: 'Off hire',
      cell: (h) => (h.offHire ? <span className="whitespace-nowrap">{formatDate(h.offHire)}</span> : <Badge tone="amber">Still on hire</Badge>),
    },
    { header: 'Expected back', cell: (h) => <ExpectedBack hire={h} /> },
    { header: 'Days', numeric: true, cell: (h) => days(h.daysOnHire) },
    { header: 'Used', numeric: true, cell: (h) => usedText(h) ?? <span className="text-slate-400">—</span> },
    ...(office
      ? [
          { header: 'Rate', numeric: true, cell: (h: HireRow) => (h.ratePaise ? `${formatRupees(h.ratePaise)}/${h.ratePer}` : <Badge tone="amber">Rate to enter</Badge>) },
          { header: 'Expected charge', numeric: true, cell: (h: HireRow) => (h.chargePaise == null ? '—' : <Money paise={h.chargePaise} />) },
          {
            header: 'Billed',
            cell: (h: HireRow) => {
              const text = billedText(h);
              return text ? <span className={(h.differencePaise ?? 0) > 0 ? 'font-medium text-amber-800' : 'text-slate-700'}>{text}</span> : <span className="text-slate-400">No bill linked</span>;
            },
          },
        ]
      : []),
    { header: 'Action', srOnlyHeader: true, cell: (h) => offButton(h) },
  ];
  const addButton = (
    <Button icon={Plus} onClick={() => setAdding(true)}>
      Add hire
    </Button>
  );
  return (
    <div>
      <PageHeader title="Site assets" description="Machinery and shuttering on hire: mark each off hire the day it goes back, so it stops costing money." actions={addButton} tabs={<AssetTabs />} />
      <Tabs
        label="Hire status"
        tabs={[
          { id: 'on' as const, label: 'On hire', count: list.data ? (list.data ?? []).filter((h) => !h.offHire && (!projectId || h.projectId === projectId)).length : undefined },
          { id: 'all' as const, label: 'All' },
        ]}
        value={open}
        onChange={setOpen}
        className="mb-4"
      />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Hired equipment"
        columns={columns}
        rows={rows}
        rowKey={(h) => h.id}
        loading={list.isPending}
        pageSize={25}
        toolbar={
          sites.length > 1 && (
            <TableToolbar>
              <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            </TableToolbar>
          )
        }
        empty={{ icon: Truck, title: open === 'on' ? 'Nothing on hire' : 'No hires recorded', description: 'Record a JCB, mixer or shuttering the day it comes to site.', action: addButton }}
        mobileCard={(h) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[15px] font-medium text-slate-900">
                {h.description}
                {Number(h.qty) !== 1 && <span className="font-normal text-slate-500"> × {Number(h.qty)}</span>}
              </p>
              <p className="mt-0.5 text-label text-slate-500">
                {h.partyName} · {h.projectCode}
              </p>
              <p className="mt-0.5 text-label text-slate-500">
                {formatDate(h.onHire)} to {h.offHire ? formatDate(h.offHire) : 'today'} · {days(h.daysOnHire)}
                {usedText(h) && ` · ${usedText(h)}`}
                {office && h.chargePaise != null && ` · ${formatRupees(h.chargePaise)}`}
                {office && h.rateMissing && ' · Rate to enter'}
              </p>
              {!h.offHire && h.expectedOffHire && <p className="mt-0.5 text-label"><ExpectedBack hire={h} /></p>}
              {office && billedText(h) && <p className={(h.differencePaise ?? 0) > 0 ? 'mt-0.5 text-label font-medium text-amber-800' : 'mt-0.5 text-label text-slate-600'}>{billedText(h)}</p>}
            </div>
            <div className="shrink-0">
              {h.offHire && <Badge size="sm">Off hire</Badge>}
              {(!h.offHire || corrector) && offButton(h)}
            </div>
          </div>
        )}
      />
      {adding && <HireForm projectId={projectId || undefined} onClose={() => setAdding(false)} />}
      {closing && <OffHireDialog hire={closing} onClose={() => setClosing(null)} />}
      {correcting && <CorrectHireDialog hire={correcting} onClose={() => setCorrecting(null)} />}
      {linking && <LinkHireBillDialog hire={linking} onClose={() => setLinking(null)} />}
      {metering && <HireMeterForm hire={(list.data ?? []).find((h) => h.id === metering.id) ?? metering} onClose={() => setMetering(null)} />}
    </div>
  );
}

/** Pass 10, 3.2: "Expected back 15 Feb 2027", and how many days past it a hire still on is. */
/** Pass 13, 1.4: hours on the meter or trips, for a hire charged that way. */
function usedText(h: HireRow): string | null {
  if (h.hoursRecorded != null) return `${h.hoursRecorded.replace(/\.0$/, '')} h`;
  if (h.tripsRecorded != null) return `${h.tripsRecorded} ${h.tripsRecorded === 1 ? 'trip' : 'trips'}`;
  return null;
}

function ExpectedBack({ hire }: { hire: HireRow }) {
  if (!hire.expectedOffHire) return <span className="text-slate-400">—</span>;
  const over = !hire.offHire ? Math.round((Date.parse(`${todayIst()}T00:00:00Z`) - Date.parse(`${hire.expectedOffHire}T00:00:00Z`)) / 86_400_000) : 0;
  return (
    <span className={cn('whitespace-nowrap', over > 0 ? 'font-medium text-amber-800' : 'text-slate-600')}>
      Expected back {formatDate(hire.expectedOffHire)}
      {over > 0 && ` · ${over} ${over === 1 ? 'day' : 'days'} over`}
    </span>
  );
}
