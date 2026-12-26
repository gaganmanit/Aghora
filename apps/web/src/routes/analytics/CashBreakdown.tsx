import { formatINR } from '@aghora/shared';
import { useState } from 'react';
import { formatDate, Select } from '../../components/ui';
import type { Analytics } from './types';

/** Posted entries and outstanding estimates can have the same due date. Show both without rounding the weekly reconciliation. */
export function CashBreakdown({ forecast }: { forecast: Analytics['forecast'] }) {
  const [period, setPeriod] = useState('0');
  const week = period === 'later' ? undefined : forecast.weeks[Number(period)];
  const row = week ?? forecast.later;
  if (!forecast.scope) return null;
  const { postedReceiptsPaise, postedPaymentsPaise, estimatedReceiptsPaise, estimatedPaymentsPaise } = row;
  const project = forecast.scope.kind === 'project';
  return (
    <section aria-label="Cash breakdown" className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <Select aria-label="Forecast period" value={period} onChange={event => setPeriod(event.target.value)}>
        {forecast.weeks.map((w, index) => (
          <option value={String(index)} key={w.weekStart}>Week {index + 1} · From {formatDate(w.weekStart)}</option>
        ))}
        <option value="later">After week 12</option>
      </Select>
      {postedReceiptsPaise == null || postedPaymentsPaise == null || estimatedReceiptsPaise == null || estimatedPaymentsPaise == null ? (
        <p className="text-sm text-slate-600">The breakdown for this period is unavailable.</p>
      ) : (
        <div aria-live="polite">
          <table className="w-full table-fixed text-sm tabular-nums">
            <caption className="sr-only">Posted cash and estimates</caption>
            <thead>
              <tr className="text-left text-label text-slate-500">
                <th scope="col" className="w-1/3 pb-2 font-medium">Basis</th>
                <th scope="col" className="pb-2 text-right font-medium">In</th>
                <th scope="col" className="pb-2 text-right font-medium">Out</th>
              </tr>
            </thead>
            <tbody className="wrap-anywhere text-slate-800">
              {([['Posted', postedReceiptsPaise, postedPaymentsPaise], ['Estimated', estimatedReceiptsPaise, estimatedPaymentsPaise]] as const).map(([label, incoming, outgoing]) => (
                <tr key={label}>
                  <th scope="row" className="py-1 text-left font-medium">{label}</th>
                  <td className="pl-1 text-right">{formatINR(incoming)}</td>
                  <td className="pl-1 text-right">{formatINR(outgoing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {week && (
            <div className="mt-2 flex flex-wrap justify-between gap-1 rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold tabular-nums">
              <span>{project ? 'Closing project net' : 'Closing cash'}</span>
              <span className={week.closingPaise < 0 ? 'text-red-700' : 'text-slate-900'}>{formatINR(week.closingPaise)}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
