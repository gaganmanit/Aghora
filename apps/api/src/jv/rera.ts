import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, fyOf, fyRange, RERA_BEFORE_NOTE, RERA_HOLD_BPS, RERA_NOTE, RERA_QUARTER_NOTE, RERA_QUARTER_RE, RERA_YEAR_NOTE, reraQuarterDates, roundDiv } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { bookingReceipts, bookings } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { toCsv } from '../reports/routes.js';
import { officeOnly } from '../sales/common.js';

const notDevelopment = () => new DomainError('NOT_A_DEVELOPMENT_PROJECT', 404, ERROR_MESSAGES.NOT_A_DEVELOPMENT_PROJECT);

/** The project, which must be a development project (NOT_A_DEVELOPMENT_PROJECT, 404, otherwise). */
export async function developmentProject(db: DbOrTx, projectId: string) {
  const [p] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!p || p.type !== 'development') throw notDevelopment();
  return p;
}

/**
 * Pass 8, 2.5: the RERA 70% account of a development project. Collections are the posted booking
 * receipts on the project (token and payment, gross of the client's TDS); 70% of them must be held.
 * Paid in is every posted debit to the designated bank ledger (receipts and contra transfers),
 * taken out its credits, both from the day the account was designated (Pass 9, 2.6; what it held
 * before is shown apart, not counted); short is what the balance lacks of the 70%. Whether GST and TDS count in
 * "amounts realised" is for the CA (RERA_NOTE).
 */
