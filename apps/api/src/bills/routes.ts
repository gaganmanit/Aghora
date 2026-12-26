import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  dateSchema,
  purchaseBillCreateSchema,
  purchaseBillPatchSchema,
  debitNoteCreateSchema,
  debitNotePatchSchema,
  payablePaySchema,
  payablesDueQuery,
  salesInvoiceCreateSchema,
  salesInvoicePatchSchema,
  type DocStatus,
  type DocType,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { assertCanRead, docNotFound, getDocType, transition, withPeople, type DocWithHistory } from '../approvals/workflow.js';
import { auditContext, type AuditEvent } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { DomainError } from '../errors.js';
import {
  billSummaryWithoutMoney,
  billWithoutMoney,
  createPurchaseBill,
  getPurchaseBill,
  listPurchaseBills,
  openGrns,
  updatePurchaseBill,
} from './purchase.js';
import { draftPayablePayment, payableFor, payablesDue, payStatuses } from './payables.js';
import { todayIst } from '../approvals/workflow.js';
import { createDebitNote, getDebitNote, listDebitNotes, noteSummaryWithoutMoney, noteWithoutMoney, updateDebitNote } from './debitNotes.js';
import {
  createSalesInvoice,
  getSalesInvoice,
  invoiceSummaryWithoutMoney,
  invoiceWithoutMoney,
  listSalesInvoices,
  updateSalesInvoice,
} from './sales.js';
import './itc180Escalation.js';

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z
  .object({
    comment: z.string().max(500).optional(),
    /** cancel only: date of the reversal (default today, IST). */
    date: dateSchema.optional(),
  })
  .strict();
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional() });
const openGrnsQuery = z.object({ partyId: z.string().uuid(), projectId: z.string().uuid(), excludeBillId: z.string().uuid().optional() });

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** What the routes need from one document type. */
interface DocApi<C, P, D extends DocWithHistory, R> {
  path: string;
  docType: DocType;
  createSchema: z.ZodType<C, z.ZodTypeDef, unknown>;
  patchSchema: z.ZodType<P, z.ZodTypeDef, unknown>;
  create(tx: Tx, input: C, actor: Actor, audit: AuditInfo): Promise<D>;
  update(tx: Tx, id: string, patch: P, actor: Actor, audit: AuditInfo): Promise<D>;
  get(db: DbOrTx, id: string): Promise<D>;
  list(db: DbOrTx, filter: { status?: DocStatus; projectIds?: string[] }): Promise<R[]>;
  /** The supervisor's views: no money, no attachments (bill photos show amounts). */
  withoutMoney(doc: D): unknown;
  rowWithoutMoney(row: R): unknown;
}

function actorAndAudit(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/**
 * List, read, create, edit and workflow routes of a document type. Owner and accountant
 * create (bills.create); the office reads and acts through the workflow; supervisors may
 * only read documents on their projects, with every money field and the attachments
 * removed (the documents' canRead keeps them out of the files, inbox and workflow).
 * Office responses name the creator and the history's actors (`withPeople`); the
 * supervisor view does not.
 */
function docRoutes<C, P, D extends DocWithHistory, R>(app: FastifyInstance, api: DocApi<C, P, D, R>): void {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const writers = [app.authenticate, requirePermission('bills.create')];

  app.get(api.path, { preHandler: app.authenticate }, async (req) => {
    const { status } = listQuery.parse(req.query);
    if (req.user.role === 'supervisor') {
      return (await api.list(app.db, { status, projectIds: req.user.projectIds })).map(api.rowWithoutMoney);
    }
    return api.list(app.db, { status });
  });

  app.get(`${api.path}/:id`, { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(api.docType);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    if (req.user.role === 'supervisor') {
      // Not the document itself (canRead), only its money-free view, on their projects.
      if (!doc.projectId || !req.user.projectIds.includes(doc.projectId)) throw forbidden();
      return api.withoutMoney(await api.get(app.db, id));
    }
    assertCanRead(def, req.user, doc);
    return withPeople(app.db, await api.get(app.db, id));
  });

  app.post(api.path, { preHandler: writers }, async (req, reply) => {
    const body = api.createSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => api.create(tx, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, created));
  });

  app.patch(`${api.path}/:id`, { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = api.patchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return withPeople(app.db, await app.db.transaction((tx) => api.update(tx, id, patch, actor, audit)));
  });

  app.post(`${api.path}/:id/:action`, { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await transition(tx, api.docType, id, action, actor, body.comment, { date: body.date, audit });
      return withPeople(tx, await api.get(tx, id));
    });
  });
}

/** Purchase bills (/api/purchase-bills), supplier debit notes (/api/debit-notes) and sales invoices (/api/sales-invoices). */
export async function billRoutes(app: FastifyInstance): Promise<void> {
  /** A vendor's goods received and not billed on a project, per order (the bill form warns with these). */
  app.get('/api/purchase-bills/open-grns', { preHandler: [app.authenticate, requirePermission('bills.create')] }, async (req) => {
    const q = openGrnsQuery.parse(req.query);
    return openGrns(app.db, q.partyId, [q.projectId], q.excludeBillId);
  });
  /** Pass 8, 1.2: what is paid and open on a bill, and what Pay would pay now. */
  app.get('/api/purchase-bills/:id/payable', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    return payableFor(app.db, 'purchase_bill', id);
  });
  /** Pass 8, 1.2: drafts a payment voucher for what can be paid on the bill now (first in, first out). */
  app.post('/api/purchase-bills/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = payablePaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => draftPayablePayment(tx, 'purchase_bill', id, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, voucher));
  });
  /** Pass 8, 1.2: open bills (purchase and RA) due within `days`, MSME micro and small suppliers first. Office only. */
  app.get('/api/payables/due', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { days } = payablesDueQuery.parse(req.query);
    return payablesDue(app.db, days, todayIst());
  });
  docRoutes(app, {
    path: '/api/purchase-bills',
    docType: 'purchase_bill',
    createSchema: purchaseBillCreateSchema,
    patchSchema: purchaseBillPatchSchema,
    create: createPurchaseBill,
    update: updatePurchaseBill,
    get: getPurchaseBill,
    // Pass 8, 1.2: each posted bill's pay status for the list badge (the supervisor's view drops it).
    list: async (db, filter) => {
      const rows = await listPurchaseBills(db, filter);
      const pay = await payStatuses(db, rows);
      return rows.map((r) => ({ ...r, payStatus: pay.get(r.id) ?? null }));
    },
    withoutMoney: billWithoutMoney,
    rowWithoutMoney: billSummaryWithoutMoney,
  });
  docRoutes(app, {
    path: '/api/debit-notes',
    docType: 'debit_note',
    createSchema: debitNoteCreateSchema,
    patchSchema: debitNotePatchSchema,
    create: createDebitNote,
    update: updateDebitNote,
    get: getDebitNote,
    list: listDebitNotes,
    withoutMoney: noteWithoutMoney,
    rowWithoutMoney: noteSummaryWithoutMoney,
  });
  docRoutes(app, {
    path: '/api/sales-invoices',
    docType: 'sales_invoice',
    createSchema: salesInvoiceCreateSchema,
    patchSchema: salesInvoicePatchSchema,
    create: createSalesInvoice,
    update: updateSalesInvoice,
    get: getSalesInvoice,
    list: listSalesInvoices,
    withoutMoney: invoiceWithoutMoney,
    rowWithoutMoney: invoiceSummaryWithoutMoney,
  });
}
