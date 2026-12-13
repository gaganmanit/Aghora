import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  DOC_STATUSES,
  ACTIONS,
  checkDocTransition,
  fyOf,
  milliToQty,
  qtyToMilli,
  SITE_STOCK_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  STOCK_TRANSFER_PREFIX,
  stockTransferCreateSchema,
  stockTransferPatchSchema,
  trimQty,
  type DocStatus,
  type StockTransferCreate,
  type StockTransferPatch,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import { postEntry, reverseEntry, type PostLine } from '../accounting/posting.js';
import {
  assertCanRead,
  transition,
  attachmentsOf,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  todayIst,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { stockTransferLines, stockTransfers } from '../db/schema/inventory.js';
import { projects } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from '../procurement/common.js';
import { stockBalance } from '../procurement/stock.js';
import { activeProject, idParams, reverseMovements, valueOut, withoutMoney, writeMovement } from './common.js';

import { assertTransferOperator, currentTransferOperator, findTransferRequest, transferRequestFields, transferRequestMissing } from './transferRequest.js';

const DOC_TYPE = 'stock_transfer';
const nextTransferRevision = () => sql`greatest(clock_timestamp(), ${stockTransfers.updatedAt} + interval '1 millisecond')`;
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });
const fromP = alias(projects, 'from_p');
const toP = alias(projects, 'to_p');

/** Supervisors see transfers out of or into their sites. */
const touches = (user: AuthUser, t: { fromProjectId: string; toProjectId: string }) =>
  user.role !== 'supervisor' || user.projectIds.includes(t.fromProjectId) || user.projectIds.includes(t.toProjectId);

async function checkTransfer(db: DbOrTx, input: StockTransferCreate, user: AuthUser, keepItems: string[] = []) {
  await activeProject(db, input.fromProjectId, user);
  await activeProject(db, input.toProjectId);
  await loadItems(db, input.lines.map((l) => l.itemId), { allowInactive: keepItems });
  if (input.transferDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'A transfer cannot be dated in the future');
}

const headerColumns = {
  id: stockTransfers.id,
  docNo: stockTransfers.docNo,
  fromProjectId: stockTransfers.fromProjectId,
  fromProjectCode: fromP.code,
  fromProjectName: fromP.name,
  toProjectId: stockTransfers.toProjectId,
  toProjectCode: toP.code,
  toProjectName: toP.name,
  transferDate: stockTransfers.transferDate,
  vehicleNo: stockTransfers.vehicleNo,
  note: stockTransfers.note,
  valuePaise: stockTransfers.valuePaise,
  status: stockTransfers.status,
  journalEntryId: stockTransfers.journalEntryId,
  postedAt: stockTransfers.postedAt,
  createdBy: stockTransfers.createdBy,
  createdAt: stockTransfers.createdAt,
  updatedAt: stockTransfers.updatedAt,
};

