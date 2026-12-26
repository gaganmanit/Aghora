import { formatINR, JOB_STATUS_LABEL, JOB_STATUSES } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, CalendarClock, ClipboardSignature, Home, IndianRupee, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { DataTable, formatDate, PageHeader, SearchInput, Select, StatCard, TableToolbar, Tabs, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { WorksJobsList, type JobStatusFilter } from '../works/WorksJobsList';
import { BookingStageBadge, Meter, useSalesSummary } from './parts';
import { BOOKINGS_KEY, compactINR, type BookingRow } from './types';

type Tab = 'active' | 'pre' | 'expired' | 'booked' | 'cancelled' | 'all';

/** Bookings: turnkey contracts and unit sales, with what has been demanded and collected. */
export function BookingsPage({ initialKind = '' }: { initialKind?: string } = {}) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('active');
  const [kind, setKind] = useState(initialKind);
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: BOOKINGS_KEY, queryFn: () => api<BookingRow[]>('/api/bookings') });
  const summary = useSalesSummary().data;
  const today = todayIst();
  const expired = (b: BookingRow) => b.stage === 'pre_booking' && !!b.holdUntil && b.holdUntil < today;
  const inTab = (b: BookingRow, t: Tab) =>
    t === 'all'
      ? true
      : t === 'active'
        ? b.stage !== 'cancelled'
        : t === 'pre'
          ? b.stage === 'pre_booking'
          : t === 'expired'
            ? expired(b)
            : t === 'booked'
              ? b.stage === 'booked'
              : b.stage === 'cancelled';
  // Pass 12, 4.8: "Trade works" is the works jobs list by status; "Turnkey houses" leaves them out.
  const kindOf = (b: BookingRow) => (b.works || b.quotationKind === 'works' ? 'works' : b.kind);
  const [jobStatus, setJobStatus] = useState<JobStatusFilter>('');
  const filtered = (list.data ?? []).filter((b) => (!kind || kindOf(b) === kind) && matches(q, b.bookingNo, b.clientName, b.clientPhone, b.unitNo, b.projectCode, b.projectName, b.channelPartnerName));
  const rows = filtered.filter((b) => inTab(b, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((b) => inTab(b, t)).length : undefined);
  const active = (list.data ?? []).filter((b) => b.stage !== 'cancelled');
  const contract = active.reduce((s, b) => s + b.agreementValuePaise, 0);
  const demanded = active.reduce((s, b) => s + b.demandedPaise, 0);
  const received = active.reduce((s, b) => s + b.receivedPaise, 0);

  const columns: Column<BookingRow>[] = [
    {
      header: 'Booking',
      cell: (b) => (
        <div className="min-w-32">
          <Link to="/bookings/$id" params={{ id: b.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
            {b.bookingNo}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">{formatDate(b.bookingDate)}</p>
        </div>
      ),
    },
    {
      header: 'Client',
      cell: (b) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">{b.clientName}</p>
          <p className="mt-0.5 text-label text-slate-500">{b.channelPartnerName ? `via ${b.channelPartnerName}` : (b.clientPhone ?? '—')}</p>
        </div>
      ),
    },
    {
      header: 'What',
      cell: (b) => (
        <div className="min-w-40">
          <p className="flex items-center gap-1.5 text-slate-800">
            {b.kind === 'turnkey' ? <Home className="size-3.5 text-slate-400" aria-hidden="true" /> : <Building2 className="size-3.5 text-slate-400" aria-hidden="true" />}
            {b.kind === 'turnkey'
              ? b.quotationKind === 'works'
                ? 'Trade works'
                : `Turnkey house${b.tier ? `, ${b.tier[0]!.toUpperCase()}${b.tier.slice(1)}` : ''}`
              : `Unit ${b.unitNo} · ${b.unitType}`}
          </p>
          <p className="mt-0.5 truncate text-label text-slate-500">
            {b.projectCode} {b.projectName}
          </p>
        </div>
      ),
    },
    { header: 'Value', numeric: true, cell: (b) => <span className="font-medium text-slate-900">{compactINR(b.agreementValuePaise)}</span> },
    {
      header: 'Collected',
      hideOnSmall: true,
      width: '170px',
      cell: (b) => (
        <div className="w-40">
          <p className="text-label font-medium text-slate-800 tabular-nums">{compactINR(b.receivedPaise)}</p>
          <div className="mt-1">
            <Meter value={b.receivedPaise} total={Math.max(b.demandedPaise, b.receivedPaise)} tone="green" label={`Collected for ${b.bookingNo}`} />
          </div>
          <p className="mt-1 text-label whitespace-nowrap text-slate-400 tabular-nums">{b.demandedPaise ? `of ${compactINR(b.demandedPaise)} demanded` : 'Nothing demanded yet'}</p>
        </div>
      ),
    },
    {
      header: 'Completion due',
      hideOnSmall: true,
      cell: (b) => <span className="whitespace-nowrap text-slate-700 tabular-nums">{b.watchedCompletionOn ? formatDate(b.watchedCompletionOn) : '—'}</span>,
    },
    { header: 'Stage', cell: (b) => <BookingStageBadge stage={b.stage} holdUntil={b.holdUntil} registeredOn={b.registeredOn} /> },
  ];

  return (
    <div>
      {initialKind === 'works' ? (
        <PageHeader title="Works jobs" description="Trade works jobs by status: quoted, billed, received and what is left to collect." />
      ) : (
        <PageHeader title="Bookings" description="Turnkey construction contracts and unit sales: payment plans, demands and collections." />
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Booked this month" icon={ClipboardSignature} tone="blue" loading={!summary} value={summary?.bookings.thisMonth ?? 0} sub={summary ? `${compactINR(summary.bookings.thisMonthValuePaise)} contract value` : undefined} />
        <StatCard
          label="Pre-bookings"
          icon={CalendarClock}
          tone={summary && summary.bookings.expiredHolds > 0 ? 'red' : 'amber'}
          loading={!summary}
          value={summary?.bookings.preBookings ?? 0}
          sub={summary ? (summary.bookings.expiredHolds > 0 ? `${summary.bookings.expiredHolds} hold expired` : 'Awaiting agreement') : undefined}
        />
        <StatCard label="Contract value" icon={ScrollText} tone="violet" loading={!list.data} value={compactINR(contract)} sub={`${active.length} live bookings, before GST`} />
        <StatCard label="Collected" icon={IndianRupee} tone="green" loading={!list.data} value={compactINR(received)} sub={`of ${formatINR(demanded).replace(/\.00$/, '')} demanded`} to="/receivables" />
      </div>
      {kind !== 'works' && (
        <Tabs
          label="Stage"
          className="mb-4"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'active', label: 'Live', count: count('active') },
            { id: 'pre', label: 'Pre-booking', count: count('pre') },
            { id: 'expired', label: 'Hold expired', count: count('expired') },
            { id: 'booked', label: 'Booked', count: count('booked') },
            { id: 'cancelled', label: 'Cancelled', count: count('cancelled') },
            { id: 'all', label: 'All', count: count('all') },
          ]}
        />
      )}
      <ErrorBanner error={list.error} />
      {kind === 'works' ? (
        <div className="space-y-3">
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search client, booking or site" label="Search trade works jobs" />
            <Select aria-label="Kind" wrapperClassName="sm:w-48" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Turnkey and units</option>
              <option value="turnkey">Turnkey houses</option>
              <option value="works">Trade works</option>
              <option value="unit">Unit sales</option>
            </Select>
            <Select aria-label="Job status" wrapperClassName="sm:w-52" value={jobStatus} onChange={(e) => setJobStatus(e.target.value as JobStatusFilter)}>
              <option value="">All but closed</option>
              {JOB_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {JOB_STATUS_LABEL[s]}
                </option>
              ))}
              <option value="all">All, closed too</option>
            </Select>
          </TableToolbar>
          <WorksJobsList status={jobStatus} q={q} />
        </div>
      ) : (
      <DataTable
        label="Bookings"
        columns={columns}
        rows={rows}
        rowKey={(b) => b.id}
        loading={list.isPending}
        pageSize={25}
        onRowClick={(b) => void navigate({ to: '/bookings/$id', params: { id: b.id } })}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search booking, client, unit or partner" label="Search bookings" />
            <Select aria-label="Kind" wrapperClassName="sm:w-48" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Turnkey and units</option>
              <option value="turnkey">Turnkey houses</option>
              <option value="works">Trade works</option>
              <option value="unit">Unit sales</option>
            </Select>
          </TableToolbar>
        }
        empty={
          q || kind || tab !== 'active'
            ? { icon: ClipboardSignature, title: 'No bookings match', description: 'Try another tab or search.' }
            : { icon: ClipboardSignature, title: 'No bookings yet', description: 'Convert a won turnkey lead from its quotation, or book a unit from Units.' }
        }
        mobileCard={(b) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">{b.clientName}</p>
                <p className="mt-0.5 text-label text-slate-500 tabular-nums">
                  {b.bookingNo} · {kindOf(b) === 'works' ? 'Trade works' : b.kind === 'turnkey' ? 'Turnkey' : `Unit ${b.unitNo}`}
                </p>
              </div>
              <BookingStageBadge stage={b.stage} holdUntil={b.holdUntil} registeredOn={b.registeredOn} size="sm" />
            </div>
            <div className="flex items-center justify-between text-label tabular-nums">
              <span className="font-semibold text-slate-900">{compactINR(b.agreementValuePaise)}</span>
              <span className="text-slate-500">
                {compactINR(b.receivedPaise)} of {compactINR(b.demandedPaise)} collected
              </span>
            </div>
            <Meter value={b.receivedPaise} total={Math.max(b.demandedPaise, b.receivedPaise)} tone="green" label={`Collected for ${b.bookingNo}`} />
          </div>
        )}
      />
      )}
    </div>
  );
}

/** Pass 12, 4.10: Works jobs in Sales, the bookings list opened on Trade works. */
export function WorksJobsPage() {
  return <BookingsPage initialKind="works" />;
}
