import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Clock3, FileCheck2, Plus, Ruler, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, buttonClass, DataTable, formatDate, PageHeader, SearchInput, Select, StatCard, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { MbForm } from './MbForm';
import { MbStatusBadge, useContractsSummary } from './parts';
import { MB_LISTS_KEY, MEASUREMENTS_PATH, mbDisplayStatus, type MbSummary } from './types';

type Tab = '' | 'draft' | 'submitted' | 'verified_mb' | 'billed';
/** Sheets on a bill still in approval sit under Billed: they cannot go on another bill. */
const TAB_OF = (m: MbSummary): Tab | 'cancelled' => {
  const s = mbDisplayStatus(m);
  return (s === 'in_billing' ? 'billed' : s) as Tab | 'cancelled';
};

/**
 * The measurement book: sheets recorded at site, waiting for verification, verified and
 * waiting to be billed, and billed. Supervisors see their sites' sheets.
 */
export function MeasurementsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: [...MB_LISTS_KEY, {}],
    queryFn: () => api<MbSummary[]>('/api/measurements'),
  });
  const office = !!me && me.role !== 'supervisor';
  const summary = useContractsSummary(office);
  const projects = useProjects().data ?? [];
  const [tab, setTab] = useState<Tab>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const canRecord = !!me && can(me.role, 'mb.record');
  const filtered = (list.data ?? []).filter((m) => (!projectId || m.projectId === projectId) && matches(q, m.docNo, m.woNo, m.woTitle, m.contractorName, m.projectCode, m.summary));
  const rows = filtered.filter((m) => !tab || TAB_OF(m) === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((m) => TAB_OF(m) === t).length : undefined);
  const tabs = [
    {
      id: '' as Tab,
      label: 'All',
      count: list.data ? filtered.length : undefined,
    },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    {
      id: 'submitted' as Tab,
      label: 'Awaiting verification',
      count: count('submitted'),
    },
    {
      id: 'verified_mb' as Tab,
      label: 'Verified',
      count: count('verified_mb'),
    },
    { id: 'billed' as Tab, label: 'Billed', count: count('billed') },
  ];
  const s = summary.data?.measurements;

  const columns: Column<MbSummary>[] = [
    {
      header: 'Date',
      width: '112px',
      cell: (m) => <span className="whitespace-nowrap tabular-nums">{formatDate(m.mbDate)}</span>,
    },
    {
      header: 'Sheet',
      cell: (m) => (
        <div className="max-w-[24rem] min-w-56">
          <Link to="/measurements/$id" params={{ id: m.id }} className="block truncate font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {m.summary ?? 'No rows yet'}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">
            {m.docNo ?? (m.status === 'draft' ? 'Draft' : 'Not numbered yet')} · {m.lineCount} {m.lineCount === 1 ? 'row' : 'rows'}
          </p>
        </div>
      ),
    },
    {
      header: 'Work order',
      cell: (m) => (
        <div className="max-w-[16rem] min-w-40">
          <p className="truncate font-medium text-slate-700">{m.contractorName}</p>
          <p className="truncate text-label text-slate-500 tabular-nums">
            {m.woNo} · {m.projectCode}
          </p>
        </div>
      ),
    },
    {
      header: 'RA bill',
      hideOnSmall: true,
      cell: (m) =>
        m.raBillId && office ? (
          <Link
            to="/ra-bills/$id"
            params={{ id: m.raBillId }}
            className="font-medium whitespace-nowrap text-slate-700 tabular-nums hover:text-blue-700 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {m.raBillNo ?? 'Bill in approval'}
          </Link>
        ) : (
          <span className="text-slate-300">{m.raBillNo ?? '—'}</span>
        ),
    },
    { header: 'Status', cell: (m) => <MbStatusBadge mb={m} /> },
  ];

  const newButton = canRecord && (
    <Link to="/measurements/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      Record measurement
    </Link>
  );

  return (
    <div>
      <PageHeader
        title="Measurement book"
        description={
          office
            ? 'Work measured at site against work orders. Verified sheets are billed on RA bills.'
            : 'Measure the work done against an issued work order, with photos, and send it for verification.'
        }
        actions={newButton}
      />
      {office && (
        <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
          <StatCard
            label="Awaiting verification"
            icon={Clock3}
            tone="amber"
            loading={summary.isPending}
            value={s?.awaitingVerification ?? 0}
            sub={s?.oldestAwaitingDate ? `Oldest from ${formatDate(s.oldestAwaitingDate)}` : 'Nothing waiting'}
          />
          <StatCard label="Verified, not billed" icon={ShieldCheck} tone="blue" loading={summary.isPending} value={s?.verifiedUnbilled ?? 0} sub="Ready for the next RA bill" />
          <StatCard label="Drafts" icon={FileCheck2} tone="slate" loading={summary.isPending} value={s?.drafts ?? 0} sub="Saved, not submitted" className="col-span-2 lg:col-span-1" />
        </div>
      )}
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Measurement sheets"
        columns={columns}
        rows={rows}
        rowKey={(m) => m.id}
        loading={list.isPending}
        onRowClick={(m) => void navigate({ to: '/measurements/$id', params: { id: m.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search sheet, order, contractor or work" label="Search measurements" />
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
                icon: Ruler,
                title: 'No sheets match',
                description: 'Try another tab, site or search.',
              }
            : {
                icon: Ruler,
                title: 'No measurements yet',
                description: 'Record the work done against an issued work order.',
                action: newButton,
              }
        }
        mobileCard={(m) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{m.summary ?? 'No rows yet'}</p>
              <p className="mt-0.5 truncate text-label text-slate-500 tabular-nums">
                {formatDate(m.mbDate)} · {m.contractorName} · {m.projectCode}
              </p>
              <p className="truncate text-label text-slate-500 tabular-nums">
                {m.docNo ?? (m.status === 'draft' ? 'Draft' : 'Not numbered yet')} · {m.lineCount} {m.lineCount === 1 ? 'row' : 'rows'}
              </p>
            </div>
            <MbStatusBadge mb={m} size="sm" />
          </div>
        )}
      />
    </div>
  );
}

/** /measurements/new, optionally ?workOrderId= from the work order's page. */
export function NewMeasurementPage({ workOrderId }: { workOrderId?: string }) {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<BackLink to={MEASUREMENTS_PATH}>Measurement book</BackLink>}
        title="Record measurement"
        description="Measure with the contractor's foreman. The quantity is worked out as you enter the dimensions."
      />
      <MbForm workOrderId={workOrderId} onSaved={(m) => void navigate({ to: '/measurements/$id', params: { id: m.id } })} onCancel={() => void navigate({ to: MEASUREMENTS_PATH })} />
    </div>
  );
}
