import { PAY_FIFO_NOTE, type PayableKind } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, DataTable, formatDate, Money, Select, TableToolbar, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';

/** One row of GET /api/payables/due: an open bill (purchase or RA) and what is still unpaid on it. */
export interface DuePayable {
  id: string;
  /** Pass 11, 1.1: `opening` is an old bill of the opening balances. */
  kind: PayableKind | 'opening';
  docNo: string | null;
  partyId: string;
  partyName: string;
  projectId: string | null;
  projectName: string | null;
  date: string;
  dueDate: string;
  outstandingPaise: number;
  msmeType: 'micro' | 'small' | 'medium' | null;
}

const KIND_LABEL: Record<DuePayable['kind'], string> = {
  purchase_bill: 'Bill',
  ra_bill: 'RA bill',
  opening: 'Old bill',
};

/**
 * Pass 8, 1.2 "Bills to pay": open bills due within the next days, MSME micro and small
 * suppliers first. Exported for Group 3 (RA bills share the list). `kinds` narrows the rows.
 */
export function BillsToPay({ kinds }: { kinds?: readonly DuePayable['kind'][] }) {
  const navigate = useNavigate();
  const [days, setDays] = useState(7);
  const q = useQuery({
    queryKey: ['payables', 'due', days],
    queryFn: () => api<DuePayable[]>(`/api/payables/due?days=${days}`),
  });
  const today = todayIst();
  const rows = (q.data ?? []).filter((r) => !kinds || kinds.includes(r.kind));
  const open = (r: DuePayable) =>
    r.kind === 'purchase_bill'
      ? navigate({ to: '/bills/$id', params: { id: r.id } })
      : r.kind === 'opening'
        ? navigate({ to: '/opening-balances' })
        : navigate({ to: '/ra-bills/$id', params: { id: r.id } });
  const columns: Column<DuePayable>[] = [
    {
      header: 'Due',
      width: '130px',
      cell: (r) => (
        <span className={r.dueDate < today ? 'font-medium whitespace-nowrap text-red-700 tabular-nums' : 'whitespace-nowrap tabular-nums'}>
          {formatDate(r.dueDate)}
          {r.dueDate < today && <span className="block text-label">Overdue</span>}
        </span>
      ),
    },
    {
      header: 'Supplier',
      cell: (r) => (
        <span className="inline-flex flex-wrap items-center gap-1.5 font-medium text-slate-900">
          {r.partyName}
          {(r.msmeType === 'micro' || r.msmeType === 'small') && (
            <Badge tone="violet" size="sm">
              MSME {r.msmeType}
            </Badge>
          )}
        </span>
      ),
    },
    {
      header: 'Bill',
      cell: (r) =>
        r.kind === 'purchase_bill' ? (
          <Link to="/bills/$id" params={{ id: r.id }} className="whitespace-nowrap hover:text-blue-700 hover:underline">
            {r.docNo ?? 'Bill'}
          </Link>
        ) : r.kind === 'opening' ? (
          <Link to="/opening-balances" className="whitespace-nowrap hover:text-blue-700 hover:underline">
            {KIND_LABEL[r.kind]} {r.docNo}
          </Link>
        ) : (
          <Link to="/ra-bills/$id" params={{ id: r.id }} className="whitespace-nowrap hover:text-blue-700 hover:underline">
            {KIND_LABEL[r.kind]} {r.docNo}
          </Link>
        ),
    },
    {
      header: 'Bill date',
      hideOnSmall: true,
      cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatDate(r.date)}</span>,
    },
    {
      header: 'Project',
      hideOnSmall: true,
      cell: (r) => r.projectName ?? <span className="text-slate-300">—</span>,
    },
    {
      header: 'Unpaid',
      numeric: true,
      cell: (r) => <Money paise={r.outstandingPaise} className="font-medium" />,
    },
  ];
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">{PAY_FIFO_NOTE} Open a bill to pay it.</p>
      <ErrorBanner error={q.error} />
      <DataTable
        label="Bills to pay"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={q.isPending}
        onRowClick={(r) => void open(r)}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <Select
              aria-label="Due within"
              wrapperClassName="min-w-0 sm:w-48"
              value={String(days)}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value="7">Due in 7 days</option>
              <option value="15">Due in 15 days</option>
              <option value="30">Due in 30 days</option>
            </Select>
          </TableToolbar>
        }
        empty={{
          icon: CalendarClock,
          title: 'Nothing due',
          description: 'No open bill falls due in this time.',
        }}
        mobileCard={(r) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{r.partyName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {KIND_LABEL[r.kind]} {r.docNo} · due {formatDate(r.dueDate)}
                {(r.msmeType === 'micro' || r.msmeType === 'small') && ` · MSME ${r.msmeType}`}
              </p>
            </div>
            <Money paise={r.outstandingPaise} className="shrink-0 text-[15px] font-semibold text-slate-900" />
          </div>
        )}
      />
    </div>
  );
}