export async function reraAccount(db: DbOrTx, projectId: string) {
  const p = await developmentProject(db, projectId);
  const [c] = await db
    .select({ paise: sql<number>`coalesce(sum(${bookingReceipts.amountPaise}), 0)::bigint`.mapWith(Number) })
    .from(bookingReceipts)
    .innerJoin(bookings, eq(bookings.id, bookingReceipts.bookingId))
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(eq(bookings.projectId, projectId), inArray(bookingReceipts.kind, ['token', 'payment']), eq(vouchers.status, 'posted')));
  const collectionsPaise = c?.paise ?? 0;
  const requiredPaise = roundDiv(BigInt(collectionsPaise) * BigInt(RERA_HOLD_BPS), 10_000n);
  let accountName: string | null = null;
  let paidInPaise = 0;
  let takenOutPaise = 0;
  let beforePaise = 0;
  if (p.reraAccountId) {
    const [a] = await db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, p.reraAccountId));
    accountName = a?.name ?? null;
    // Pass 9, 2.6: only lines dated on or after the designation count; earlier ones make "before".
    const from = p.reraAccountFrom;
    const counted = from ? sql`${journalEntries.date} >= ${from}` : sql`true`;
    const [m] = await db
      .select({
        debit: sql<number>`coalesce(sum(${journalLines.debitPaise}) filter (where ${counted}), 0)::bigint`.mapWith(Number),
        credit: sql<number>`coalesce(sum(${journalLines.creditPaise}) filter (where ${counted}), 0)::bigint`.mapWith(Number),
        before: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}) filter (where not ${counted}), 0)::bigint`.mapWith(Number),
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(eq(journalLines.accountId, p.reraAccountId));
    paidInPaise = m?.debit ?? 0;
    takenOutPaise = m?.credit ?? 0;
    beforePaise = m?.before ?? 0;
  }
  const balancePaise = paidInPaise - takenOutPaise;
  // Pass 11, 2.5: the recorded exemption, if the project has no RERA number.
  const [paper] = p.reraExemptDocumentId
    ? await db.select({ id: dmsDocuments.id, title: dmsDocuments.title }).from(dmsDocuments).where(eq(dmsDocuments.id, p.reraExemptDocumentId))
    : [];
  return {
    reraNo: p.reraNo,
    /** Pass 11, 2.5: the account's id, so the owner can record an exemption without changing it. */
    reraAccountId: p.reraAccountId,
    exemptReason: p.reraExemptReason,
    exemptDocument: paper ?? null,
    accountName,
    /** The day the account was designated: paid in and taken out count from it. */
    accountFrom: p.reraAccountFrom,
    /** The balance before that day: shown, not counted (CA to confirm). */
    beforePaise,
    collectionsPaise,
    requiredPaise,
    paidInPaise,
    takenOutPaise,
    balancePaise,
    shortPaise: Math.max(0, requiredPaise - balancePaise),
    note: RERA_NOTE,
  };
}
export type ReraAccount = Awaited<ReturnType<typeof reraAccount>>;

export interface ReraWithdrawal {
  date: string;
  /** The voucher's number, or the journal entry's when it came from no voucher. */
  voucherNo: string;
  narration: string;
  paise: number;
}

/**
 * Pass 10, 2.6 (research J1, owner ruling 11): the RERA account for a financial year, a working
 * statement for the CA. Counted from the designation date: opening on 1 April or the designation
 * date, whichever is later; collected in the year (posted booking receipts, token and payment,
 * dated in the year) and the 70% required; deposited (debits) and each withdrawal (credit) with
 * its voucher; closing. What the account held from lines before the designation date is shown on
 * its own, not counted, so closing plus before designation is the ledger's balance on 31 March.
 */
export async function reraYear(db: DbOrTx, projectId: string, fy: string) {
  const p = await developmentProject(db, projectId);
  if (!p.reraAccountId) throw new DomainError('RERA_ACCOUNT_NOT_CHOSEN', 404, ERROR_MESSAGES.RERA_ACCOUNT_NOT_CHOSEN);
  const { from, to } = fyRange(fy);
  const accountFrom = p.reraAccountFrom;
  const countedFrom = accountFrom && accountFrom > from ? accountFrom : from;
  const [a] = await db.select({ name: accounts.name, code: accounts.code }).from(accounts).where(eq(accounts.id, p.reraAccountId));

  const [c] = await db
    .select({ paise: sql<number>`coalesce(sum(${bookingReceipts.amountPaise}), 0)::bigint`.mapWith(Number) })
    .from(bookingReceipts)
    .innerJoin(bookings, eq(bookings.id, bookingReceipts.bookingId))
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(eq(bookings.projectId, projectId), inArray(bookingReceipts.kind, ['token', 'payment']), eq(vouchers.status, 'posted'), gte(vouchers.date, from), lte(vouchers.date, to)));
  const collectedPaise = c?.paise ?? 0;
  const requiredPaise = roundDiv(BigInt(collectedPaise) * BigInt(RERA_HOLD_BPS), 10_000n);

  const counted = accountFrom ? sql`${journalEntries.date} >= ${accountFrom}` : sql`true`;
  const [m] = await db
    .select({
      opening: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}) filter (where ${counted} and ${journalEntries.date} < ${countedFrom}), 0)::bigint`.mapWith(Number),
      deposited: sql<number>`coalesce(sum(${journalLines.debitPaise}) filter (where ${journalEntries.date} >= ${countedFrom}), 0)::bigint`.mapWith(Number),
      before: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}) filter (where not ${counted}), 0)::bigint`.mapWith(Number),
      ledger: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.accountId, p.reraAccountId), lte(journalEntries.date, to)));

  const out = await db
    .select({ date: sql<string>`${journalEntries.date}::text`, entryNo: journalEntries.entryNo, voucherNo: vouchers.docNo, narration: journalEntries.narration, paise: journalLines.creditPaise })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(vouchers, and(sql`${journalEntries.sourceType} like '%\_voucher'`, eq(vouchers.id, journalEntries.sourceId)))
    .where(and(eq(journalLines.accountId, p.reraAccountId), sql`${journalLines.creditPaise} > 0`, gte(journalEntries.date, countedFrom), lte(journalEntries.date, to)))
    .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo));
  const withdrawals: ReraWithdrawal[] = out.map((r) => ({ date: r.date, voucherNo: r.voucherNo ?? r.entryNo, narration: r.narration, paise: r.paise }));
  const withdrawnPaise = withdrawals.reduce((s, x) => s + x.paise, 0);
  const openingPaise = m?.opening ?? 0;
  const depositedPaise = m?.deposited ?? 0;
  return {
    fy,
    from,
    to,
    projectCode: p.code,
    projectName: p.name,
    reraNo: p.reraNo,
    accountName: a?.name ?? null,
    accountCode: a?.code ?? null,
    /** The designation date (ruling 11). */
    accountFrom,
    /** 1 April, or the designation date when later. */
    countedFrom,
    openingPaise,
    collectedPaise,
    requiredPaise,
    depositedPaise,
    withdrawals,
    withdrawnPaise,
    closingPaise: openingPaise + depositedPaise - withdrawnPaise,
    /** The account's balance from lines before the designation date: not counted; CA to confirm. */
    beforeDesignationPaise: m?.before ?? 0,
    /** The designated bank ledger's balance on 31 March: closing plus before designation. */
    ledgerPaise: m?.ledger ?? 0,
    note: RERA_YEAR_NOTE,
    beforeNote: RERA_BEFORE_NOTE,
  };
}
export type ReraYear = Awaited<ReturnType<typeof reraYear>>;

const csvRupees = (paise: number) => `${paise < 0 ? '-' : ''}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;

