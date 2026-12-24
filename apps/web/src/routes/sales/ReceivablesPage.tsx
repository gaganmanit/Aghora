import { AGING_BUCKETS, AGING_LABEL, CLIENT_DEBTORS_ACCOUNT, formatINR, type AgingBucket } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BookOpenText, CalendarDays, HandCoins, Hourglass, IndianRupee, ReceiptIndianRupee, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { cn, DataTable, FootCell, formatDate, Input, PageHeader, SearchInput, StatCard, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { fyStart } from '../reports/params';
import { todayIst } from '../../workflow';
import { compactINR, RECEIVABLES_KEY, type AgingRow, type Receivables } from './types';
import { RemindButton } from './ClientStatement';
import { ReadyToDemandTable, useReadyToDemand } from './ReadyToDemand';

const BUCKET_TONE: Record<AgingBucket, string> = { d0_30: 'bg-emerald-500', d31_60: 'bg-amber-400', d61_90: 'bg-orange-500', d90_plus: 'bg-red-600' };
const BUCKET_TEXT: Record<AgingBucket, string> = { d0_30: 'text-slate-700', d31_60: 'text-amber-700', d61_90: 'text-orange-700', d90_plus: 'font-semibold text-red-700' };

/** What clients owe on posted demands, aged by invoice date (payments settle the oldest first). */
export function ReceivablesPage() {
  const [asOf, setAsOf] = useState(todayIst());
  const [q, setQ] = useState('');
  const [view, setView] = useState<'due' | 'ready'>('due');
  const ready = useReadyToDemand();
  const r = useQuery({ queryKey: [...RECEIVABLES_KEY, asOf], queryFn: () => api<Receivables>(`/api/sales/receivables?asOf=${asOf}`), placeholderData: (p) => p });
  const debtors = useAccounts().data?.find((a) => a.systemKey === CLIENT_DEBTORS_ACCOUNT);
  const rows = (r.data?.clients ?? []).filter((c) => matches(q, c.name, c.phone, ...c.bookingNos));
  const t = r.data?.totals;
  const overdue60 = t ? t.d61_90 + t.d90_plus : 0;

  const columns: Column<AgingRow>[] = [
    {
      header: 'Client',
      cell: (c) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">{c.name}</p>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">{c.bookingNos.join(', ') || c.phone || '—'}</p>
        </div>
      ),
    },
    ...AGING_BUCKETS.map(
      (b): Column<AgingRow> => ({
        header: AGING_LABEL[b],
        numeric: true,
        hideOnSmall: b !== 'd90_plus',
        cell: (c) => (c[b] ? <span className={BUCKET_TEXT[b]}>{formatINR(c[b])}</span> : <span className="text-slate-300">—</span>),
      }),
    ),
    { header: 'Total due', numeric: true, cell: (c) => <span className="font-semibold text-slate-900">{formatINR(c.totalPaise)}</span> },
    {
      header: 'Advance held',
      numeric: true,
      hideOnSmall: true,
      cell: (c) => (c.advancePaise + c.unappliedPaise ? <span className="text-emerald-700">{formatINR(c.advancePaise + c.unappliedPaise)}</span> : <span className="text-slate-300">—</span>),
    },
    {
      header: 'Remind',
      srOnlyHeader: true,
      width: '1px',
      cell: (c) => (c.remindBookingId ? <RemindButton bookingId={c.remindBookingId} className="whitespace-nowrap" /> : null),
    },
    {
      header: 'Ledger',
      srOnlyHeader: true,
      width: '1px',
      cell: (c) =>
        debtors ? (
          <Link
            to="/reports"
            search={{ tab: 'ledger', accountId: debtors.id, partyId: c.partyId, from: fyStart(asOf), to: asOf }}
            className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-blue-700 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            <BookOpenText className="size-4" aria-hidden="true" />
            Ledger
          </Link>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Receivables"
        description="Posted demands still unpaid, aged from the invoice date. Payments settle the oldest demand first."
        actions={
          <div className="flex flex-wrap items-center gap-3">
          <Link to="/receivables/client-tds" className="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap text-blue-700 hover:underline">
            <ReceiptIndianRupee className="size-4" aria-hidden="true" />
            TDS deducted from us
          </Link>
          <label className="flex shrink-0 items-center gap-2 text-sm whitespace-nowrap text-slate-600">
            <CalendarDays className="size-4 text-slate-400" aria-hidden="true" />
            As of
            <Input type="date" value={asOf} max={todayIst()} className="w-40" onChange={(e) => e.target.value && setAsOf(e.target.value)} />
          </label>
          </div>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total due" icon={IndianRupee} tone="blue" loading={!t} value={t ? compactINR(t.totalPaise) : ''} sub={`${rows.filter((c) => c.totalPaise > 0).length} clients`} />
        <StatCard label="Over 60 days" icon={Hourglass} tone={overdue60 > 0 ? 'red' : 'slate'} loading={!t} value={t ? compactINR(overdue60) : ''} sub={t ? `${compactINR(t.d90_plus)} over 90 days` : undefined} />
        <StatCard label="Advances held" icon={Wallet} tone="green" loading={!t} value={t ? compactINR(t.advancePaise) : ''} sub="Tokens not yet adjusted" />
        <StatCard label="Paid ahead" icon={HandCoins} tone="violet" loading={!t} value={t ? compactINR(t.unappliedPaise) : ''} sub="Receipts beyond demands" />
      </div>

      {t && t.totalPaise > 0 && (
        <section aria-label="Ageing" className="mb-5 rounded-xl border border-slate-200 bg-white p-4 shadow-card md:p-5">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
            {AGING_BUCKETS.map((b) => (t[b] > 0 ? <div key={b} className={BUCKET_TONE[b]} style={{ width: `${(t[b] / t.totalPaise) * 100}%` }} title={`${AGING_LABEL[b]}: ${formatINR(t[b])}`} /> : null))}
          </div>
          <ul className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {AGING_BUCKETS.map((b) => (
              <li key={b}>
                <p className="flex items-center gap-1.5 text-label text-slate-500">
                  <span className={cn('size-2 rounded-full', BUCKET_TONE[b])} aria-hidden="true" />
                  {AGING_LABEL[b]}
                </p>
                <p className={cn('mt-0.5 font-semibold tabular-nums', BUCKET_TEXT[b])}>{formatINR(t[b])}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Tabs
        label="Receivables"
        className="mb-4"
        value={view}
        onChange={setView}
        tabs={[{ id: 'due', label: 'Due from clients' }, { id: 'ready', label: 'Ready to demand', count: ready.data?.length }]}
      />
      {view === 'ready' ? <ReadyToDemandTable /> : <>
      <ErrorBanner error={r.error} />
      <DataTable
        label="Receivables by client"
        columns={columns}
        rows={rows}
        rowKey={(c) => c.partyId}
        loading={r.isPending}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search client or booking" label="Search receivables" />
            <span className="text-label text-slate-500">As of {formatDate(asOf)}</span>
          </TableToolbar>
        }
        empty={{ icon: IndianRupee, title: q ? 'No clients match' : 'Nothing is due', description: q ? 'Try another search.' : 'Posted stage demands that are unpaid appear here.' }}
        foot={
          t && !q ? (
            <tr>
              <FootCell>Total</FootCell>
              {AGING_BUCKETS.map((b) => (
                <FootCell key={b} numeric hideOnSmall={b !== 'd90_plus'}>
                  {formatINR(t[b])}
                </FootCell>
              ))}
              <FootCell numeric>{formatINR(t.totalPaise)}</FootCell>
              <FootCell numeric hideOnSmall>
                {formatINR(t.advancePaise + t.unappliedPaise)}
              </FootCell>
              <FootCell />
            </tr>
          ) : undefined
        }
        mobileCard={(c) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{c.name}</p>
                <p className="text-label text-slate-500 tabular-nums">{c.bookingNos.join(', ')}</p>
              </div>
              <p className="font-semibold text-slate-900 tabular-nums">{formatINR(c.totalPaise)}</p>
            </div>
            <div className="grid grid-cols-4 gap-1 text-center">
              {AGING_BUCKETS.map((b) => (
                <div key={b} className="rounded-md bg-slate-50 px-1 py-1">
                  <p className="text-[10px] text-slate-500">{AGING_LABEL[b].replace(' days', 'd')}</p>
                  <p className={cn('text-label tabular-nums', c[b] ? BUCKET_TEXT[b] : 'text-slate-300')}>{c[b] ? compactINR(c[b]) : '—'}</p>
                </div>
              ))}
            </div>
            {c.remindBookingId && <RemindButton bookingId={c.remindBookingId} className="w-full" />}
          </div>
        )}
      />
      </>}
    </div>
  );
}
