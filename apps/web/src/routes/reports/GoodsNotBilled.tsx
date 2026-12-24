import { Link } from '@tanstack/react-router';
import { Callout, formatDate } from '../../components/ui';
import { buttonClass } from '../../components/ui';
import { FinTable, money, ReportBody, useReport } from './panels';

/** Pass 10, 1.2: GET /api/reports/goods-not-billed */
export interface GoodsNotBilledReport {
  asOf: string;
  rows: Array<{
    grnId: string;
    grnNo: string | null;
    grnDate: string;
    ageDays: number;
    vendorId: string;
    vendorName: string;
    projectId: string;
    projectCode: string;
    purchaseOrderId: string;
    poNo: string | null;
    valuePaise: number;
  }>;
  totalPaise: number;
  ledgerPaise: number;
  differencePaise: number;
  waitingForOrder: number;
  waiting: Array<{ grnId: string; grnDate: string; vendorName: string; projectCode: string; challanNo: string | null }>;
}

/**
 * Deliveries taken into site stock that no supplier bill has cleared yet, oldest first, at the
 * order rates, set against the 2170 ledger. Each row opens a new bill from its order.
 */
export function GoodsNotBilledPanel({ asOf, projectId }: { asOf: string; projectId: string }) {
  const { result, csvPath } = useReport<GoodsNotBilledReport>('goods-not-billed', { asOf, projectId: projectId || undefined });
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={() => 'Goods received, not billed'}
      subtitle={(d) => `As on ${formatDate(d.asOf)} · ${d.rows.length} ${d.rows.length === 1 ? 'delivery' : 'deliveries'} · ${money(d.totalPaise)}`}
    >
      {(d) => (
        <div className="space-y-4 pb-4">
          {d.differencePaise !== 0 && (
            <Callout tone="warning" className="mx-4 mt-3 sm:mx-5">
              The list differs from the ledger by {money(Math.abs(d.differencePaise))}: the 2170 ledger shows {money(d.ledgerPaise)}. A bill entered ahead of the delivery, or a hand entry to 2170, makes the difference.
            </Callout>
          )}
          <FinTable
            label="Goods received, not billed"
            minWidth="min-w-[820px]"
            empty="Every delivery against an order is billed."
            cols={[{ label: 'Supplier' }, { label: 'Delivery' }, { label: 'Date' }, { label: 'Days', numeric: true }, { label: 'Site' }, { label: 'Order' }, { label: 'Value', numeric: true }, { label: '' }]}
            rows={[
              ...d.rows.map((r) => ({
                key: r.grnId,
                cells: [
                  <span className="text-slate-900">{r.vendorName}</span>,
                  <span className="whitespace-nowrap tabular-nums">{r.grnNo}</span>,
                  <span className="whitespace-nowrap tabular-nums">{formatDate(r.grnDate)}</span>,
                  String(r.ageDays),
                  r.projectCode,
                  <span className="whitespace-nowrap tabular-nums">{r.poNo}</span>,
                  money(r.valuePaise),
                  <Link to="/bills/new" search={{ poId: r.purchaseOrderId }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                    Create bill
                  </Link>,
                ],
              })),
              ...(d.rows.length ? [{ key: 'total', kind: 'total' as const, cells: ['Total', '', '', '', '', '', money(d.totalPaise), ''] }] : []),
            ]}
          />
          {d.waitingForOrder > 0 && (
            <div className="mx-4 sm:mx-5">
              <h3 className="text-sm font-semibold text-slate-900">Waiting for an order ({d.waitingForOrder})</h3>
              <p className="text-xs text-slate-500">Recorded on site without an order. They have no value until the office makes the order.</p>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {d.waiting.map((g) => (
                  <li key={g.grnId} className="flex flex-wrap justify-between gap-2 py-1.5">
                    <span className="text-slate-900">{g.vendorName}</span>
                    <span className="text-slate-500 tabular-nums">
                      {formatDate(g.grnDate)} · {g.projectCode}
                      {g.challanNo ? ` · challan ${g.challanNo}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </ReportBody>
  );
}