export async function getTransfer(db: DbOrTx, id: string) {
  const [h] = await db
    .select(headerColumns)
    .from(stockTransfers)
    .innerJoin(fromP, eq(fromP.id, stockTransfers.fromProjectId))
    .innerJoin(toP, eq(toP.id, stockTransfers.toProjectId))
    .where(eq(stockTransfers.id, id));
  if (!h) throw docNotFound();
  const rows = await db
    .select({
      lineNo: stockTransferLines.lineNo,
      itemId: stockTransferLines.itemId,
      itemCode: items.code,
      itemName: items.name,
      uom: items.uom,
      qty: stockTransferLines.qty,
      unitCostPaise: stockTransferLines.unitCostPaise,
      valuePaise: stockTransferLines.valuePaise,
    })
    .from(stockTransferLines)
    .innerJoin(items, eq(items.id, stockTransferLines.itemId))
    .where(eq(stockTransferLines.transferId, id))
    .orderBy(asc(stockTransferLines.lineNo));
  const lines = [];
  for (const r of rows) {
    // On hand at the sending site now, and the value the line would leave at (until posted).
    const bal = await stockBalance(db, h.fromProjectId, r.itemId);
    const milli = qtyToMilli(r.qty);
    const est = bal.qtyMilli > 0n ? Number((2n * BigInt(bal.valuePaise) * (milli < bal.qtyMilli ? milli : bal.qtyMilli) + bal.qtyMilli) / (2n * bal.qtyMilli)) : 0;
    lines.push({ ...r, qty: qtyOut(r.qty)!, onHandQty: milliToQty(bal.qtyMilli), valuePaise: r.valuePaise ?? est, short: h.status !== 'posted' && milli > bal.qtyMilli });
  }
  return {
    ...h,
    valuePaise: h.status === 'posted' || h.status === 'cancelled' ? h.valuePaise : lines.reduce((s, l) => s + l.valuePaise, 0),
    lines,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type TransferDetail = Awaited<ReturnType<typeof getTransfer>>;

export async function listTransfers(db: DbOrTx, f: { status?: DocStatus; projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(stockTransfers.status, f.status) : undefined,
    f.projectId ? or(eq(stockTransfers.fromProjectId, f.projectId), eq(stockTransfers.toProjectId, f.projectId)) : undefined,
    f.projectIds ? or(inArray(stockTransfers.fromProjectId, f.projectIds), inArray(stockTransfers.toProjectId, f.projectIds)) : undefined,
  ];
  return db
    .select({
      ...headerColumns,
      itemsSummary: sql<string>`(select string_agg(i.name, ', ' order by l.line_no) from ${stockTransferLines} l join ${items} i on i.id = l.item_id where l.transfer_id = "stock_transfers"."id")`,
      lineCount: sql<number>`(select count(*)::int from ${stockTransferLines} l where l.transfer_id = "stock_transfers"."id")`,
    })
    .from(stockTransfers)
    .innerJoin(fromP, eq(fromP.id, stockTransfers.fromProjectId))
    .innerJoin(toP, eq(toP.id, stockTransfers.toProjectId))
    .where(and(...conds))
    .orderBy(desc(stockTransfers.transferDate), desc(stockTransfers.createdAt));
}

async function writeLines(tx: Tx, id: string, input: StockTransferCreate) {
  await tx.delete(stockTransferLines).where(eq(stockTransferLines.transferId, id));
  await tx.insert(stockTransferLines).values(input.lines.map((l, i) => ({ transferId: id, lineNo: i + 1, itemId: l.itemId, qty: l.qty })));
}

export async function createTransfer(tx: Tx, input: StockTransferCreate, user: AuthUser, audit: AuditInfo = {}) {
  assertTransferOperator(user, input.expectedOperatorId);
  const fields = transferRequestFields(input, user.id);
  const previous = input.requestId ? await findTransferRequest(tx, user.id, input.requestId) : null;
  const current = input.requestId ? await currentTransferOperator(tx, user) : user;
  if (previous) {
    if (!touches(current, previous)) throw transferRequestMissing();
    assertProjectAccess(current, input.fromProjectId.toLowerCase());
    if (previous.requestFingerprint !== fields.requestFingerprint) throw new DomainError('TRANSFER_REQUEST_CHANGED', 409, 'These instructions differ from the original transfer request. Review the saved transfer.');
    return { ...await getTransfer(tx, previous.id), requestId: previous.requestId!, replayed: true as const };
  }
  await checkTransfer(tx, input, current);
  const [row] = await tx
    .insert(stockTransfers)
    .values({ fromProjectId: input.fromProjectId, toProjectId: input.toProjectId, transferDate: input.transferDate, vehicleNo: input.vehicleNo ?? null, note: input.note ?? null, createdBy: user.id, ...fields })
    .returning({ id: stockTransfers.id });
  await writeLines(tx, row!.id, input);
  const after = await getTransfer(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'stock_transfers', entityId: row!.id, after });
  return { ...after, ...(fields.requestId ? { requestId: fields.requestId } : {}) };
}

export async function updateTransfer(tx: Tx, id: string, patch: StockTransferPatch, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} transfer cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft transfer');
  const current = await currentTransferOperator(tx, user);
  assertProjectAccess(current, locked.fromProjectId);
  const before = await getTransfer(tx, id);
  const merged = stockTransferCreateSchema.parse({
    fromProjectId: before.fromProjectId,
    toProjectId: before.toProjectId,
    transferDate: before.transferDate,
    vehicleNo: before.vehicleNo,
    note: before.note,
    lines: before.lines.map((l) => ({ itemId: l.itemId, qty: l.qty })),
    ...patch,
  });
  await checkTransfer(tx, merged, current, before.lines.map((l) => l.itemId));
  await tx
    .update(stockTransfers)
    .set({ fromProjectId: merged.fromProjectId, toProjectId: merged.toProjectId, transferDate: merged.transferDate, vehicleNo: merged.vehicleNo ?? null, note: merged.note ?? null, updatedAt: nextTransferRevision() })
    .where(eq(stockTransfers.id, id));
  await writeLines(tx, id, merged);
  const after = await getTransfer(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'stock_transfers', entityId: id, before, after });
  return after;
}

