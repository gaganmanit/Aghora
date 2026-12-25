import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  coverEndsOn,
  DEFAULT_WORKS_HANDOVER_CHECKLIST,
  milliToQty,
  normalizeMilestone as normalizeKey,
  qtyToMilli,
  worksDefectText,
  worksHandoverCreateSchema,
  type WorksHandoverCreate,
} from '@aghora/shared';
import { assertCanRead, docNotFound, getDocType } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { handovers, snags } from '../db/schema/quality.js';
import { worksFinalAccountLines, worksFinalAccounts } from '../db/schema/sales.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { activeProject } from '../inventory/common.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';
import { clientMaterialLeft } from '../works/clientMaterial.js';
import { jobLinesOf, notWorks, worksBooking } from '../works/jobLines.js';
import { jobProgress } from '../works/measurements.js';
import { checkDlpMonths, handoverDlpDefault } from './dlpDefault.js';
import { getHandover } from './handovers.js';
import { lockHandoverUnits } from './handoverLock.js';

/**
 * Pass 12, 3.11: a works job's completion note. "Hand over the job" makes a handover of kind
 * 'works' for the booking: no unit is asked (the unit text is the booking number, so one live note
 * per job holds), no keys or meter readings; its checklist is the works one. Its defect repair months
 * start from what the quotation offered (source 'quotation'); fewer need a reason. The print lists
 * each job line's final quantity (the signed final account's, else measured up to the agreed), the snags closed, the client's material still with us, the defect
 * period and the client's signature line. No money on it, for any role.
 */

const bookingParams = z.object({ id: z.string().uuid() });

/** What a new completion note starts with. */
export async function worksHandoverDefault(db: DbOrTx, bookingId: string) {
  const b = await worksBooking(db, bookingId);
  if (!b.projectId) throw notWorks();
  const d = await handoverDlpDefault(db, { projectId: b.projectId, unit: b.bookingNo, bookingId });
  const [client] = await db.select({ name: parties.name }).from(parties).where(eq(parties.id, b.clientPartyId));
  const [live] = await db
    .select({ id: handovers.id })
    .from(handovers)
    .where(and(eq(handovers.projectId, b.projectId), eq(handovers.unitKey, normalizeKey(b.bookingNo)), eq(handovers.kind, 'works')))
    .orderBy(asc(handovers.createdAt));
  return {
    bookingId,
    bookingNo: b.bookingNo,
    projectId: b.projectId,
    clientName: client?.name ?? null,
    months: d.months,
    source: d.source,
    quoteNo: d.agreementNo,
    checklist: [...DEFAULT_WORKS_HANDOVER_CHECKLIST],
    handoverId: live?.id ?? null,
  };
}

/** Makes the completion note (handover.manage). 409 UNIT_HANDOVER_EXISTS when the job has a live one. */
export async function createWorksHandover(tx: Tx, bookingId: string, input: WorksHandoverCreate, user: AuthUser, audit: AuditInfo = {}) {
  const b = await worksBooking(tx, bookingId);
  if (!b.projectId) throw notWorks();
  await activeProject(tx, b.projectId, user);
  await lockHandoverUnits(tx, b.projectId, [b.bookingNo]);
  const dlp = checkDlpMonths(await handoverDlpDefault(tx, { projectId: b.projectId, unit: b.bookingNo, bookingId }), input.dlpMonths, input.dlpReason);
  try {
    const [row] = await tx
      .insert(handovers)
      .values({
        projectId: b.projectId,
        unit: b.bookingNo,
        unitKey: normalizeKey(b.bookingNo),
        bookingId,
        kind: 'works',
        handoverDate: input.handoverDate,
        receivedBy: input.receivedBy,
        dlpMonths: input.dlpMonths,
        dlpEndsOn: coverEndsOn(input.handoverDate, input.dlpMonths),
        checklist: input.checklist.map((c) => ({ label: c.label, handed: c.handed, note: c.note ?? null })),
        notes: input.notes ?? null,
        ...dlp,
        createdBy: user.id,
      })
      .returning({ id: handovers.id });
    await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'handovers', entityId: row!.id, after: { ...input, bookingId, kind: 'works', ...dlp } });
    return row!.id;
  } catch (err) {
    if (isUniqueViolation(err, 'handovers_unit_unique')) throw new DomainError('UNIT_HANDOVER_EXISTS', 409, `${b.bookingNo} already has a completion note; open that one`);
    throw err;
  }
}

