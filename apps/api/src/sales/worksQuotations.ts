import { asc, eq, inArray } from 'drizzle-orm';
import { ERROR_MESSAGES, TRADE_UNIT_LABEL, worksAmounts, worksDeepestCut, type QuoteExtra, type Trade, type TradeUnit, type WorksLine } from '@aghora/shared';
import type { DbOrTx, Tx } from '../db/client.js';
import { quotationExtras, quotationLines, tradeRates } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { areaOut } from './common.js';

/**
 * Pass 11, 2b.3: a works quotation's lines. A line from the trade rate list takes its trade and
 * unit from the list; its description and rate are the quotation's. The list's selling rate and
 * our cost are copied onto the line the first time it is priced, and kept on later saves, the
 * submit and a revision, as a tier keeps its cost (Pass 7, 2.2). Nothing here writes the list.
 */

/**
 * What a quotation already holds for a line of the list: the list's selling rate and our cost then,
 * and (review M-2) the trade, unit, SAC and GST rate it had, so a later edit of the list does not
 * change the quote's line.
 */
export interface WorksSnap {
  listRatePaise: number | null;
  costRatePaise: number | null;
  trade?: Trade;
  unit?: TradeUnit;
  sac?: string | null;
  gstBps?: number | null;
}

export type PreparedWorksLine = Omit<typeof quotationLines.$inferInsert, 'id' | 'quotationId'>;

export interface PreparedWorks {
  lines: PreparedWorksLine[];
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  discountBps: number;
}

/** The list rate and cost each line of the list had on quotation `id`, by trade rate. */
export async function worksSnaps(db: DbOrTx, id: string): Promise<Map<string, WorksSnap>> {
  const rows = await db
    .select({
      tradeRateId: quotationLines.tradeRateId,
      listRatePaise: quotationLines.listRatePaise,
      costRatePaise: quotationLines.costRatePaise,
      trade: quotationLines.trade,
      unit: quotationLines.unit,
      sac: quotationLines.sac,
      gstBps: quotationLines.gstBps,
    })
    .from(quotationLines)
    .where(eq(quotationLines.quotationId, id))
    .orderBy(asc(quotationLines.lineNo));
  const out = new Map<string, WorksSnap>();
  for (const r of rows) {
    if (!r.tradeRateId || out.has(r.tradeRateId)) continue;
    out.set(r.tradeRateId, { listRatePaise: r.listRatePaise, costRatePaise: r.costRatePaise, trade: r.trade as Trade, unit: r.unit as TradeUnit, sac: r.sac, gstBps: r.gstBps });
  }
  return out;
}

/**
 * Prices a works quotation's lines at `gstBps`. A line of the list must exist (422
 * UNKNOWN_REFERENCE) and be in use (422 TRADE_RATE_INACTIVE), unless this quotation (or the one it
 * revises) already holds it. `discountBps` is the deepest cut of any listed line below its list rate
 * (review M-3: one deep cut is not hidden by a line priced above the list), as a turnkey quotation
 * takes its deepest tier.
 */
export async function prepareWorks(tx: Tx, lines: readonly WorksLine[], gstBps: number, snaps: Map<string, WorksSnap> = new Map()): Promise<PreparedWorks> {
  const ids = [...new Set(lines.map((l) => l.tradeRateId).filter((x): x is string => !!x))];
  // Keep the list lines read stable until this save commits.
  const listed = ids.length ? await tx.select().from(tradeRates).where(inArray(tradeRates.id, ids)).orderBy(asc(tradeRates.id)).for('share') : [];
  const byId = new Map(listed.map((r) => [r.id, r]));
  const amounts = worksAmounts(lines, gstBps);
  const prepared = lines.map((l, i): PreparedWorksLine => {
    const amountPaise = amounts.linePaise[i]!;
    if (!l.tradeRateId) {
      return { lineNo: i + 1, tradeRateId: null, trade: l.trade, description: l.description, unit: l.unit, qty: l.qty, ratePaise: l.ratePaise, listRatePaise: null, costRatePaise: null, sac: null, gstBps: null, amountPaise };
    }
    const rate = byId.get(l.tradeRateId);
    if (!rate) throw new DomainError('UNKNOWN_REFERENCE', 422, `Line ${i + 1}: unknown trade rate`);
    const held = snaps.get(l.tradeRateId);
    if (!rate.active && !held) throw new DomainError('TRADE_RATE_INACTIVE', 422, ERROR_MESSAGES.TRADE_RATE_INACTIVE(i + 1));
    const snap = held ?? { listRatePaise: rate.sellRatePaise, costRatePaise: rate.costRatePaise };
    return {
      lineNo: i + 1, tradeRateId: rate.id, trade: held?.trade ?? rate.trade, description: l.description, unit: held?.unit ?? rate.unit, qty: l.qty, ratePaise: l.ratePaise,
      listRatePaise: snap.listRatePaise, costRatePaise: snap.costRatePaise,
      sac: held && held.sac !== undefined ? held.sac : rate.sac, gstBps: held && held.gstBps !== undefined ? held.gstBps : rate.gstBps, amountPaise,
    };
  });
  return {
    lines: prepared,
    taxablePaise: amounts.taxablePaise,
    cgstPaise: amounts.cgstPaise,
    sgstPaise: amounts.sgstPaise,
    roundOffPaise: amounts.roundOffPaise,
    totalPaise: amounts.totalPaise,
    discountBps: worksDeepestCut(prepared.map((l) => ({ listRatePaise: l.listRatePaise ?? null, ratePaise: l.ratePaise }))).bps,
  };
}