type TransferDoc = WorkflowDoc & { docNo: string | null; toProjectId: string };
const docColumns = {
  id: stockTransfers.id,
  status: stockTransfers.status,
  date: stockTransfers.transferDate,
  projectId: stockTransfers.fromProjectId,
  toProjectId: stockTransfers.toProjectId,
  createdBy: stockTransfers.createdBy,
  journalEntryId: stockTransfers.journalEntryId,
  docNo: stockTransfers.docNo,
};

registerDocType<TransferDoc>(DOC_TYPE, {
  table: stockTransfers as never,
  nextRevision: nextTransferRevision,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(stockTransfers).where(eq(stockTransfers.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
    return r ?? null;
  },
  /** The sending site must have the stock now (INSUFFICIENT_STOCK); numbered STR on the first submit. */
  async beforeSubmit(tx, doc) {
    const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, doc.id));
    if (lines.length === 0) throw new DomainError('NO_LINES', 422, 'Add at least one item');
    for (const l of lines) {
      const bal = await stockBalance(tx, doc.projectId!, l.itemId);
      if (qtyToMilli(l.qty) > bal.qtyMilli) {
        const [it] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, l.itemId));
        throw new DomainError('INSUFFICIENT_STOCK', 422, `Only ${trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n))} ${it!.uom} of ${it!.name} is on hand at the sending site`);
      }
    }
    if (!doc.docNo) {
      const docNo = await nextNumber(tx, STOCK_TRANSFER_PREFIX, fyOf(doc.date));
      await tx.update(stockTransfers).set({ docNo }).where(eq(stockTransfers.id, doc.id));
      doc.docNo = docNo;
    }
  },
  /**
   * Approval moves the stock: TRANSFER_OUT at the sending site at its weighted average cost,
   * TRANSFER_IN at the receiving site at the same value, and one ST entry moving the value
   * between the sites' 1195 Site Stock (Dr receiving project, Cr sending project).
   */
  async post(tx, doc, actor) {
    const [t] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, doc.id));
    const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, doc.id)).orderBy(asc(stockTransferLines.lineNo));
    const valued = [];
    for (const l of lines) {
      const milli = qtyToMilli(l.qty);
      const out = await valueOut(tx, t!.fromProjectId, l.itemId, milli);
      valued.push({ line: l, milli, ...out });
    }
    const total = valued.reduce((s, v) => s + v.valuePaise, 0);
    let entryId: string | null = null;
    if (total > 0) {
      const ps = await tx.select({ id: projects.id, code: projects.code }).from(projects).where(inArray(projects.id, [t!.fromProjectId, t!.toProjectId]));
      const code = (id: string) => ps.find((p) => p.id === id)!.code;
      const stock = (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id;
      const lines_: PostLine[] = [
        { accountId: stock, projectId: t!.toProjectId, debitPaise: total },
        { accountId: stock, projectId: t!.fromProjectId, creditPaise: total },
      ];
      entryId = (
        await postEntry(
          tx,
          { date: t!.transferDate, narration: `${doc.docNo}: material moved from ${code(t!.fromProjectId)} to ${code(t!.toProjectId)}`, sourceType: DOC_TYPE, sourceId: doc.id, prefix: STOCK_ENTRY_PREFIX, lines: lines_ },
          actor,
        )
      ).entryId;
    }
    for (const v of valued) {
      const common = { itemId: v.line.itemId, date: t!.transferDate, unitCostPaise: v.unitCostPaise, sourceType: DOC_TYPE, sourceId: doc.id, sourceNo: doc.docNo, journalEntryId: entryId, createdBy: actor.id };
      await writeMovement(tx, { ...common, projectId: t!.fromProjectId, type: 'TRANSFER_OUT', qtyMilli: -v.milli, valuePaise: -v.valuePaise });
      await writeMovement(tx, { ...common, projectId: t!.toProjectId, type: 'TRANSFER_IN', qtyMilli: v.milli, valuePaise: v.valuePaise });
      await tx.update(stockTransferLines).set({ unitCostPaise: v.unitCostPaise, valuePaise: v.valuePaise }).where(eq(stockTransferLines.id, v.line.id));
    }
    await tx.update(stockTransfers).set({ valuePaise: total, postedAt: new Date() }).where(eq(stockTransfers.id, doc.id));
    return { entryNo: doc.docNo!, entryId };
  },
  /** Cancel (owner): the material goes back, if the receiving site still has it (STOCK_ALREADY_USED). */
  async cancel(tx, doc, actor, reason) {
    const today = todayIst();
    let reversalId: string | null = null;
    if (doc.journalEntryId) reversalId = (await reverseEntry(tx, doc.journalEntryId, { date: today, reason }, actor)).entryId;
    await reverseMovements(tx, DOC_TYPE, doc.id, today, actor, reversalId);
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: stockTransfers.id,
        status: stockTransfers.status,
        date: stockTransfers.transferDate,
        amountPaise: stockTransfers.valuePaise,
        narration: sql<string>`'Transfer ' || coalesce(${stockTransfers.docNo}, '') || ' from ' || ${fromP.code} || ' to ' || ${toP.code}`,
        projectId: stockTransfers.fromProjectId,
        createdBy: stockTransfers.createdBy,
        createdAt: stockTransfers.createdAt,
      })
      .from(stockTransfers)
      .innerJoin(fromP, eq(fromP.id, stockTransfers.fromProjectId))
      .innerJoin(toP, eq(toP.id, stockTransfers.toProjectId))
      .where(inArray(stockTransfers.status, statuses));
  },
});

