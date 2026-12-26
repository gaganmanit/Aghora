import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { GST_RECON_STATUSES, gstAdvanceAdjustSchema, gstAdvanceCreateSchema, gstPaymentSchema, gstPortalCreditSchema, gstSetOffSchema, gstr2bImportSchema, gstReconActionSchema, periodSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { gstPortalCredit, gstr2bImports } from '../db/schema/gst.js';
import { users } from '../db/schema/identity.js';
import { gstSummary, monthRange } from '../reports/gst-summary.js';
import { todayIst } from '../approvals/workflow.js';
import { activeUsersWithRoles, notify } from '../alerts/notifications.js';
import { adjustAdvance, advanceCandidates, advancesForMonth, listAdvances, markAdvance } from './advances.js';
import { gstr1Summary } from './outward.js';
import { makeGstPayment, makeGstSetOff, setOffOf } from './setOff.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { gstHolds, importGstr2b, reconcilePeriod, reconItems, reconSummary, resolveReconItem } from './reconcile.js';
import { rupeesText } from '../alerts/text.js';

const snapshot = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
const expectedDecision = z.string().regex(/^"[0-9a-f]{64}"$/).transform(v => v.slice(1, -1)).optional();
const periodQuery = z.object({ period: periodSchema.optional() });
const reconQuery = z.object({ period: periodSchema, status: z.enum(GST_RECON_STATUSES).optional() });
const idParams = z.object({ id: z.string().uuid() });
const reconcileBody = z.object({ period: periodSchema }).strict();
const invoiceQuery = z.object({ partyId: z.string().uuid() });

const thisMonth = () => todayIst().slice(0, 7);

function ctx(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/**
 * The GST figures of a month in one place: output and input tax (Rule 88A set-off), tax on
 * advances, the GSTR-2B reconciliation (match rate, ITC at risk) and GST held from suppliers.
 */
export async function gstMonthSummary(db: DbOrTx, period: string) {
  const { from, to } = monthRange(period);
  const books = await gstSummary(db, period);
  const recon = await reconSummary(db, period);
  const advances = await advancesForMonth(db, from, to);
  const holds = await gstHolds(db);
  const sum = (h: { cgst: number; sgst: number; igst: number }) => h.cgst + h.sgst + h.igst;
  // Pass 10, 1.3: the portal's closing credit as typed, and portal less books per head.
  const [portal] = await db.select().from(gstPortalCredit).where(eq(gstPortalCredit.period, period));
  const portalCredit = portal ? { cgst: portal.cgstPaise, sgst: portal.sgstPaise, igst: portal.igstPaise, enteredAt: portal.enteredAt } : null;
  const portalDifference = portal
    ? { cgst: portal.cgstPaise - books.carryForward.cgst, sgst: portal.sgstPaise - books.carryForward.sgst, igst: portal.igstPaise - books.carryForward.igst }
    : null;
  // Pass 10, 1.4: the month's payable in three lines that add up, then the credit and the cash.
  const invoicesPaise = sum(books.output.totals);
  const advancesReceivedPaise = sum(books.advances.received);
  const advancesAdjustedPaise = sum(books.advances.adjusted);
  const liabilityPaise = invoicesPaise + advancesReceivedPaise - advancesAdjustedPaise;
  const creditUsedPaise = books.utilisation.reduce((s, u) => s + u.paise, 0);
  const cashPaise = sum(books.netPayable);
  const unmarkedReceipts = (await advanceCandidates(db)).filter((c) => c.date >= from && c.date <= to);
  // Pass 10, 1.5: whether GSTR-3B is marked filed, and the month's set-off and payment.
  const [filed] = await db.select({ period: complianceFilings.period }).from(complianceFilings).where(and(eq(complianceFilings.kind, 'gstr3b'), eq(complianceFilings.period, period)));
  const setOff = await setOffOf(db, period);
  return {
    period,
    payable: { invoicesPaise, advancesReceivedPaise, advancesAdjustedPaise, liabilityPaise, creditUsedPaise, cashPaise },
    unmarkedReceipts,
    gstr3bFiled: !!filed,
    setOff,
    openingCreditPaise: sum(books.openingCredit),
    portalCredit,
    portalDifference,
    outputTaxPaise: sum(books.output.totals),
    inputTaxPaise: sum(books.input.totals),
    netPayablePaise: sum(books.netPayable),
    carryForwardPaise: sum(books.carryForward),
    books,
    advances,
    reconciliation: recon,
    heldFromSuppliersPaise: holds.reduce((s, h) => s + h.flaggedPaise, 0),
    holds,
  };
}

/**
 * M4 GST: GSTR-2B import and reconciliation with accept/flag, GSTR-1 style outward summary,
 * GST on advances, and the month's summary. Reading needs reports.view; changes gst.manage.
 */
export async function gstRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requirePermission('reports.view')];
  const managers = [app.authenticate, requirePermission('gst.manage')];

  app.get('/api/gst/summary', { preHandler: readers }, async (req) => {
    const q = periodQuery.parse(req.query);
    return app.db.transaction(tx => gstMonthSummary(tx, q.period ?? thisMonth()), snapshot);
  });

  /** Pass 10, 1.3: the electronic credit ledger's closing balance for a month, as typed from the portal. */
  app.put('/api/gst/portal-credit/:period', { preHandler: managers }, async (req) => {
    const { period } = z.object({ period: periodSchema }).parse(req.params);
    const body = gstPortalCreditSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(gstPortalCredit).where(eq(gstPortalCredit.period, period)).for('update');
      const values = { period, ...body, enteredBy: actor.id, enteredAt: new Date() };
      const [row] = await tx.insert(gstPortalCredit).values(values).onConflictDoUpdate({ target: gstPortalCredit.period, set: values }).returning();
      await writeAudit(tx, { actor, ...audit, action: before ? 'update' : 'create', entity: 'gst_portal_credit', entityId: period, before: before ?? undefined, after: row });
      return row!;
    });
  });

  /** Pass 10, 1.5: the draft set-off journal of a month whose GSTR-3B is filed. */
  app.post('/api/gst/set-off', { preHandler: managers }, async (req, reply) => {
    const { period } = gstSetOffSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => makeGstSetOff(tx, period, actor, audit)));
  });

  /** Pass 10, 1.5: the draft bank payment of the month's GST, by challan. */
  app.post('/api/gst/set-off/:period/payment', { preHandler: managers }, async (req, reply) => {
    const { period } = z.object({ period: periodSchema }).parse(req.params);
    const body = gstPaymentSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => makeGstPayment(tx, period, body, actor, audit)));
  });

  app.get('/api/gst/gstr2b/imports', { preHandler: readers }, async () => {
    return app.db
      .select({
        id: gstr2bImports.id,
        period: gstr2bImports.period,
        fileName: gstr2bImports.fileName,
        gstin: gstr2bImports.gstin,
        invoiceCount: gstr2bImports.invoiceCount,
        creditNoteCount: gstr2bImports.creditNoteCount,
        skipped: gstr2bImports.skipped,
        importedAt: gstr2bImports.importedAt,
        importedByName: users.name,
        replacedAt: gstr2bImports.replacedAt,
      })
      .from(gstr2bImports)
      .innerJoin(users, eq(users.id, gstr2bImports.importedBy))
      .orderBy(desc(gstr2bImports.importedAt))
      .limit(100);
  });

  app.post('/api/gst/gstr2b/import', { preHandler: managers, bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    const body = gstr2bImportSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    const out = await app.db.transaction((tx) => importGstr2b(tx, body, actor, audit));
    return reply.status(201).send(out);
  });

  app.post('/api/gst/reconcile', { preHandler: managers }, async (req) => {
    const { period } = reconcileBody.parse(req.body);
    const { actor, audit } = ctx(req);
    return app.db.transaction((tx) => reconcilePeriod(tx, period, actor, audit));
  });

  app.get('/api/gst/reconciliation', { preHandler: readers }, async (req) => {
    const q = reconQuery.parse(req.query);
    return app.db.transaction(async tx => ({
      summary: await reconSummary(tx, q.period),
      items: await reconItems(tx, q.period, q.status),
    }), snapshot);
  });

  app.post('/api/gst/reconciliation/:id/resolve', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = gstReconActionSchema.parse(req.body);
    const revision = expectedDecision.parse(req.headers['if-match']);
    const { actor, audit } = ctx(req);
    return app.db.transaction(async (tx) => {
      const row = await resolveReconItem(tx, id, body.resolution, body.note, actor, audit, revision);
      if (body.resolution === 'flagged') {
        const recipients = (await activeUsersWithRoles(tx, ['owner', 'accountant'])).filter((u) => u !== actor.id);
        await notify(tx, recipients, {
          kind: 'gst',
          severity: 'warning',
          title: `GST held: ${row.invoiceNo} (${row.status.replace(/_/g, ' ')})`,
          body: `Hold ${rupeesText(row.itcAtRiskPaise)} GST from the supplier until it is fixed. ${body.note ?? ''}`.trim(),
          link: `/gst?period=${row.period}`,
          entityType: 'gst_recon_item',
          entityId: row.id,
        });
      }
      return row;
    });
  });

  app.get('/api/gst/holds', { preHandler: readers }, async () => gstHolds(app.db));

  app.get('/api/gst/gstr1', { preHandler: readers }, async (req) => {
    const q = periodQuery.parse(req.query);
    return gstr1Summary(app.db, q.period ?? thisMonth());
  });

  app.get('/api/gst/advances', { preHandler: readers }, async () => listAdvances(app.db));

  app.get('/api/gst/advances/candidates', { preHandler: readers }, async () => advanceCandidates(app.db));

  /** Approved tax invoices to a client, to set an advance off against. */
  app.get('/api/gst/advances/invoices', { preHandler: readers }, async (req) => {
    const { partyId } = invoiceQuery.parse(req.query);
    return app.db
      .select({ id: salesInvoices.id, docNo: salesInvoices.docNo, invoiceDate: salesInvoices.invoiceDate, taxablePaise: salesInvoices.taxablePaise, totalPaise: salesInvoices.totalPaise })
      .from(salesInvoices)
      .where(and(eq(salesInvoices.partyId, partyId), eq(salesInvoices.status, 'posted'), isNotNull(salesInvoices.docNo)))
      .orderBy(desc(salesInvoices.invoiceDate));
  });

  app.post('/api/gst/advances', { preHandler: managers }, async (req, reply) => {
    const body = gstAdvanceCreateSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => markAdvance(tx, body, actor, audit)));
  });

  app.post('/api/gst/advances/:id/adjust', { preHandler: managers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = gstAdvanceAdjustSchema.parse(req.body);
    const { actor, audit } = ctx(req);
    return reply.status(201).send(await app.db.transaction((tx) => adjustAdvance(tx, id, body, actor, audit)));
  });
}
