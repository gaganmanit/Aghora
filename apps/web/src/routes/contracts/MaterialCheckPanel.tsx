import { formatINR } from '@aghora/shared';
import { Plus } from 'lucide-react';
import { Badge, Button } from '../../components/ui';
import { fmtQty, qtyUnit } from './parts';
import type { MaterialCheckRow } from './types';

/**
 * More than one of the contractor's orders uses the material and some was given without naming
 * an order (older issues): the row is their total (Pass 8, 3.4). Rows of older servers carry no
 * `unassignedQty`, and are their total too.
 */
const shared = (r: MaterialCheckRow) => (r.orderCount ?? 1) > 1 && (r.unassignedQty === undefined || Number(r.unassignedQty) > 0);
const ownOrder = (r: MaterialCheckRow) => (r.orderCount ?? 1) > 1 && !shared(r);

/** The deduction reason the button writes for a material over its allowance. */
export const excessReason = (r: MaterialCheckRow) => `${r.itemName}: ${qtyUnit(r.excessQty, r.uom)} over the norm`;

/**
 * Material given to the contractor against what the norm allows for the work measured to date.
 * One button adds an excess-material deduction for what is still to recover; it stays editable.
 * A material the contractor uses on several orders here shows their total and suggests nothing.
 */
export function MaterialCheckPanel({ rows, added, onAdd }: { rows: MaterialCheckRow[]; added: boolean; onAdd: (paise: number, reason: string) => void }) {
  const over = rows.filter((r) => r.suggestedPaise > 0);
  const suggested = over.reduce((s, r) => s + r.suggestedPaise, 0);
  return (
    <section aria-labelledby="ra-material-h" className="rounded-lg p-3 ring-1 ring-slate-200">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="ra-material-h" className="text-sm font-semibold text-slate-900">
            Material against the norm
          </h3>
          <p className="text-label text-slate-500">Given to this contractor from site stock (issues less returns), against the work measured to date.</p>
        </div>
        {suggested > 0 && !added && (
          <Button size="sm" variant="secondary" icon={Plus} onClick={() => onAdd(suggested, over.map(excessReason).join('; ').slice(0, 300))}>
            Add excess material deduction
          </Button>
        )}
      </div>
      <ul className="mt-2 divide-y divide-slate-100">
        {rows.map((r) => {
          const excess = Number(r.excessQty) > 0;
          return (
            <li key={r.itemId} className="py-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-900">{r.itemName}</span>
                {excess ? <Badge tone="amber" size="sm">{`${qtyUnit(r.excessQty, r.uom)} over`}</Badge> : <Badge tone="green" size="sm">Within the norm</Badge>}
              </div>
              {shared(r) && <p className="text-label font-medium text-slate-700">{`Contractor total across ${r.orderCount} orders`}</p>}
              {ownOrder(r) && <p className="text-label font-medium text-slate-700">{`This order only (the contractor has ${r.orderCount} orders here)`}</p>}
              <p className="text-label text-slate-600 tabular-nums">
                {`${qtyUnit(r.issuedQtyToDate, r.uom)} issued · ${qtyUnit(r.allowedQty, r.uom)} allowed`}
                {` (${fmtQty(r.measuredQtyToDate)} measured × ${fmtQty(r.normQtyPerUnit)} + ${r.tolerancePct}%)`}
              </p>
              {excess && shared(r) && (
                <p className="text-label text-slate-600 tabular-nums">
                  {`At ${formatINR(r.avgRatePaise)} a ${r.uom}: ${formatINR(r.excessValuePaise)}`}
                  {r.deductedBeforePaise > 0 ? ` · ${formatINR(r.deductedBeforePaise)} deducted on earlier bills` : ''}
                  {'. Not suggested as a deduction. Split it between the orders yourself.'}
                </p>
              )}
              {shared(r) && r.unassignedQty !== undefined && (
                <p className="recovery text-label text-amber-800">{`Given without an order: ${qtyUnit(r.unassignedQty, r.uom)}. Name the order on new issues to split them.`}</p>
              )}
              {excess && !shared(r) && (
                <p className="text-label text-slate-600 tabular-nums">
                  {`At ${formatINR(r.avgRatePaise)} a ${r.uom}: ${formatINR(r.excessValuePaise)}`}
                  {r.deductedBeforePaise > 0 ? ` · ${formatINR(r.deductedBeforePaise)} deducted on earlier bills` : ''}
                  {` · ${formatINR(r.suggestedPaise)} to recover`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
