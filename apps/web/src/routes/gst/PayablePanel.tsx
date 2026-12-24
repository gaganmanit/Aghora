import { formatINR } from '@aghora/shared';
import type { ReactNode } from 'react';
import { Button, Card } from '../../components/ui';
import type { GstMonth } from './types';

/** Pass 10, 1.4: shown wherever tax on advances counts in the month's payable. */
export const GST_ADVANCES_NOTE = 'GST on advances: CA to confirm for this contract.';

/**
 * Pass 10, 1.4: the month's GST payable in lines that add up: tax on invoices, plus tax on advances
 * received, less tax on advances set off against invoices, is the liability; the credit used comes
 * off it, and the rest is paid in cash. Client receipts of the month not yet marked are counted.
 */
export function PayablePanel({ s, onMarkAdvances, setOff }: { s: GstMonth; onMarkAdvances: () => void; setOff?: ReactNode }) {
  const p = s.payable;
  if (!p) return null;
  const unmarked = s.unmarkedReceipts?.length ?? 0;
  const lines: Array<[string, number, string?]> = [
    ['Tax on invoices', p.invoicesPaise],
    ['Tax on advances received', p.advancesReceivedPaise, '+'],
    ['Tax on advances set off', -p.advancesAdjustedPaise, '−'],
  ];
  return (
    <Card title="GST payable" aria-label="GST payable" description="What the month owes, before and after the credit.">
      <dl className="max-w-md space-y-1.5 text-sm">
        {lines.map(([label, paise]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-slate-600">{label}</dt>
            <dd className="text-slate-900 tabular-nums">{formatINR(paise)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-slate-200 pt-1.5 font-semibold">
          <dt className="text-slate-900">Liability</dt>
          <dd className="text-slate-900 tabular-nums">{formatINR(p.liabilityPaise)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-slate-600">Credit used</dt>
          <dd className="text-slate-900 tabular-nums">{formatINR(-p.creditUsedPaise)}</dd>
        </div>
        <div className="flex justify-between gap-4 border-t-2 border-slate-300 pt-1.5 font-semibold">
          <dt className="text-slate-900">Cash to pay</dt>
          <dd className="text-slate-900 tabular-nums">{formatINR(p.cashPaise)}</dd>
        </div>
      </dl>
      {unmarked > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            {unmarked} client {unmarked === 1 ? 'receipt' : 'receipts'} this month not marked as an advance or not.
          </span>
          <Button variant="secondary" size="sm" onClick={onMarkAdvances}>
            Mark as advance or not
          </Button>
        </div>
      )}
      <p className="mt-3 text-xs text-amber-800">{GST_ADVANCES_NOTE}</p>
      {setOff && <div className="mt-3">{setOff}</div>}
    </Card>
  );
}
