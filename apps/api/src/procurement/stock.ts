import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  MATERIALS_ACCOUNT,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  SITE_STOCK_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  stockIssueSchema,
  stockIssueReturnSchema,
  stockIssueSlipSchema,
  trimQty,
  type StockIssue,
  type StockIssueReturn,
  type StockIssueSlip,
} from '@aghora/shared';
import { docNotFound, todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type Actor } from '../accounting/posting.js';
import { assertPeriodOpen } from '../accounting/periods.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { workOrders } from '../db/schema/contracts.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { DomainError, conflict } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from './common.js';
import { assertStockIssueOperator, findStockIssueRequest, lockStockIssueRequest, replayStockIssueRequest, stockIssueRequestFields } from './stockIssueRequest.js';

const balanceQuery = z.object({ projectId: z.string().uuid().optional() });
const movementQuery = z.object({ projectId: z.string().uuid().optional(), itemId: z.string().uuid().optional() });
const returnParams = z.object({ movementId: z.string().uuid().transform((id) => id.toLowerCase()) }).strict();
const issueRequestParams = z.object({ requestId: z.string().uuid().transform((id) => id.toLowerCase()) }).strict();
const issueRequestQuery = z.object({
  projectId: z.string().uuid().transform((id) => id.toLowerCase()),
  expectedOperatorId: z.string().uuid().optional(),
}).strict();

/** Keep the private fingerprint out of API responses and issue audit content. */
function issueView(movement: typeof stockMovements.$inferSelect) {
  const { requestFingerprint: _fingerprint, requestId, ...row } = movement;
  return { ...row, qty: qtyOut(row.qty)!, ...(requestId ? { requestId } : {}) };
}

/** Serialises stock changes of one project + item (balance reads and the movement that follows). */
export async function lockStock(tx: Tx, projectId: string, itemId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stock:${projectId}:${itemId}`}))`);
}

/** Quantity (thousandths) and value (paise) on hand of an item at a project. */
export async function stockBalance(db: DbOrTx, projectId: string, itemId: string): Promise<{ qtyMilli: bigint; valuePaise: number }> {
  const [row] = await db
    .select({
      qty: sql<string>`coalesce(sum(${stockMovements.qty}), 0)::numeric(14,3)::text`,
      value: sql<string>`coalesce(sum(${stockMovements.valuePaise}), 0)::text`,
    })
    .from(stockMovements)
    .where(and(eq(stockMovements.projectId, projectId), eq(stockMovements.itemId, itemId)));
  return { qtyMilli: qtyToMilli(row?.qty ?? '0'), valuePaise: Number(row?.value ?? 0) };
}

/** Per-unit cost in paise of a value spread over a quantity (thousandths), rounded. */
export function unitCost(valuePaise: number, qtyMilli: bigint): number {
  if (qtyMilli <= 0n) return 0;
  const v = BigInt(valuePaise) * 1000n;
  return Number((2n * v + qtyMilli) / (2n * qtyMilli));
}

/**
 * The contractor named on an issue must be an active contractor with an issued, open work order
 * on the site (CONTRACTOR_NOT_ON_SITE). The issue names the order the material is for (Pass 8,
 * 3.1): one of those open orders (WORK_ORDER_NOT_CONTRACTORS otherwise), filled in when there is
 * only one, and required when there are more (WORK_ORDER_REQUIRED). Returns the order.
 */
