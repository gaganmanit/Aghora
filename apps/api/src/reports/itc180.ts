import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { openPayables } from '../bills/payables.js';

/** Pass 8, 1.5: input credit to reverse on bills unpaid 180 days after the bill date (Rule 37). */
export interface Itc180Reverse {
  billId: string;
  billNo: string;
  partyName: string;
  billDate: string;
  day180: string;
  /** What the bill asks to be paid (after TDS): the base of the unpaid share. */
  totalPaise: number;
  /** Unpaid at the month's end, payments set against the oldest bills first. */
  openPaise: number;
  /** ITC-eligible CGST, SGST and IGST of the bill's lines. */
  itcPaise: number;
  reversePaise: number;
}

export interface Itc180TakeBack {
  billId: string;
  billNo: string;
  paidSinceLastMonthPaise: number;
  takeBackPaise: number;
}

export interface Itc180 {
  month: string;
  reverse: Itc180Reverse[];
  takeBack: Itc180TakeBack[];
}

const DAY_MS = 86_400_000;
/** First and last day of a YYYY-MM month. */
function monthDays(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { from: `${month}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
}
/** `date` plus `days`, as YYYY-MM-DD. */
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Posted bills carrying input credit, dated up to `billedBy`, with their ITC. */
export async function billsWithItc(db: DbOrTx, billedBy: string) {
  const itc = sql<number>`coalesce(sum(${purchaseBillLines.cgstPaise} + ${purchaseBillLines.sgstPaise} + ${purchaseBillLines.igstPaise}), 0)::bigint`.mapWith(Number);
  const rows = await db
    .select({ billId: purchaseBills.id, billNo: purchaseBills.billNo, partyName: parties.name, billDate: purchaseBills.billDate, totalPaise: purchaseBills.payablePaise, itcPaise: itc })
    .from(purchaseBills)
    .innerJoin(purchaseBillLines, and(eq(purchaseBillLines.billId, purchaseBills.id), eq(purchaseBillLines.itcEligible, true)))
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .where(and(eq(purchaseBills.status, 'posted'), lte(purchaseBills.billDate, billedBy)))
    .groupBy(purchaseBills.id, parties.name)
    .having(gt(itc, 0))
    .orderBy(purchaseBills.billDate, purchaseBills.billNo);
  return rows.map((r) => ({ ...r, day180: addDays(r.billDate, 180) }));
}

/** Unpaid on each purchase bill as at `asOf` (0 when settled). */
async function openAt(db: DbOrTx, asOf: string, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const wanted = new Set(ids);
  const open = await openPayables(db, { asOf });
  return new Map(open.filter((o) => o.kind === 'purchase_bill' && wanted.has(o.id)).map((o) => [o.id, o.outstandingPaise]));
}

const share = (itc: number, part: number, whole: number) => (whole > 0 ? Math.round((itc * part) / whole) : 0);

/**
 * Rule 37 for a month: `reverse` lists bills whose day 180 falls in the month and that are still
 * unpaid at its end, with the input credit on the unpaid share; `takeBack` lists bills past day
 * 180 before the month whose unpaid amount fell in the month, with the credit on what was paid.
 * Whether the reversal belongs in the month of day 180 or the next: CA to confirm.
 */
export async function itc180(db: DbOrTx, month: string): Promise<Itc180> {
  const { from, to } = monthDays(month);
  const prevEnd = addDays(from, -1);
  const bills = await billsWithItc(db, addDays(to, -180));
  const due = bills.filter((b) => b.day180 >= from && b.day180 <= to);
  const past = bills.filter((b) => b.day180 < from);
  const ids = bills.map((b) => b.billId);
  const now = await openAt(db, to, ids);
  const before = past.length > 0 ? await openAt(db, prevEnd, past.map((b) => b.billId)) : new Map<string, number>();

  const reverse = due
    .map((b) => {
      const openPaise = now.get(b.billId) ?? 0;
      return { ...b, openPaise, reversePaise: share(b.itcPaise, openPaise, b.totalPaise) };
    })
    .filter((b) => b.openPaise > 0);
  const takeBack = past
    .map((b) => {
      const paid = (before.get(b.billId) ?? 0) - (now.get(b.billId) ?? 0);
      return { billId: b.billId, billNo: b.billNo, paidSinceLastMonthPaise: paid, takeBackPaise: share(b.itcPaise, paid, b.totalPaise) };
    })
    .filter((b) => b.paidSinceLastMonthPaise > 0);
  return { month, reverse, takeBack };
}

/** Bills with ITC still unpaid today whose day 180 is at most `withinDays` away (or past). */
export async function itcAtRisk(db: DbOrTx, today: string, withinDays: number) {
  const bills = await billsWithItc(db, addDays(today, withinDays - 180));
  const open = await openAt(db, today, bills.map((b) => b.billId));
  return bills.filter((b) => (open.get(b.billId) ?? 0) > 0).map((b) => ({ ...b, openPaise: open.get(b.billId)! }));
}