/** The year's statement as a CSV for the CA: one row per figure and per withdrawal, rupees. */
export function reraYearCsv(r: ReraYear): string {
  const row = (label: string, paise: number, date = '') => [label, date, '', '', csvRupees(paise)];
  return toCsv(
    ['Item', 'Date', 'Voucher', 'Narration', 'Amount'],
    [
      row(`Opening balance (counted from ${r.countedFrom})`, r.openingPaise, r.countedFrom),
      row('Collected in the year', r.collectedPaise),
      row('70% required', r.requiredPaise),
      row('Deposited', r.depositedPaise),
      ...r.withdrawals.map((x) => ['Withdrawal', x.date, x.voucherNo, x.narration, csvRupees(x.paise)]),
      row('Withdrawn', r.withdrawnPaise),
      row('Closing balance (counted)', r.closingPaise),
      row(`Before designation (${r.beforeNote})`, r.beforeDesignationPaise),
      row(`Ledger balance on ${r.to}`, r.ledgerPaise),
      [r.note, '', '', '', ''],
    ],
  );
}

export interface ReraQuarterRow {
  unitType: string;
  total: number;
  /** Units with a live booking at the quarter's end (a booking cancelled by then does not count). */
  booked: number;
  /** Of those, booked during the quarter. */
  bookedInQuarter: number;
  available: number;
}

/**
 * Pass 9, 2.7 (research J2): the quarterly list of units booked, by type, for the RERA web page
 * (section 11(1)). Quarters are those of the financial year: "2026-Q3" is October to December 2026.
 * Saleable units only (landowners' units are left out). Counts as at the quarter's end, from the
 * booking date and the India date of any cancellation, so a past quarter reads the same later.
 */
export async function reraQuarter(db: DbOrTx, projectId: string, quarter: string) {
  const p = await developmentProject(db, projectId);
  const { from, to } = reraQuarterDates(quarter)!;
  const live = sql`b.unit_id = u.id and b.booking_date <= ${to} and (b.cancelled_at is null or (b.cancelled_at at time zone 'Asia/Kolkata')::date > ${to})`;
  const res = await db.execute<{ unit_type: string; total: number; booked: number; booked_in_quarter: number }>(sql`
    select u.unit_type,
      count(*)::int as total,
      count(*) filter (where exists (select 1 from bookings b where ${live}))::int as booked,
      count(*) filter (where exists (select 1 from bookings b where ${live} and b.booking_date >= ${from}))::int as booked_in_quarter
    from units u
    where u.project_id = ${projectId} and u.share = 'sale'
    group by u.unit_type
    order by u.unit_type`);
  const rows: ReraQuarterRow[] = res.rows.map((r) => ({ unitType: r.unit_type, total: r.total, booked: r.booked, bookedInQuarter: r.booked_in_quarter, available: r.total - r.booked }));
  const sum = (k: keyof Omit<ReraQuarterRow, 'unitType'>) => rows.reduce((s, r) => s + r[k], 0);
  return {
    projectCode: p.code,
    projectName: p.name,
    reraNo: p.reraNo,
    quarter,
    from,
    to,
    rows,
    totals: { total: sum('total'), booked: sum('booked'), bookedInQuarter: sum('bookedInQuarter'), available: sum('available') },
    note: RERA_QUARTER_NOTE,
  };
}
export type ReraQuarter = Awaited<ReturnType<typeof reraQuarter>>;

const quarterQuery = z.object({ quarter: z.string().regex(RERA_QUARTER_RE, 'Choose a quarter like 2026-Q3') }).strict();
const yearQuery = z
  .object({
    fy: z
      .string()
      .refine((v) => { try { fyRange(v); return true; } catch { return false; } }, 'Choose a financial year such as 26-27')
      .optional(),
    format: z.enum(['json', 'csv']).optional(),
  })
  .strict();

export async function reraRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/rera-account', { preHandler: officeOnly(app) }, async (req) => reraAccount(app.db, z.object({ id: z.string().uuid() }).parse(req.params).id));
  app.get('/api/projects/:id/rera-quarter', { preHandler: officeOnly(app) }, async (req) =>
    reraQuarter(app.db, z.object({ id: z.string().uuid() }).parse(req.params).id, quarterQuery.parse(req.query).quarter));
  // Pass 10, 2.6: the RERA account for a financial year, as JSON or a CSV for the CA.
  app.get('/api/projects/:id/rera-year', { preHandler: officeOnly(app) }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = yearQuery.parse(req.query);
    const r = await reraYear(app.db, id, q.fy ?? fyOf(todayIst()));
    if (q.format !== 'csv') return r;
    return reply
      .header('cache-control', 'no-store')
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="rera-year-${r.projectCode.replace(/[^A-Za-z0-9-]/g, '_')}-${r.fy}.csv"`)
      .send(reraYearCsv(r));
  });
}
