import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CONTRACTOR_ADVANCES_ACCOUNT, ERROR_MESSAGES, RETENTION_PAYABLE_ACCOUNT, qtyToMilli, TDS_SECTION_393_NOTE, tdsSectionLabel } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { retentionBalance } from '../accounting/retention.js';
import { rupeesText } from '../alerts/text.js';
import { docNotFound, todayIst } from '../approvals/workflow.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { listRecoveries } from '../inventory/recoveries.js';
import { payableFor } from '../bills/payables.js';
import { advancePayable, unlinkedAdvancePayments } from './advancePay.js';
import { materialCheck } from './materialCheck.js';
import { advanceRecovered } from './work-orders.js';
import { workBeforeErp } from './beforeErp.js';

/** Ruling 9: what the advance lines say while an advance on the site names no work order. */
export const ADVANCE_CANNOT_CHECK = 'Cannot check: an advance was paid without naming a work order. Link it from Pay advance first.';
/** The print's note under the retention line. */
export const RETENTION_RELEASE_NOTE = 'Retention release follows its own check.';

/**
 * Pass 10, 3.3 (research C1): the contractor's final account on a work order, for the office.
 * - Work value: posted measurements at the order's rates. Billed: posted RA bills' gross, with
 *   the TDS deducted on them (its section with the 393 note) and what was paid against them;
 *   payable is what those bills still have open on 2110.
 * - Retention held for the contractor on the site (2150, as on today).
 * - Advance given (Pay advance, net of reversals), recovered on the order's live RA bills, and
 *   outstanding. While the contractor has an advance on the site that names no order (ruling 9),
 *   the advance cannot be checked and closing is refused (ADVANCE_UNLINKED).
 * - Open recoveries of the contractor on the site, open snags assigned to them there, and
 *   material used over the norm (`materialCheck`, ruling 8).
 * - The contractor's ledger on the site: 2110 and 2150 (credit) less 1140 (debit), and its
 *   difference from payable + retention − advance outstanding.
 * `toAcknowledgePaise` is the advance outstanding plus the open recoveries plus the material over the
 * norm not yet deducted (review M-9): above zero, only the owner closes the order, ticking that figure.
 */
