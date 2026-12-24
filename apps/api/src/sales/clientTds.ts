import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, lt, lte, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  CLIENT_TDS_NOTE,
  clientTdsSeenSchema,
  clientTdsShareText,
  ERROR_MESSAGES,
  fyOf,
  fyQuarterOf,
  fyRange,
  periodLabel,
  TDS_RECEIVABLE_ACCOUNT,
  tdsSectionLabel,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { bookingReceipts, bookings, clientTdsChecks } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, notFound } from './common.js';

/** A deduction (or its reversal) with no party on the 1180 line. */
export const NO_DEDUCTOR = 'No deductor named';

export interface ClientTdsLine {
  journalLineId: string;
  entryNo: string;
  date: string;
  quarter: string;
  /** Debit to 1180: TDS deducted. Negative for a credit (a reversal or a set-off posted by hand). */
  amountPaise: number;
  narration: string;
  voucherId: string | null;
  voucherNo: string | null;
  bookingId: string | null;
  bookingNo: string | null;
  section: string | null;
  /** The section with the section 393 note, or null when the line names none. */
  sectionLabel: string | null;
  seen: { seenOn: string; seenPaise: number; note: string | null } | null;
  /** Deducted and not yet seen in Form 168; 0 for a credit line. */
  unmatchedPaise: number;
}

export interface ClientTdsQuarter {
  quarter: string;
  label: string;
  deductedPaise: number;
  seenPaise: number;
  unmatchedPaise: number;
  /** Asking the deductor for the quarter's certificate (no share for "No deductor named"). */
  shareText: string | null;
  lines: ClientTdsLine[];
}

export interface ClientTdsDeductor {
  partyId: string | null;
  name: string;
  pan: string | null;
  phone: string | null;
  deductedPaise: number;
  seenPaise: number;
  unmatchedPaise: number;
  quarters: ClientTdsQuarter[];
}