export async function issueWorkOrderFor(db: DbOrTx, projectId: string, contractorId: string | null | undefined, workOrderId: string | null | undefined): Promise<string | null> {
  if (!contractorId) {
    if (workOrderId) throw new DomainError('WORK_ORDER_NOT_CONTRACTORS', 422, ERROR_MESSAGES.WORK_ORDER_NOT_CONTRACTORS);
    return null;
  }
  const [c] = await db.select({ name: parties.name, type: parties.type, active: parties.active }).from(parties).where(eq(parties.id, contractorId));
  if (!c || c.type !== 'contractor') throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown contractor');
  const open = await db
    .select({ id: workOrders.id })
    .from(workOrders)
    .where(and(eq(workOrders.projectId, projectId), eq(workOrders.contractorId, contractorId), eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open')));
  if (!c.active || open.length === 0) throw new DomainError('CONTRACTOR_NOT_ON_SITE', 422, ERROR_MESSAGES.CONTRACTOR_NOT_ON_SITE(c.name));
  if (workOrderId) {
    if (!open.some((o) => o.id === workOrderId.toLowerCase())) throw new DomainError('WORK_ORDER_NOT_CONTRACTORS', 422, ERROR_MESSAGES.WORK_ORDER_NOT_CONTRACTORS);
    return workOrderId.toLowerCase();
  }
  if (open.length > 1) throw new DomainError('WORK_ORDER_REQUIRED', 422, ERROR_MESSAGES.WORK_ORDER_REQUIRED);
  return open[0]!.id;
}

/**
 * Material issued to work at a site: valued at the weighted average cost of the item at that
 * project (the whole remaining value when the last of it is issued, so no paise are left
 * behind), written to the stock ledger as ISSUE, and posted as an ST journal entry: Dr 5100
 * Materials, Cr 1195 Site Stock, both for the project. Issuing more than is on hand is refused
 * (INSUFFICIENT_STOCK).
 */
export async function issueStock(tx: Tx, input: StockIssue, user: AuthUser, audit: AuditInfo = {}, slipId: string | null = null) {
  assertStockIssueOperator(user, input.expectedOperatorId);
  assertProjectAccess(user, input.projectId);
  const replay = await replayStockIssueRequest(tx, input, user);
  if (replay) return issueView(replay);
  const [project] = await tx.select({ code: projects.code, status: projects.status }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  const item = (await loadItems(tx, [input.itemId], { allowInactive: [input.itemId] })).get(input.itemId)!;
  const workOrderId = await issueWorkOrderFor(tx, input.projectId, input.contractorId, input.workOrderId);
  await lockStock(tx, input.projectId, input.itemId);
  const bal = await stockBalance(tx, input.projectId, input.itemId);
  const want = qtyToMilli(input.qty);
  if (want > bal.qtyMilli) {
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      422,
      `Only ${trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n))} ${item.uom} of ${item.name} is on hand at ${project.code}`,
    );
  }
  const value =
    want === bal.qtyMilli ? bal.valuePaise : Number((2n * BigInt(bal.valuePaise) * want + bal.qtyMilli) / (2n * bal.qtyMilli));
  const actor: Actor = { id: user.id, role: user.role };
  const id = randomUUID();
  let entry: { entryId: string; entryNo: string } | null = null;
  if (value > 0) {
    entry = await postEntry(
      tx,
      {
        date: input.date,
        narration: `${trimQty(milliToQty(want))} ${item.uom} ${item.name} issued to work at ${project.code}${input.note ? `: ${input.note}` : ''}`,
        sourceType: 'stock_issue',
        sourceId: id,
        prefix: STOCK_ENTRY_PREFIX,
        lines: [
          { accountId: (await systemAccount(tx, MATERIALS_ACCOUNT)).id, projectId: input.projectId, debitPaise: value },
          { accountId: (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id, projectId: input.projectId, creditPaise: value },
        ],
      },
      actor,
    );
  }
  const [mv] = await tx
    .insert(stockMovements)
    .values({
      id,
      projectId: input.projectId,
      itemId: input.itemId,
      date: input.date,
      type: 'ISSUE',
      qty: milliToQty(-want),
      unitCostPaise: unitCost(bal.valuePaise, bal.qtyMilli),
      valuePaise: -value,
      sourceType: 'issue',
      sourceNo: entry?.entryNo ?? null,
      note: input.note ?? null,
      journalEntryId: entry?.entryId ?? null,
      contractorId: input.contractorId ?? null,
      workOrderId,
      slipId,
      createdBy: user.id,
      ...stockIssueRequestFields(input, user.id),
    })
    .returning();
  const view = issueView(mv!);
  await writeAudit(tx, { actor, ...audit, action: 'issue', entity: 'stock_movements', entityId: id, after: view });
  return view;
}

/** A fixed uuid made from `key` (the same key gives the same id). */
function derivedUuid(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Pass 9, 3.1: an issue slip. Site, date, contractor and work order are given once; each line
 * is issued as an ordinary issue (one ISSUE movement and one ST entry each) under one slip id,
 * in one transaction, so a refusal on any line ("Only 12 bag of cement…") saves nothing. Lines
 * are issued in item id order, so two slips over the same items lock them in the same order.
 *
 * With a request id the slip id and each line's request id are made from it, so a retried slip
 * returns the movements it made; the same request with other lines is refused
 * (STOCK_ISSUE_CHANGED). The reply lists the movements in the order of the lines.
 */
export async function issueSlip(tx: Tx, input: StockIssueSlip, user: AuthUser, audit: AuditInfo = {}) {
  assertStockIssueOperator(user, input.expectedOperatorId);
  assertProjectAccess(user, input.projectId);
  const slipId = input.requestId ? derivedUuid(`stock-slip:${user.id.toLowerCase()}:${input.requestId}`) : randomUUID();
  const lines: StockIssue[] = input.lines.map((l) => ({
    projectId: input.projectId,
    itemId: l.itemId,
    date: input.date,
    qty: l.qty,
    note: input.note ?? null,
    contractorId: input.contractorId ?? null,
    workOrderId: input.workOrderId ?? null,
    ...(input.requestId ? { requestId: derivedUuid(`stock-slip-line:${slipId}:${l.itemId}`) } : {}),
    ...(input.expectedOperatorId ? { expectedOperatorId: input.expectedOperatorId } : {}),
  }));
  if (input.requestId) {
    await lockStockIssueRequest(tx, user.id, slipId);
    const existing = await tx.select().from(stockMovements).where(and(eq(stockMovements.createdBy, user.id), eq(stockMovements.slipId, slipId)));
    if (existing.length > 0) {
      const wanted = lines.map((l) => stockIssueRequestFields(l, user.id));
      const same = existing.length === wanted.length && wanted.every((f) => existing.some((e) => e.requestId === f.requestId && e.requestFingerprint === f.requestFingerprint));
      if (!same) throw conflict('STOCK_ISSUE_CHANGED');
      return { slipId, movements: lines.map((l) => issueView(existing.find((e) => e.itemId === l.itemId)!)) };
    }
  }
  const made = new Map<string, ReturnType<typeof issueView>>();
  for (const line of [...lines].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
    made.set(line.itemId, await issueStock(tx, line, user, audit, slipId));
  }
  return { slipId, movements: lines.map((l) => made.get(l.itemId)!) };
}

/** The India date of a moment. */
const istDateOf = (at: Date) => new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Review I-4: a return's request identity, scoped to the operator and the issue it gives back. */
function returnRequestFields(movementId: string, input: StockIssueReturn, actorId: string) {
  if (!input.requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), movementId: movementId.toLowerCase(), date: input.date, qty: milliToQty(qtyToMilli(input.qty)), reason: input.reason.trim(),
  })).digest('hex');
  return { requestId: input.requestId.toLowerCase(), requestFingerprint };
}

/**
 * Pass 9, 3.2: material given back to stock against an issue (a contractor's unused bags, or a
 * wrong quantity typed). The issue stays as it is; a RETURN movement names it, with its project,
 * item, contractor and work order, at the issue's unit cost (the whole value left when the last
 * of it comes back), and an ST entry reverses that value: Dr 1195 Site Stock, Cr 5100 Materials,
 * both for the project. At most what was issued less earlier returns comes back
 * (RETURN_MORE_THAN_ISSUED). Anyone who issues stock may return an issue on the day it was made
 * (India date); after that, only a manager or the owner (RETURN_SAME_DAY_ONLY, 403).
 */
export async function returnIssue(tx: Tx, movementId: string, input: StockIssueReturn, user: AuthUser, audit: AuditInfo = {}): Promise<ReturnType<typeof issueView> & { replayed?: true }> {
  // Review I-4: a retried return (same operator, same request id) is the first one, not a second.
  const request = returnRequestFields(movementId, input, user.id);
  if (request.requestId) {
    if (input.expectedOperatorId && input.expectedOperatorId.toLowerCase() !== user.id.toLowerCase()) throw conflict('STOCK_RETURN_OPERATOR_CHANGED');
    await lockStockIssueRequest(tx, user.id, request.requestId);
    const [first] = await tx.select().from(stockMovements).where(and(eq(stockMovements.createdBy, user.id), eq(stockMovements.requestId, request.requestId)));
    if (first) {
      assertProjectAccess(user, first.projectId);
      if (first.type !== 'RETURN' || first.requestFingerprint !== request.requestFingerprint) throw conflict('STOCK_RETURN_CHANGED');
      return { ...issueView(first), replayed: true };
    }
  }
  const [issue] = await tx.select().from(stockMovements).where(eq(stockMovements.id, movementId)).for('update');
  if (!issue) throw docNotFound();
  assertProjectAccess(user, issue.projectId);
  if (issue.type !== 'ISSUE' || issue.sourceType !== 'issue') throw new DomainError('RETURN_NOT_AN_ISSUE', 422, ERROR_MESSAGES.RETURN_NOT_AN_ISSUE);
  const today = todayIst();
  const office = user.role === 'owner' || user.role === 'manager';
  // Review M-8: on site, "the day it was made" is the day it was dated or the day it was keyed in.
  if (!office && issue.date !== today && istDateOf(issue.createdAt) !== today) {
    throw new DomainError('RETURN_SAME_DAY_ONLY', 403, ERROR_MESSAGES.RETURN_SAME_DAY_ONLY);
  }
  // Review M-2: never a future date; on site, today; and the month must be open even at no value.
  if (input.date > today) throw new DomainError('FUTURE_DATE', 422, 'A return cannot be dated in the future.');
  if (input.date < issue.date) throw new DomainError('RETURN_BEFORE_ISSUE', 422, ERROR_MESSAGES.RETURN_BEFORE_ISSUE);
  if (!office && input.date !== today) throw new DomainError('RETURN_DATE_TODAY', 422, ERROR_MESSAGES.RETURN_DATE_TODAY);
  await assertPeriodOpen(tx, input.date);
  await lockStock(tx, issue.projectId, issue.itemId);
  const [back] = await tx
    .select({
      qty: sql<string>`coalesce(sum(${stockMovements.qty}), 0)::numeric(14,3)::text`,
      value: sql<string>`coalesce(sum(${stockMovements.valuePaise}), 0)::text`,
    })
    .from(stockMovements)
    .where(and(eq(stockMovements.returnsMovementId, issue.id), eq(stockMovements.type, 'RETURN')));
  const [item] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, issue.itemId));
  const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, issue.projectId));
  const leftMilli = -qtyToMilli(issue.qty) - qtyToMilli(back?.qty ?? '0');
  const want = qtyToMilli(input.qty);
  if (want > leftMilli) {
    throw new DomainError('RETURN_MORE_THAN_ISSUED', 422, ERROR_MESSAGES.RETURN_MORE_THAN_ISSUED(`${trimQty(milliToQty(leftMilli > 0n ? leftMilli : 0n))} ${item!.uom}`));
  }
  const unit = issue.unitCostPaise ?? 0;
  const leftValue = -(issue.valuePaise ?? 0) - Number(back?.value ?? 0);
  const value = want === leftMilli ? Math.max(0, leftValue) : Math.min(qtyValuePaise(want, unit), Math.max(0, leftValue));
  const actor: Actor = { id: user.id, role: user.role };
  const id = randomUUID();
  let entry: { entryId: string; entryNo: string } | null = null;
  if (value > 0) {
    entry = await postEntry(
      tx,
      {
        date: input.date,
        narration: `${trimQty(milliToQty(want))} ${item!.uom} ${item!.name} returned to stock at ${project!.code}: ${input.reason}`.slice(0, 500),
        sourceType: 'stock_return',
        sourceId: id,
        prefix: STOCK_ENTRY_PREFIX,
        lines: [
          { accountId: (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id, projectId: issue.projectId, debitPaise: value },
          { accountId: (await systemAccount(tx, MATERIALS_ACCOUNT)).id, projectId: issue.projectId, creditPaise: value },
        ],
      },
      actor,
    );
  }
  const [mv] = await tx
    .insert(stockMovements)
    .values({
      id,
      projectId: issue.projectId,
      itemId: issue.itemId,
      date: input.date,
      type: 'RETURN',
      qty: milliToQty(want),
      unitCostPaise: unit,
      valuePaise: value,
      sourceType: 'return',
      sourceId: issue.id,
      sourceNo: entry?.entryNo ?? null,
      note: input.reason,
      journalEntryId: entry?.entryId ?? null,
      contractorId: issue.contractorId,
      workOrderId: issue.workOrderId,
      returnsMovementId: issue.id,
      ...request,
      createdBy: user.id,
    })
    .returning();
  const view = issueView(mv!);
  await writeAudit(tx, { actor, ...audit, action: 'return', entity: 'stock_movements', entityId: id, after: view });
  return view;
}

