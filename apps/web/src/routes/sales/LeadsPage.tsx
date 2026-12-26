import { can, LEAD_SOURCE_LABEL, LEAD_STAGE_LABEL, LEAD_STAGES, OPEN_LEAD_STAGES, TIER_LABEL, type LeadStage } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { BellRing, Building2, CalendarClock, Columns3, FileText, Handshake, Home, List, Plus, Target, UsersRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, cn, DataTable, formatDate, formatDateShort, Money, PageHeader, SearchInput, SegmentedTabs, Select, StatCard, TableToolbar, TabLinks, Tabs, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { LeadForm } from './LeadForm';
import { LEAD_STAGE_TONE, LeadStageBadge, useSalesSummary } from './parts';
import { compactINR, LEADS_KEY, LEADS_PATH, sqft, type LeadRow } from './types';

type Tab = 'open' | LeadStage | 'all';
type View = 'list' | 'board';
const STAGE_TABS: readonly Tab[] = ['open', ...LEAD_STAGES, 'all'];

/** The CRM section's two screens: leads and follow-ups. */
export function CrmTabs() {
  return (
    <TabLinks
      label="CRM"
      links={[
        { to: LEADS_PATH, label: 'Leads', icon: UsersRound, exact: true },
        { to: `${LEADS_PATH}/follow-ups`, label: 'Follow-ups', icon: BellRing },
      ]}
    />
  );
}

const dueTone = (date: string | null, today: string) => (!date ? 'text-slate-400' : date < today ? 'font-medium text-red-700' : date === today ? 'font-medium text-amber-700' : 'text-slate-600');

/** Leads: KPIs, stage tabs or a pipeline board, search, and the new-lead drawer. */
export function LeadsPage() {
  const qc = useQueryClient();
  const session = useMe();
  const me = session.data;
  const [openingAccount] = useState(me?.id);
  const [denied, setDenied] = useState(false);
  const forbidden = !me?.active || me.role === 'supervisor' || !!(openingAccount && openingAccount !== me.id);
  const isDenied = (error: unknown) => error instanceof ApiError && ([401, 403].includes(error.status) || error.code === 'LEAD_OPERATOR_CHANGED');
  const navigate = useNavigate();
  const { tab: param } = useSearch({ strict: false }) as { tab?: unknown };
  const linkedTab = STAGE_TABS.find(stage => stage === param);
  const [selection, setSelection] = useState<{ source: Tab | undefined; tab: Tab }>({ source: linkedTab, tab: linkedTab ?? 'open' });
  // Back and new dashboard links change the stage. Other URL changes keep the user's choice.
  if (selection.source !== linkedTab) setSelection({ source: linkedTab, tab: linkedTab ?? 'open' });
  const { tab } = selection;
  const setTab = (tab: Tab) => setSelection({ source: linkedTab, tab });
  const [view, setView] = useState<View>('list');
  const [path, setPath] = useState('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: LEADS_KEY, queryFn: () => api<LeadRow[]>('/api/leads', { cache: 'no-store' }),
    enabled: !denied && !forbidden, retry: false });
  const hide = denied || (me && forbidden) || isDenied(list.error) || isDenied(session.error);
  useEffect(() => {
    if (hide) {
      setDenied(true);
      qc.removeQueries({ queryKey: LEADS_KEY });
    }
  }, [hide, qc]);
  const summary = useSalesSummary();
  const today = todayIst();
  if (hide || !me) return <ErrorBanner error={new ApiError(403, 'LEADS_UNAVAILABLE', 'Lead access changed. Sign in with an authorised office account to open leads.')} />;
  const canCreate = can(me.role, 'crm.manage');

  const filtered = (list.data ?? []).filter((l) => (!path || l.path === path) && matches(q, l.name, l.phone, l.leadNo, l.location, l.channelPartnerName));
  const inTab = (l: LeadRow, t: Tab) => (t === 'all' ? true : t === 'open' ? OPEN_LEAD_STAGES.includes(l.stage) : l.stage === t);
  const rows = filtered.filter((l) => inTab(l, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((l) => inTab(l, t)).length : undefined);
  const tabs = [
    { id: 'open' as Tab, label: 'Open', count: count('open') },
    ...LEAD_STAGES.map((s) => ({ id: s as Tab, label: LEAD_STAGE_LABEL[s], count: count(s) })),
    { id: 'all' as Tab, label: 'All', count: count('all') },
  ];

  const columns: Column<LeadRow>[] = [
    {
      header: 'Lead',
      cell: (l) => (
        <div className="min-w-40">
          <Link to="/leads/$id" params={{ id: l.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {l.name}
          </Link>
          <p className="mt-0.5 text-label whitespace-nowrap text-slate-500 tabular-nums">
            {l.leadNo} · {l.phone}
          </p>
        </div>
      ),
    },
    {
      header: 'Looking for',
      cell: (l) => (
        <div className="min-w-40">
          <p className="flex items-center gap-1.5 text-slate-800">
            {l.path === 'turnkey' ? <Home className="size-3.5 text-slate-400" aria-hidden="true" /> : <Building2 className="size-3.5 text-slate-400" aria-hidden="true" />}
            {l.path === 'turnkey' ? (l.plotAreaSqft ? `House on ${sqft(l.plotAreaSqft)}` : 'House on own plot') : l.projectName ? `Unit in ${l.projectName}` : 'A unit'}
          </p>
          <p className="mt-0.5 truncate text-label text-slate-500">{[l.location, l.tierInterest && `${TIER_LABEL[l.tierInterest]} tier`].filter(Boolean).join(' · ') || '—'}</p>
        </div>
      ),
    },
    { header: 'Source', hideOnSmall: true, cell: (l) => <span className="whitespace-nowrap text-slate-600">{l.channelPartnerName ? `Partner: ${l.channelPartnerName}` : LEAD_SOURCE_LABEL[l.source]}</span> },
    { header: 'Budget', numeric: true, hideOnSmall: true, cell: (l) => (l.budgetPaise ? <span className="text-slate-700">{compactINR(l.budgetPaise)}</span> : <span className="text-slate-300">—</span>) },
    {
      header: 'Next follow-up',
      cell: (l) => (
        <div>
          {l.nextFollowUp ? (
            <span className={cn('flex items-center gap-1.5 whitespace-nowrap tabular-nums', dueTone(l.nextFollowUp, today))}>
              <CalendarClock className="size-3.5" aria-hidden="true" />
              {l.nextFollowUp < today ? `Overdue · ${formatDateShort(l.nextFollowUp)}` : l.nextFollowUp === today ? 'Today' : formatDate(l.nextFollowUp)}
            </span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
          {l.assignedName && <p className="mt-0.5 text-label whitespace-nowrap text-slate-500">{l.assignedName}</p>}
        </div>
      ),
    },
    { header: 'Stage', cell: (l) => <LeadStageBadge stage={l.stage} /> },
  ];

  const s = summary.data;
  const newButton = canCreate && (
    <Button icon={Plus} onClick={() => setCreating(true)}>
      New lead
    </Button>
  );

  return (
    <div>
      <PageHeader title="Leads" description="Everyone who asked about a house or a unit, from first call to booking." actions={newButton} />
      <CrmTabs />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Open leads" icon={Target} tone="blue" loading={!s} value={s?.leads.open ?? 0} sub={s ? `${s.leads.byStage.new} new · ${s.leads.byStage.site_visit} after site visit` : undefined} />
        <StatCard
          label="Follow-ups overdue"
          icon={BellRing}
          tone={s && s.followUps.overdue > 0 ? 'red' : 'slate'}
          loading={!s}
          value={s?.followUps.overdue ?? 0}
          sub={s ? `${s.followUps.dueToday} due today` : undefined}
          to={`${LEADS_PATH}/follow-ups`}
        />
        <StatCard
          label="Quotes with clients"
          icon={FileText}
          tone="amber"
          loading={!s}
          value={s ? compactINR(s.quotes.sentOpenValuePaise) : ''}
          sub={s ? `Smart estimate · ${s.quotes.sentOpen} open · ${s.quotes.awaitingApproval} awaiting approval` : undefined}
          to="/quotations"
        />
        <StatCard
          label="Conversion"
          icon={Handshake}
          tone="green"
          loading={!s}
          value={s?.conversionBps == null ? '—' : `${Math.round(s.conversionBps / 100)}%`}
          sub={s ? `${s.leads.byStage.won} won · ${s.leads.byStage.lost} lost` : undefined}
        />
      </div>
      <ErrorBanner error={list.error} />

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        {view === 'list' ? <Tabs label="Stage" tabs={tabs} value={tab} onChange={setTab} className="mb-0 min-w-0 basis-full lg:basis-0 lg:flex-1" /> : <div className="flex-1" />}
        <SegmentedTabs
          label="View"
          value={view}
          onChange={setView}
          tabs={[
            { id: 'list', label: 'List', icon: List },
            { id: 'board', label: 'Pipeline', icon: Columns3 },
          ]}
        />
      </div>

      {view === 'list' ? (
        <DataTable
          label="Leads"
          columns={columns}
          rows={rows}
          rowKey={(l) => l.id}
          loading={list.isPending}
          onRowClick={(l) => void navigate({ to: '/leads/$id', params: { id: l.id } })}
          pageSize={25}
          toolbar={
            <TableToolbar>
              <SearchInput value={q} onChange={setQ} placeholder="Search name, phone, lead no. or area" label="Search leads" />
              <Select aria-label="Interest" wrapperClassName="min-w-0 flex-1 sm:w-48 sm:flex-none" value={path} onChange={(e) => setPath(e.target.value)}>
                <option value="">Houses and units</option>
                <option value="turnkey">Houses (own plot)</option>
                <option value="unit">Units</option>
              </Select>
            </TableToolbar>
          }
          empty={
            q || path || tab !== 'open'
              ? { icon: UsersRound, title: 'No leads match', description: 'Try another stage, filter or search.' }
              : { icon: UsersRound, title: 'No open leads', description: 'Add enquiries from calls, walk-ins and partners to start the pipeline.', action: newButton }
          }
          mobileCard={(l) => (
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-medium text-slate-900">{l.name}</p>
                  <p className="mt-0.5 truncate text-label text-slate-500">
                    {l.phone} · {l.path === 'turnkey' ? 'House' : (l.projectCode ?? 'Unit')}
                    {l.location ? ` · ${l.location}` : ''}
                  </p>
                </div>
                <LeadStageBadge stage={l.stage} size="sm" />
              </div>
              {l.nextFollowUp && (
                <p className={cn('flex items-center gap-1.5 text-label tabular-nums', dueTone(l.nextFollowUp, today))}>
                  <CalendarClock className="size-3.5" aria-hidden="true" />
                  {l.nextFollowUp < today ? 'Follow-up overdue since ' : 'Follow-up '}
                  {formatDate(l.nextFollowUp)}
                </p>
              )}
            </div>
          )}
        />
      ) : (
        <Board leads={filtered} loading={list.isPending} />
      )}

      {creating && canCreate && <LeadForm existingLeads={list.data} readFailed={list.isError}
        checkSaved={async () => (await list.refetch()).isSuccess} onDenied={() => setDenied(true)}
        onClose={() => setCreating(false)} onSaved={(l) => void navigate({ to: '/leads/$id', params: { id: l.id } })} />}
    </div>
  );
}

const BOARD_DOT: Record<string, string> = { blue: 'bg-blue-500', slate: 'bg-slate-400', violet: 'bg-violet-500', amber: 'bg-amber-500', green: 'bg-emerald-500', red: 'bg-red-500' };

/** Open stages as columns, each lead a card; won and lost close the board on the right. */
function Board({ leads, loading }: { leads: LeadRow[]; loading: boolean }) {
  const today = todayIst();
  const stages: LeadStage[] = [...OPEN_LEAD_STAGES, 'won'];
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
      <div className="grid min-w-[1100px] grid-cols-6 gap-3">
        {stages.map((stage) => {
          const col = leads.filter((l) => l.stage === stage);
          const budget = col.reduce((s, l) => s + (l.budgetPaise ?? 0), 0);
          return (
            <section key={stage} aria-label={LEAD_STAGE_LABEL[stage]} className="flex min-h-64 flex-col rounded-xl border border-slate-200 bg-slate-100/60">
              <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
                <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                  <span aria-hidden="true" className={cn('size-2 rounded-full', BOARD_DOT[LEAD_STAGE_TONE[stage]])} />
                  {LEAD_STAGE_LABEL[stage]}
                  <span className="rounded-full bg-white px-1.5 text-micro font-semibold text-slate-500 tabular-nums ring-1 ring-slate-200">{col.length}</span>
                </span>
                {budget > 0 && <span className="text-micro text-slate-500 tabular-nums">{compactINR(budget)}</span>}
              </header>
              <ul className="flex-1 space-y-2 px-2 pb-2">
                {loading && <li className="h-20 animate-pulse rounded-lg bg-white/70" />}
                {col.map((l) => (
                  <li key={l.id}>
                    <Link to="/leads/$id" params={{ id: l.id }} className="block rounded-lg border border-slate-200 bg-white p-3 shadow-xs transition-[border-color,box-shadow] hover:border-blue-300 hover:shadow-sm">
                      <p className="truncate text-sm font-medium text-slate-900">{l.name}</p>
                      <p className="mt-0.5 truncate text-label text-slate-500">
                        {l.path === 'turnkey' ? (l.plotAreaSqft ? sqft(l.plotAreaSqft) : 'House') : (l.projectCode ?? 'Unit')}
                        {l.tierInterest ? ` · ${TIER_LABEL[l.tierInterest]}` : ''}
                      </p>
                      <div className="mt-2 flex items-center justify-between gap-2 text-micro">
                        {l.budgetPaise ? <Money paise={l.budgetPaise} className="font-medium text-slate-700" /> : <span className="text-slate-400">No budget</span>}
                        {l.nextFollowUp && <span className={cn('tabular-nums', dueTone(l.nextFollowUp, today))}>{formatDateShort(l.nextFollowUp)}</span>}
                      </div>
                    </Link>
                  </li>
                ))}
                {!loading && col.length === 0 && <li className="rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-label text-slate-400">No leads</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