/** The lines of quotation `id` in order, as stored (our cost included: the caller decides who sees it). */
export async function worksLinesOf(db: DbOrTx, id: string) {
  const rows = await db.select().from(quotationLines).where(eq(quotationLines.quotationId, id)).orderBy(asc(quotationLines.lineNo));
  return rows.map(({ id: _id, quotationId: _q, qty, ...l }) => ({ ...l, qty: areaOut(qty)! }));
}

// --- 2b.5: a turnkey quotation's extras from the trade rate list --------------------------------

/** What an extra from the list holds on quotation `id`, by trade rate: our cost then, and (review M-2) its unit. */
export interface ExtraSnap {
  costRatePaise: number | null;
  unit: string;
}

/** Our cost and the unit each line of the list had as an extra on quotation `id`, by trade rate. */
export async function extraSnaps(db: DbOrTx, id: string): Promise<Map<string, ExtraSnap>> {
  const rows = await db
    .select({ tradeRateId: quotationExtras.tradeRateId, costRatePaise: quotationExtras.costRatePaise, unit: quotationExtras.unit })
    .from(quotationExtras)
    .where(eq(quotationExtras.quotationId, id))
    .orderBy(asc(quotationExtras.lineNo));
  const out = new Map<string, ExtraSnap>();
  for (const r of rows) if (r.tradeRateId && !out.has(r.tradeRateId)) out.set(r.tradeRateId, { costRatePaise: r.costRatePaise, unit: r.unit });
  return out;
}

/**
 * Pass 11, 2b.5: the list's part of each extra. An extra from the list must name a line that
 * exists (422 UNKNOWN_REFERENCE) and is in use (422 TRADE_RATE_INACTIVE) unless this quotation
 * already holds it. Its unit is the list's label; its description and rate stay the quotation's.
 * Our cost and (review M-2) the unit are the list's the first time, then kept. A typed extra is as before.
 */
export async function linkExtras(tx: Tx, extras: readonly QuoteExtra[], snaps: Map<string, ExtraSnap> = new Map()): Promise<Array<{ tradeRateId: string | null; unit: string; costRatePaise: number | null }>> {
  const ids = [...new Set(extras.map((e) => e.tradeRateId).filter((x): x is string => !!x))];
  const listed = ids.length ? await tx.select().from(tradeRates).where(inArray(tradeRates.id, ids)).orderBy(asc(tradeRates.id)).for('share') : [];
  const byId = new Map(listed.map((r) => [r.id, r]));
  return extras.map((e, i) => {
    if (!e.tradeRateId) return { tradeRateId: null, unit: e.unit, costRatePaise: null };
    const rate = byId.get(e.tradeRateId);
    if (!rate) throw new DomainError('UNKNOWN_REFERENCE', 422, `Extra ${i + 1}: unknown trade rate`);
    const held = snaps.get(e.tradeRateId);
    if (!rate.active && !held) throw new DomainError('TRADE_RATE_INACTIVE', 422, ERROR_MESSAGES.TRADE_RATE_INACTIVE(i + 1));
    return held ? { tradeRateId: rate.id, unit: held.unit, costRatePaise: held.costRatePaise } : { tradeRateId: rate.id, unit: TRADE_UNIT_LABEL[rate.unit], costRatePaise: rate.costRatePaise };
  });
}