/** On-hand quantity and value per project and item (non-zero rows), with the reorder flag. */
export async function stockBalances(db: DbOrTx, f: { projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.projectId ? eq(stockMovements.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(stockMovements.projectId, f.projectIds) : undefined,
  ];
  const rows = await db
    .select({
      projectId: stockMovements.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      itemId: stockMovements.itemId,
      itemCode: items.code,
      itemName: items.name,
      category: items.category,
      uom: items.uom,
      reorderLevel: items.reorderLevel,
      qty: sql<string>`sum(${stockMovements.qty})::numeric(14,3)::text`,
      valuePaise: sql<string>`sum(${stockMovements.valuePaise})::text`,
      // Pass 9, 3.2: a return to stock is not a receipt; it takes off what was issued.
      receivedQty: sql<string>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.qty} > 0 and ${stockMovements.type} <> 'RETURN'), 0)::numeric(14,3)::text`,
      issuedQty: sql<string>`coalesce(-sum(${stockMovements.qty}) filter (where ${stockMovements.qty} < 0 or ${stockMovements.type} = 'RETURN'), 0)::numeric(14,3)::text`,
      lastMovement: sql<string>`max(${stockMovements.date})::text`,
    })
    .from(stockMovements)
    .innerJoin(projects, eq(projects.id, stockMovements.projectId))
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .where(and(...conds))
    .groupBy(stockMovements.projectId, projects.code, projects.name, stockMovements.itemId, items.code, items.name, items.category, items.uom, items.reorderLevel)
    .orderBy(asc(projects.code), asc(items.name));
  return rows.map((r) => {
    const qtyMilli = qtyToMilli(r.qty);
    const value = Number(r.valuePaise);
    const reorder = r.reorderLevel === null ? null : qtyToMilli(r.reorderLevel);
    return {
      ...r,
      qty: milliToQty(qtyMilli),
      receivedQty: qtyOut(r.receivedQty)!,
      issuedQty: qtyOut(r.issuedQty)!,
      reorderLevel: qtyOut(r.reorderLevel),
      valuePaise: value,
      avgCostPaise: unitCost(value, qtyMilli),
      low: reorder !== null && qtyMilli <= reorder,
    };
  });
}

/** Movements newest first (at most 300). */
export async function stockMovementRows(db: DbOrTx, f: { projectId?: string; itemId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const rows = await db
    .select({
      id: stockMovements.id,
      date: stockMovements.date,
      type: stockMovements.type,
      projectId: stockMovements.projectId,
      projectCode: projects.code,
      itemId: stockMovements.itemId,
      itemName: items.name,
      uom: items.uom,
      qty: stockMovements.qty,
      unitCostPaise: stockMovements.unitCostPaise,
      valuePaise: stockMovements.valuePaise,
      sourceType: stockMovements.sourceType,
      sourceId: stockMovements.sourceId,
      sourceNo: stockMovements.sourceNo,
      note: stockMovements.note,
      contractorId: stockMovements.contractorId,
      contractorName: sql<string | null>`(select p.name from parties p where p.id = ${stockMovements.contractorId})`,
      workOrderId: stockMovements.workOrderId,
      workOrderNo: sql<string | null>`(select wo.doc_no from work_orders wo where wo.id = ${stockMovements.workOrderId})`,
      /** Pass 9, 3.1 and 3.2: the slip an issue was on, and on an issue, what has come back to stock. */
      slipId: stockMovements.slipId,
      returnedQty: sql<string | null>`case when ${stockMovements.type} = 'ISSUE' then (select coalesce(sum(r.qty), 0)::numeric(14,3)::text from stock_movements r where r.returns_movement_id = ${stockMovements.id}) end`,
      createdByName: users.name,
      createdAt: stockMovements.createdAt,
    })
    .from(stockMovements)
    .innerJoin(projects, eq(projects.id, stockMovements.projectId))
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .innerJoin(users, eq(users.id, stockMovements.createdBy))
    .where(
      and(
        f.projectId ? eq(stockMovements.projectId, f.projectId) : undefined,
        f.itemId ? eq(stockMovements.itemId, f.itemId) : undefined,
        f.projectIds ? inArray(stockMovements.projectId, f.projectIds) : undefined,
      ),
    )
    .orderBy(desc(stockMovements.date), desc(stockMovements.createdAt))
    .limit(300);
  return rows.map((r) => ({ ...r, qty: qtyOut(r.qty)! }));
}

/**
 * Pass 8, 3.2: items running low on a site. For each item with a reorder level that the site has
 * stocked or asked for, the balance plus what is on order (the unordered quantity of approved
 * indents, and what posted, open purchase orders have still to deliver) is compared with the
 * level; below it, the row says how much is short. Quantities only, no money.
 */
export async function lowStock(db: DbOrTx, f: { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const scope = (col: SQL) => (f.projectIds ? sql`${col} in (${sql.join(f.projectIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`true`);
  const result = await db.execute<{
    project_id: string; project_code: string; item_id: string; item_name: string; uom: string; reorder_level: string; balance: string; on_order: string;
  }>(sql`
    with bal as (
      select m.project_id, m.item_id, sum(m.qty) as qty from stock_movements m where ${scope(sql`m.project_id`)} group by 1, 2
    ), indented as (
      select i.project_id, l.item_id,
             sum(greatest(0, l.qty - coalesce((
               select sum(case when po.receipt_status = 'short_closed' then pl.received_qty else pl.qty end)
               from purchase_order_lines pl join purchase_orders po on po.id = pl.po_id
               where pl.indent_line_id = l.id and po.status <> 'cancelled'), 0))) as qty
      from indents i join indent_lines l on l.indent_id = i.id
      where i.status = 'posted' and ${scope(sql`i.project_id`)}
      group by 1, 2
    ), ordered as (
      select po.project_id, pl.item_id, sum(greatest(0, pl.qty - (pl.received_qty - pl.rejected_qty))) as qty
      from purchase_orders po join purchase_order_lines pl on pl.po_id = po.id
      where po.status = 'posted' and po.receipt_status in ('open', 'partial') and pl.item_id is not null and ${scope(sql`po.project_id`)}
      group by 1, 2
    ), keys as (
      select project_id, item_id from bal union select project_id, item_id from indented union select project_id, item_id from ordered
    )
    select k.project_id, p.code as project_code, k.item_id, it.name as item_name, it.uom,
           it.reorder_level::numeric(14,3)::text as reorder_level,
           coalesce(b.qty, 0)::numeric(14,3)::text as balance,
           (coalesce(ix.qty, 0) + coalesce(o.qty, 0))::numeric(14,3)::text as on_order
    from keys k
    join items it on it.id = k.item_id
    join projects p on p.id = k.project_id
    left join bal b on b.project_id = k.project_id and b.item_id = k.item_id
    left join indented ix on ix.project_id = k.project_id and ix.item_id = k.item_id
    left join ordered o on o.project_id = k.project_id and o.item_id = k.item_id
    where it.reorder_level is not null and it.active
      and coalesce(b.qty, 0) + coalesce(ix.qty, 0) + coalesce(o.qty, 0) < it.reorder_level
    order by p.code, it.name
  `);
  return result.rows.map((r) => {
    const short = qtyToMilli(r.reorder_level) - qtyToMilli(r.balance) - qtyToMilli(r.on_order);
    return {
      projectId: r.project_id,
      projectCode: r.project_code,
      itemId: r.item_id,
      itemName: r.item_name,
      uom: r.uom,
      reorderLevel: r.reorder_level,
      balance: r.balance,
      onOrder: r.on_order,
      short: milliToQty(short),
    };
  });
}

const MONEY = ['valuePaise', 'avgCostPaise', 'unitCostPaise'];
const noMoney = <T extends object>(r: T) => Object.fromEntries(Object.entries(r).filter(([k]) => !MONEY.includes(k)));

/**
 * Site stock: balances and movements (supervisors: their projects, quantities only) and
 * issues to work (stock.issue; supervisors on their projects).
 */
export async function stockRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/stock/issues/requests/:requestId', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { requestId } = issueRequestParams.parse(req.params);
    const { projectId, expectedOperatorId } = issueRequestQuery.parse(req.query);
    assertStockIssueOperator(req.user, expectedOperatorId);
    const movement = await app.db.transaction((tx) => findStockIssueRequest(tx, requestId, projectId, req.user));
    const view = issueView(movement);
    return req.user.role === 'supervisor' ? noMoney(view) : view;
  });

  app.get('/api/stock/balances', { preHandler: app.authenticate }, async (req) => {
    const q = balanceQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await stockBalances(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(noMoney) : rows;
  });

  /** Pass 8, 3.2: items running low (supervisors: their sites only). */
  app.get('/api/stock/low', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { projectId } = balanceQuery.parse(req.query);
    if (projectId) assertProjectAccess(req.user, projectId);
    const rows = await lowStock(app.db, { projectIds: projectId ? [projectId] : req.user.role === 'supervisor' ? req.user.projectIds : undefined });
    return { rows };
  });

  app.get('/api/stock/movements', { preHandler: app.authenticate }, async (req) => {
    const q = movementQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await stockMovementRows(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(noMoney) : rows;
  });

  /** Pass 9, 3.1: several items on one slip, all or nothing. */
  app.post('/api/stock/issue-slips', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req, reply) => {
    const body = stockIssueSlipSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const slip = await app.db.transaction((tx) => issueSlip(tx, body, req.user, audit));
    const sup = req.user.role === 'supervisor';
    return reply.status(201).send({ slipId: slip.slipId, movements: sup ? slip.movements.map(noMoney) : slip.movements });
  });

  /** Pass 9, 3.2: give an issue back to stock (the same day on site; later, a manager or the owner). */
  app.post('/api/stock/issues/:movementId/return', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req, reply) => {
    const { movementId } = returnParams.parse(req.params);
    const body = stockIssueReturnSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const { replayed, ...mv } = await app.db.transaction((tx) => returnIssue(tx, movementId, body, req.user, audit));
    return reply.status(replayed ? 200 : 201).send(req.user.role === 'supervisor' ? noMoney(mv) : mv);
  });

  app.post('/api/stock/issues', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req, reply) => {
    const body = stockIssueSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const mv = await app.db.transaction((tx) => issueStock(tx, body, req.user, audit));
    return reply.status(201).send(req.user.role === 'supervisor' ? noMoney(mv) : mv);
  });
}
