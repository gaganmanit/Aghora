import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  fyOf,
  measureDimensions,
  MEASUREMENT_PREFIX,
  mbCreateSchema,
  mbPatchSchema,
  measuredQty,
  milliToQty,
  qtyToMilli,
  trimQty,
  type DocStatus,
  type MbCreate,
  type MbPatch,
  type MeasureType,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  hasAttachment,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { measurementBooks, measurementLines, raBills, workOrderItems, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { beforeErpQtyByItem } from './beforeErp.js';
import { actorAndAudit, omit, qtyOut, type AuditInfo } from './common.js';

const DOC_TYPE = 'measurement';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  workOrderId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  unbilled: z.enum(['true']).optional(),
});

const notOpen = () => new DomainError('WO_NOT_OPEN', 409, 'Measurements are recorded only against an issued, open work order');

/** The work order a measurement is against: issued and open; the user must be on its project. */
async function openWorkOrder(db: Tx, woId: string, user: Pick<AuthUser, 'role' | 'projectIds'>) {
  const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, woId)).for('update');
  if (!wo) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown work order');
  assertProjectAccess(user as AuthUser, wo.projectId);
  if (wo.status !== 'posted' || wo.workStatus !== 'open') throw notOpen();
  return wo;
}

interface PreparedMb {
  header: { workOrderId: string; projectId: string; contractorId: string; mbDate: string; notes: string | null };
  lines: Array<Omit<typeof measurementLines.$inferInsert, 'id' | 'mbId'>>;
}

/**
 * Checks a measurement sheet and works out each row's quantity from its dimensions (shared
 * `measuredQty`): the order issued and open, dated between the order date and today, every
 * row on one of the order's scope lines (BAD_WO_ITEM) with the dimensions its measure type
 * needs (MISSING_DIMENSION), and no scope line measured below zero on the sheet once
 * deductions are taken (NEGATIVE_MEASUREMENT).
 */
async function prepareMb(db: Tx, input: MbCreate, user: Pick<AuthUser, 'role' | 'projectIds'>): Promise<PreparedMb> {
  const wo = await openWorkOrder(db, input.workOrderId, user);
  if (input.mbDate < wo.woDate) throw new DomainError('BAD_DATE', 422, 'A measurement cannot be dated before its work order');
  if (input.mbDate > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'A measurement cannot be dated in the future');
  const woItems = await db.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, wo.id));
  const byId = new Map(woItems.map((i) => [i.id, i]));
  const net = new Map<string, bigint>();
  const lines = input.lines.map((l, n) => {
    const item = byId.get(l.woItemId);
    if (!item) throw new DomainError('BAD_WO_ITEM', 422, `Row ${n + 1} is not on this work order`);
    let q: string;
    try {
      q = measuredQty(item.measureType as MeasureType, l);
    } catch (e) {
      throw new DomainError('MISSING_DIMENSION', 422, `Row ${n + 1} (${item.description}): ${(e as Error).message.toLowerCase()}`);
    }
    if (qtyToMilli(q) === 0n) throw new DomainError('ZERO_MEASUREMENT', 422, `Row ${n + 1} measures to zero`);
    net.set(item.id, (net.get(item.id) ?? 0n) + qtyToMilli(q));
    const dims = measureDimensions(item.measureType as MeasureType, l);
    const needs = (d: 'length' | 'breadth' | 'height') => dims.includes(d);
    return {
      lineNo: n + 1,
      woItemId: item.id,
      location: l.location ?? null,
      description: l.description ?? null,
      nos: item.measureType === 'direct' ? '1' : l.nos,
      length: needs('length') ? l.length ?? null : null,
      breadth: needs('breadth') ? l.breadth ?? null : null,
      height: needs('height') ? l.height ?? null : null,
      qty: q,
      deduction: l.deduction,
    };
  });
  for (const [itemId, total] of net) {
    if (total <= 0n) throw new DomainError('NEGATIVE_MEASUREMENT', 422, `${byId.get(itemId)!.description}: deductions are more than the measured work`);
  }
  return {
    header: { workOrderId: wo.id, projectId: wo.projectId, contractorId: wo.contractorId, mbDate: input.mbDate, notes: input.notes ?? null },
    lines,
  };
}