/** Inter-site transfers: raised at the sending site (stock.transfer), approved by an owner or manager. */
export async function stockTransferRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('stock.transfer')];
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    const t = await getTransfer(db, id);
    return user.role === 'supervisor' ? { ...withoutMoney(t), lines: t.lines.map(withoutMoney) } : withPeople(db, t);
  };
  const forbidden = () => new DomainError('PROJECT_FORBIDDEN', 403, 'You are not assigned to either site');

  app.get('/api/stock-transfers', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listTransfers(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(withoutMoney) : rows;
  });

  app.get('/api/stock-transfers/requests/:requestId', { preHandler: writers }, async req => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);
    const { expectedOperatorId } = z.object({ expectedOperatorId: z.string().uuid() }).strict().parse(req.query);
    assertTransferOperator(req.user, expectedOperatorId);
    return app.db.transaction(async tx => {
      const saved = await findTransferRequest(tx, req.user.id, requestId);
      const current = await currentTransferOperator(tx, req.user);
      if (!saved || !touches(current, saved)) throw transferRequestMissing();
      return { ...await view(tx, saved.id, current), requestId: saved.requestId! };
    });
  });

  app.get('/api/stock-transfers/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const doc = (await getDocType(DOC_TYPE).load(app.db, id)) as TransferDoc | null;
    if (!doc) throw docNotFound();
    if (!touches(req.user, { fromProjectId: doc.projectId!, toProjectId: doc.toProjectId })) throw forbidden();
    return view(app.db, id, req.user);
  });

  app.post('/api/stock-transfers', { preHandler: writers }, async (req, reply) => {
    const body = stockTransferCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction(async tx => {
      const saved = await createTransfer(tx, body, req.user, audit);
      return { ...await view(tx, saved.id, req.user), ...(saved.requestId ? { requestId: saved.requestId } : {}), ...('replayed' in saved ? { replayed: true } : {}) };
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/stock-transfers/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = stockTransferPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async tx => {
      await updateTransfer(tx, id, patch, req.user, audit);
      return view(tx, id, req.user);
    });
  });

  app.post('/api/stock-transfers/:id/:action', { preHandler: app.authenticate }, async req => {
    const { id, action } = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) }).parse(req.params);
    const ordinary = z.object({ comment: z.string().max(500).optional() }).strict();
    const body = action === 'submit' ? ordinary.extend({ expectedOperatorId: z.string().uuid().optional(), expectedUpdatedAt: z.string().datetime({ offset: true }).optional() })
      .refine(value => !!value.expectedOperatorId === !!value.expectedUpdatedAt, 'Give the original operator and saved revision together').parse(req.body ?? {}) : ordinary.parse(req.body ?? {});
    const expected = body as { comment?: string; expectedOperatorId?: string; expectedUpdatedAt?: string };
    assertTransferOperator(req.user, expected.expectedOperatorId);
    const def = getDocType(DOC_TYPE), doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async tx => {
      const [locked] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
      if (!locked) throw docNotFound();
      const current = expected.expectedOperatorId ? await currentTransferOperator(tx, req.user) : req.user;
      assertCanRead(def, current, { ...doc, projectId: locked.fromProjectId });
      // Keep generic state/maker permission errors; refuse an authorized stale
      // draft before any stock checks, numbering or workflow side effects.
      const maySubmit = action === 'submit' && locked.createdBy === current.id && checkDocTransition(DOC_TYPE, current.role, action, { status: locked.status, isCreator: true, creatorRole: current.role, ownerSelfApprove: false }).ok;
      if (expected.expectedUpdatedAt !== undefined && maySubmit && expected.expectedUpdatedAt !== locked.updatedAt.toISOString()) throw new DomainError('TRANSFER_CHANGED', 409, 'The saved transfer changed. Review it before sending for approval.');
      await transition(tx, DOC_TYPE, id, action, actor, expected.comment, { audit });
      return view(tx, id, current);
    });
  });
}
