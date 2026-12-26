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
  TRADE_LABEL,
  TRADES,
  type Trade,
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
import { assertPeriodOpen, lockOpeningShared } from '../accounting/periods.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { materialNorms, rateCardItems, workOrderItems, workOrders } from '../db/schema/contracts.js';
import { jobLines, tradeRateNorms, tradeRates } from '../db/schema/sales.js';
import { jobTradesOf } from '../site/tasks.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { itemSiteLevels, items, stockMovements } from '../db/schema/procurement.js';
import { DomainError, conflict } from '../errors.js';
import { rupees, toCsv } from '../reports/routes.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from './common.js';
import { assertStockIssueOperator, findStockIssueRequest, lockStockIssueRequest, replayStockIssueRequest, stockIssueRequestFields } from './stockIssueRequest.js';

const balanceQuery = z.object({ projectId: z.string().uuid().optional() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const summaryQuery = z
  .object({ from: isoDate, to: isoDate, projectId: z.string().uuid().transform((id) => id.toLowerCase()).optional(), format: z.enum(['json', 'csv']).optional() })
  .strict()
  .refine((q) => q.from <= q.to, { message: 'The from date must not be after the to date', path: ['from'] });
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

/**
 * Serialises stock changes of one project + item (balance reads and the movement that follows).
 * Re-review N-3: the opening lock is taken shared first. A stock movement's posting takes it later
 * anyway, and the opening's approval takes it exclusive before the stock locks of its opening stock,
 * so both take the two locks in the same order and cannot deadlock.
 */
export async function lockStock(tx: Tx, projectId: string, itemId: string): Promise<void> {
  await lockOpeningShared(tx);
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
  if (replay) {
    // Pass 12, 3.7: the trade is not in the request's fingerprint; a retry naming another trade is another request.
    if (input.trade !== undefined && (input.trade ?? null) !== replay.trade) throw conflict('STOCK_ISSUE_CHANGED');
    return issueView(replay);
  }
  const [project] = await tx.select({ code: projects.code, status: projects.status }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (input.trade && !(await jobTradesOf(tx, input.projectId)).includes(input.trade as Trade)) {
    throw new DomainError('TRADE_NOT_ON_JOB', 422, ERROR_MESSAGES.TRADE_NOT_ON_JOB);
  }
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
      trade: (input.trade as Trade | null | undefined) ?? null,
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
      // Pass 12, 3.7: a return takes its issue's trade.
      trade: issue.trade,
      ...request,
      createdBy: user.id,
    })
    .returning();
  const view = issueView(mv!);
  await writeAudit(tx, { actor, ...audit, action: 'return', entity: 'stock_movements', entityId: id, after: view });
  return view;
}

/**
 * Pass 12, 3.7: material cost of a project by trade (read by the job's money, 4.7): the value of
 * its issues less their returns, by the issue's trade. Untagged issues are "Not assigned", a row of
 * their own, so the rows add up to the material the issues put in the books.
 */
export async function materialCostByTrade(db: DbOrTx, projectId: string): Promise<Array<{ trade: Trade | null; label: string; paise: number }>> {
  const rows = await db
    .select({ trade: stockMovements.trade, paise: sql<string>`(-sum(${stockMovements.valuePaise}))::text` })
    .from(stockMovements)
    .where(and(eq(stockMovements.projectId, projectId), inArray(stockMovements.type, ['ISSUE', 'RETURN'])))
    .groupBy(stockMovements.trade);
  const order = (t: string | null) => (t === null ? TRADES.length : TRADES.indexOf(t as Trade));
  return rows
    .map((r) => ({ trade: (r.trade as Trade | null) ?? null, label: r.trade ? TRADE_LABEL[r.trade as Trade] : 'Not assigned', paise: Number(r.paise ?? 0) }))
    .filter((r) => r.paise !== 0 || r.trade === null)
    .sort((a, b) => order(a.trade) - order(b.trade));
}

/**
 * Pass 12, 3.7: the trades an issue on this site can name (the works job's), and the one to pre-pick:
 * the job's only trade whose list lines have a norm for the item (3.6). Later, the work order's
 * items (4.2) pick it too. No money.
 */
export async function issueTrades(db: DbOrTx, projectId: string, itemId: string | undefined, workOrderId?: string) {
  const trades = await jobTradesOf(db, projectId);
  let suggested: Trade | null = null;
  // Pass 12, 4.2: material for a work order whose items are all of one of the job's trades (the job
  // line's trade, else the rate card item's) takes that trade.
  if (workOrderId && trades.length > 0) {
    const tagged = await db
      .selectDistinct({ trade: sql<Trade | null>`coalesce(${jobLines.trade}, ${rateCardItems.trade})` })
      .from(workOrderItems)
      .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
      .leftJoin(jobLines, eq(jobLines.id, workOrderItems.jobLineId))
      .leftJoin(rateCardItems, eq(rateCardItems.id, workOrderItems.rateItemId))
      .where(and(eq(workOrderItems.workOrderId, workOrderId), eq(workOrders.projectId, projectId)));
    const found = tagged.map((t) => t.trade);
    if (found.length === 1 && found[0] && trades.includes(found[0])) return { trades: trades.map((trade) => ({ trade, label: TRADE_LABEL[trade] })), suggested: found[0] };
  }
  if (itemId && trades.length > 0) {
    const hits = await db
      .selectDistinct({ trade: tradeRates.trade })
      .from(tradeRateNorms)
      .innerJoin(tradeRates, eq(tradeRates.id, tradeRateNorms.tradeRateId))
      .innerJoin(materialNorms, eq(materialNorms.id, tradeRateNorms.normId))
      .where(and(eq(materialNorms.itemId, itemId), eq(materialNorms.active, true), inArray(tradeRates.trade, trades)));
    if (hits.length === 1) suggested = hits[0]!.trade;
  }
  return { trades: trades.map((trade) => ({ trade, label: TRADE_LABEL[trade] })), suggested };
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
      // Pass 13, 1.3: the site's own level where set, otherwise the item's.
      reorderLevel: sql<string | null>`coalesce(${itemSiteLevels.reorderLevel}, ${items.reorderLevel})::numeric(14,3)::text`,
      siteLevel: sql<boolean>`(${itemSiteLevels.itemId} is not null)`,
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
    .leftJoin(itemSiteLevels, and(eq(itemSiteLevels.itemId, stockMovements.itemId), eq(itemSiteLevels.projectId, stockMovements.projectId)))
    .where(and(...conds))
    .groupBy(stockMovements.projectId, projects.code, projects.name, stockMovements.itemId, items.code, items.name, items.category, items.uom, items.reorderLevel, itemSiteLevels.itemId, itemSiteLevels.reorderLevel)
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

/**
 * Pass 10, 3.1: stock as on a date, from stock movements only (ruling 8). Per project and item:
 * opening (movements before `from`), received (GRN_IN, TRANSFER_IN), issued (ISSUE less RETURN,
 * and TRANSFER_OUT), wasted (WASTAGE), adjusted (ADJUSTMENT, signed) and closing (movements up
 * to `to`), quantity and value. Per project, the 1195 Site Stock balance as on `to` and its
 * difference from the closing value (ledger − closing). Rows with nothing in them are left out.
 */
export async function stockSummary(db: DbOrTx, q: { from: string; to: string; projectId?: string; projectIds?: string[] }) {
  if (q.projectIds?.length === 0) return { from: q.from, to: q.to, rows: [], projects: [] };
  const scope = (col: SQL) =>
    and(
      q.projectId ? sql`${col} = ${q.projectId}::uuid` : undefined,
      q.projectIds ? sql`${col} in (${sql.join(q.projectIds.map((id) => sql`${id}::uuid`), sql`, `)})` : undefined,
    ) ?? sql`true`;
  const result = await db.execute<{
    project_id: string; project_code: string; project_name: string; item_id: string; item_code: string; item_name: string; uom: string;
    opening_qty: string; opening_value: string; received_qty: string; received_value: string; issued_qty: string; issued_value: string;
    wasted_qty: string; wasted_value: string; adjusted_qty: string; adjusted_value: string; closing_qty: string; closing_value: string;
  }>(sql`
    with m as (
      select project_id, item_id, type, qty, value_paise, date < ${q.from}::date as before
      from stock_movements where date <= ${q.to}::date and ${scope(sql`project_id`)}
    ), s as (
      select project_id, item_id,
        coalesce(sum(qty) filter (where before), 0) as opening_qty,
        coalesce(sum(value_paise) filter (where before), 0) as opening_value,
        -- Pass 11, 3.1: opening stock counts with received ("Received (with opening stock)").
        coalesce(sum(qty) filter (where not before and type in ('GRN_IN', 'TRANSFER_IN', 'OPENING')), 0) as received_qty,
        coalesce(sum(value_paise) filter (where not before and type in ('GRN_IN', 'TRANSFER_IN', 'OPENING')), 0) as received_value,
        coalesce(-sum(qty) filter (where not before and type in ('ISSUE', 'RETURN', 'TRANSFER_OUT')), 0) as issued_qty,
        coalesce(-sum(value_paise) filter (where not before and type in ('ISSUE', 'RETURN', 'TRANSFER_OUT')), 0) as issued_value,
        coalesce(-sum(qty) filter (where not before and type = 'WASTAGE'), 0) as wasted_qty,
        coalesce(-sum(value_paise) filter (where not before and type = 'WASTAGE'), 0) as wasted_value,
        coalesce(sum(qty) filter (where not before and type = 'ADJUSTMENT'), 0) as adjusted_qty,
        coalesce(sum(value_paise) filter (where not before and type = 'ADJUSTMENT'), 0) as adjusted_value,
        sum(qty) as closing_qty, sum(value_paise) as closing_value,
        bool_or(not before) as moved
      from m group by 1, 2
    )
    select s.project_id, p.code as project_code, p.name as project_name, s.item_id, it.code as item_code, it.name as item_name, it.uom,
      s.opening_qty::numeric(14,3)::text as opening_qty, s.opening_value::text as opening_value,
      s.received_qty::numeric(14,3)::text as received_qty, s.received_value::text as received_value,
      s.issued_qty::numeric(14,3)::text as issued_qty, s.issued_value::text as issued_value,
      s.wasted_qty::numeric(14,3)::text as wasted_qty, s.wasted_value::text as wasted_value,
      s.adjusted_qty::numeric(14,3)::text as adjusted_qty, s.adjusted_value::text as adjusted_value,
      s.closing_qty::numeric(14,3)::text as closing_qty, s.closing_value::text as closing_value
    from s join projects p on p.id = s.project_id join items it on it.id = s.item_id
    where s.moved or s.closing_qty <> 0 or s.closing_value <> 0
    order by p.code, it.name
  `);
  const rows = result.rows.map((r) => ({
    projectId: r.project_id,
    projectCode: r.project_code,
    projectName: r.project_name,
    itemId: r.item_id,
    itemCode: r.item_code,
    itemName: r.item_name,
    uom: r.uom,
    openingQty: r.opening_qty,
    openingValuePaise: Number(r.opening_value),
    receivedQty: r.received_qty,
    receivedValuePaise: Number(r.received_value),
    issuedQty: r.issued_qty,
    issuedValuePaise: Number(r.issued_value),
    wastedQty: r.wasted_qty,
    wastedValuePaise: Number(r.wasted_value),
    adjustedQty: r.adjusted_qty,
    adjustedValuePaise: Number(r.adjusted_value),
    closingQty: r.closing_qty,
    closingValuePaise: Number(r.closing_value),
  }));
  const ledger = await db.execute<{ project_id: string; project_code: string; paise: string }>(sql`
    select l.project_id, p.code as project_code, sum(l.debit_paise - l.credit_paise)::text as paise
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    join accounts a on a.id = l.account_id
    join projects p on p.id = l.project_id
    where a.system_key = ${SITE_STOCK_ACCOUNT} and e.date <= ${q.to}::date and ${scope(sql`l.project_id`)}
    group by 1, 2
  `);
  const byProject = new Map<string, { projectId: string; projectCode: string; closingValuePaise: number; ledgerPaise: number; differencePaise: number }>();
  const at = (projectId: string, projectCode: string) => {
    let p = byProject.get(projectId);
    if (!p) byProject.set(projectId, (p = { projectId, projectCode, closingValuePaise: 0, ledgerPaise: 0, differencePaise: 0 }));
    return p;
  };
  for (const r of rows) at(r.projectId, r.projectCode).closingValuePaise += r.closingValuePaise;
  for (const l of ledger.rows) at(l.project_id, l.project_code).ledgerPaise = Number(l.paise);
  const projectRows = [...byProject.values()]
    .map((p) => ({ ...p, differencePaise: p.ledgerPaise - p.closingValuePaise }))
    .filter((p) => p.closingValuePaise !== 0 || p.ledgerPaise !== 0 || rows.some((r) => r.projectId === p.projectId))
    .sort((a, b) => a.projectCode.localeCompare(b.projectCode));
  return { from: q.from, to: q.to, rows, projects: projectRows };
}
export type StockSummary = Awaited<ReturnType<typeof stockSummary>>;

/** The summary as a CSV: one row per project and item (quantities, and rupees for the office). */
export function stockSummaryCsv(s: StockSummary, withValues: boolean): string {
  const header = ['site', 'item', 'uom', 'opening', 'received', 'issued', 'wasted', 'adjusted', 'closing', ...(withValues ? ['closing_value'] : [])];
  const lines = s.rows.map((r) => [
    r.projectCode, r.itemName, r.uom, r.openingQty, r.receivedQty, r.issuedQty, r.wastedQty, r.adjustedQty, r.closingQty,
    ...(withValues ? [rupees(r.closingValuePaise)] : []),
  ]);
  if (withValues) {
    for (const p of s.projects) {
      lines.push([p.projectCode, `Site stock ledger (1195) on ${s.to}`, '', '', '', '', '', '', '', rupees(p.ledgerPaise)]);
      lines.push([p.projectCode, 'Difference (ledger less stock)', '', '', '', '', '', '', '', rupees(p.differencePaise)]);
    }
  }
  return toCsv(header, lines);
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
 * Pass 8, 3.2: items running low on a site. For each item with a reorder level (Pass 13, 1.3: the
 * site's own where set, otherwise the item's) that the site has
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
           coalesce(sl.reorder_level, it.reorder_level)::numeric(14,3)::text as reorder_level,
           coalesce(b.qty, 0)::numeric(14,3)::text as balance,
           (coalesce(ix.qty, 0) + coalesce(o.qty, 0))::numeric(14,3)::text as on_order
    from keys k
    join items it on it.id = k.item_id
    join projects p on p.id = k.project_id
    left join item_site_levels sl on sl.item_id = k.item_id and sl.project_id = k.project_id
    left join bal b on b.project_id = k.project_id and b.item_id = k.item_id
    left join indented ix on ix.project_id = k.project_id and ix.item_id = k.item_id
    left join ordered o on o.project_id = k.project_id and o.item_id = k.item_id
    where coalesce(sl.reorder_level, it.reorder_level) is not null and it.active
      and coalesce(b.qty, 0) + coalesce(ix.qty, 0) + coalesce(o.qty, 0) < coalesce(sl.reorder_level, it.reorder_level)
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

  // Pass 12, 3.7: the trades an issue on a works site can name, and the one to pre-pick.
  app.get('/api/stock/issue-trades', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req) => {
    const q = z.object({ projectId: z.string().uuid().transform((id) => id.toLowerCase()), itemId: z.string().uuid().transform((id) => id.toLowerCase()).optional(), workOrderId: z.string().uuid().transform((id) => id.toLowerCase()).optional() }).parse(req.query);
    assertProjectAccess(req.user, q.projectId);
    return issueTrades(app.db, q.projectId, q.itemId, q.workOrderId);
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

  /**
   * Pass 10, 3.1: stock as on a date. The office sees every site with values and the 1195 tie;
   * a supervisor sees their own sites, quantities only (as /api/stock/balances).
   */
  app.get('/api/stock/summary', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = summaryQuery.parse(req.query);
    if (q.projectId) assertProjectAccess(req.user, q.projectId);
    const sup = req.user.role === 'supervisor';
    const s = await stockSummary(app.db, { from: q.from, to: q.to, projectId: q.projectId, projectIds: sup ? req.user.projectIds : undefined });
    if (q.format === 'csv') {
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="stock-${q.from}-to-${q.to}.csv"`)
        .send(stockSummaryCsv(s, !sup));
    }
    if (!sup) return s;
    return { from: s.from, to: s.to, rows: s.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.endsWith('Paise')))) };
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
