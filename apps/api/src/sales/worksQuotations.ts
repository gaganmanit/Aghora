import { asc, eq, inArray } from 'drizzle-orm';
import { ERROR_MESSAGES, MEASURE_TYPE_OF_UNIT, measureDimensions, measuredQty, milliToQty, qtyToMilli, TRADE_UNIT_LABEL, worksAmounts, worksDeepestCut, type MeasureRow, type MeasureRowInput, type QuoteExtra, type Trade, type TradeUnit, type WorksLine } from '@aghora/shared';
import type { DbOrTx, Tx } from '../db/client.js';
import { quotationExtras, quotationLineMeasures, quotationLines, tradeRates } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { areaOut } from './common.js';
import { qtyOut } from '../procurement/common.js';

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

/** Pass 12, 1.2: a measurement row ready to save under its line. */
export type PreparedMeasureRow = Omit<typeof quotationLineMeasures.$inferInsert, 'id' | 'quotationLineId'>;

export interface PreparedWorks {
  lines: PreparedWorksLine[];
  /** 1.2: each line's measurement rows, by position (none for a typed quantity). */
  measures: PreparedMeasureRow[][];
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  discountBps: number;
  /** Pass 13, 2.1: the optional lines before GST (not in any total above). */
  optionalPaise: number;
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
  // Each line's list part (checked) and its unit, then (1.2) its quantity from its rows when it has any.
  const resolved = lines.map((l, i) => {
    if (!l.tradeRateId) return { line: l, rate: null, held: undefined, unit: l.unit };
    const rate = byId.get(l.tradeRateId);
    if (!rate) throw new DomainError('UNKNOWN_REFERENCE', 422, `Line ${i + 1}: unknown trade rate`);
    const held = snaps.get(l.tradeRateId);
    if (!rate.active && !held) throw new DomainError('TRADE_RATE_INACTIVE', 422, ERROR_MESSAGES.TRADE_RATE_INACTIVE(i + 1));
    return { line: l, rate, held, unit: held?.unit ?? rate.unit };
  });
  const measures = resolved.map((r, i) => measureRows(i + 1, r.unit, r.line.measures ?? []));
  const qtys = resolved.map((r, i) => (measures[i]!.length ? milliToQty(measures[i]!.reduce((s, m) => s + qtyToMilli(m.qty), 0n)) : r.line.qty));
  // Pass 13, 2.1: an optional line is priced and kept, but left out of the totals.
  const amounts = worksAmounts(lines.map((l, i) => ({ qty: qtys[i]!, ratePaise: l.ratePaise, optional: l.optional ?? false })), gstBps);
  const prepared = resolved.map(({ line: l, rate, held, unit }, i): PreparedWorksLine => {
    const amountPaise = amounts.linePaise[i]!;
    const qty = qtys[i]!;
    if (!rate) {
      return { lineNo: i + 1, tradeRateId: null, trade: l.trade, description: l.description, unit: l.unit, qty, ratePaise: l.ratePaise, listRatePaise: null, costRatePaise: null, sac: null, gstBps: null, amountPaise, optional: l.optional ?? false };
    }
    const snap = held ?? { listRatePaise: rate.sellRatePaise, costRatePaise: rate.costRatePaise };
    return {
      lineNo: i + 1, tradeRateId: rate.id, trade: held?.trade ?? rate.trade, description: l.description, unit, qty, ratePaise: l.ratePaise,
      listRatePaise: snap.listRatePaise, costRatePaise: snap.costRatePaise,
      sac: held && held.sac !== undefined ? held.sac : rate.sac, gstBps: held && held.gstBps !== undefined ? held.gstBps : rate.gstBps, amountPaise,
      optional: l.optional ?? false,
    };
  });
  return {
    lines: prepared,
    measures,
    taxablePaise: amounts.taxablePaise,
    cgstPaise: amounts.cgstPaise,
    sgstPaise: amounts.sgstPaise,
    roundOffPaise: amounts.roundOffPaise,
    totalPaise: amounts.totalPaise,
    optionalPaise: amounts.optionalPaise,
    discountBps: worksDeepestCut(prepared.map((l) => ({ listRatePaise: l.listRatePaise ?? null, ratePaise: l.ratePaise }))).bps,
  };
}

/**
 * Pass 12, 1.2: a line's rows with each row's quantity worked out from its dimensions by the unit's
 * measure type (the contract book's rules): a missing dimension is 422 MISSING_DIMENSION, a row that
 * measures to nothing 422 ZERO_MEASUREMENT, and rows whose total is zero or less 422
 * LINE_ROWS_NOT_ABOVE_ZERO.
 */
export function measureRows(lineNo: number, unit: TradeUnit, rows: readonly MeasureRowInput[]): PreparedMeasureRow[] {
  const type = MEASURE_TYPE_OF_UNIT[unit];
  const out = rows.map((r, j): PreparedMeasureRow => {
    let qty: string;
    let dims: Array<'length' | 'breadth' | 'height' | 'qty'>;
    try {
      dims = measureDimensions(type, r);
      qty = measuredQty(type, r);
    } catch (e) {
      throw new DomainError('MISSING_DIMENSION', 422, `Line ${lineNo}, row ${j + 1}: ${(e as Error).message.toLowerCase()}`);
    }
    if (qtyToMilli(qty) === 0n) throw new DomainError('ZERO_MEASUREMENT', 422, `Line ${lineNo}, row ${j + 1} measures to zero`);
    const needs = (d: 'length' | 'breadth' | 'height') => dims.includes(d);
    return {
      rowNo: j + 1,
      place: r.place ?? null,
      nos: type === 'direct' ? '1' : r.nos,
      length: needs('length') ? r.length ?? null : null,
      breadth: needs('breadth') ? r.breadth ?? null : null,
      height: needs('height') ? r.height ?? null : null,
      qty,
      deduction: r.deduction,
    };
  });
  if (out.length && out.reduce((s, m) => s + qtyToMilli(m.qty), 0n) <= 0n) {
    throw new DomainError('LINE_ROWS_NOT_ABOVE_ZERO', 422, ERROR_MESSAGES.LINE_ROWS_NOT_ABOVE_ZERO(lineNo));
  }
  return out;
}

