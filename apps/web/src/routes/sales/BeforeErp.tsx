import { BEFORE_ERP_CA_NOTE, formatINR } from '@aghora/shared';
import { formatDate } from '../../components/ui';
import type { BeforeErpAdvance, BeforeErpStage, BookingDetail } from './types';

/** "Received before the ERP: {doc no}, {date}" (Pass 11, 2.3). */
export const beforeErpLine = (e: { docNo: string; date: string }) => `Received before the ERP: ${e.docNo}, ${formatDate(e.date)}`;

const WAITING = "Waiting for the opening's approval";

/**
 * Pass 11, 2.3: a stage demanded before the ERP, on the booking's schedule. It is entered in the
 * opening balances, is never demanded again, and counts in the booking's money once the opening posts.
 */
export function BeforeErpStageNote({ entry }: { entry: BeforeErpStage }) {
  const unpaid = entry.demandedPaise - entry.receivedPaise;
  return (
    <div className="text-label">
      <p className="font-medium text-emerald-700">{beforeErpLine(entry)}</p>
      <p className="text-slate-500 tabular-nums">
        Demanded {formatINR(entry.demandedPaise)} · received {formatINR(entry.receivedPaise)}
        {unpaid > 0 ? ` · ${formatINR(unpaid)} still due` : ''}
        {entry.openingNo ? ` · in ${entry.openingNo}` : ''}
      </p>
      {!entry.posted && <p className="text-amber-700">{WAITING}</p>}
    </div>
  );
}

/** Pass 11, 2.3: money received before the ERP with no demand, beside the receipts. */
export function BeforeErpAdvances({ b }: { b: BookingDetail }) {
  const rows: BeforeErpAdvance[] = b.beforeErp ?? [];
  if (rows.length === 0) return null;
  return (
    <div className="border-t border-slate-100 px-4 py-3 md:px-5">
      <ul className="space-y-2">
        {rows.map((a, i) => (
          <li key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <div>
              <p className="font-medium text-slate-900">{beforeErpLine(a)}</p>
              <p className="text-label text-slate-500">
                Token or advance, held against later demands{a.openingNo ? ` · in ${a.openingNo}` : ''}
              </p>
              {!a.posted && <p className="text-label text-amber-700">{WAITING}</p>}
            </div>
            <span className="font-semibold tabular-nums">{formatINR(a.receivedPaise)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-label text-slate-500">{BEFORE_ERP_CA_NOTE}</p>
    </div>
  );
}