/** The completion note's print: built from a field list with no money. */
export async function worksNote(db: DbOrTx, id: string) {
  const h = await getHandover(db, id);
  if (h.kind !== 'works' || !h.bookingId) throw notWorks();
  const lines = await jobLinesOf(db, h.bookingId);
  const [fa] = await db.select({ id: worksFinalAccounts.id, status: worksFinalAccounts.status, signedOn: worksFinalAccounts.signedOn }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, h.bookingId));
  const signed = fa?.status === 'signed';
  const finals = signed ? new Map((await db.select().from(worksFinalAccountLines).where(eq(worksFinalAccountLines.finalAccountId, fa.id))).map((l) => [l.jobLineId, l.finalQty])) : new Map<string, string>();
  const progress = new Map((await jobProgress(db, h.bookingId)).map((p) => [p.jobLineId, p.measuredQty]));
  const closed = await db
    .select({ docNo: snags.docNo, location: snags.location, description: snags.description })
    .from(snags)
    .where(and(eq(snags.projectId, h.projectId), eq(snags.status, 'closed')))
    .orderBy(asc(snags.docNo));
  return {
    id: h.id,
    docNo: h.docNo,
    status: h.status,
    bookingId: h.bookingId,
    bookingNo: h.unit,
    company: h.company,
    clientName: h.clientName,
    projectCode: h.projectCode,
    projectName: h.projectName,
    siteAddress: h.siteAddress,
    handoverDate: h.handoverDate,
    receivedBy: h.receivedBy,
    checklist: h.checklist,
    notes: h.notes,
    dlpMonths: h.dlpMonths,
    dlpEndsOn: h.dlpEndsOn,
    defectText: worksDefectText(h.dlpMonths),
    finalFrom: signed ? ('final_account' as const) : ('measured' as const),
    lines: lines.map((l) => {
      const fromFinal = signed && finals.has(l.id);
      // Unsigned, the measured total counts up to the agreed quantity, as the final account does:
      // an excess agreed as an extra is measured on its own line and printed there.
      const measured = qtyToMilli(progress.get(l.id) ?? '0');
      const agreed = qtyToMilli(l.agreedQty);
      const upToAgreed = measured > agreed ? agreed : measured;
      return {
        lineNo: l.lineNo,
        trade: l.trade,
        description: l.description,
        unit: l.unit,
        finalQty: milliToQty(fromFinal ? qtyToMilli(finals.get(l.id)!) : upToAgreed),
        from: fromFinal ? ('final_account' as const) : ('measured' as const),
      };
    }),
    snagsClosed: closed,
    clientMaterialLeft: await clientMaterialLeft(db, h.bookingId),
  };
}

export async function worksHandoverRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('handover.manage')];

  app.get('/api/bookings/:id/works-handover/default', { preHandler: writers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return worksHandoverDefault(app.db, bookingParams.parse(req.params).id);
  });

  /** Hand over the job: the completion note of a works booking, as a draft handover. */
  app.post('/api/bookings/:id/works-handover', { preHandler: writers }, async (req, reply) => {
    const { id } = bookingParams.parse(req.params);
    const body = worksHandoverCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const handoverId = await app.db.transaction((tx) => createWorksHandover(tx, id, body, req.user, audit));
    return reply.status(201).send(await getHandover(app.db, handoverId));
  });

  /** The note's print (anyone who may read the handover). */
  app.get('/api/handovers/:id/works-note', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = bookingParams.parse(req.params);
    const def = getDocType('handover');
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return worksNote(app.db, id);
  });
}
