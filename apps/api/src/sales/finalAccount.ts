import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { areaToMilli, areaValuePaise, ERROR_MESSAGES, finalAccountReopenSchema, finalAccountSaveSchema, finalAccountSignSchema, gstOn, sumAreas } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { bookingFinalAccounts, bookings, quotationFloors, quotations, type FinalAccountFloor } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { beforeErpOf } from './beforeErp.js';
import { getBooking } from './bookings.js';
import { actorAndAudit, addDays, areaOut, notFound, officeOnly } from './common.js';
import { bookingDocument } from './credits.js';

const idParams = z.object({ id: z.string().uuid() });
type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status: number) => new DomainError(code, status, ERROR_MESSAGES[code] as string);

/** Days after signing by which the balance is due ("Balance due by …"). */
export const FINAL_BALANCE_DAYS = 7;

/** Every figure of the final account, as the page and the print show it and as signing freezes it. */
export interface FinalFigures {
  agreementNo: string | null;
  floors: FinalAccountFloor[];
  totalAreaSqft: string;
  ratePaise: number;
  agreedRatePaise: number;
  rateNote: string | null;
  measuredValuePaise: number;
  extrasPaise: number;
  creditsPaise: number;
  beforeGstPaise: number;
  gstBps: number;
  gstPaise: number;
  totalPaise: number;
  /** Posted demands less posted credit notes, with GST. */
  demandedPaise: number;
  /** Everything credited to the client: posted token and payment receipts, TDS included, and (review I-2) money received before the ERP. */
  receivedPaise: number;
  /** Review I-2: of the received, the stage money and advances taken before the ERP (the posted opening's client stages). */
  receivedBeforeErpPaise: number;
  /** The opening those rows are in (OB/…), or null when there are none. */
  beforeErpOpeningNo: string | null;
  /** Of the received, TDS deducted by the client. */
  tdsPaise: number;
  /** Negative: a refund is due. */
  balancePaise: number;
  agreedValuePaise: number;
  differencePaise: number;
  gstNote: string;
}

const rateOf = (valuePaise: number, area: string): number => {
  const milli = areaToMilli(area);
  return milli > 0n ? Number((BigInt(valuePaise) * 1000n * 2n + milli) / (milli * 2n)) : 0;
};

/**
 * The client's final account (Pass 10, 2.3): the floors as measured jointly at handover, at the
 * rate, plus agreed extras less agreed credits, with GST, against what the client has paid. It does
 * not change the booking value or raise a demand: a difference goes through extras or credits.
 */
export async function finalAccount(db: DbOrTx, bookingId: string) {
  const b = await getBooking(db, bookingId);
  if (b.quotation?.kind === 'works') throw byTradeLater();
  const [saved] = await db.select().from(bookingFinalAccounts).where(eq(bookingFinalAccounts.bookingId, bookingId));
  const quotedFloors = b.quotationId
    ? await db.select({ name: quotationFloors.name, areaSqft: quotationFloors.areaSqft }).from(quotationFloors).where(eq(quotationFloors.quotationId, b.quotationId)).orderBy(asc(quotationFloors.lineNo))
    : [];
  const agreedArea = b.quotation?.builtUpSqft ?? b.unit?.areaSqft ?? null;
  const agreedRatePaise = agreedArea ? rateOf(b.agreementValuePaise, agreedArea) : 0;
  const floors: FinalAccountFloor[] = (saved?.floors ?? (quotedFloors.length ? quotedFloors : agreedArea ? [{ name: b.unit?.unitNo ?? 'As agreed', areaSqft: agreedArea }] : [])).map((f) => ({
    name: f.name,
    areaSqft: areaOut(f.areaSqft)!,
  }));
  const totalAreaSqft = sumAreas(floors.map((f) => f.areaSqft));
  const ratePaise = saved?.ratePaise ?? agreedRatePaise;
  const measuredValuePaise = areaValuePaise(totalAreaSqft, ratePaise);
  const extrasPaise = b.extrasAgreedPaise;
  const creditsPaise = b.money.creditsAgreedPaise;
  const beforeGstPaise = measuredValuePaise + extrasPaise - creditsPaise;
  const { gstPaise } = gstOn(beforeGstPaise, b.gstBps);
  const totalPaise = beforeGstPaise + gstPaise;
  const posted = b.receipts.filter((r) => (r.kind === 'token' || r.kind === 'payment') && r.voucherStatus === 'posted');
  // Review I-2: money received before the ERP counts as received, the same way the booking's money adds it.
  const before = await beforeErpOf(db, bookingId);
  const receivedBeforeErpPaise = before.receivedPaise + before.advancePaise;
  const beforeErpOpeningNo = [...before.stages.values(), ...before.advances].find((r) => r.posted)?.openingNo ?? null;
  const receivedPaise = posted.reduce((s, r) => s + r.amountPaise, 0) + receivedBeforeErpPaise;
  const tdsPaise = posted.reduce((s, r) => s + r.tdsPaise, 0);
  const current: FinalFigures = {
    agreementNo: b.dates.agreementNo,
    floors,
    totalAreaSqft,
    ratePaise,
    agreedRatePaise,
    rateNote: saved?.rateNote ?? null,
    measuredValuePaise,
    extrasPaise,
    creditsPaise,
    beforeGstPaise,
    gstBps: b.gstBps,
    gstPaise,
    totalPaise,
    demandedPaise: b.money.demandedPaise - b.money.creditedPaise,
    receivedPaise,
    receivedBeforeErpPaise,
    beforeErpOpeningNo,
    tdsPaise,
    balancePaise: totalPaise - receivedPaise,
    agreedValuePaise: b.agreementValuePaise,
    differencePaise: measuredValuePaise - b.agreementValuePaise,
    gstNote: `GST at ${b.gstBps / 100}%: CA to confirm`,
  };
  const snapshot = saved?.status === 'signed' ? (saved.snapshot as unknown as FinalFigures) : null;
  return {
    booking: { id: b.id, bookingNo: b.bookingNo, stage: b.stage, clientName: b.client.name, projectCode: b.project.code, projectName: b.project.name, siteAddress: b.project.siteAddress },
    saved: saved ? { ...saved, floors } : null,
    current,
    snapshot,
    /** "Balance due by …": signed on plus FINAL_BALANCE_DAYS. */
    balanceDueBy: saved?.status === 'signed' && saved.signedOn ? addDays(saved.signedOn, FINAL_BALANCE_DAYS) : null,
  };
}
export type FinalAccount = Awaited<ReturnType<typeof finalAccount>>;