/** 1.2: each line's rows of quotation `id`, by line number. */
export async function lineMeasuresOf(db: DbOrTx, id: string): Promise<Map<number, MeasureRow[]>> {
  const rows = await db
    .select({ lineNo: quotationLines.lineNo, m: quotationLineMeasures })
    .from(quotationLineMeasures)
    .innerJoin(quotationLines, eq(quotationLines.id, quotationLineMeasures.quotationLineId))
    .where(eq(quotationLines.quotationId, id))
    .orderBy(asc(quotationLines.lineNo), asc(quotationLineMeasures.rowNo));
  const out = new Map<number, MeasureRow[]>();
  for (const { lineNo, m } of rows) {
    const list = out.get(lineNo) ?? [];
    list.push({ rowNo: m.rowNo, place: m.place, nos: qtyOut(m.nos)!, length: qtyOut(m.length), breadth: qtyOut(m.breadth), height: qtyOut(m.height), qty: qtyOut(m.qty)!, deduction: m.deduction });
    out.set(lineNo, list);
  }
  return out;
}

/** 1.2: a stored row as the input it came from (for a revision or an edit of the draft). */
export function measureRowInput(unit: TradeUnit, m: MeasureRow): MeasureRowInput {
  const direct = MEASURE_TYPE_OF_UNIT[unit] === 'direct';
  return { place: m.place, nos: m.nos, length: m.length, breadth: m.breadth, height: m.height, qty: direct ? m.qty.replace('-', '') : null, deduction: m.deduction };
}

/** The lines of quotation `id` in order, as stored (our cost included: the caller decides who sees it). */
export async function worksLinesOf(db: DbOrTx, id: string) {
  const rows = await db.select().from(quotationLines).where(eq(quotationLines.quotationId, id)).orderBy(asc(quotationLines.lineNo));
  // Pass 13, 2.1: with each line's id, so the booking can name the options the client took.
  return rows.map(({ quotationId: _q, qty, ...l }) => ({ ...l, qty: areaOut(qty)! }));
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

// --- Pass 12, 1.3: a copy at today's list, and "the list has changed since" ---------------------

/** What the copy of a line says about it: the source's rate when today's list differs, or that it was kept as typed. */
export interface CopiedLine {
  copiedRatePaise: number | null;
  keptAsTyped: boolean;
}

/**
 * The lines of a copy: a line of the list takes today's selling rate (and, when saved, today's cost);
 * when that differs from the source line's rate, `copiedRatePaise` keeps the source's. A list line no
 * longer active, or with no selling rate today, is kept as a typed line at the source's rate. A typed
 * line keeps its rate. Measurement rows are not copied.
 */
export async function copyLines(db: DbOrTx, source: ReadonlyArray<{ tradeRateId: string | null; trade: Trade; description: string; unit: TradeUnit; qty: string; ratePaise: number }>): Promise<{ lines: WorksLine[]; copied: CopiedLine[] }> {
  const ids = [...new Set(source.map((l) => l.tradeRateId).filter((x): x is string => !!x))];
  const listed = new Map((ids.length ? await db.select().from(tradeRates).where(inArray(tradeRates.id, ids)) : []).map((r) => [r.id, r]));
  const lines: WorksLine[] = [];
  const copied: CopiedLine[] = [];
  for (const l of source) {
    const rate = l.tradeRateId ? listed.get(l.tradeRateId) : undefined;
    if (rate && rate.active && rate.sellRatePaise != null) {
      lines.push({ tradeRateId: rate.id, trade: rate.trade, description: l.description, unit: rate.unit, qty: l.qty, ratePaise: rate.sellRatePaise });
      copied.push({ copiedRatePaise: rate.sellRatePaise !== l.ratePaise ? l.ratePaise : null, keptAsTyped: false });
    } else {
      lines.push({ tradeRateId: null, trade: l.trade, description: l.description, unit: l.unit, qty: l.qty, ratePaise: l.ratePaise });
      copied.push({ copiedRatePaise: null, keptAsTyped: !!l.tradeRateId });
    }
  }
  return { lines, copied };
}

/** What the list says now about a line of it, when that differs from what the quotation was priced at. */
export interface ListNow {
  sellRatePaise: number | null;
  active: boolean;
}

/**
 * For each line of the list on a quotation: the list's selling rate today and whether the line is in
 * use, filled only when the selling rate differs from the line's list rate or the line is no longer
 * active; null otherwise and for a typed line. Read only: nothing changes unless the user takes it.
 */
export async function listNowOf(db: DbOrTx, lines: ReadonlyArray<{ tradeRateId: string | null; listRatePaise: number | null }>): Promise<Array<ListNow | null>> {
  const ids = [...new Set(lines.map((l) => l.tradeRateId).filter((x): x is string => !!x))];
  const listed = new Map((ids.length ? await db.select({ id: tradeRates.id, sellRatePaise: tradeRates.sellRatePaise, active: tradeRates.active }).from(tradeRates).where(inArray(tradeRates.id, ids)) : []).map((r) => [r.id, r]));
  return lines.map((l) => {
    const r = l.tradeRateId ? listed.get(l.tradeRateId) : undefined;
    if (!r || (r.active && r.sellRatePaise === l.listRatePaise)) return null;
    return { sellRatePaise: r.sellRatePaise, active: r.active };
  });
}
