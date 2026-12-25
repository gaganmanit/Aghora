import { and, asc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { jvAgreements, jvApprovals, jvTranchePayments, jvTranches } from '../db/schema/jv.js';
import { vouchers } from '../db/schema/vouchers.js';
import { addDays } from '../sales/common.js';
import { tranchesBeforeErp } from './beforeErp.js';

/** Days before a land payment falls due that it starts to escalate. */
const WARN_DAYS = 7;

/**
 * Pass 8, 2.6: a tranche of an active JV with a due date, not fully paid by posted payments (the sum
 * trancheState uses) and not waiting on an unsigned approval, from 7 days before its due date (IST).
 * It names money, so no project: supervisors never see it. Paying it in full resolves it.
 */
registerEscalationSource('jv_tranche_due', {
  label: 'Land payment due',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await db
      .select({ id: jvTranches.id, agreementId: jvTranches.agreementId, name: jvTranches.name, amountPaise: jvTranches.amountPaise, dueDate: jvTranches.dueDate, requires: jvTranches.requires, code: jvAgreements.code })
      .from(jvTranches)
      .innerJoin(jvAgreements, eq(jvAgreements.id, jvTranches.agreementId))
      .where(and(eq(jvAgreements.status, 'active'), isNotNull(jvTranches.dueDate), lte(jvTranches.dueDate, addDays(today, WARN_DAYS))))
      .orderBy(asc(jvTranches.dueDate));
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const paid = await db
      .select({ trancheId: jvTranchePayments.trancheId, amountPaise: jvTranchePayments.amountPaise })
      .from(jvTranchePayments)
      .innerJoin(vouchers, eq(vouchers.id, jvTranchePayments.voucherId))
      .where(and(inArray(jvTranchePayments.trancheId, ids), eq(vouchers.status, 'posted')));
    const signed = await db
      .select({ agreementId: jvApprovals.agreementId, kind: jvApprovals.kind })
      .from(jvApprovals)
      .where(and(inArray(jvApprovals.agreementId, [...new Set(rows.map((r) => r.agreementId))]), eq(jvApprovals.status, 'posted')));
    // Pass 11, 2.6: a land payment made before the ERP counts as paid once its opening posts.
    const before = (await tranchesBeforeErp(db, ids)).filter((b) => b.posted);
    return rows.flatMap((t) => {
      const paidPaise = [...paid, ...before].filter((p) => p.trancheId === t.id).reduce((s, p) => s + p.amountPaise, 0);
      const blocked = (t.requires as string[]).some((k) => !signed.some((a) => a.agreementId === t.agreementId && a.kind === k));
      if (paidPaise >= t.amountPaise || blocked) return [];
      const due = t.dueDate!;
      return [{
        entityType: 'jv_tranche',
        entityId: t.id,
        title: `Land payment due: ${t.code} ${t.name}, ${rupeesText(t.amountPaise - paidPaise)} to pay by ${dateText(due)}`,
        link: `/jv/${t.agreementId}`,
        projectId: null,
        since: new Date(Date.parse(`${addDays(due, -WARN_DAYS)}T00:00:00+05:30`)),
      }];
    });
  },
});
