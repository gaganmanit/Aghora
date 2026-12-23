import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, RERA_HOLD_BPS, RERA_NOTE, roundDiv } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { projects } from '../db/schema/masters.js';
import { bookingReceipts, bookings } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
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
  return {
    reraNo: p.reraNo,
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

export async function reraRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/projects/:id/rera-account', { preHandler: officeOnly(app) }, async (req) => reraAccount(app.db, z.object({ id: z.string().uuid() }).parse(req.params).id));
}