async function saveMb(tx: Tx, id: string, p: PreparedMb) {
  await tx.update(measurementBooks).set({ ...p.header, updatedAt: new Date() }).where(eq(measurementBooks.id, id));
  await tx.delete(measurementLines).where(eq(measurementLines.mbId, id));
  await tx.insert(measurementLines).values(p.lines.map((l) => ({ ...l, mbId: id })));
}

/**
 * A measurement sheet with its rows and, per scope line, the abstract: contract quantity,
 * verified before (other verified sheets of the order), this sheet, cumulative, and whether
 * the cumulative runs past the contract quantity.
 */
export async function getMeasurement(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: measurementBooks.id,
      docNo: measurementBooks.docNo,
      workOrderId: measurementBooks.workOrderId,
      woNo: workOrders.docNo,
      woTitle: workOrders.title,
      contractModel: workOrders.contractModel,
      projectId: measurementBooks.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      contractorId: measurementBooks.contractorId,
      contractorName: parties.name,
      mbDate: measurementBooks.mbDate,
      notes: measurementBooks.notes,
      status: measurementBooks.status,
      verifiedAt: measurementBooks.verifiedAt,
      raBillId: measurementBooks.raBillId,
      raBillNo: raBills.docNo,
      raBillStatus: raBills.status,
      /** Pass 12, 4.2: the client measurement this book is a copy of. */
      jobMeasurementId: measurementBooks.jobMeasurementId,
      createdBy: measurementBooks.createdBy,
      createdAt: measurementBooks.createdAt,
      updatedAt: measurementBooks.updatedAt,
    })
    .from(measurementBooks)
    .innerJoin(workOrders, eq(workOrders.id, measurementBooks.workOrderId))
    .innerJoin(projects, eq(projects.id, measurementBooks.projectId))
    .innerJoin(parties, eq(parties.id, measurementBooks.contractorId))
    .leftJoin(raBills, eq(raBills.id, measurementBooks.raBillId))
    .where(eq(measurementBooks.id, id));
  if (!h) throw docNotFound();
  const rows = await db
    .select({
      id: measurementLines.id,
      lineNo: measurementLines.lineNo,
      woItemId: measurementLines.woItemId,
      itemDescription: workOrderItems.description,
      uom: workOrderItems.uom,
      measureType: workOrderItems.measureType,
      location: measurementLines.location,
      description: measurementLines.description,
      nos: measurementLines.nos,
      length: measurementLines.length,
      breadth: measurementLines.breadth,
      height: measurementLines.height,
      qty: measurementLines.qty,
      deduction: measurementLines.deduction,
    })
    .from(measurementLines)
    .innerJoin(workOrderItems, eq(workOrderItems.id, measurementLines.woItemId))
    .where(eq(measurementLines.mbId, id))
    .orderBy(asc(measurementLines.lineNo));
  const lines = rows.map((r) => ({
    ...r,
    nos: qtyOut(r.nos)!,
    length: qtyOut(r.length),
    breadth: qtyOut(r.breadth),
    height: qtyOut(r.height),
    qty: qtyOut(r.qty)!,
  }));

  const woItems = await db.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, h.workOrderId)).orderBy(asc(workOrderItems.lineNo));
  const before = await db
    .select({ id: measurementLines.woItemId, qty: sql<string>`sum(${measurementLines.qty})::numeric(14,3)::text` })
    .from(measurementLines)
    .innerJoin(measurementBooks, eq(measurementBooks.id, measurementLines.mbId))
    .where(and(eq(measurementBooks.workOrderId, h.workOrderId), eq(measurementBooks.status, 'posted'), ne(measurementBooks.id, id)))
    .groupBy(measurementLines.woItemId);
  const beforeBy = new Map(before.map((b) => [b.id, qtyToMilli(b.qty)]));
  // Pass 11, 3.4: work settled before the ERP is earlier quantity too, so the over-quantity rule sees it.
  for (const [itemId, qty] of await beforeErpQtyByItem(db, woItems.map((i) => i.id))) beforeBy.set(itemId, (beforeBy.get(itemId) ?? 0n) + qty);
  const thisBy = new Map<string, bigint>();
  for (const l of lines) thisBy.set(l.woItemId, (thisBy.get(l.woItemId) ?? 0n) + qtyToMilli(l.qty));
  const abstract = woItems
    .filter((i) => thisBy.has(i.id))
    .map((i) => {
      const prev = beforeBy.get(i.id) ?? 0n;
      const now = thisBy.get(i.id)!;
      const cum = prev + now;
      return {
        woItemId: i.id,
        description: i.description,
        uom: i.uom,
        measureType: i.measureType,
        contractQty: qtyOut(i.qty)!,
        previousQty: milliToQty(prev),
        thisQty: milliToQty(now),
        cumulativeQty: milliToQty(cum),
        exceeds: cum > qtyToMilli(i.qty),
      };
    });
  return { ...h, lines, abstract, attachments: await attachmentsOf(db, DOC_TYPE, id), history: await historyOf(db, DOC_TYPE, id) };
}
export type MeasurementDetail = Awaited<ReturnType<typeof getMeasurement>>;

