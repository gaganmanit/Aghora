import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  DOC_STATUSES,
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
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { stockTransferLines, stockTransfers } from '../db/schema/inventory.js';
import { projects } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from '../procurement/common.js';
import { stockBalance } from '../procurement/stock.js';
import { activeProject, idParams, reverseMovements, valueOut, withoutMoney, workflowActionRoute, writeMovement } from './common.js';

const DOC_TYPE = 'stock_transfer';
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
  await checkTransfer(tx, input, user);
  const [row] = await tx
    .insert(stockTransfers)
    .values({ fromProjectId: input.fromProjectId, toProjectId: input.toProjectId, transferDate: input.transferDate, vehicleNo: input.vehicleNo ?? null, note: input.note ?? null, createdBy: user.id })
    .returning({ id: stockTransfers.id });
  await writeLines(tx, row!.id, input);
  const after = await getTransfer(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'stock_transfers', entityId: row!.id, after });
  return after;
}

export async function updateTransfer(tx: Tx, id: string, patch: StockTransferPatch, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} transfer cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft transfer');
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
  await checkTransfer(tx, merged, user, before.lines.map((l) => l.itemId));
  await tx
    .update(stockTransfers)
    .set({ fromProjectId: merged.fromProjectId, toProjectId: merged.toProjectId, transferDate: merged.transferDate, vehicleNo: merged.vehicleNo ?? null, note: merged.note ?? null, updatedAt: new Date() })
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
    const created = await app.db.transaction((tx) => createTransfer(tx, body, req.user, audit));
    return reply.status(201).send(await view(app.db, created.id, req.user));
  });

  app.patch('/api/stock-transfers/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = stockTransferPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction((tx) => updateTransfer(tx, id, patch, req.user, audit));
    return view(app.db, id, req.user);
  });

  workflowActionRoute(app, '/api/stock-transfers', DOC_TYPE, view);
}
