import { qtyToMilli } from '@aghora/shared';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Button, Callout, Checkbox } from '../../components/ui';
import { remainingQuantity } from './parts';
import { qtyUnit, type IndentDetail } from './types';

interface Entry { key: number; itemId: string; qty: string; indentLineId: string | null }

/** Review an allocation change without replacing the operator's entered order. */
export function IndentAllocationReview({ previous, current, entries, onConfirm }: {
  previous: IndentDetail;
  current: IndentDetail;
  entries: Entry[];
  onConfirm: () => void;
}) {
  const orders = current.orders.filter(order => order.status !== 'cancelled');
  const linked = entries.filter(entry => entry.indentLineId);
  const [extraConfirmed, setExtraConfirmed] = useState(false);
  const signature = JSON.stringify(linked.map(entry => [entry.indentLineId, entry.qty]));
  useEffect(() => { setExtraConfirmed(false); }, [current, signature]);
  const rows = linked.map(entry => {
    const line = current.lines.find(line => line.id === entry.indentLineId && line.itemId === entry.itemId);
    const before = previous.lines.find(line => line.id === entry.indentLineId);
    const remaining = line ? remainingQuantity(line.qty, line.orderedQty) : '0';
    let excess = false;
    try { excess = qtyToMilli(entry.qty.trim()) > qtyToMilli(remaining); } catch { /* The entry form shows invalid quantities. */ }
    return { entry, line, before, remaining, excess };
  });
  const missing = rows.some(row => !row.line);
  const extra = rows.some(row => row.excess);
  const full = rows.length > 0 && rows.every(row => row.remaining === '0');
  const approved = current.status === 'posted';
  return <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
    {!approved && <Callout role="alert" tone="warning" title="This indent is no longer approved">Your order entries are kept. Review the indent before creating an order.</Callout>}
    {missing && <Callout role="alert" tone="warning">An item in this order is no longer on the indent. Review the indent before saving.</Callout>}
    {full && <p className="text-sm font-semibold">This indent is fully allocated</p>}
    <ul className="space-y-3">{rows.map(({ entry, line, before, remaining, excess }) => <li key={entry.key} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <p className="font-semibold">{line?.itemName ?? before?.itemName ?? 'Indent item'}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
        <dt>Previously on order</dt><dd>{before ? qtyUnit(before.orderedQty, before.uom) : 'Not linked'}</dd>
        <dt>Ordered now</dt><dd>{line ? qtyUnit(line.orderedQty, line.uom) : 'No longer linked'}</dd>
        <dt>Remaining</dt><dd>{qtyUnit(remaining, line?.uom ?? before?.uom ?? '')}</dd>
        <dt>Entered quantity</dt><dd>{qtyUnit(entry.qty, line?.uom ?? before?.uom ?? '')}</dd>
      </dl>
      {excess && <p className="mt-2 font-medium text-amber-800">Entered quantity exceeds the remaining {qtyUnit(remaining, line?.uom ?? before?.uom ?? '')}.</p>}
    </li>)}</ul>
    {orders.length > 0 && <div className="space-y-1 text-sm">
      <p className="font-medium">Orders against this indent</p>
      {orders.map(order => <Link key={order.id} to="/purchase-orders/$id" params={{ id: order.id }} target="_blank" rel="noopener noreferrer" className="mr-3 inline-block font-medium text-blue-700 underline">{order.docNo ?? order.status.charAt(0).toUpperCase() + order.status.slice(1) + ' purchase order'}</Link>)}
    </div>}
    {approved && !missing && <>
      <p className="text-sm">Confirming keeps your entered quantities, vendor, rates and terms. Save again to create the draft.</p>
      {extra && <Checkbox label="I intend to order the additional quantity" checked={extraConfirmed} onChange={event => setExtraConfirmed(event.target.checked)} />}
      <Button variant="secondary" disabled={extra && !extraConfirmed} onClick={onConfirm}>Confirm current allocation</Button>
    </>}
  </div>;
}