/** Measurement sheets, newest first, with a short summary of what was measured. */
export async function listMeasurements(
  db: DbOrTx,
  f: { status?: DocStatus; workOrderId?: string; projectId?: string; projectIds?: string[]; unbilled?: boolean },
) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(measurementBooks.status, f.status) : ne(measurementBooks.status, 'cancelled'),
    f.workOrderId ? eq(measurementBooks.workOrderId, f.workOrderId) : undefined,
    f.projectId ? eq(measurementBooks.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(measurementBooks.projectId, f.projectIds) : undefined,
    f.unbilled ? and(eq(measurementBooks.status, 'posted'), sql`${measurementBooks.raBillId} is null`) : undefined,
  ];
  return db
    .select({
      id: measurementBooks.id,
      docNo: measurementBooks.docNo,
      workOrderId: measurementBooks.workOrderId,
      woNo: workOrders.docNo,
      woTitle: workOrders.title,
      projectId: measurementBooks.projectId,
      projectCode: projects.code,
      contractorId: measurementBooks.contractorId,
      contractorName: parties.name,
      mbDate: measurementBooks.mbDate,
      status: measurementBooks.status,
      raBillId: measurementBooks.raBillId,
      raBillNo: raBills.docNo,
      createdBy: measurementBooks.createdBy,
      createdAt: measurementBooks.createdAt,
      lineCount: sql<number>`(select count(*)::int from ${measurementLines} ml where ml.mb_id = "measurement_books"."id")`,
      summary: sql<string>`(select string_agg(s.d || ' ' || trim(trailing '.' from trim(trailing '0' from s.q::text)) || ' ' || s.u, ', ' order by s.n) from (select i.description d, i.uom u, min(i.line_no) n, sum(l.qty) q from ${measurementLines} l join ${workOrderItems} i on i.id = l.wo_item_id where l.mb_id = "measurement_books"."id" group by i.id, i.description, i.uom) s)`,
    })
    .from(measurementBooks)
    .innerJoin(workOrders, eq(workOrders.id, measurementBooks.workOrderId))
    .innerJoin(projects, eq(projects.id, measurementBooks.projectId))
    .innerJoin(parties, eq(parties.id, measurementBooks.contractorId))
    .leftJoin(raBills, eq(raBills.id, measurementBooks.raBillId))
    .where(and(...conds))
    .orderBy(desc(measurementBooks.mbDate), desc(measurementBooks.createdAt));
}

