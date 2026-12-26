import { fyOf, fyRange, MSME_YEAR_END_NOTE } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { msmeDues, type MsmeDueBill } from './msmeDues.js';

export interface MsmeYearEnd {
  today: string;
  /** 31 March of today's financial year. */
  yearEnd: string;
  note: string;
  bills: Array<MsmeDueBill & { label: 'Pay before 31 March' | 'Past its limit' }>;
  totalPaise: number;
}

/**
 * Pass 10, 1.9: micro and small suppliers' unpaid bills whose limit falls on or before the year end
 * (31 March of `today`'s financial year): "Pay before 31 March" while the limit has not passed,
 * "Past its limit" once it has. Medium suppliers are outside section 43B(h) and never listed.
 */
export async function msmeYearEnd(db: DbOrTx, today = todayIst()): Promise<MsmeYearEnd> {
  const yearEnd = fyRange(fyOf(today)).to;
  const dues = await msmeDues(db, today);
  const bills = dues.bills
    .filter((b) => b.dueDate <= yearEnd)
    .map((b) => ({ ...b, label: b.dueDate >= today ? ('Pay before 31 March' as const) : ('Past its limit' as const) }));
  return { today, yearEnd, note: MSME_YEAR_END_NOTE, bills, totalPaise: bills.reduce((s, b) => s + b.outstandingPaise, 0) };
}

/**
 * From 1 March of the year end (the start of the day, IST), one item per such bill, with no
 * project (money: supervisors never see it). Paying the bill takes it off the list and resolves it.
 */
registerEscalationSource('msme_year_end', {
  label: 'Small supplier bill to pay before 31 March',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const r = await msmeYearEnd(db, today);
    const march = `${r.yearEnd.slice(0, 4)}-03-01`;
    if (today < march) return [];
    return r.bills.map((b) => ({
      entityType: 'purchase_bill',
      entityId: b.billId,
      title:
        b.label === 'Past its limit'
          ? `${b.partyName}: bill ${b.billNo ?? ''}, ${rupeesText(b.outstandingPaise)} past its limit of ${dateText(b.dueDate)}`
          : `${b.partyName}: bill ${b.billNo ?? ''}, ${rupeesText(b.outstandingPaise)} to pay before ${dateText(r.yearEnd)}`,
      link: '/reports?tab=msme&asOf=year-end',
      projectId: null,
      since: new Date(Date.parse(`${march}T00:00:00+05:30`)),
    }));
  },
});
