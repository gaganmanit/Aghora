import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { retentionHeld } from './retentionDue.js';

/** Days before the due date the ticket opens. */
export const RETENTION_DUE_LEAD_DAYS = 15;

/** Midnight IST at the start of a YYYY-MM-DD date. */
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Pass 10, 3.4 (research C2): source retention_due. Each `retentionHeld` row with a due date is
 * listed from 15 days before it (the start of that day, IST), keyed `{partyId}:{projectId}`. It
 * names money, so it carries no project and no supervisor sees it. The title says what still
 * holds the retention (open defect tickets and snags of the contractor on the site): due does not
 * mean payable, and the release keeps its own check. Releasing the retention (the row leaves
 * `retentionHeld`) resolves the ticket.
 */
registerEscalationSource('retention_due', {
  label: 'Retention falling due',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await retentionHeld(db, today);
    return rows
      .filter((r) => r.dueOn && addDays(r.dueOn, -RETENTION_DUE_LEAD_DAYS) <= today)
      .map((r) => {
        const held = [
          r.openDlpTickets > 0 ? `; held: ${plural(r.openDlpTickets, 'defect ticket', 'defect tickets')}` : '',
          r.openSnags > 0 ? `; ${plural(r.openSnags, 'snag', 'snags')} open` : '',
        ].join('');
        return {
          entityType: 'retention',
          entityId: `${r.partyId}:${r.projectId}`,
          title: `Retention falls due ${dateText(r.dueOn)}: ${r.partyName}, ${r.projectCode}, ${rupeesText(r.heldPaise)}${held}`,
          link: '/retention-held',
          projectId: null,
          since: startOfIstDay(addDays(r.dueOn!, -RETENTION_DUE_LEAD_DAYS)),
        };
      });
  },
});