function asInput(mb: MeasurementDetail): MbCreate {
  return {
    workOrderId: mb.workOrderId,
    mbDate: mb.mbDate,
    notes: mb.notes,
    lines: mb.lines.map((l) => ({
      woItemId: l.woItemId,
      location: l.location,
      description: l.description,
      nos: l.nos,
      length: l.length,
      breadth: l.breadth,
      height: l.height,
      qty: l.measureType === 'direct' ? trimQty(l.qty.replace('-', '')) : null,
      deduction: l.deduction,
    })),
  };
}

const snapshot = (mb: MeasurementDetail) => omit(mb, ['attachments', 'history']);

export async function createMeasurement(tx: Tx, input: MbCreate, user: AuthUser, audit: AuditInfo = {}) {
  const p = await prepareMb(tx, input, user);
  const [row] = await tx.insert(measurementBooks).values({ ...p.header, createdBy: user.id }).returning({ id: measurementBooks.id });
  await tx.insert(measurementLines).values(p.lines.map((l) => ({ ...l, mbId: row!.id })));
  const after = await getMeasurement(tx, row!.id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'measurement_books', entityId: row!.id, after: snapshot(after) });
  return after;
}

/**
 * The work order serialises its measurements, closure and new RA reservations.
 * Take it before the sheet row, matching createRaBill's WO -> measurement order.
 * Re-read the sheet after waiting so a newly acquired bill hold is authoritative.
 */
async function lockMeasurementOrder(tx: Tx, id: string): Promise<boolean> {
  const [reference] = await tx.select({ workOrderId: measurementBooks.workOrderId }).from(measurementBooks).where(eq(measurementBooks.id, id));
  if (!reference) return false;
  await tx.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.id, reference.workOrderId)).for('update');
  return true;
}

