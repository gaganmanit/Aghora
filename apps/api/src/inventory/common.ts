import type { FastifyInstance } from 'fastify';
import { and, eq, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIONS, milliToQty, qtyToMilli, trimQty, type DocType } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { assertCanRead, docNotFound, getDocType, transition } from '../approvals/workflow.js';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { items, stockMovements, STOCK_MOVEMENT_TYPES } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit } from '../procurement/common.js';
import { lockStock, stockBalance } from '../procurement/stock.js';

export const idParams = z.object({ id: z.string().uuid() });
export const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
export const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();

type MovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/** An active project (422 UNKNOWN_REFERENCE / PROJECT_CLOSED), with the caller's access checked. */
export async function activeProject(db: DbOrTx, projectId: string, user?: AuthUser) {
  if (user) assertProjectAccess(user, projectId);
  const [p] = await db.select({ id: projects.id, code: projects.code, name: projects.name, status: projects.status }).from(projects).where(eq(projects.id, projectId));
  if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (p.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, `${p.code} is closed`);
  return p;
}

/** Quantity (thousandths) of an item at a project as of a date (movements dated on or before it). */
export async function bookQtyAsOf(db: DbOrTx, projectId: string, itemId: string, date: string): Promise<bigint> {
  const [row] = await db
    .select({ qty: sql<string>`coalesce(sum(${stockMovements.qty}), 0)::numeric(14,3)::text` })
    .from(stockMovements)
    .where(and(eq(stockMovements.projectId, projectId), eq(stockMovements.itemId, itemId), lte(stockMovements.date, date)));
  return qtyToMilli(row?.qty ?? '0');
}

/** Book quantity per item at a project as of a date, for every item that ever moved there. */
export async function bookByItemAsOf(db: DbOrTx, projectId: string, date: string): Promise<Map<string, bigint>> {
  const rows = await db
    .select({
      itemId: stockMovements.itemId,
      qty: sql<string>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.date} <= ${date}), 0)::numeric(14,3)::text`,
    })
    .from(stockMovements)
    .where(eq(stockMovements.projectId, projectId))
    .groupBy(stockMovements.itemId);
  return new Map(rows.map((r) => [r.itemId, qtyToMilli(r.qty)]));
}

/** Value (paise, rounded) of `milli` of a holding worth `valuePaise` for `holdingMilli`; the whole value for the whole holding. */
export function shareOf(valuePaise: number, holdingMilli: bigint, milli: bigint): number {
  if (holdingMilli <= 0n) return 0;
  if (milli >= holdingMilli) return valuePaise;
  return Number((2n * BigInt(valuePaise) * milli + holdingMilli) / (2n * holdingMilli));
}

/** Per-unit cost in paise of a value spread over a quantity (thousandths), rounded. */
export function perUnit(valuePaise: number, milli: bigint): number {
  if (milli <= 0n) return 0;
  const v = BigInt(Math.abs(valuePaise)) * 1000n;
  return Number((2n * v + milli) / (2n * milli));
}

/**
 * Takes `milli` of an item out of a site's stock at its weighted average cost: locks the
 * project + item, refuses more than is on hand (INSUFFICIENT_STOCK), and returns the value
 * leaving (all of it when the last unit leaves). Inserts nothing: the caller writes the
 * movement once its journal entry exists.
 */
export async function valueOut(tx: Tx, projectId: string, itemId: string, milli: bigint) {
  await lockStock(tx, projectId, itemId);
  const bal = await stockBalance(tx, projectId, itemId);
  if (milli > bal.qtyMilli) {
    const [it] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, itemId));
    const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      422,
      `Only ${trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n))} ${it?.uom ?? ''} of ${it?.name ?? 'the item'} is on hand at ${p?.code ?? 'the site'}`,
    );
  }
  return { valuePaise: shareOf(bal.valuePaise, bal.qtyMilli, milli), unitCostPaise: perUnit(bal.valuePaise, bal.qtyMilli), balance: bal };
}

/** Writes one stock movement (`qtyMilli` and `valuePaise` signed: in > 0, out < 0). */
export async function writeMovement(
  tx: Tx,
  m: {
    projectId: string;
    itemId: string;
    date: string;
    type: MovementType;
    qtyMilli: bigint;
    valuePaise: number;
    unitCostPaise: number;
    sourceType: string;
    sourceId: string;
    sourceNo: string | null;
    note?: string | null;
    journalEntryId: string | null;
    createdBy: string;
  },
) {
  await tx.insert(stockMovements).values({
    projectId: m.projectId,
    itemId: m.itemId,
    date: m.date,
    type: m.type,
    qty: milliToQty(m.qtyMilli),
    unitCostPaise: m.unitCostPaise,
    valuePaise: m.valuePaise,
    sourceType: m.sourceType,
    sourceId: m.sourceId,
    sourceNo: m.sourceNo,
    note: m.note ?? null,
    journalEntryId: m.journalEntryId,
    createdBy: m.createdBy,
  });
}

/**
 * Undoes the stock movements of a document (cancel): each is written again with its
 * quantity and value negated, dated `date`, as the same type and source. Reversing an
 * inflow needs that stock still on hand (STOCK_ALREADY_USED otherwise: it has been issued
 * or moved on since).
 */
export async function reverseMovements(tx: Tx, sourceType: string, sourceId: string, date: string, user: { id: string }, journalEntryId: string | null) {
  const rows = await tx.select().from(stockMovements).where(and(eq(stockMovements.sourceType, sourceType), eq(stockMovements.sourceId, sourceId)));
  for (const m of rows) {
    const milli = qtyToMilli(m.qty);
    if (milli > 0n) {
      await lockStock(tx, m.projectId, m.itemId);
      const bal = await stockBalance(tx, m.projectId, m.itemId);
      if (bal.qtyMilli < milli) {
        const [it] = await tx.select({ name: items.name }).from(items).where(eq(items.id, m.itemId));
        throw new DomainError('STOCK_ALREADY_USED', 409, `${it?.name ?? 'The item'} has been used or moved since; only ${trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n))} is left to take back`);
      }
    }
    await writeMovement(tx, {
      projectId: m.projectId,
      itemId: m.itemId,
      date,
      type: m.type,
      qtyMilli: -milli,
      valuePaise: -m.valuePaise,
      unitCostPaise: m.unitCostPaise,
      sourceType,
      sourceId,
      sourceNo: m.sourceNo,
      note: `Reversal: ${m.sourceNo ?? 'cancelled'}`,
      journalEntryId,
      createdBy: user.id,
    });
  }
}

/** Removes money fields (supervisors see quantities only). */
export function withoutMoney<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !/Paise$/.test(k))) as T;
}

/**
 * `POST {base}/:id/:action`: one workflow step on a site document (submit, approve, reject,
 * cancel, discard), checked by the shared rules; `view` gives the response after the step.
 */
export function workflowActionRoute(
  app: FastifyInstance,
  base: string,
  docType: DocType,
  view: (tx: Tx, id: string, user: AuthUser) => Promise<unknown>,
  canAct: (user: AuthUser, doc: { projectId: string | null; createdBy: string }) => boolean = () => true,
) {
  app.post(`${base}/:id/:action`, { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(docType);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    if (!canAct(req.user, doc)) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    return app.db.transaction(async (tx) => {
      await transition(tx, docType, id, action, actor as Actor, body.comment, { audit });
      return view(tx, id, req.user);
    });
  });
}
