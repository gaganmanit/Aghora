import { and, eq, ne } from 'drizzle-orm';
import { qtyToMilli } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { bookings, quotations, worksFinalAccounts } from '../db/schema/sales.js';
import { billedByLine, verifiedSheets } from './bills.js';
import { jobLinesOf } from './jobLines.js';
import { allMeasuredOn } from './stages.js';

/**
 * Pass 12, 2.5 (research D2): two reminders on a works job's money. They name a client and a
 * booking, never an amount or a project, so supervisors never see them (no project), and each goes
 * first to the manager, then the owner (rules in 0142). An item leaves its list once acted on, which
 * resolves its ticket.
 */

const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));

/** Live works bookings (not cancelled), with the client's name. */
async function worksBookings(db: DbOrTx, measurementOnly: boolean) {
  return db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, clientName: parties.name })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(eq(quotations.kind, 'works'), ne(bookings.stage, 'cancelled'), measurementOnly ? eq(bookings.billingMode, 'measurement') : undefined))
    .orderBy(bookings.bookingNo);
}

/**
 * The day of the oldest verified sheet whose quantity no posted bill covers yet, or null. Posted
 * bills cover each line's measured quantity first in, first out, up to the agreed quantity.
 */
export async function oldestUnbilledOn(db: DbOrTx, bookingId: string): Promise<string | null> {
  const lines = await jobLinesOf(db, bookingId);
  const billed = await billedByLine(db, bookingId);
  const sheets = await verifiedSheets(db, bookingId, '9999-12-31');
  let oldest: string | null = null;
  for (const l of lines) {
    const posted = qtyToMilli(billed.get(l.id)?.postedQty ?? '0');
    const agreed = qtyToMilli(l.agreedQty);
    let cum = 0n;
    for (const s of sheets) {
      const q = s.qty.get(l.id);
      if (!q) continue;
      cum += q;
      if (posted >= agreed) break;
      if (cum > posted) {
        if (!oldest || s.measuredOn < oldest) oldest = s.measuredOn;
        break;
      }
    }
  }
  return oldest;
}

/** "Measured, not billed": verified quantity on a job billed by measurement that no posted bill covers. */
registerEscalationSource('works_measured_not_billed', {
  label: 'Measured, not billed',
  async list(db) {
    const out = [];
    for (const b of await worksBookings(db, true)) {
      const since = await oldestUnbilledOn(db, b.id);
      if (!since) continue;
      out.push({
        entityType: 'booking',
        entityId: b.id,
        title: `Measured, not billed: ${b.clientName}, ${b.bookingNo}, measured on ${dateText(since)}`,
        link: `/bookings/${b.id}/running-bill`,
        projectId: null,
        since: startOfIstDay(since),
      });
    }
    return out;
  },
});

/** "All measured, no final account": every line measured to its agreed quantity, and no signed final account by trade. */
registerEscalationSource('works_final_account_due', {
  label: 'All measured, no final account',
  async list(db) {
    const signed = new Set((await db.select({ bookingId: worksFinalAccounts.bookingId }).from(worksFinalAccounts).where(eq(worksFinalAccounts.status, 'signed'))).map((r) => r.bookingId));
    const out = [];
    for (const b of await worksBookings(db, false)) {
      if (signed.has(b.id)) continue;
      const since = await allMeasuredOn(db, b.id);
      if (!since) continue;
      out.push({
        entityType: 'booking',
        entityId: b.id,
        title: `All measured, no final account: ${b.clientName}, ${b.bookingNo}`,
        link: `/bookings/${b.id}`,
        projectId: null,
        since: startOfIstDay(since),
      });
    }
    return out;
  },
});
