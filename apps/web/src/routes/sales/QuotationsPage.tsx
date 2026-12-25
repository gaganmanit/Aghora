import { can, QUOTE_TIERS } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileSpreadsheet, Tags } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { buttonClass, Checkbox, cn, DataTable, formatDate, PageHeader, SearchInput, TableToolbar, Tabs, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { QuoteStatusBadge, TierChip } from './parts';
import { compactINR, quoteDisplayStatus, QUOTES_KEY, RATE_CARD_PATH, sqft, type QuoteDisplayStatus, type QuoteRow } from './types';

type Tab = '' | 'draft' | 'awaiting' | 'client' | 'accepted' | 'closed';
const TAB_OF: Record<QuoteDisplayStatus, Tab> = {
  draft: 'draft',
  rejected: 'draft',
  submitted: 'awaiting',
  approved: 'client',
  sent: 'client',
  accepted: 'accepted',
  declined: 'closed',
  superseded: 'closed',
  expired: 'closed',
  cancelled: 'closed',
};

/** Quotations: three-tier prices side by side, by status, newest first. */
export function QuotationsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const [older, setOlder] = useState(false);
  const list = useQuery({ queryKey: [...QUOTES_KEY, 'list'], queryFn: () => api<QuoteRow[]>('/api/quotations') });
  const today = todayIst();
  const tabOf = (r: QuoteRow) => TAB_OF[quoteDisplayStatus(r, today)];
  const filtered = (list.data ?? []).filter((r) => (older || r.latest) && matches(q, r.docNo, r.leadName, r.leadNo, r.location));
  const rows = filtered.filter((r) => !tab || tabOf(r) === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((r) => tabOf(r) === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'awaiting' as Tab, label: 'Awaiting approval', count: count('awaiting') },
    { id: 'client' as Tab, label: 'With client', count: count('client') },
    { id: 'accepted' as Tab, label: 'Accepted', count: count('accepted') },
    { id: 'closed' as Tab, label: 'Closed', count: count('closed') },
  ];

  const columns: Column<QuoteRow>[] = [
    {
      header: 'Quotation',
      cell: (r) => (
        <div className="min-w-36">
          <Link to="/quotations/$id" params={{ id: r.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
            {r.docNo ?? <span className="font-normal text-slate-500">Draft</span>}
            {r.version > 1 && <span className="ml-1 text-slate-500">v{r.version}</span>}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">{formatDate(r.quoteDate)}</p>
        </div>
      ),
    },
    {
      header: 'For',
      cell: (r) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{r.leadName}</p>
          <p className="mt-0.5 truncate text-label text-slate-500">
            {r.kind === 'works' ? 'Trade works' : sqft(r.builtUpSqft)}
            {r.location ? ` · ${r.location}` : ''}
          </p>
        </div>
      ),
    },
    ...QUOTE_TIERS.map(
      (t): Column<QuoteRow> => ({
        header: t[0]!.toUpperCase() + t.slice(1),
        numeric: true,
        hideOnSmall: t !== 'smart',
        cell: (r) =>
          // Pass 11, 2b.8: a works quotation has one total, shown in the middle column.
          r.kind === 'works' ? (
            t === 'smart' ? (
              <span className={cn('whitespace-nowrap', r.outcome === 'accepted' ? 'font-semibold text-emerald-700' : 'text-slate-700')}>
                {compactINR(r.worksTotalPaise ?? 0)}
                <span className="block text-micro font-medium text-slate-500">{r.outcome === 'accepted' ? 'Accepted' : 'Trade works'}</span>
              </span>
            ) : (
              <span className="text-slate-300">—</span>
            )
          ) : (
          <span className={cn('whitespace-nowrap', r.acceptedTier === t ? 'font-semibold text-emerald-700' : 'text-slate-700')}>
            {compactINR(r.tiers[t])}
            {r.acceptedTier === t && <span className="block text-micro font-medium">Accepted</span>}
          </span>
          ),
      }),
    ),
    {
      header: 'Discount',
      numeric: true,
      hideOnSmall: true,
      cell: (r) => (r.discountBps > 0 ? <span className="text-amber-700">{(r.discountBps / 100).toFixed(1)}%</span> : <span className="text-slate-300">—</span>),
    },
    {
      header: 'Valid till',
      hideOnSmall: true,
      cell: (r) => <span className={cn('whitespace-nowrap tabular-nums', r.validUntil < today && !r.outcome ? 'text-slate-400 line-through' : 'text-slate-600')}>{formatDate(r.validUntil)}</span>,
    },
    { header: 'Status', cell: (r) => <QuoteStatusBadge quote={r} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Quotations"
        description="Essential, Smart and Premium priced side by side for each client’s house."
        actions={
          <Link to={RATE_CARD_PATH} className={buttonClass({ variant: 'secondary' })}>
            <Tags className="size-4" aria-hidden="true" />
            Rate card
          </Link>
        }
      />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Quotations"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        onRowClick={(r) => void navigate({ to: '/quotations/$id', params: { id: r.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search quotation no., client or area" label="Search quotations" />
            <Checkbox label="Show earlier versions" checked={older} onChange={(e) => setOlder(e.target.checked)} />
          </TableToolbar>
        }
        empty={
          q || tab
            ? { icon: FileSpreadsheet, title: 'No quotations match', description: 'Try another tab or search.' }
            : {
                icon: FileSpreadsheet,
                title: 'No quotations yet',
                description: me && can(me.role, 'quotes.create') ? 'Open a lead and choose New quotation: a whole house in three tiers, or trade works from the rate list.' : undefined,
              }
        }
        mobileCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">{r.leadName}</p>
                <p className="mt-0.5 text-label text-slate-500 tabular-nums">
                  {r.docNo ?? 'Draft'}
                  {r.version > 1 ? ` v${r.version}` : ''} · {r.kind === 'works' ? 'Trade works' : sqft(r.builtUpSqft)}
                </p>
              </div>
              <QuoteStatusBadge quote={r} size="sm" />
            </div>
            {r.kind === 'works' ? (
              <div className={cn('rounded-md border px-2 py-1', r.outcome === 'accepted' ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50/70')}>
                <p className="text-[10px] font-semibold tracking-wide text-slate-500 uppercase">Trade works, incl. GST</p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900 tabular-nums">{compactINR(r.worksTotalPaise ?? 0)}</p>
              </div>
            ) : (
            <div className="grid grid-cols-3 gap-1.5">
              {QUOTE_TIERS.map((t) => (
                <div key={t} className={cn('rounded-md border px-2 py-1', r.acceptedTier === t ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50/70')}>
                  <TierChip tier={t} className="px-1 py-0 text-[10px]" />
                  <p className="mt-0.5 text-sm font-semibold text-slate-900 tabular-nums">{compactINR(r.tiers[t])}</p>
                </div>
              ))}
            </div>
            )}
          </div>
        )}
      />
    </div>
  );
}
