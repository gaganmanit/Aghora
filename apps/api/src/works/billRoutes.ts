import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dateSchema, finalAccountReopenSchema, finalAccountSignSchema, runningBillCreateSchema, worksFinalAccountSaveSchema, worksOldInvoiceCheckSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { lockBooking } from '../sales/bookings.js';
import { actorAndAudit, officeOnly } from '../sales/common.js';
import { createRunningBill, getWorksBill, planRunningBill } from './bills.js';
import { checkOldInvoices, reopenWorksFinalAccount, saveWorksFinalAccount, signWorksFinalAccount, worksFinalAccount } from './finalAccount.js';
import { worksBooking } from './jobLines.js';
// 2.5: the two billing reminders register themselves.
import './reminders.js';

const idParams = z.object({ id: z.string().uuid() });
const previewQuery = z.object({ billDate: dateSchema.optional() });

/**
 * Pass 12, Group 2: running bills (2.2) and the final account by trade (2.4) of a works booking.
 * The office reads them; bills.create raises a running bill. Supervisors never see a bill.
 */
export async function worksBillRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);

  /** What a running bill dated `billDate` (default today) would take. It writes nothing. */
  app.get('/api/bookings/:id/running-bill/preview', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { billDate } = previewQuery.parse(req.query);
    await worksBooking(app.db, id);
    return planRunningBill(app.db, id, billDate ?? todayIst());
  });

  /** A running bill: a draft sales invoice for the invoice approvals. The same request id again returns the first (200). */
  app.post('/api/bookings/:id/running-bills', { preHandler: [app.authenticate, requirePermission('bills.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = runningBillCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const { bill, replayed } = await app.db.transaction((tx) => createRunningBill(tx, lockBooking, id, body, actor, audit));
    return reply.status(replayed ? 200 : 201).send(bill);
  });

  app.get('/api/works-bills/:id', { preHandler: readers }, async (req) => getWorksBill(app.db, idParams.parse(req.params).id));

  // --- 2.4: the final account by trade ---------------------------------------------------------

  app.get('/api/bookings/:id/works-final-account', { preHandler: readers }, async (req) => worksFinalAccount(app.db, idParams.parse(req.params).id));

  /** The final quantities (bookings.manage), while the account is a draft. */
  app.put('/api/bookings/:id/works-final-account', { preHandler: [app.authenticate, requirePermission('bookings.manage')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = worksFinalAccountSaveSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => saveWorksFinalAccount(tx, id, body, actor, audit));
    return worksFinalAccount(app.db, id);
  });

  /** Signed by both sides (bookings.approve: owner or manager): raises the final bill or the credit notes as drafts. */
  app.post('/api/bookings/:id/works-final-account/sign', { preHandler: [app.authenticate, requirePermission('bookings.approve')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = finalAccountSignSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => signWorksFinalAccount(tx, id, body, actor, audit));
    return worksFinalAccount(app.db, id);
  });

  /**
   * Pass 13 T-1: the owner checks the old invoices of the client in the approved opening that could be
   * for this job, once per booking, with a reason; signing then goes ahead. The same request id again
   * returns the account as it is (200).
   */
  app.post('/api/bookings/:id/works-final-account/old-invoices/check', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = worksOldInvoiceCheckSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => checkOldInvoices(tx, id, body, actor, audit));
    return worksFinalAccount(app.db, id);
  });

  /** The owner reopens it while what it raised is still a draft (409 WORKS_FINAL_ACCOUNT_IN_USE otherwise). */
  app.post('/api/bookings/:id/works-final-account/reopen', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = finalAccountReopenSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => reopenWorksFinalAccount(tx, id, reason, actor, audit));
    return worksFinalAccount(app.db, id);
  });
}