export interface ClientTds {
  fy: string;
  from: string;
  to: string;
  note: string;
  /** 1180 brought forward from earlier years (not listed line by line). */
  openingPaise: number;
  deductors: ClientTdsDeductor[];
  /** Opening plus every listed line: always equals `ledgerPaise`. */
  totalPaise: number;
  /** The 1180 TDS Receivable balance as at the year's end, read from the ledger. */
  ledgerPaise: number;
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

/**
 * TDS clients deducted from us (Pass 10, 2.4, research A6): every 1180 TDS Receivable line of the
 * financial year, by deductor (the line's party) and the quarter of its date, each with the receipt
 * it came from, its section and whether it was seen in Form 168. A deduction reversed by the year's
 * end is left out with its reversal; the brought-forward balance is one figure, so the list total
 * is the 1180 balance at the year's end.
 */
export async function clientTds(db: DbOrTx, { fy }: { fy: string }): Promise<ClientTds> {
  const { from, to } = fyRange(fy);
  const account = await systemAccount(db, TDS_RECEIVABLE_ACCOUNT);
  const signed = sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)`;
  const balance = async (before: SQL) => {
    const [r] = await db.select({ v: signed }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(and(eq(journalLines.accountId, account.id), before));
    return Number(r?.v ?? 0);
  };
  const openingPaise = await balance(lt(journalEntries.date, from));
  const ledgerPaise = await balance(lte(journalEntries.date, to));

  const original = alias(journalEntries, 'original');
  const reversal = alias(journalEntries, 'reversal');
  const rows = await db
    .select({
      journalLineId: journalLines.id,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      partyId: journalLines.partyId,
      entryNo: journalEntries.entryNo,
      date: sql<string>`${journalEntries.date}::text`,
      narration: journalEntries.narration,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      originalDate: sql<string | null>`${original.date}::text`,
      originalSourceType: original.sourceType,
      originalSourceId: original.sourceId,
      reversedOn: sql<string | null>`${reversal.date}::text`,
      seenOn: sql<string | null>`${clientTdsChecks.seenOn}::text`,
      seenPaise: clientTdsChecks.seenPaise,
      seenNote: clientTdsChecks.note,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(original, eq(original.id, journalEntries.reversalOf))
    .leftJoin(reversal, eq(reversal.reversalOf, journalEntries.id))
    .leftJoin(clientTdsChecks, eq(clientTdsChecks.journalLineId, journalLines.id))
    .where(and(eq(journalLines.accountId, account.id), gte(journalEntries.date, from), lte(journalEntries.date, to)))
    .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo), asc(journalLines.id));

  // A deduction and its reversal, both in the list's reach, cancel out and are left out together.
  const listed = rows.filter((r) => !(r.reversedOn && r.reversedOn <= to) && !(r.originalDate && r.originalDate >= from));

  // The booking receipt behind each line: the receipt voucher's, or for a reversal, its original's.
  const voucherIdOf = (r: (typeof rows)[number]) =>
    r.sourceType === 'receipt_voucher' ? r.sourceId : r.originalSourceType === 'receipt_voucher' ? r.originalSourceId : null;
  const voucherIds = [...new Set(listed.map(voucherIdOf).filter((v): v is string => !!v))];
  const receipts = voucherIds.length
    ? await db
        .select({ voucherId: vouchers.id, voucherNo: vouchers.docNo, bookingId: bookings.id, bookingNo: bookings.bookingNo, section: bookingReceipts.tdsSection })
        .from(vouchers)
        .leftJoin(bookingReceipts, eq(bookingReceipts.voucherId, vouchers.id))
        .leftJoin(bookings, eq(bookings.id, bookingReceipts.bookingId))
        .where(sql`${vouchers.id} in ${voucherIds}`)
    : [];
  const receiptOf = new Map(receipts.map((r) => [r.voucherId, r]));

  const partyIds = [...new Set(listed.map((r) => r.partyId).filter((p): p is string => !!p))];
  const partyRows = partyIds.length ? await db.select({ id: parties.id, name: parties.name, pan: parties.pan, phone: parties.phone }).from(parties).where(sql`${parties.id} in ${partyIds}`) : [];
  const partyOf = new Map(partyRows.map((p) => [p.id, p]));

  const byDeductor = new Map<string, { partyId: string | null; lines: ClientTdsLine[] }>();
  for (const r of listed) {
    const amountPaise = r.debit - r.credit;
    const receipt = receiptOf.get(voucherIdOf(r) ?? '');
    const section = receipt?.section ?? null;
    const seen = r.seenOn && r.seenPaise !== null ? { seenOn: r.seenOn, seenPaise: r.seenPaise, note: r.seenNote } : null;
    const line: ClientTdsLine = {
      journalLineId: r.journalLineId,
      entryNo: r.entryNo,
      date: r.date,
      quarter: fyQuarterOf(r.date.slice(0, 7)),
      amountPaise,
      narration: r.narration,
      voucherId: receipt?.voucherId ?? null,
      voucherNo: receipt?.voucherNo ?? null,
      bookingId: receipt?.bookingId ?? null,
      bookingNo: receipt?.bookingNo ?? null,
      section,
      sectionLabel: section ? tdsSectionLabel(section) : null,
      seen,
      unmatchedPaise: amountPaise > 0 ? amountPaise - (seen?.seenPaise ?? 0) : 0,
    };
    const key = r.partyId ?? '';
    const d = byDeductor.get(key) ?? { partyId: r.partyId, lines: [] };
    d.lines.push(line);
    byDeductor.set(key, d);
  }

  const deductors: ClientTdsDeductor[] = [...byDeductor.values()].map(({ partyId, lines }) => {
    const p = partyId ? partyOf.get(partyId) : undefined;
    const name = p?.name ?? NO_DEDUCTOR;
    const quarters = [...new Set(lines.map((l) => l.quarter))].sort().map((quarter): ClientTdsQuarter => {
      const ql = lines.filter((l) => l.quarter === quarter);
      const deductedPaise = sum(ql, (l) => l.amountPaise);
      return {
        quarter,
        label: periodLabel(quarter),
        deductedPaise,
        seenPaise: sum(ql, (l) => l.seen?.seenPaise ?? 0),
        unmatchedPaise: sum(ql, (l) => l.unmatchedPaise),
        shareText: p && deductedPaise > 0 ? clientTdsShareText({ clientName: p.name, amountPaise: deductedPaise, quarter }) : null,
        lines: ql,
      };
    });
    return {
      partyId,
      name,
      pan: p?.pan ?? null,
      phone: p?.phone ?? null,
      deductedPaise: sum(quarters, (q) => q.deductedPaise),
      seenPaise: sum(quarters, (q) => q.seenPaise),
      unmatchedPaise: sum(quarters, (q) => q.unmatchedPaise),
      quarters,
    };
  });
  // Named deductors by name; "No deductor named" last.
  deductors.sort((a, b) => Number(a.partyId === null) - Number(b.partyId === null) || a.name.localeCompare(b.name));

  return {
    fy,
    from,
    to,
    note: CLIENT_TDS_NOTE,
    openingPaise,
    deductors,
    totalPaise: openingPaise + sum(deductors, (d) => d.deductedPaise),
    ledgerPaise,
  };
}

const fyQuery = z.object({ fy: z.string().optional() });
const lineParams = z.object({ journalLineId: z.string().uuid() });

function parseFy(fy: string | undefined): string {
  const value = fy ?? fyOf(todayIst());
  try {
    fyRange(value);
  } catch {
    throw new DomainError('VALIDATION', 422, 'Choose a financial year such as 26-27');
  }
  return value;
}

export async function clientTdsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/client-tds', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { fy } = fyQuery.parse(req.query);
    return clientTds(app.db, { fy: parseFy(fy) });
  });

  app.post('/api/client-tds/:journalLineId/seen', { preHandler: [app.authenticate, requirePermission('gst.manage')] }, async (req) => {
    const { journalLineId } = lineParams.parse(req.params);
    const body = clientTdsSeenSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    let fy = '';
    await app.db.transaction(async (tx) => {
      const account = await systemAccount(tx, TDS_RECEIVABLE_ACCOUNT);
      const [line] = await tx
        .select({ id: journalLines.id, debit: journalLines.debitPaise, date: sql<string>`${journalEntries.date}::text` })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .where(and(eq(journalLines.id, journalLineId), eq(journalLines.accountId, account.id)))
        .for('update', { of: journalLines });
      if (!line || line.debit <= 0) throw notFound('TDS deduction');
      if (body.seenOn > todayIst()) throw new DomainError('DATE_IN_FUTURE', 422, ERROR_MESSAGES.DATE_IN_FUTURE);
      if (body.seenPaise > line.debit) throw new DomainError('SEEN_MORE_THAN_DEDUCTED', 422, ERROR_MESSAGES.SEEN_MORE_THAN_DEDUCTED);
      fy = fyOf(line.date);
      const [before] = await tx.select().from(clientTdsChecks).where(eq(clientTdsChecks.journalLineId, journalLineId));
      const values = { seenOn: body.seenOn, seenPaise: body.seenPaise, note: body.note?.trim() || null };
      if (before) await tx.update(clientTdsChecks).set({ ...values, checkedBy: actor.id, checkedAt: new Date() }).where(eq(clientTdsChecks.journalLineId, journalLineId));
      else await tx.insert(clientTdsChecks).values({ ...values, journalLineId, checkedBy: actor.id });
      await writeAudit(tx, {
        actor,
        ...audit,
        action: before ? 'update' : 'create',
        entity: 'client_tds_checks',
        entityId: journalLineId,
        before: before ? { seenOn: before.seenOn, seenPaise: before.seenPaise, note: before.note } : null,
        after: values,
      });
    });
    return clientTds(app.db, { fy });
  });
}
