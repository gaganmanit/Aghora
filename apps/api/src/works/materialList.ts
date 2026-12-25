import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  MATERIAL_LIST_INDENT_NOTE,
  MATERIAL_LIST_STATUS_TEXT,
  milliToQty,
  normTradeUnit,
  normUnitWarning,
  qtyToMilli,
  type MaterialListIndent,
  type MaterialListStatus,
  type TradeRateNorms,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { materialNorms } from '../db/schema/contracts.js';
import { items } from '../db/schema/procurement.js';
import { bookingExtraLines, jobLines, quotationLines, tradeRateNorms, tradeRates } from '../db/schema/sales.js';
import { assertNorms } from '../contracts/rate-cards.js';
import { DomainError } from '../errors.js';
import { createIndent, getIndent } from '../procurement/indents.js';
import { findIndentRequest, indentRequestFields } from '../procurement/indentRequest.js';
import type { AuditInfo } from '../procurement/common.js';
import { notFound } from '../sales/common.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 3.6: a material list from the job. A list line (trade_rates) is given its material norms
 * here, in a table of its own; the job's open quantity on each line times each norm, summed by item,
 * is a list the office turns into a draft indent. It is never an order: a person checks it.
 */

const qty3 = (milli: bigint) => milliToQty(milli);
/** Open quantity × qty per unit, both in thousandths, rounded half up to a thousandth. */
const times = (openMilli: bigint, perMilli: bigint) => (openMilli * perMilli + 500n) / 1000n;

/** The norms of a list line, with their item. */
export async function tradeRateNormsOf(db: DbOrTx, tradeRateId: string) {
  const [rate] = await db.select({ id: tradeRates.id, unit: tradeRates.unit, description: tradeRates.description }).from(tradeRates).where(eq(tradeRates.id, tradeRateId));
  if (!rate) throw notFound('Rate list line');
  const rows = await db
    .select({ normId: materialNorms.id, name: materialNorms.name, activityUom: materialNorms.activityUom, qtyPerUnit: materialNorms.qtyPerUnit, active: materialNorms.active, itemId: items.id, itemCode: items.code, itemName: items.name, uom: items.uom })
    .from(tradeRateNorms)
    .innerJoin(materialNorms, eq(materialNorms.id, tradeRateNorms.normId))
    .innerJoin(items, eq(items.id, materialNorms.itemId))
    .where(eq(tradeRateNorms.tradeRateId, tradeRateId))
    .orderBy(asc(materialNorms.name));
  const norms = rows.map((r) => ({ ...r, qtyPerUnit: qty3(qtyToMilli(r.qtyPerUnit)) }));
  const warnings = norms.filter((n) => normTradeUnit(n.activityUom) !== rate.unit).map((n) => normUnitWarning(n.activityUom, rate.unit));
  return { tradeRateId: rate.id, description: rate.description, unit: rate.unit, norms, warnings };
}

/** Sets the norms of a list line (norms.manage). A norm of another unit is kept, with a warning. Nothing is written to trade_rates. */
export async function setTradeRateNorms(tx: Tx, tradeRateId: string, body: TradeRateNorms, actor: Actor, audit: AuditInfo) {
  const [rate] = await tx.select({ id: tradeRates.id }).from(tradeRates).where(eq(tradeRates.id, tradeRateId)).for('update');
  if (!rate) throw notFound('Rate list line');
  const ids = body.normIds.map((x) => x.toLowerCase());
  const before = await tradeRateNormsOf(tx, tradeRateId);
  const keep = before.norms.map((n) => n.normId);
  await assertNorms(tx, ids, keep);
  await tx.delete(tradeRateNorms).where(eq(tradeRateNorms.tradeRateId, tradeRateId));
  if (ids.length > 0) await tx.insert(tradeRateNorms).values(ids.map((normId) => ({ tradeRateId, normId, createdBy: actor.id })));
  const after = await tradeRateNormsOf(tx, tradeRateId);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'trade_rate_norms', entityId: tradeRateId, before: { normIds: keep }, after: { normIds: after.norms.map((n) => n.normId) } });
  return after;
}

export interface MaterialListLine {
  jobLineId: string;
  lineNo: number;
  /** The list line it came from; null for a typed line. */
  tradeRateId: string | null;
  trade: string;
  description: string;
  unit: string;
  openQty: string;
  status: MaterialListStatus;
  statusText: string;
  norms: Array<{ normId: string; name: string; itemId: string; itemName: string; uom: string; qtyPerUnit: string; qty: string; warning: string | null }>;
}

