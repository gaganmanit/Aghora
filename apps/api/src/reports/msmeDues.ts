import { asc, inArray } from 'drizzle-orm';
import { MSME_NOTE, msmeDueDate, type MsmeType } from '@aghora/shared';
import { daysBetween, openBills } from '../analytics/outstanding.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';

export interface MsmeDueBill {
  billId: string;
  billNo: string | null;
  billDate: string;
  partyId: string;
  partyName: string;
  msmeType: MsmeType;
  udyamNo: string | null;
  creditDays: number | null;
  /** Unpaid on this bill (payments settle the oldest bills first). */
  outstandingPaise: number;
  dueDate: string;
  /** Days until the due date; negative once it has passed. */
  daysLeft: number;
  status: 'Due' | 'Late';
}

export interface MsmeDues {
  today: string;
  note: string;
  bills: MsmeDueBill[];
  /** Medium suppliers fall outside section 43B(h): named, their bills not listed. */
  mediumSuppliers: Array<{ partyId: string; name: string }>;
}

/**
 * Unpaid posted bills of micro and small suppliers, with the date each must be paid by
 * (`msmeDueDate`) and whether it is late, soonest first.
 */
export async function msmeDues(db: DbOrTx, today = todayIst()): Promise<MsmeDues> {
  const suppliers = await db
    .select({ id: parties.id, name: parties.name, msmeType: parties.msmeType, udyamNo: parties.udyamNo, creditDays: parties.creditDays })
    .from(parties)
    .where(inArray(parties.msmeType, ['micro', 'small', 'medium']))
    .orderBy(asc(parties.name));
  const covered = new Map(suppliers.filter((s) => s.msmeType !== 'medium').map((s) => [s.id, s]));
  const bills: MsmeDueBill[] = [];
  if (covered.size > 0) {
    for (const b of await openBills(db)) {
      const s = covered.get(b.partyId);
      if (!s) continue;
      const dueDate = msmeDueDate(b.date, s.creditDays);
      const daysLeft = daysBetween(today, dueDate);
      bills.push({
        billId: b.id,
        billNo: b.docNo,
        billDate: b.date,
        partyId: s.id,
        partyName: s.name,
        msmeType: s.msmeType!,
        udyamNo: s.udyamNo,
        creditDays: s.creditDays,
        outstandingPaise: b.outstandingPaise,
        dueDate,
        daysLeft,
        status: daysLeft < 0 ? 'Late' : 'Due',
      });
    }
  }
  bills.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.partyName.localeCompare(b.partyName));
  return {
    today,
    note: MSME_NOTE,
    bills,
    mediumSuppliers: suppliers.filter((s) => s.msmeType === 'medium').map((s) => ({ partyId: s.id, name: s.name })),
  };
}

