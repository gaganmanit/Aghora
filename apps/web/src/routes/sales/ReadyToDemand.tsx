import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Receipt, Hammer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, DataTable, formatDate, toast, type Column } from '../../components/ui';
import { DateDialog } from './BookingDetailPage';
import { SALES_ROOT, type ReadyToDemandRow } from './types';

export const READY_KEY = [...SALES_ROOT, 'ready-to-demand'] as const;

export function useReadyToDemand() {
  return useQuery({ queryKey: READY_KEY, queryFn: () => api<ReadyToDemandRow[]>('/api/sales/ready-to-demand') });
}

/**
 * Pass 9, 2.3: stages the site has finished (by their Done when, or the name match) that have no
 * demand yet, oldest first, each with Raise demand. Nothing here needs an early reason.
 */
export function ReadyToDemandTable() {
  const me = useMe().data;
  const qc = useQueryClient();
  const q = useReadyToDemand();
  const [raising, setRaising] = useState<ReadyToDemandRow | null>(null);
  const canDemand = !!me && can(me.role, 'bills.create');
  const columns: Column<ReadyToDemandRow>[] = [
    { header: 'Done on site', width: '130px', cell: (r) => <span className="tabular-nums">{formatDate(r.siteDoneOn)}</span> },
    {
      header: 'Client',
      cell: (r) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">{r.clientName}</p>
          <Link to="/bookings/$id" params={{ id: r.bookingId }} className="text-label text-blue-700 tabular-nums hover:underline">
            {r.bookingNo}
          </Link>
        </div>
      ),
    },
    {
      header: 'Stage',
      cell: (r) => (
        <div>
          <p className="text-slate-800">{r.stageName}</p>
          {r.siteMilestones && <p className="text-label text-slate-500">Done when: {r.siteMilestones.join(', ')}</p>}
        </div>
      ),
    },
    { header: 'Amount', numeric: true, cell: (r) => <span>{formatINR(r.amountPaise)} + GST {formatINR(r.gstPaise)}</span> },
    {
      header: 'Raise',
      srOnlyHeader: true,
      width: '1px',
      cell: (r) =>
        canDemand ? (
          <Button size="sm" icon={Receipt} onClick={() => setRaising(r)}>
            Raise demand
          </Button>
        ) : null,
    },
  ];
  return (
    <>
      <ErrorBanner error={q.error} />
      <DataTable
        label="Stages ready to demand"
        columns={columns}
        rows={q.data ?? []}
        rowKey={(r) => r.stageId}
        loading={q.isPending}
        empty={{ icon: Hammer, title: 'Nothing waiting', description: 'A stage shows here once the site has finished it and it has no demand yet.' }}
        mobileCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{r.clientName}</p>
                <p className="text-sm text-slate-700">{r.stageName}</p>
                <p className="text-label text-slate-500 tabular-nums">{r.bookingNo} · done {formatDate(r.siteDoneOn)}</p>
              </div>
              <p className="text-right font-semibold text-slate-900 tabular-nums">{formatINR(r.amountPaise)}</p>
            </div>
            {canDemand && (
              <Button size="sm" icon={Receipt} className="w-full" onClick={() => setRaising(r)}>
                Raise demand
              </Button>
            )}
          </div>
        )}
      />
      {raising && (
        <DateDialog
          title={`Raise the ${raising.stageName} demand`}
          description={`A draft tax invoice for ${formatINR(raising.amountPaise)} + GST ${formatINR(raising.gstPaise)} goes to the invoice approvals.`}
          label="Demand date"
          confirm="Create demand"
          path={`/api/bookings/${raising.bookingId}/stages/${raising.stageId}/demand`}
          field="invoiceDate"
          due
          onClose={() => setRaising(null)}
          onDone={async () => {
            await qc.invalidateQueries({ queryKey: SALES_ROOT });
            toast.success(`${raising.stageName} demand raised as a draft invoice`);
            setRaising(null);
          }}
        />
      )}
    </>
  );
}