/**
 * Review I-1: a trade works booking has no floors or rate per sq ft, so the final account by area
 * would value its work at nothing. It is refused (409); Pass 12, 2.4 gives it its own final account
 * by trade (works/finalAccount.ts), and the message points there.
 */
const byTradeLater = () => refuse('FINAL_ACCOUNT_BY_TRADE_LATER', 409);

async function lockBooking(db: DbOrTx, id: string) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, id)).for('update');
  if (!b) throw notFound('Booking');
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  if (b.quotationId) {
    const [q] = await db.select({ kind: quotations.kind }).from(quotations).where(eq(quotations.id, b.quotationId));
    if (q?.kind === 'works') throw byTradeLater();
  }
  const [fa] = await db.select().from(bookingFinalAccounts).where(eq(bookingFinalAccounts.bookingId, id)).for('update');
  return { b, fa };
}

export async function finalAccountRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('crm.manage')];
  const signers = [app.authenticate, requirePermission('bookings.approve')];

  app.get('/api/bookings/:id/final-account', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    return finalAccount(app.db, id);
  });

  app.put('/api/bookings/:id/final-account', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = finalAccountSaveSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, fa } = await lockBooking(tx, id);
      if (fa?.status === 'signed') throw refuse('FINAL_ACCOUNT_SIGNED', 409);
      const { current } = await finalAccount(tx, id);
      const rateNote = body.rateNote?.trim() || null;
      if (body.ratePaise !== current.agreedRatePaise && !rateNote) throw refuse('FINAL_RATE_NEEDS_NOTE', 422);
      if (body.measurementDocumentId && !(await bookingDocument(tx, body.measurementDocumentId, b))) throw refuse('FINAL_ACCOUNT_NEEDS_SCAN', 422);
      const values = { floors: body.floors.map((f) => ({ name: f.name, areaSqft: areaOut(f.areaSqft)! })), ratePaise: body.ratePaise, rateNote, measurementDocumentId: body.measurementDocumentId ?? null };
      if (fa) await tx.update(bookingFinalAccounts).set({ ...values, updatedAt: new Date() }).where(eq(bookingFinalAccounts.id, fa.id));
      else await tx.insert(bookingFinalAccounts).values({ ...values, bookingId: id, createdBy: actor.id });
      await writeAudit(tx, {
        actor,
        ...audit,
        action: fa ? 'update' : 'create',
        entity: 'booking_final_accounts',
        entityId: id,
        before: fa ? { floors: fa.floors, ratePaise: fa.ratePaise, rateNote: fa.rateNote } : null,
        after: values,
      });
    });
    return finalAccount(app.db, id);
  });

  app.post('/api/bookings/:id/final-account/sign', { preHandler: signers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = finalAccountSignSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { b, fa } = await lockBooking(tx, id);
      if (!fa) throw refuse('FINAL_ACCOUNT_NOT_SAVED', 409);
      if (fa.status === 'signed') throw refuse('FINAL_ACCOUNT_SIGNED', 409);
      // Owner ruling 5: the paper signed by both sides is filed in Documents first.
      if (!(await bookingDocument(tx, body.signedDocumentId, b))) throw refuse('FINAL_ACCOUNT_NEEDS_SCAN', 422);
      const { current } = await finalAccount(tx, id);
      await tx
        .update(bookingFinalAccounts)
        .set({ status: 'signed', signedDocumentId: body.signedDocumentId!, signedOn: body.signedOn, snapshot: current as unknown as Record<string, unknown>, updatedAt: new Date() })
        .where(eq(bookingFinalAccounts.id, fa.id));
      await writeAudit(tx, { actor, ...audit, action: 'sign', entity: 'booking_final_accounts', entityId: id, before: { status: 'draft' }, after: { status: 'signed', signedOn: body.signedOn, documentId: body.signedDocumentId, snapshot: current } });
    });
    return finalAccount(app.db, id);
  });

  app.post('/api/bookings/:id/final-account/reopen', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = finalAccountReopenSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const { fa } = await lockBooking(tx, id);
      if (!fa || fa.status !== 'signed') throw refuse('FINAL_ACCOUNT_NOT_SIGNED', 409);
      await tx.update(bookingFinalAccounts).set({ status: 'draft', signedDocumentId: null, signedOn: null, snapshot: null, updatedAt: new Date() }).where(eq(bookingFinalAccounts.id, fa.id));
      await writeAudit(tx, {
        actor,
        ...audit,
        action: 'reopen',
        entity: 'booking_final_accounts',
        entityId: id,
        before: { status: 'signed', signedOn: fa.signedOn, documentId: fa.signedDocumentId, snapshot: fa.snapshot },
        after: { status: 'draft', reason },
      });
    });
    return finalAccount(app.db, id);
  });
}