export async function workOrderFinalAccount(db: DbOrTx, woId: string, today: string = todayIst()) {
  const [wo] = await db
    .select({
      id: workOrders.id, docNo: workOrders.docNo, title: workOrders.title, status: workOrders.status, workStatus: workOrders.workStatus,
      contractorId: workOrders.contractorId, contractorName: parties.name, contractorPan: parties.pan, projectId: workOrders.projectId,
      projectCode: projects.code, projectName: projects.name, woDate: workOrders.woDate, valuePaise: workOrders.valuePaise,
      retentionBps: workOrders.retentionBps, advancePaise: workOrders.advancePaise, tdsSection: workOrders.tdsSection,
      closeReason: workOrders.closeReason, closedAt: workOrders.closedAt, closeAckPaise: workOrders.closeAckPaise,
    })
    .from(workOrders)
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .innerJoin(projects, eq(projects.id, workOrders.projectId))
    .where(eq(workOrders.id, woId));
  if (!wo) throw docNotFound();

  const measured = await db.execute<{ paise: string }>(sql`
    select coalesce(sum(round(q.qty * woi.rate_paise)), 0)::bigint::text as paise
    from (select ml.wo_item_id, sum(ml.qty) as qty from measurement_lines ml join measurement_books mb on mb.id = ml.mb_id
          where mb.work_order_id = ${woId} and mb.status = 'posted' group by ml.wo_item_id) q
    join work_order_items woi on woi.id = q.wo_item_id`);
  const bills = await db.execute<{ id: string; gross: string; tds: string; tds_section: string | null }>(sql`
    select id, gross_paise::text as gross, tds_paise::text as tds, tds_section from ra_bills where work_order_id = ${woId} and status = 'posted' order by bill_date, doc_no`);
  let billedPaise = 0, tdsPaise = 0, paidPaise = 0, payablePaise = 0;
  const sections = new Set<string>();
  for (const b of bills.rows) {
    billedPaise += Number(b.gross);
    tdsPaise += Number(b.tds);
    if (b.tds_section && Number(b.tds) > 0) sections.add(b.tds_section);
    const p = await payableFor(db, 'ra_bill', b.id);
    paidPaise += p.docPaise - p.openPaise;
    payablePaise += p.openPaise;
  }
  if (sections.size === 0 && wo.tdsSection) sections.add(wo.tdsSection);

  const retention = await systemAccount(db, RETENTION_PAYABLE_ACCOUNT);
  const { held } = await retentionBalance(db, retention.id, { projectId: wo.projectId, partyId: wo.contractorId }, today);
  const retentionHeldPaise = Number(held);

  const order = { id: wo.id, docNo: wo.docNo, status: wo.status, contractorId: wo.contractorId, projectId: wo.projectId, advancePaise: wo.advancePaise };
  const unlinked = await unlinkedAdvancePayments(db, order);
  const due = await advancePayable(db, order);
  const advanceGivenPaise = due.paidPaise;
  const advanceRecoveredPaise = await advanceRecovered(db, woId);
  const advanceOutstandingPaise = Math.max(0, advanceGivenPaise - advanceRecoveredPaise);

  const recoveries = await listRecoveries(db, { contractorId: wo.contractorId, projectId: wo.projectId, status: 'open' });
  const openRecoveriesPaise = recoveries.reduce((s, r) => s + r.amountPaise, 0);
  const snags = await db.execute<{ id: string; doc_no: string; unit: string; location: string }>(sql`
    select id, doc_no, unit, location from snags where project_id = ${wo.projectId} and assignee_contractor_id = ${wo.contractorId} and status in ('open', 'fixed') order by doc_no`);
  const material = (await materialCheck(db, { id: wo.id, projectId: wo.projectId, contractorId: wo.contractorId }, today))
    .filter((m) => qtyToMilli(m.excessQty) > 0n)
    .map((m) => ({ itemId: m.itemId, itemName: m.itemName, uom: m.uom, allowedQty: m.allowedQty, issuedQty: m.issuedQtyToDate, excessQty: m.excessQty, excessValuePaise: m.excessValuePaise, unrecoveredPaise: m.suggestedPaise }));
  // Review M-9: the excess not yet deducted on an RA bill, as the bill would suggest it for this order.
  const materialUnrecoveredPaise = material.reduce((s, m) => s + m.unrecoveredPaise, 0);

  const ledgerRows = await db.execute<{ code: string; net: string }>(sql`
    select a.system_key as code, coalesce(sum(l.credit_paise - l.debit_paise), 0)::text as net
    from journal_lines l join accounts a on a.id = l.account_id
    where a.system_key in ('2110', ${RETENTION_PAYABLE_ACCOUNT}, ${CONTRACTOR_ADVANCES_ACCOUNT}) and l.party_id = ${wo.contractorId} and l.project_id = ${wo.projectId}
    group by a.system_key`);
  const net = (code: string) => Number(ledgerRows.rows.find((r) => r.code === code)?.net ?? 0);
  const payable2110 = net('2110');
  const retention2150 = net(RETENTION_PAYABLE_ACCOUNT);
  const advance1140 = -net(CONTRACTOR_ADVANCES_ACCOUNT);
  const ledgerNet = payable2110 + retention2150 - advance1140;

  const unlinkedAdvance = unlinked.length > 0;
  return {
    id: wo.id,
    docNo: wo.docNo,
    title: wo.title,
    workStatus: wo.workStatus,
    contractorId: wo.contractorId,
    contractorName: wo.contractorName,
    contractorPan: wo.contractorPan,
    projectId: wo.projectId,
    projectCode: wo.projectCode,
    projectName: wo.projectName,
    woDate: wo.woDate,
    asOf: today,
    contractValuePaise: wo.valuePaise,
    workValuePaise: Number(measured.rows[0]?.paise ?? 0),
    billedPaise,
    billCount: bills.rows.length,
    tdsPaise,
    /** The TDS sections deducted, each with the section 393 note (CA to confirm). */
    tdsLabel: [...sections].map(tdsSectionLabel).join('; ') || `TDS (${TDS_SECTION_393_NOTE})`,
    /** Pass 11, 3.4: work settled before the ERP, with the TDS deducted then (not in tdsQuarter, which reads journals). */
    beforeErp: await (async () => {
      const b = await workBeforeErp(db, woId);
      return { settledPaise: b.settledPaise, tdsPaise: b.tdsPaise, text: b.text, tdsLabel: b.tdsLabel };
    })(),
    paidPaise,
    payablePaise,
    retentionHeldPaise,
    retentionNote: RETENTION_RELEASE_NOTE,
    advanceAgreedPaise: wo.advancePaise,
    advanceGivenPaise,
    advanceRecoveredPaise,
    advanceOutstandingPaise,
    unlinkedAdvance,
    unlinkedAdvancePaise: unlinked.reduce((s, u) => s + u.amountPaise, 0),
    advanceNote: unlinkedAdvance ? ADVANCE_CANNOT_CHECK : null,
    openRecoveries: recoveries.map((r) => ({ id: r.id, description: r.description, sourceNo: r.sourceNo, amountPaise: r.amountPaise })),
    openRecoveriesPaise,
    openSnags: snags.rows.map((s) => ({ id: s.id, docNo: s.doc_no, unit: s.unit, location: s.location })),
    materialOverNorm: material,
    materialUnrecoveredPaise,
    ledger: {
      payablePaise: payable2110,
      retentionPaise: retention2150,
      advancePaise: advance1140,
      netPaise: ledgerNet,
      /** Ledger less the sheet (payable + retention − advance outstanding); 0 when they tie. */
      differencePaise: ledgerNet - (payablePaise + retentionHeldPaise - advanceOutstandingPaise),
    },
    toAcknowledgePaise: advanceOutstandingPaise + openRecoveriesPaise + materialUnrecoveredPaise,
    closeReason: wo.closeReason,
    closedAt: wo.closedAt,
    closeAckPaise: wo.closeAckPaise,
  };
}
export type WorkOrderFinalAccount = Awaited<ReturnType<typeof workOrderFinalAccount>>;

