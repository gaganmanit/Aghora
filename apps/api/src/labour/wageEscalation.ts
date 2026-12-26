import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { unpaidWageSheets, wagePaymentDue } from './wages.js';

/** Midnight IST at the start of a YYYY-MM-DD date. */
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Pass 10, 3.8 (research L2): source wages_unpaid. A posted wage sheet not paid by the labour
 * balances' rule is listed from the day after its last day to pay (`wagePaymentDue`), with its
 * project. The title names no amount, since a supervisor may see the ticket for their site.
 * Paying the sheet (a posted payment voucher) resolves it.
 */
registerEscalationSource('wages_unpaid', {
  label: 'Wages not paid in time',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const sheets = await unpaidWageSheets(db);
    return sheets
      .map((s) => ({ s, due: wagePaymentDue(s) }))
      .filter(({ due }) => due < today)
      .map(({ s, due }) => ({
        entityType: 'wage_sheet',
        entityId: s.id,
        title: `Wages not paid by ${dateText(due)}: ${s.docNo ?? 'wage sheet'}, ${s.projectCode}, ${s.labourers} ${s.labourers === 1 ? 'labourer' : 'labourers'}`,
        link: `/labour/wage-sheets/${s.id}`,
        projectId: s.projectId,
        since: startOfIstDay(addDays(due, 1)),
      }));
  },
});