/** The job's material list: each line's open quantity (agreed − measured, not below 0) × its norms, summed by item. */
export async function materialList(db: DbOrTx, bookingId: string) {
  const booking = await worksBooking(db, bookingId);
  const lines = await jobLinesOf(db, bookingId);
  const progress = new Map((await jobProgress(db, bookingId)).map((p) => [p.jobLineId, p]));
  // A job line's list line: the quotation line's, or the extra line's.
  const links = lines.length === 0 ? [] : await db
    .select({ id: jobLines.id, quoted: quotationLines.tradeRateId, extra: bookingExtraLines.tradeRateId })
    .from(jobLines)
    .leftJoin(quotationLines, eq(quotationLines.id, jobLines.quotationLineId))
    .leftJoin(bookingExtraLines, eq(bookingExtraLines.id, jobLines.extraLineId))
    .where(inArray(jobLines.id, lines.map((l) => l.id)));
  const rateOf = new Map(links.map((l) => [l.id, l.quoted ?? l.extra ?? null]));
  const rateIds = [...new Set([...rateOf.values()].filter((x): x is string => !!x))];
  const normRows = rateIds.length === 0 ? [] : await db
    .select({ tradeRateId: tradeRateNorms.tradeRateId, normId: materialNorms.id, name: materialNorms.name, activityUom: materialNorms.activityUom, qtyPerUnit: materialNorms.qtyPerUnit, itemId: items.id, itemCode: items.code, itemName: items.name, uom: items.uom })
    .from(tradeRateNorms)
    .innerJoin(materialNorms, and(eq(materialNorms.id, tradeRateNorms.normId), eq(materialNorms.active, true)))
    .innerJoin(items, eq(items.id, materialNorms.itemId))
    .where(inArray(tradeRateNorms.tradeRateId, rateIds))
    .orderBy(asc(materialNorms.name));
  const normsOf = new Map<string, typeof normRows>();
  for (const n of normRows) normsOf.set(n.tradeRateId, [...(normsOf.get(n.tradeRateId) ?? []), n]);

  const byItem = new Map<string, { itemId: string; itemCode: string; itemName: string; uom: string; milli: bigint }>();
  const out: MaterialListLine[] = lines.map((l) => {
    const measured = qtyToMilli(progress.get(l.id)?.measuredQty ?? '0');
    const left = qtyToMilli(l.agreedQty) - measured;
    const open = left > 0n ? left : 0n;
    const rateId = rateOf.get(l.id) ?? null;
    const norms = rateId ? (normsOf.get(rateId) ?? []) : [];
    const status: MaterialListStatus = !rateId ? 'typed' : norms.length === 0 ? 'no_norm' : 'norms';
    return {
      jobLineId: l.id,
      lineNo: l.lineNo,
      tradeRateId: rateId,
      trade: l.trade,
      description: l.description,
      unit: l.unit,
      openQty: qty3(open),
      status,
      statusText: MATERIAL_LIST_STATUS_TEXT[status],
      norms: norms.map((n) => {
        const q = times(open, qtyToMilli(n.qtyPerUnit));
        const sum = byItem.get(n.itemId) ?? { itemId: n.itemId, itemCode: n.itemCode, itemName: n.itemName, uom: n.uom, milli: 0n };
        sum.milli += q;
        byItem.set(n.itemId, sum);
        return {
          normId: n.normId,
          name: n.name,
          itemId: n.itemId,
          itemName: n.itemName,
          uom: n.uom,
          qtyPerUnit: qty3(qtyToMilli(n.qtyPerUnit)),
          qty: qty3(q),
          warning: normTradeUnit(n.activityUom) === l.unit ? null : normUnitWarning(n.activityUom, l.unit),
        };
      }),
    };
  });
  const itemsOut = [...byItem.values()]
    .filter((i) => i.milli > 0n)
    .sort((a, b) => a.itemName.localeCompare(b.itemName))
    .map(({ milli, ...i }) => ({ ...i, qty: qty3(milli) }));
  return { bookingId, bookingNo: booking.bookingNo, projectId: booking.projectId, lines: out, items: itemsOut };
}

/** Draft indent: the list's items as a draft indent for the job's project, through createIndent. Retry-safe by request id. */
export async function draftIndentFromList(tx: Tx, bookingId: string, body: MaterialListIndent, user: AuthUser, audit: AuditInfo) {
  const list = await materialList(tx, bookingId);
  if (!list.projectId) throw notFound('Project');
  assertProjectAccess(user, list.projectId);
  if (body.requestId) {
    const saved = await findIndentRequest(tx, user.id, body.requestId);
    if (saved) {
      if (saved.projectId !== list.projectId) throw new DomainError('INDENT_REQUEST_CHANGED', 409, 'This request id was used for another indent');
      return { indent: await getIndent(tx, saved.id), replayed: true };
    }
  }
  if (list.items.length === 0) throw new DomainError('MATERIAL_LIST_EMPTY', 422, ERROR_MESSAGES.MATERIAL_LIST_EMPTY);
  const input = {
    projectId: list.projectId,
    requiredBy: body.requiredBy,
    note: body.note?.trim() || MATERIAL_LIST_INDENT_NOTE(list.bookingNo),
    lines: list.items.slice(0, 100).map((i) => ({ itemId: i.itemId, qty: i.qty })),
  };
  const indent = await createIndent(tx, input, user, audit, indentRequestFields(input, user.id, body.requestId));
  return { indent, replayed: false };
}