/**
 * The final account's check when an order is closed (called by `closeWorkOrder`): ruling 9
 * refuses while an advance on the site names no order (409 ADVANCE_UNLINKED). With an advance or
 * a recovery outstanding, a manager is refused (409 WO_FINAL_OWNER) and the owner must give that
 * exact figure (422 WO_FINAL_ACK). Returns the figure acknowledged, or null when nothing is outstanding.
 */
export async function assertFinalAccountClosable(db: DbOrTx, woId: string, role: string, acknowledgePaise: number | undefined): Promise<number | null> {
  const fa = await workOrderFinalAccount(db, woId);
  if (fa.unlinkedAdvance) throw new DomainError('ADVANCE_UNLINKED', 409, ERROR_MESSAGES.ADVANCE_UNLINKED(rupeesText(fa.unlinkedAdvancePaise)));
  const figure = fa.toAcknowledgePaise;
  if (figure <= 0) return null;
  if (role !== 'owner') throw new DomainError('WO_FINAL_OWNER', 409, ERROR_MESSAGES.WO_FINAL_OWNER(rupeesText(figure)));
  if (acknowledgePaise !== figure) throw new DomainError('WO_FINAL_ACK', 422, ERROR_MESSAGES.WO_FINAL_ACK(rupeesText(figure)));
  return figure;
}

const idParams = z.object({ id: z.string().uuid() });

/** GET /api/work-orders/:id/final-account: the office only (money); supervisors get 403. */
export async function finalAccountRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/work-orders/:id/final-account', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return workOrderFinalAccount(app.db, id);
  });
}

