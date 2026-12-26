import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  beyondTolerance,
  DOC_STATUSES,
  formatINR,
  fyOf,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  SITE_STOCK_ACCOUNT,
  STOCK_AUDIT_PREFIX,
  STOCK_ENTRY_PREFIX,
  STOCK_VARIANCE_ACCOUNT,
  stockAuditCountSchema,
  stockAuditCreateSchema,
  type DocStatus,
  type StockAuditCount,
  type StockAuditCreate,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import { postEntry, reverseEntry, type PostLine } from '../accounting/posting.js';
import {
  assertCanRead,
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
import { stockAuditLines, stockAudits } from '../db/schema/inventory.js';
import { projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { actorAndAudit, loadItems, type AuditInfo } from '../procurement/common.js';
import { lockStock, stockBalance } from '../procurement/stock.js';
import { activeProject, bookByItemAsOf, bookQtyAsOf, idParams, perUnit, reverseMovements, shareOf, withoutMoney, workflowActionRoute, writeMovement } from './common.js';

const DOC_TYPE = 'stock_audit';
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });

/** Quantity and value of an item at a site as of a date (movements dated on or before it). */
async function balanceAsOf(db: DbOrTx, projectId: string, itemId: string, date: string): Promise<{ qtyMilli: bigint; valuePaise: number }> {
  const [row] = await db
    .select({
      qty: sql<string>`coalesce(sum(${stockMovements.qty}), 0)::numeric(14,3)::text`,
      value: sql<string>`coalesce(sum(${stockMovements.valuePaise}), 0)::text`,
    })
    .from(stockMovements)
    .where(and(eq(stockMovements.projectId, projectId), eq(stockMovements.itemId, itemId), lte(stockMovements.date, date)));
  return { qtyMilli: qtyToMilli(row?.qty ?? '0'), valuePaise: Number(row?.value ?? 0) };
}

/** Cost per unit to value a variance: the site's current average, else the latest receipt rate of the item there. */
async function varianceRate(db: DbOrTx, projectId: string, itemId: string): Promise<number> {
  const bal = await stockBalance(db, projectId, itemId);
  if (bal.qtyMilli > 0n && bal.valuePaise > 0) return perUnit(bal.valuePaise, bal.qtyMilli);
  const [last] = await db
    .select({ rate: stockMovements.unitCostPaise })
    .from(stockMovements)
    .where(and(eq(stockMovements.projectId, projectId), eq(stockMovements.itemId, itemId), sql`${stockMovements.qty} > 0`))
    .orderBy(desc(stockMovements.date), desc(stockMovements.createdAt))
    .limit(1);
  return last?.rate ?? 0;
}

