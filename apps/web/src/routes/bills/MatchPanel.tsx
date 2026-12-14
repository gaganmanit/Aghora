import { aggregateQtyToMilli, formatINR, milliToQty, type DocStatus, type MatchStatus } from '@aghora/shared';
import { CircleCheck, Scale, TriangleAlert } from 'lucide-react';
import { Fragment } from 'react';
import { Badge, Card, cn, DataTable, type Column } from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { formatQty, type BillMatch, type MatchLine } from './types';

const LABEL: Record<MatchStatus, { tone: 'green' | 'amber' | 'red'; label: string }> = {
  matched: { tone: 'green', label: 'Matched' },
  qty_mismatch: { tone: 'red', label: 'Qty mismatch' },
  rate_mismatch: { tone: 'amber', label: 'Rate mismatch' },
};

export function MatchBadge({ status, size = 'md' }: { status: MatchStatus; size?: 'sm' | 'md' }) {
  const l = LABEL[status];
  return (
    <Badge tone={l.tone} size={size}>
      {status === 'matched' ? <CircleCheck className="size-3.5" aria-hidden="true" /> : <TriangleAlert className="size-3.5" aria-hidden="true" />}
      {l.label}
    </Badge>
  );
}

const q = (s: string) => formatQty(s);

/**
 * The 3-way match of a bill: per line, what was ordered, accepted at site and billed (all
 * bills, this one included), and the order's rate against the bill's, judged within the
 * tolerance from Settings.
 */
export function MatchPanel({ match, status }: { match: BillMatch; status?: DocStatus }) {
  const cancelled = status === 'cancelled';
  const totalLabel = cancelled ? 'Including this cancelled bill' : 'Billed across bills';
  const billTotals = new Map<string, bigint>();
  for (const line of match.lines) {
    billTotals.set(line.poLineId, (billTotals.get(line.poLineId) ?? 0n) + aggregateQtyToMilli(line.billQty));
  }
  const onThisBill = (line: MatchLine) => q(milliToQty(billTotals.get(line.poLineId) ?? 0n));
  const columns: Column<MatchLine>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <span className="block min-w-40">
          <span className="block font-medium text-slate-900">{l.description}</span>
          <span className="text-label text-slate-500">Quantities in {l.unit}</span>
        </span>
      ),
    },
    { header: 'Ordered', numeric: true, cell: (l) => <span className="text-slate-600">{q(l.orderedQty)}</span> },
    { header: 'Accepted at site', numeric: true, cell: (l) => <span className="text-slate-900">{q(l.receivedQty)}</span> },
    {
      header: totalLabel,
      numeric: true,
      cell: (l) => (
        <span className="inline-flex flex-col items-end">
          <span className={cn('font-medium', l.qtyOk ? 'text-slate-900' : 'text-red-700')}>{q(l.billedTotalQty)}</span>
          <span className="text-label text-slate-500">{onThisBill(l)} on this bill</span>
          <span className="text-label text-slate-500">{q(l.billQty)} on this line</span>
        </span>
      ),
    },
    { header: 'PO rate', numeric: true, cell: (l) => <span className="text-slate-600">{formatINR(l.poRatePaise)}</span> },
    {
      header: 'Bill rate',
      numeric: true,
      cell: (l) => (
        <span className="inline-flex flex-col items-end">
          <span className={cn('font-medium', l.rateOk ? 'text-slate-900' : 'text-amber-800')}>{formatINR(l.billRatePaise)}</span>
          {l.billGstBps !== l.poGstBps && <span className="text-label text-amber-800">GST {bpsLabel(l.billGstBps)} vs {bpsLabel(l.poGstBps)}</span>}
        </span>
      ),
    },
    { header: 'Match', cell: (l) => <MatchBadge status={l.status} size="sm" /> },
  ];
  return (
    <Card
      flush
      aria-labelledby="match-h"
      title={
        <span id="match-h" className="inline-flex items-center gap-2">
          <Scale className="size-4 text-slate-400" aria-hidden="true" />
          3-way match
        </span>
      }
      description={`Against ${match.poNo ?? 'the order'} and its deliveries · tolerance ${match.tolerancePct}%${match.unlinkedLines ? ` · ${match.unlinkedLines} other ${match.unlinkedLines === 1 ? 'line' : 'lines'} not on the order` : ''}`}
      actions={<MatchBadge status={match.status} />}
    >
      {cancelled && (
        <p className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 md:px-5">
          This cancelled bill is excluded from live totals. The comparison adds its quantities to other active bills and uses current receipts and tolerance.
        </p>
      )}
      <DataTable bare horizontalScroll label="3-way match" columns={columns} rows={match.lines} rowKey={l => String(l.lineNo)}
        mobileCard={line => {
          const rows = [
            { label: 'Ordered', value: q(line.orderedQty), color: 'text-slate-900' },
            { label: 'Accepted at site', value: q(line.receivedQty), color: 'text-slate-900' },
            { label: totalLabel, value: q(line.billedTotalQty), color: line.qtyOk ? 'text-slate-900' : 'font-semibold text-red-700' },
            { label: 'On this bill', value: onThisBill(line), color: 'font-medium text-slate-900' },
            { label: 'On this line', value: q(line.billQty), color: 'text-slate-900' },
            { label: 'PO rate', value: formatINR(line.poRatePaise), color: 'text-slate-900' },
            { label: 'Bill rate', value: formatINR(line.billRatePaise), color: line.rateOk ? 'text-slate-900' : 'font-semibold text-amber-800' },
            { label: 'PO GST', value: bpsLabel(line.poGstBps), color: 'text-slate-900' },
            { label: 'Bill GST', value: bpsLabel(line.billGstBps), color: line.billGstBps === line.poGstBps ? 'text-slate-900' : 'font-semibold text-amber-800' },
          ];
          return <article className="min-w-0 space-y-3" aria-label={`Match for bill line ${line.lineNo}`}>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 flex-1 text-sm font-semibold break-words text-slate-900">Line {line.lineNo} · {line.description}</h3>
              <MatchBadge status={line.status} size="sm" />
            </div>
            <p className="text-label break-words text-slate-500">Quantities in {line.unit}</p>
            <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              {rows.map(row => <Fragment key={row.label}>
                <dt className="min-w-0 text-slate-600">{row.label}</dt>
                <dd className={cn('min-w-0 text-right break-all tabular-nums', row.color)}>{row.value}</dd>
              </Fragment>)}
            </dl>
          </article>;
        }}
      />
      {!cancelled && status !== 'posted' && match.status !== 'matched' && (
        <p className="border-t border-slate-200 bg-amber-50/60 px-4 py-2.5 text-label text-amber-900 md:px-5">
          {match.status === 'qty_mismatch'
            ? 'More is billed than was accepted at site. Approving needs a reason, which is kept in the audit log.'
            : 'The bill rate differs from the order rate by more than the tolerance. Approving needs a reason, which is kept in the audit log.'}
        </p>
      )}
    </Card>
  );
}
