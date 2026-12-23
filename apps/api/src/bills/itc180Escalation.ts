import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { addDays, itcAtRisk } from '../reports/itc180.js';

/** Days before day 180 that a bill with input credit and still unpaid starts to escalate. */
const WARN_DAYS = 15;

/**
 * Pass 8, 1.5: a posted bill with input credit, still unpaid, from 15 days before its day 180
 * (Rule 37), timed from the start of that day (IST). It names money, so no project: supervisors
 * never see it. Paying the bill resolves it.
 */
registerEscalationSource('itc_180_days', {
  label: 'Bill near 180 days unpaid',
  async list(db, _rule, now) {
    const rows = await itcAtRisk(db, todayIst(now), WARN_DAYS);
    return rows.map((b) => ({
      entityType: 'purchase_bill',
      entityId: b.billId,
      title: `Bill near 180 days unpaid: ${b.billNo}, ${b.partyName}, ${rupeesText(b.openPaise)} unpaid (day 180 on ${dateText(b.day180)}; input credit ${rupeesText(b.itcPaise)})`,
      link: `/bills/${b.billId}`,
      projectId: null,
      since: new Date(Date.parse(`${addDays(b.day180, -WARN_DAYS)}T00:00:00+05:30`)),
    }));
  },
});