/** Edits a draft sheet (its recorder only); `lines` replaces all rows. */
export async function updateMeasurement(tx: Tx, id: string, patch: MbPatch, user: AuthUser, audit: AuditInfo = {}) {
  if (!(await lockMeasurementOrder(tx, id))) throw docNotFound();
  const [locked] = await tx.select().from(measurementBooks).where(eq(measurementBooks.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} measurement cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who recorded it can edit a draft measurement');
  const before = await getMeasurement(tx, id);
  const merged = mbCreateSchema.parse({ ...asInput(before), ...patch });
  await saveMb(tx, id, await prepareMb(tx, merged, user));
  const after = await getMeasurement(tx, id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'update', entity: 'measurement_books', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

type MbDoc = WorkflowDoc & { mbDate: string; workOrderId: string; raBillId: string | null; jobMeasurementId: string | null };

const docColumns = {
  id: measurementBooks.id,
  status: measurementBooks.status,
  date: measurementBooks.mbDate,
  mbDate: measurementBooks.mbDate,
  projectId: measurementBooks.projectId,
  createdBy: measurementBooks.createdBy,
  workOrderId: measurementBooks.workOrderId,
  raBillId: measurementBooks.raBillId,
  jobMeasurementId: measurementBooks.jobMeasurementId,
};

registerDocType<MbDoc>(DOC_TYPE, {
  table: measurementBooks as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(measurementBooks).where(eq(measurementBooks.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    if (!(await lockMeasurementOrder(tx, id))) return null;
    const [r] = await tx.select(docColumns).from(measurementBooks).where(eq(measurementBooks.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  /** The order must still be open, and the sheet needs at least one site photo (PHOTO_REQUIRED). */
  async beforeSubmit(tx, doc) {
    const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, doc.workOrderId));
    if (!wo || wo.status !== 'posted' || wo.workStatus !== 'open') throw notOpen();
    // Pass 12, 4.2: a copy of the client's measurement is met by that sheet's photos.
    const photographed = (await hasAttachment(tx, DOC_TYPE, doc.id)) || (!!doc.jobMeasurementId && (await hasAttachment(tx, 'job_measurement', doc.jobMeasurementId)));
    if (!photographed) {
      throw new DomainError('PHOTO_REQUIRED', 422, 'Add at least one site photo of the measured work before submitting');
    }
  },
  /** Verifying a sheet that takes a scope line past its contract quantity needs the verifier's reason (MB_EXCEEDS_CONTRACT). */
  async beforeApprove(tx, doc, comment, actor) {
    const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, doc.workOrderId));
    if (!wo || wo.status !== 'posted' || wo.workStatus !== 'open') throw notOpen();
    const mb = await getMeasurement(tx, doc.id);
    const over = mb.abstract.filter((a) => a.exceeds);
    if (over.length === 0) return;
    if (!comment) {
      throw new DomainError('MB_EXCEEDS_CONTRACT', 422, `${over.map((o) => o.description).join(', ')}: measured beyond the work-order quantity; say why it is accepted`);
    }
    await writeAudit(tx, { actor, action: 'verify_excess', entity: 'measurement_books', entityId: doc.id, after: { comment, over } });
  },
  /** Verify and lock: the next MB number of the sheet's FY. */
  async post(tx, doc) {
    const entryNo = await nextNumber(tx, MEASUREMENT_PREFIX, fyOf(doc.mbDate));
    await tx.update(measurementBooks).set({ verifiedAt: new Date() }).where(eq(measurementBooks.id, doc.id));
    return { entryNo, entryId: null };
  },
  /** Unlocks (cancels) a verified sheet, only while no RA bill holds it. */
  async cancel(tx, doc) {
    if (doc.raBillId) throw new DomainError('MB_BILLED', 409, 'This measurement is on an RA bill; cancel or discard the bill first');
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: measurementBooks.id,
        status: measurementBooks.status,
        date: measurementBooks.mbDate,
        amountPaise: sql<number>`coalesce((select round(sum(l.qty * i.rate_paise))::bigint from ${measurementLines} l join ${workOrderItems} i on i.id = l.wo_item_id where l.mb_id = "measurement_books"."id"), 0)::float8`,
        narration: sql<string>`${parties.name} || ' measurement, ' || coalesce(${workOrders.docNo}, '') || ' ' || ${workOrders.title}`,
        projectId: measurementBooks.projectId,
        createdBy: measurementBooks.createdBy,
        createdAt: measurementBooks.createdAt,
      })
      .from(measurementBooks)
      .innerJoin(workOrders, eq(workOrders.id, measurementBooks.workOrderId))
      .innerJoin(parties, eq(parties.id, measurementBooks.contractorId))
      .where(inArray(measurementBooks.status, statuses));
  },
});

/**
 * Measurement book: mb.record roles record sheets against issued work orders of their projects
 * and submit them with photos; an owner or manager who did not record a sheet verifies (locks)
 * or rejects it. Everyone with project access reads (no money on a sheet).
 */
export async function measurementRoutes(app: FastifyInstance): Promise<void> {
  const recorders = [app.authenticate, requirePermission('mb.record')];

  app.get('/api/measurements', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const f = { status: q.status, workOrderId: q.workOrderId, projectId: q.projectId, unbilled: q.unbilled === 'true' };
    return listMeasurements(app.db, req.user.role === 'supervisor' ? { ...f, projectIds: req.user.projectIds } : f);
  });

  app.get('/api/measurements/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    const mb = await getMeasurement(app.db, id);
    return req.user.role === 'supervisor' ? mb : withPeople(app.db, mb);
  });

  app.post('/api/measurements', { preHandler: recorders }, async (req, reply) => {
    const body = mbCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createMeasurement(tx, body, req.user, audit));
    return reply.status(201).send(req.user.role === 'supervisor' ? created : await withPeople(app.db, created));
  });

  app.patch('/api/measurements/:id', { preHandler: recorders }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = mbPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => updateMeasurement(tx, id, patch, req.user, audit));
    return req.user.role === 'supervisor' ? saved : withPeople(app.db, saved);
  });

  /** Workflow steps; supervisors may submit or discard their own sheets (the rules refuse the rest). */
  app.post('/api/measurements/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor as Actor, body.comment, { audit });
      const mb = await getMeasurement(tx, id);
      return req.user.role === 'supervisor' ? mb : withPeople(tx, mb);
    });
  });
}
