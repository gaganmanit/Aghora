import { formatINR, type MatchStatus } from '@aghora/shared';
import { CircleCheck, Scale, TriangleAlert } from 'lucide-react';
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
export function MatchPanel({ match }: { match: BillMatch }) {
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
    { header: 'Received', numeric: true, cell: (l) => <span className="text-slate-900">{q(l.receivedQty)}</span> },
    {
      header: 'Billed',
      numeric: true,
      cell: (l) => (
        <span className="inline-flex flex-col items-end">
          <span className={cn('font-medium', l.qtyOk ? 'text-slate-900' : 'text-red-700')}>{q(l.billedTotalQty)}</span>
          {l.billedTotalQty !== l.billQty && <span className="text-label text-slate-500">{q(l.billQty)} on this bill</span>}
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
      <DataTable bare label="3-way match" columns={columns} rows={match.lines} rowKey={(l) => String(l.lineNo)} />
      {match.status !== 'matched' && (
        <p className="border-t border-slate-200 bg-amber-50/60 px-4 py-2.5 text-label text-amber-900 md:px-5">
          {match.status === 'qty_mismatch'
            ? 'More is billed than was accepted at site. Approving needs a reason, which is kept in the audit log.'
            : 'The bill rate differs from the order rate by more than the tolerance. Approving needs a reason, which is kept in the audit log.'}
        </p>
      )}
    </Card>
  );
}