/** An audit with its count lines (variance, flag and value per line) and totals. */
export async function getAudit(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: stockAudits.id,
      docNo: stockAudits.docNo,
      projectId: stockAudits.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      auditDate: stockAudits.auditDate,
      note: stockAudits.note,
      tolerancePct: stockAudits.tolerancePct,
      flaggedCount: stockAudits.flaggedCount,
      shortagePaise: stockAudits.shortagePaise,
      excessPaise: stockAudits.excessPaise,
      status: stockAudits.status,
      journalEntryId: stockAudits.journalEntryId,
      postedAt: stockAudits.postedAt,
      createdBy: stockAudits.createdBy,
      createdAt: stockAudits.createdAt,
      updatedAt: stockAudits.updatedAt,
    })
    .from(stockAudits)
    .innerJoin(projects, eq(projects.id, stockAudits.projectId))
    .where(eq(stockAudits.id, id));
  if (!h) throw docNotFound();
  const tolerance = h.tolerancePct ?? (await getSetting<number>(db, 'stock_audit.tolerance_pct'));
  const rows = await db
    .select({
      itemId: stockAuditLines.itemId,
      itemCode: items.code,
      itemName: items.name,
      category: items.category,
      uom: items.uom,
      bookQty: stockAuditLines.bookQty,
      countedQty: stockAuditLines.countedQty,
      remark: stockAuditLines.remark,
      flagged: stockAuditLines.flagged,
      unitCostPaise: stockAuditLines.unitCostPaise,
      varianceValuePaise: stockAuditLines.varianceValuePaise,
    })
    .from(stockAuditLines)
    .innerJoin(items, eq(items.id, stockAuditLines.itemId))
    .where(eq(stockAuditLines.auditId, id))
    .orderBy(asc(items.name));
  // A submitted count was checked against the book at submission. Stock entered later but dated
  // on or before the count date moves that book; the approver is shown the new figure.
  const live = h.status === 'submitted' ? await bookByItemAsOf(db, h.projectId, h.auditDate) : null;
  const lines = [];
  for (const r of rows) {
    const book = qtyToMilli(r.bookQty);
    const now = live ? (live.get(r.itemId) ?? 0n) : book;
    const counted = r.countedQty === null ? null : qtyToMilli(r.countedQty);
    const variance = counted === null ? null : counted - book;
    const rate = r.unitCostPaise ?? (variance ? await varianceRate(db, h.projectId, r.itemId) : 0);
    lines.push({
      ...r,
      bookQty: milliToQty(book),
      bookNowQty: now === book ? null : milliToQty(now),
      countedQty: counted === null ? null : milliToQty(counted),
      varianceQty: variance === null ? null : milliToQty(variance),
      variancePct: variance === null || book === 0n ? null : Number((variance * 10000n) / (book < 0n ? -book : book)) / 100,
      flagged: h.status === 'draft' ? counted !== null && beyondTolerance(book, counted, tolerance) : r.flagged,
      unitCostPaise: rate,
      varianceValuePaise: r.varianceValuePaise ?? (variance ? qtyValuePaise(variance, rate) : 0),
    });
  }
  const shortage = lines.reduce((s, l) => s + (l.varianceValuePaise < 0 ? -l.varianceValuePaise : 0), 0);
  const excess = lines.reduce((s, l) => s + (l.varianceValuePaise > 0 ? l.varianceValuePaise : 0), 0);
  return {
    ...h,
    tolerancePct: tolerance,
    lines,
    counted: lines.filter((l) => l.countedQty !== null).length,
    flaggedCount: lines.filter((l) => l.flagged).length,
    bookChangedCount: lines.filter((l) => l.bookNowQty !== null).length,
    shortagePaise: h.status === 'posted' ? h.shortagePaise : shortage,
    excessPaise: h.status === 'posted' ? h.excessPaise : excess,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type AuditDetail = Awaited<ReturnType<typeof getAudit>>;

export async function listAudits(db: DbOrTx, f: { status?: DocStatus; projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(stockAudits.status, f.status) : undefined,
    f.projectId ? eq(stockAudits.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(stockAudits.projectId, f.projectIds) : undefined,
  ];
  return db
    .select({
      id: stockAudits.id,
      docNo: stockAudits.docNo,
      projectId: stockAudits.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      auditDate: stockAudits.auditDate,
      status: stockAudits.status,
      flaggedCount: stockAudits.flaggedCount,
      shortagePaise: stockAudits.shortagePaise,
      excessPaise: stockAudits.excessPaise,
      lineCount: sql<number>`(select count(*)::int from ${stockAuditLines} l where l.audit_id = "stock_audits"."id")`,
      countedCount: sql<number>`(select count(*)::int from ${stockAuditLines} l where l.audit_id = "stock_audits"."id" and l.counted_qty is not null)`,
      createdBy: stockAudits.createdBy,
      createdAt: stockAudits.createdAt,
    })
    .from(stockAudits)
    .innerJoin(projects, eq(projects.id, stockAudits.projectId))
    .where(and(...conds))
    .orderBy(desc(stockAudits.auditDate), desc(stockAudits.createdAt));
}

/** Starts a count sheet: one line per item with stock at the site as of the audit date. */
export async function createAudit(tx: Tx, input: StockAuditCreate, user: AuthUser, audit: AuditInfo = {}) {
  await activeProject(tx, input.projectId, user);
  if (input.auditDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'An audit cannot be dated in the future');
  const [open] = await tx
    .select({ id: stockAudits.id })
    .from(stockAudits)
    .where(and(eq(stockAudits.projectId, input.projectId), inArray(stockAudits.status, ['draft', 'submitted'])));
  if (open) throw new DomainError('AUDIT_IN_PROGRESS', 409, 'This site already has an audit being counted or awaiting approval; finish that one first');
  const book = await bookByItemAsOf(tx, input.projectId, input.auditDate);
  const [row] = await tx.insert(stockAudits).values({ projectId: input.projectId, auditDate: input.auditDate, note: input.note ?? null, createdBy: user.id }).returning({ id: stockAudits.id });
  const lines = [...book].filter(([, q]) => q !== 0n);
  if (lines.length > 0) {
    await tx.insert(stockAuditLines).values(lines.map(([itemId, q]) => ({ auditId: row!.id, itemId, bookQty: milliToQty(q) })));
  }
  const after = await getAudit(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'stock_audits', entityId: row!.id, after: { ...after, history: undefined } });
  return after;
}

/** Records counts (its creator, while a draft). An item not on the sheet is added with its book quantity. */
export async function countAudit(tx: Tx, id: string, input: StockAuditCount, user: AuthUser, audit: AuditInfo = {}) {
  const [a] = await tx.select().from(stockAudits).where(eq(stockAudits.id, id)).for('update');
  if (!a) throw docNotFound();
  if (a.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${a.status} audit cannot be changed`);
  if (a.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person counting can enter counts');
  assertProjectAccess(user, a.projectId);
  const existing = new Map((await tx.select().from(stockAuditLines).where(eq(stockAuditLines.auditId, id))).map((l) => [l.itemId, l]));
  const fresh = input.lines.filter((l) => !existing.has(l.itemId)).map((l) => l.itemId);
  if (fresh.length) await loadItems(tx, fresh);
  for (const l of input.lines) {
    const line = existing.get(l.itemId);
    if (line) {
      if (l.countedQty === null && qtyToMilli(line.bookQty) === 0n) {
        await tx.delete(stockAuditLines).where(eq(stockAuditLines.id, line.id));
      } else {
        await tx.update(stockAuditLines).set({ countedQty: l.countedQty, remark: l.remark ?? null }).where(eq(stockAuditLines.id, line.id));
      }
    } else if (l.countedQty !== null) {
      const book = await bookQtyAsOf(tx, a.projectId, l.itemId, a.auditDate);
      await tx.insert(stockAuditLines).values({ auditId: id, itemId: l.itemId, bookQty: milliToQty(book), countedQty: l.countedQty, remark: l.remark ?? null });
    }
  }
  if (input.note !== undefined) await tx.update(stockAudits).set({ note: input.note ?? null }).where(eq(stockAudits.id, id));
  await tx.update(stockAudits).set({ updatedAt: new Date() }).where(eq(stockAudits.id, id));
  const after = await getAudit(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'count', entity: 'stock_audits', entityId: id, after: { lines: input.lines } });
  return after;
}

/** Book quantities again as of the audit date; flags and totals with the given tolerance. */
async function refreshBook(tx: Tx, auditId: string, projectId: string, auditDate: string, tolerancePct: number) {
  const lines = await tx.select().from(stockAuditLines).where(eq(stockAuditLines.auditId, auditId));
  let flagged = 0;
  for (const l of lines) {
    const book = await bookQtyAsOf(tx, projectId, l.itemId, auditDate);
    const counted = l.countedQty === null ? null : qtyToMilli(l.countedQty);
    const flag = counted !== null && beyondTolerance(book, counted, tolerancePct);
    if (flag) flagged += 1;
    await tx.update(stockAuditLines).set({ bookQty: milliToQty(book), flagged: flag }).where(eq(stockAuditLines.id, l.id));
  }
  return { lines, flagged };
}

type AuditDoc = WorkflowDoc & { docNo: string | null };
const docColumns = {
  id: stockAudits.id,
  status: stockAudits.status,
  date: stockAudits.auditDate,
  projectId: stockAudits.projectId,
  createdBy: stockAudits.createdBy,
  journalEntryId: stockAudits.journalEntryId,
  docNo: stockAudits.docNo,
};

registerDocType<AuditDoc>(DOC_TYPE, {
  table: stockAudits as never,
  postsToLedger: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(stockAudits).where(eq(stockAudits.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(stockAudits).where(eq(stockAudits.id, id)).for('update');
    return r ?? null;
  },
  /** Every line counted (COUNT_INCOMPLETE); book refreshed, lines beyond the tolerance flagged; numbered SAU. */
  async beforeSubmit(tx, doc) {
    const [a] = await tx.select().from(stockAudits).where(eq(stockAudits.id, doc.id));
    const lines = await tx.select({ counted: stockAuditLines.countedQty }).from(stockAuditLines).where(eq(stockAuditLines.auditId, doc.id));
    if (lines.length === 0) throw new DomainError('NO_LINES', 422, 'Nothing to count: add the items found at site');
    const missing = lines.filter((l) => l.counted === null).length;
    if (missing > 0) throw new DomainError('COUNT_INCOMPLETE', 422, `${missing} ${missing === 1 ? 'item is' : 'items are'} not counted yet`);
    const tolerance = await getSetting<number>(tx, 'stock_audit.tolerance_pct');
    const { flagged } = await refreshBook(tx, doc.id, a!.projectId, a!.auditDate, tolerance);
    const detail = await getAudit(tx, doc.id);
    const docNo = doc.docNo ?? (await nextNumber(tx, STOCK_AUDIT_PREFIX, fyOf(a!.auditDate)));
    await tx
      .update(stockAudits)
      .set({ docNo, tolerancePct: tolerance, flaggedCount: flagged, shortagePaise: detail.shortagePaise, excessPaise: detail.excessPaise })
      .where(eq(stockAudits.id, doc.id));
    doc.docNo = docNo;
  },
  /** Variances beyond the tolerance are approved only with a reason. */
  async beforeApprove(tx, doc, comment) {
    const [a] = await tx.select({ flagged: stockAudits.flaggedCount }).from(stockAudits).where(eq(stockAudits.id, doc.id));
    if ((a?.flagged ?? 0) > 0 && !comment) {
      throw new DomainError('COMMENT_REQUIRED', 422, 'Some counts are off the book by more than the tolerance; say why they are accepted');
    }
  },
  /**
   * Approval writes the variances into the books as of the audit date: an ADJUSTMENT movement
   * per item (shortages at the site's average cost, excesses at it or the last receipt rate)
   * and one ST entry: Dr 5620 / Cr 1195 for shortages, Dr 1195 / Cr 5620 for excesses.
   */
  async post(tx, doc, actor) {
    const [a] = await tx.select().from(stockAudits).where(eq(stockAudits.id, doc.id));
    // The approver saw the variances against the book as submitted. If stock dated on or before
    // the count was entered since, approving would post different figures: send it back instead.
    const submitted = await tx
      .select({ itemId: stockAuditLines.itemId, bookQty: stockAuditLines.bookQty, name: items.name, uom: items.uom })
      .from(stockAuditLines)
      .innerJoin(items, eq(items.id, stockAuditLines.itemId))
      .where(eq(stockAuditLines.auditId, doc.id));
    // Lock every counted item first (in a fixed order), so no movement can slip in between the
    // check below and the adjustments.
    for (const itemId of [...new Set(submitted.map((l) => l.itemId))].sort()) await lockStock(tx, a!.projectId, itemId);
    const nowBook = await bookByItemAsOf(tx, a!.projectId, a!.auditDate);
    const moved = submitted.filter((l) => (nowBook.get(l.itemId) ?? 0n) !== qtyToMilli(l.bookQty));
    if (moved.length > 0) {
      const what = moved.map((l) => `${l.name} ${Number(l.bookQty)} → ${Number(milliToQty(nowBook.get(l.itemId) ?? 0n))} ${l.uom}`).join(', ');
      throw new DomainError('BOOK_CHANGED', 409, `Stock dated on or before the count was entered after it was submitted (${what}). Send it back so the count is checked against the new book.`);
    }
    const { lines } = await refreshBook(tx, doc.id, a!.projectId, a!.auditDate, a!.tolerancePct ?? 0);
    const moves: Array<{ lineId: string; itemId: string; milli: bigint; value: number; rate: number }> = [];
    for (const l of lines) {
      const book = await bookQtyAsOf(tx, a!.projectId, l.itemId, a!.auditDate);
      const variance = qtyToMilli(l.countedQty!) - book;
      if (variance === 0n) {
        await tx.update(stockAuditLines).set({ unitCostPaise: 0, varianceValuePaise: 0 }).where(eq(stockAuditLines.id, l.id));
        continue;
      }
      if (variance < 0n) {
        // A shortage is valued at the average cost as of the count date (the stock that was missing then).
        const asOf = await balanceAsOf(tx, a!.projectId, l.itemId, a!.auditDate);
        const now = await stockBalance(tx, a!.projectId, l.itemId);
        const milli = -variance;
        if (milli > now.qtyMilli) {
          const [it] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, l.itemId));
          throw new DomainError(
            'STOCK_USED_SINCE_COUNT',
            409,
            `${it!.name}: ${Number(milliToQty(milli))} ${it!.uom} short on ${a!.auditDate}, but only ${Number(milliToQty(now.qtyMilli > 0n ? now.qtyMilli : 0n))} ${it!.uom} is on the book now (issued since). Send it back and count again as of today, or record the receipts missing from the book.`,
          );
        }
        const value = milli === now.qtyMilli ? now.valuePaise : Math.min(shareOf(asOf.valuePaise, asOf.qtyMilli, milli), now.valuePaise);
        moves.push({ lineId: l.id, itemId: l.itemId, milli: variance, value: -value, rate: perUnit(asOf.valuePaise, asOf.qtyMilli) });
      } else {
        await lockStock(tx, a!.projectId, l.itemId);
        const rate = await varianceRate(tx, a!.projectId, l.itemId);
        moves.push({ lineId: l.id, itemId: l.itemId, milli: variance, value: qtyValuePaise(variance, rate), rate });
      }
    }
    const shortage = moves.reduce((s, m) => s + (m.value < 0 ? -m.value : 0), 0);
    const excess = moves.reduce((s, m) => s + (m.value > 0 ? m.value : 0), 0);
    let entryId: string | null = null;
    if (shortage + excess > 0) {
      const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, a!.projectId));
      const variance = (await systemAccount(tx, STOCK_VARIANCE_ACCOUNT)).id;
      const stock = (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id;
      const lines_: PostLine[] = [];
      if (shortage > 0) lines_.push({ accountId: variance, projectId: a!.projectId, debitPaise: shortage }, { accountId: stock, projectId: a!.projectId, creditPaise: shortage });
      if (excess > 0) lines_.push({ accountId: stock, projectId: a!.projectId, debitPaise: excess }, { accountId: variance, projectId: a!.projectId, creditPaise: excess });
      const posted = await postEntry(
        tx,
        {
          date: a!.auditDate,
          narration: `${doc.docNo}: physical stock audit of ${p!.code} (shortage ${formatINR(shortage)}, excess ${formatINR(excess)})`,
          sourceType: DOC_TYPE,
          sourceId: doc.id,
          prefix: STOCK_ENTRY_PREFIX,
          lines: lines_,
        },
        actor,
      );
      entryId = posted.entryId;
    }
    for (const m of moves) {
      await writeMovement(tx, {
        projectId: a!.projectId,
        itemId: m.itemId,
        date: a!.auditDate,
        type: 'ADJUSTMENT',
        qtyMilli: m.milli,
        valuePaise: m.value,
        unitCostPaise: m.rate,
        sourceType: DOC_TYPE,
        sourceId: doc.id,
        sourceNo: doc.docNo,
        note: m.milli < 0n ? 'Audit shortage' : 'Audit excess',
        journalEntryId: entryId,
        createdBy: actor.id,
      });
      await tx.update(stockAuditLines).set({ unitCostPaise: m.rate, varianceValuePaise: m.value }).where(eq(stockAuditLines.id, m.lineId));
    }
    await tx.update(stockAudits).set({ shortagePaise: shortage, excessPaise: excess, postedAt: new Date() }).where(eq(stockAudits.id, doc.id));
    return { entryNo: doc.docNo!, entryId };
  },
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
        id: stockAudits.id,
        status: stockAudits.status,
        date: stockAudits.auditDate,
        amountPaise: sql<number>`(${stockAudits.shortagePaise} + ${stockAudits.excessPaise})`.mapWith(Number),
        narration: sql<string>`'Stock audit ' || coalesce(${stockAudits.docNo}, '') || ' at ' || ${projects.code} || case when ${stockAudits.flaggedCount} > 0 then ' (' || ${stockAudits.flaggedCount} || ' beyond tolerance)' else '' end`,
        projectId: stockAudits.projectId,
        createdBy: stockAudits.createdBy,
        createdAt: stockAudits.createdAt,
      })
      .from(stockAudits)
      .innerJoin(projects, eq(projects.id, stockAudits.projectId))
      .where(inArray(stockAudits.status, statuses));
  },
});

/** Physical stock audits: site roles count (stock.audit), an owner or manager approves the variances. */
export async function stockAuditRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('stock.audit')];
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    const a = await getAudit(db, id);
    return user.role === 'supervisor' ? { ...withoutMoney(a), lines: a.lines.map(withoutMoney) } : withPeople(db, a);
  };

  app.get('/api/stock-audits', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listAudits(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(withoutMoney) : rows;
  });

  app.get('/api/stock-audits/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return view(app.db, id, req.user);
  });

  app.post('/api/stock-audits', { preHandler: writers }, async (req, reply) => {
    const body = stockAuditCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createAudit(tx, body, req.user, audit));
    return reply.status(201).send(await view(app.db, created.id, req.user));
  });

  app.patch('/api/stock-audits/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = stockAuditCountSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction((tx) => countAudit(tx, id, body, req.user, audit));
    return view(app.db, id, req.user);
  });

  workflowActionRoute(app, '/api/stock-audits', DOC_TYPE, view);
}

