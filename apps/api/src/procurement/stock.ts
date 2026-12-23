import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  MATERIALS_ACCOUNT,
  milliToQty,
  qtyToMilli,
  SITE_STOCK_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  stockIssueSchema,
  trimQty,
  type StockIssue,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type Actor } from '../accounting/posting.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { workOrders } from '../db/schema/contracts.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from './common.js';
import { assertStockIssueOperator, findStockIssueRequest, replayStockIssueRequest, stockIssueRequestFields } from './stockIssueRequest.js';

const balanceQuery = z.object({ projectId: z.string().uuid().optional() });
const movementQuery = z.object({ projectId: z.string().uuid().optional(), itemId: z.string().uuid().optional() });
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
export async function issueStock(tx: Tx, input: StockIssue, user: AuthUser, audit: AuditInfo = {}) {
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
      createdBy: user.id,
      ...stockIssueRequestFields(input, user.id),
    })
    .returning();
  const view = issueView(mv!);
  await writeAudit(tx, { actor, ...audit, action: 'issue', entity: 'stock_movements', entityId: id, after: view });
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
      receivedQty: sql<string>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.qty} > 0), 0)::numeric(14,3)::text`,
      issuedQty: sql<string>`coalesce(-sum(${stockMovements.qty}) filter (where ${stockMovements.qty} < 0), 0)::numeric(14,3)::text`,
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

  app.get('/api/stock/movements', { preHandler: app.authenticate }, async (req) => {
    const q = movementQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await stockMovementRows(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(noMoney) : rows;
  });

  app.post('/api/stock/issues', { preHandler: [app.authenticate, requirePermission('stock.issue')] }, async (req, reply) => {
    const body = stockIssueSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const mv = await app.db.transaction((tx) => issueStock(tx, body, req.user, audit));
    return reply.status(201).send(req.user.role === 'supervisor' ? noMoney(mv) : mv);
  });
}
