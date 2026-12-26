import { and, asc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { ADVANCE_TRIGGERS, CLIENT_ADVANCES_ACCOUNT, CLIENT_DEBTORS_ACCOUNT, clientStageRefSchema, ERROR_MESSAGES, gstOn, type ClientStageKind, type ClientStageRef, type WorksTrigger } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { PostLine } from '../accounting/posting.js';
import { rupeesText } from '../alerts/text.js';
import type { DbOrTx } from '../db/client.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { registerOpeningSection, type OpeningRowRecord } from '../opening/openingBalances.js';

/**
 * Pass 11, 2.3: stage money taken before the ERP. Each row of the opening's `client_stages` section
 * is a stage demanded before the books started (what was demanded and what of it was received), or
 * money received with no demand (a token). Nothing raises a sales invoice, so GSTR-1 is unchanged.
 * The cash is already in the opening bank balance, so a fully paid stage posts nothing, a part-paid
 * one posts its unpaid part to 1130 as an old due (aged from its own date), and an advance posts to
 * 2160. Whether that money was taxed and how it is carried: CA to confirm.
 */

/** A row's place in its section, as the screen numbers it. */
const rowNo = (r: OpeningRowRecord) => ((r.lineNo - 1) % 1000) + 1;
const bad = (code: string, message: string) => new DomainError(code, 422, message);

/** One before-the-ERP row of a booking, from an opening that is not cancelled. */
export interface BeforeErpRow {
  rowId: string;
  bookingId: string;
  kind: ClientStageKind;
  stageId: string | null;
  docNo: string;
  date: string;
  demandedPaise: number;
  receivedPaise: number;
  proofDocumentId: string;
  openingId: string;
  /** The opening's number once it is posted (OB/{fy}/{seq}). */
  openingNo: string | null;
  /** Counted in the booking's money only once the opening is posted. */
  posted: boolean;
}

/** The client stages rows of every opening that is not cancelled, for some bookings (or all). */
export async function beforeErpRows(db: DbOrTx, q: { bookingIds?: string[]; exceptOpeningId?: string } = {}): Promise<BeforeErpRow[]> {
  if (q.bookingIds && q.bookingIds.length === 0) return [];
  const rows = await db
    .select({
      rowId: openingBalanceRows.id,
      ref: openingBalanceRows.ref,
      docNo: openingBalanceRows.docNo,
      date: openingBalanceRows.docDate,
      openingId: openingBalances.id,
      openingNo: openingBalances.docNo,
      status: openingBalances.status,
    })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .where(
      and(
        eq(openingBalanceRows.section, 'client_stages'),
        ne(openingBalances.status, 'cancelled'),
        q.bookingIds ? inArray(sql`${openingBalanceRows.ref}->>'bookingId'`, q.bookingIds) : undefined,
        q.exceptOpeningId ? ne(openingBalances.id, q.exceptOpeningId) : undefined,
      ),
    )
    .orderBy(asc(openingBalanceRows.lineNo));
  return rows.map((r) => {
    const ref = r.ref as ClientStageRef;
    return {
      rowId: r.rowId,
      bookingId: ref.bookingId,
      kind: ref.kind,
      stageId: ref.stageId,
      docNo: r.docNo ?? '',
      date: r.date ?? '',
      demandedPaise: ref.demandedPaise,
      receivedPaise: ref.receivedPaise,
      proofDocumentId: ref.proofDocumentId,
      openingId: r.openingId,
      openingNo: r.openingNo,
      posted: r.status === 'posted',
    };
  });
}

/**
 * A booking's money taken before the ERP: each stage entered so (by stage id), the advances, and
 * what the posted ones add to what was demanded, received and held as advance.
 */
export async function beforeErpOf(db: DbOrTx, bookingId: string) {
  const rows = await beforeErpRows(db, { bookingIds: [bookingId] });
  const stages = new Map(rows.filter((r) => r.kind === 'stage' && r.stageId).map((r) => [r.stageId!, r]));
  const advances = rows.filter((r) => r.kind === 'advance');
  const posted = rows.filter((r) => r.posted);
  const sum = (list: BeforeErpRow[], key: 'demandedPaise' | 'receivedPaise') => list.reduce((s, r) => s + r[key], 0);
  return {
    stages,
    advances,
    /** Posted stage rows: demanded before the ERP, and received of it. */
    demandedPaise: sum(posted.filter((r) => r.kind === 'stage'), 'demandedPaise'),
    receivedPaise: sum(posted.filter((r) => r.kind === 'stage'), 'receivedPaise'),
    /** Posted advance rows: held on 2160 like a token. */
    advancePaise: sum(posted.filter((r) => r.kind === 'advance'), 'receivedPaise'),
  };
}

/**
 * The taxable value of a demand made before the ERP. Its demanded figure includes GST: within a rupee
 * of the stage's amount with GST (an old bill rounded to the rupee) it is the stage's amount, else the
 * demanded figure less GST at the booking's rate, never above the stage's amount.
 */
export function beforeErpTaxablePaise(demandedPaise: number, stageAmountPaise: number, gstBps: number): number {
  const full = stageAmountPaise + gstOn(stageAmountPaise, gstBps).gstPaise;
  if (Math.abs(demandedPaise - full) < 100) return stageAmountPaise;
  return Math.min(stageAmountPaise, Math.round((demandedPaise * 10_000) / (10_000 + gstBps)));
}

/**
 * Review C-1: the stages of a booking demanded before the ERP, in a posted opening, as billed: each
 * with its taxable value, what was demanded (with GST) and whether the stage is an advance (a works
 * stage due on booking or at the start of work).
 */
export async function beforeErpBilled(db: DbOrTx, bookingId: string) {
  const rows = (await beforeErpRows(db, { bookingIds: [bookingId] })).filter((r) => r.posted && r.kind === 'stage' && r.stageId);
  if (rows.length === 0) return { taxablePaise: 0, totalPaise: 0, advanceTaxablePaise: 0 };
  const stages = new Map(
    (
      await db
        .select({ id: bookingStages.id, amountPaise: bookingStages.amountPaise, worksTrigger: bookingStages.worksTrigger, gstBps: bookings.gstBps })
        .from(bookingStages)
        .innerJoin(bookings, eq(bookings.id, bookingStages.bookingId))
        .where(inArray(bookingStages.id, rows.map((r) => r.stageId!)))
    ).map((s) => [s.id, s]),
  );
  let taxablePaise = 0;
  let totalPaise = 0;
  let advanceTaxablePaise = 0;
  for (const r of rows) {
    const s = stages.get(r.stageId!);
    if (!s) continue;
    const taxable = beforeErpTaxablePaise(r.demandedPaise, s.amountPaise, s.gstBps);
    taxablePaise += taxable;
    totalPaise += r.demandedPaise;
    if (s.worksTrigger && ADVANCE_TRIGGERS.includes(s.worksTrigger as WorksTrigger)) advanceTaxablePaise += taxable;
  }
  return { taxablePaise, totalPaise, advanceTaxablePaise };
}

/** SQL: the stage (a booking_stages id column) has a row before the ERP in an opening that is not cancelled. */
export const stageBeforeErpSql = (stageId: SQL | typeof bookingStages.id): SQL => sql`exists (
  select 1 from opening_balance_rows obr join opening_balances ob on ob.id = obr.opening_id
  where ob.status <> 'cancelled' and obr.section = 'client_stages' and obr.ref->>'kind' = 'stage' and obr.ref->>'stageId' = ${stageId}::text)`;

/** 409 STAGE_BEFORE_ERP: the stage was demanded before the ERP, so it is not demanded again. */
export async function assertNotBeforeErp(db: DbOrTx, stageId: string): Promise<void> {
  const [row] = await db.execute<{ found: boolean }>(sql`select ${stageBeforeErpSql(sql`${stageId}::uuid`)} as found`).then((r) => r.rows);
  if (row?.found) throw new DomainError('STAGE_BEFORE_ERP', 409, ERROR_MESSAGES.STAGE_BEFORE_ERP);
}

registerOpeningSection({
  key: 'client_stages',
  refSchema: clientStageRefSchema,
  /**
   * Re-review N-3: each booking named, FOR UPDATE, in id order, as the switch to measurement and
   * signing the works final account lock it before they read its rows here. So a save and a switch
   * (or a signature) run one after the other, and the check below reads the billing mode and the
   * final account as they stand.
   */
  async lockForSave(tx, rows) {
    const ids = [...new Set(rows.map((r) => (r.ref as ClientStageRef).bookingId).filter((x): x is string => typeof x === 'string'))].sort();
    if (ids.length) await tx.select({ id: bookings.id }).from(bookings).where(inArray(bookings.id, ids)).orderBy(asc(bookings.id)).for('update');
  },
  async lines(db, rows, ctx) {
    if (rows.length === 0) return [];
    const refs = rows.map((r) => r.ref as ClientStageRef);
    const bookingIds = [...new Set(refs.map((r) => r.bookingId))];
    const booked = new Map(
      (
        await db
          .select({
            id: bookings.id,
            stage: bookings.stage,
            clientPartyId: bookings.clientPartyId,
            projectId: bookings.projectId,
            gstBps: bookings.gstBps,
            billingMode: bookings.billingMode,
            // Written out: in a one-table select Drizzle leaves a column unqualified, and "id" would be fa's.
            signed: sql<boolean>`exists (select 1 from works_final_accounts fa where fa.booking_id = "bookings"."id" and fa.status = 'signed')`,
          })
          .from(bookings)
          .where(inArray(bookings.id, bookingIds))
      ).map((b) => [b.id, b]),
    );
    const stageIds = refs.map((r) => r.stageId).filter((s): s is string => !!s);
    const stages = new Map(
      stageIds.length === 0
        ? []
        : (
            await db
              .select({ id: bookingStages.id, bookingId: bookingStages.bookingId, amountPaise: bookingStages.amountPaise, worksTrigger: bookingStages.worksTrigger, invoiceId: bookingStages.salesInvoiceId, invoiceStatus: salesInvoices.status })
              .from(bookingStages)
              .leftJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
              .where(inArray(bookingStages.id, stageIds))
          ).map((s) => [s.id, s]),
    );
    const proofIds = [...new Set(refs.map((r) => r.proofDocumentId))];
    const proofs = new Map(
      (await db.select({ id: dmsDocuments.id, partyId: dmsDocuments.partyId, projectId: dmsDocuments.projectId, archivedAt: dmsDocuments.archivedAt }).from(dmsDocuments).where(inArray(dmsDocuments.id, proofIds))).map((d) => [d.id, d]),
    );
    const elsewhere = new Set((await beforeErpRows(db, { bookingIds, exceptOpeningId: ctx.openingId })).filter((r) => r.kind === 'stage').map((r) => r.stageId));
    const seen = new Set<string>();
    const debtors = (await systemAccount(db, CLIENT_DEBTORS_ACCOUNT)).id;
    const advances = (await systemAccount(db, CLIENT_ADVANCES_ACCOUNT)).id;
    const out: PostLine[] = [];
    rows.forEach((r, i) => {
      const n = rowNo(r);
      const ref = refs[i]!;
      const b = booked.get(ref.bookingId);
      if (!b || b.stage === 'cancelled' || r.partyId !== b.clientPartyId || r.projectId !== b.projectId) throw bad('OPENING_STAGE_ROW', ERROR_MESSAGES.OPENING_STAGE_ROW(n));
      if (!r.docNo || !r.docDate || r.docDate > ctx.asOf) throw bad('OPENING_STAGE_DOCUMENT', ERROR_MESSAGES.OPENING_STAGE_DOCUMENT(n));
      const proof = proofs.get(ref.proofDocumentId);
      if (!proof || proof.archivedAt || (proof.partyId !== b.clientPartyId && proof.projectId !== b.projectId)) {
        throw bad('BEFORE_ERP_NEEDS_PROOF', ERROR_MESSAGES.BEFORE_ERP_NEEDS_PROOF(n, "this client or this booking's project"));
      }
      if (ref.kind === 'advance') {
        if (ref.stageId !== null || ref.demandedPaise !== 0 || ref.receivedPaise <= 0 || r.debitPaise !== 0 || r.creditPaise !== ref.receivedPaise) {
          throw bad('OPENING_STAGE_AMOUNT', ERROR_MESSAGES.OPENING_STAGE_AMOUNT(n));
        }
        out.push({ accountId: advances, partyId: b.clientPartyId, projectId: b.projectId, creditPaise: ref.receivedPaise });
        return;
      }
      const s = ref.stageId ? stages.get(ref.stageId) : undefined;
      if (!s || s.bookingId !== b.id) throw bad('OPENING_STAGE_ROW', ERROR_MESSAGES.OPENING_STAGE_ROW(n));
      // Re-review N-1: a signed works final account already bills every stage; one entered now would count twice.
      if (b.signed) throw new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.OPENING_STAGE_SIGNED(n));
      // Review C-1: running bills recover only an advance, so a job billed by measurement takes no other stage from before the ERP.
      if (b.billingMode === 'measurement' && !(s.worksTrigger && ADVANCE_TRIGGERS.includes(s.worksTrigger as WorksTrigger))) {
        throw bad('OPENING_STAGE_BY_MEASUREMENT', ERROR_MESSAGES.OPENING_STAGE_BY_MEASUREMENT(n));
      }
      if (ref.receivedPaise > ref.demandedPaise) throw bad('RECEIVED_MORE_THAN_DEMANDED', ERROR_MESSAGES.RECEIVED_MORE_THAN_DEMANDED(n));
      // Review M-16: a demand is at most the stage's amount with GST, so a slip of a nought is caught.
      const most = s.amountPaise + gstOn(s.amountPaise, b.gstBps).gstPaise;
      if (ref.demandedPaise > most) throw bad('DEMANDED_MORE_THAN_STAGE', ERROR_MESSAGES.DEMANDED_MORE_THAN_STAGE(n, rupeesText(most)));
      if (ref.demandedPaise <= 0 || r.creditPaise !== 0 || r.debitPaise !== ref.demandedPaise - ref.receivedPaise) throw bad('OPENING_STAGE_AMOUNT', ERROR_MESSAGES.OPENING_STAGE_AMOUNT(n));
      if (seen.has(s.id) || elsewhere.has(s.id)) throw new DomainError('STAGE_BEFORE_ERP_EXISTS', 409, ERROR_MESSAGES.STAGE_BEFORE_ERP_EXISTS(n));
      seen.add(s.id);
      if (s.invoiceId && s.invoiceStatus !== 'cancelled') throw new DomainError('ALREADY_DEMANDED', 409, ERROR_MESSAGES.BEFORE_ERP_ALREADY_DEMANDED(n));
      if (r.debitPaise > 0) out.push({ accountId: debtors, partyId: b.clientPartyId, projectId: b.projectId, debitPaise: r.debitPaise });
    });
    return out;
  },
});
