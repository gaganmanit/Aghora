import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { openInvoices } from '../analytics/outstanding.js';
import { todayIst } from '../approvals/workflow.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { gstr1Summary } from '../gst/outward.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { signedBooking } from './signedBookingFixture.js';

/**
 * Pass 11, 2.3: stage money taken before the ERP, entered as rows of the client stages section of
 * the one opening. Names are fictional.
 */

const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};

interface World extends BillWorld {
  booking: Awaited<ReturnType<typeof signedBooking>>;
  stages: Array<{ id: string; name: string }>;
  proof: string;
  capital: string;
  partner: string;
  openingId: string;
}

let current: World | null = null;
afterEach(async () => {
  await current?.ctx.close();
  current = null;
});

async function world(): Promise<World> {
  const w = await billWorld();
  const booking = await signedBooking(w);
  const detail = ok(await call(w.app, w.owner, 'GET', `/api/bookings/${booking.id}`));
  const [proof] = await w.db
    .insert(dmsDocuments)
    .values({ title: 'Old receipt R-17 (fictional)', category: 'client', partyId: w.gstClientId, createdBy: w.owner.id })
    .returning({ id: dmsDocuments.id });
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mr B. Verma (fictional)', profitShareBps: 10_000 }), 201);
  const [capital] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, 'Mr B. Verma (fictional) Capital'));
  const opening = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: crypto.randomUUID() }), 201);
  current = { ...w, booking, stages: detail.stages, proof: proof!.id, capital: capital!.id, partner: partner.id, openingId: opening.opening.id };
  return current;
}

async function putSection(w: World, section: string, rows: unknown[], user: Signed = w.accountant) {
  const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
  return call(w.app, user, 'PUT', `/api/opening-balances/${w.openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt });
}

/** A client stages row as the screen sends it: the booking's client and project, the amount it posts. */
function stageRow(w: World, o: { stage?: number | null; kind?: 'stage' | 'advance'; demanded?: number; received: number; docNo?: string; docDate?: string }) {
  const kind = o.kind ?? 'stage';
  const demanded = kind === 'stage' ? (o.demanded ?? o.received) : 0;
  return {
    partyId: w.gstClientId,
    projectId: w.booking.projectId,
    debitPaise: kind === 'stage' ? demanded - o.received : 0,
    creditPaise: kind === 'advance' ? o.received : 0,
    docNo: o.docNo ?? 'R-17',
    docDate: o.docDate ?? '2026-11-15',
    ref: {
      bookingId: w.booking.id,
      stageId: kind === 'stage' ? w.stages[o.stage ?? 0]!.id : null,
      kind,
      demandedPaise: demanded,
      receivedPaise: o.received,
      proofDocumentId: w.proof,
    },
  };
}

/** The money the client paid is already in the bank: cash Dr, the partner's capital Cr, then the other rows balance it. */
async function balanceAndPost(w: World, debit: number, credit: number) {
  if (debit > 0) ok(await putSection(w, 'cash_bank', [{ accountId: w.A['1110'], debitPaise: debit }]));
  if (credit > 0) ok(await putSection(w, 'partners', [{ partyId: w.partner, creditPaise: credit, ref: { ledger: 'capital' } }]));
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${w.openingId}/${action}`));
  }
}

const booking = async (w: World) => ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${w.booking.id}`));

describe('stage money taken before the ERP (Pass 11, 2.3)', () => {
  it('₹1,00,000 against stage 1 lowers what the client still owes, with no invoice', async () => {
    const w = await world();
    const gstBefore = await gstr1Summary(w.db, today.slice(0, 7));
    ok(await putSection(w, 'client_stages', [stageRow(w, { received: 10_000_000 })]));
    // Before approval the stage waits, and counts nothing.
    const waiting = await booking(w);
    expect(waiting.stages[0]).toMatchObject({ state: 'before_erp', beforeErp: { docNo: 'R-17', date: '2026-11-15', demandedPaise: 10_000_000, receivedPaise: 10_000_000, posted: false } });
    expect(waiting.money.collectedPaise).toBe(0);
    await balanceAndPost(w, 10_000_000, 10_000_000);
    const b = await booking(w);
    expect(b.stages[0]).toMatchObject({ state: 'before_erp', beforeErp: { docNo: 'R-17', posted: true } });
    expect(b.stages[0].beforeErp.openingNo).toMatch(/^OB\//);
    expect(b.money.collectedPaise).toBe(10_000_000);
    expect(b.money.demandedPaise).toBe(10_000_000);
    expect(b.money.outstandingPaise).toBe(0);
    expect(await w.db.select().from(salesInvoices)).toHaveLength(0);
    expect(await gstr1Summary(w.db, today.slice(0, 7))).toEqual(gstBefore);
    // A fully paid stage posts nothing: the opening's journal has only the cash and the capital.
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.sourceType, 'opening_balance'));
    expect(await w.db.select().from(journalLines).where(eq(journalLines.entryId, entry!.id))).toHaveLength(2);
  });

  it('a part-paid stage is an old due', async () => {
    const w = await world();
    ok(await putSection(w, 'client_stages', [stageRow(w, { demanded: 10_000_000, received: 6_000_000, docNo: 'D-1', docDate: '2026-11-15' })]));
    await balanceAndPost(w, 0, 4_000_000);
    const open = (await openInvoices(w.db)).filter((d) => d.docNo === 'D-1');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ docNo: 'D-1', date: '2026-11-15', outstandingPaise: 4_000_000, partyId: w.gstClientId, projectId: w.booking.projectId });
    const b = await booking(w);
    expect(b.money).toMatchObject({ demandedPaise: 10_000_000, receivedPaise: 6_000_000, collectedPaise: 6_000_000, outstandingPaise: 4_000_000 });
    // The client statement's stages show it as an old demand, still due.
    const payments = ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${w.booking.id}/stage-payments`));
    expect(payments.rows[0]).toMatchObject({ name: 'Advance', demandedOn: '2026-11-15', outstandingPaise: 4_000_000, paid: false, beforeErp: { docNo: 'D-1', receivedPaise: 6_000_000, posted: true } });
    expect(payments.rows[1]).toMatchObject({ name: 'Handover', invoiceId: null });
    expect(payments.rows[1].beforeErp).toBeUndefined();
  });

  it('a second entry for the stage is refused', async () => {
    const w = await world();
    fails(await putSection(w, 'client_stages', [stageRow(w, { received: 10_000_000 }), stageRow(w, { received: 5_000_000, docNo: 'R-18' })]), 409, 'STAGE_BEFORE_ERP_EXISTS');
    // More received than demanded, and no proof, are refused too.
    fails(await putSection(w, 'client_stages', [{ ...stageRow(w, { demanded: 5_000_000, received: 6_000_000 }), debitPaise: 0 }]), 422, 'RECEIVED_MORE_THAN_DEMANDED');
    const noProof = stageRow(w, { received: 10_000_000 });
    noProof.ref.proofDocumentId = crypto.randomUUID();
    fails(await putSection(w, 'client_stages', [noProof]), 422, 'BEFORE_ERP_NEEDS_PROOF');
  });

  it('review M-16: a demand above the stage amount with GST is refused', async () => {
    const w = await world();
    // Stage 1 is 10% of ₹17,00,000: ₹1,70,000, ₹2,00,600 with GST at 18%. A slip of a nought is refused.
    fails(await putSection(w, 'client_stages', [stageRow(w, { demanded: 200_600_000, received: 10_000_000 })]), 422, 'DEMANDED_MORE_THAN_STAGE');
    const res = await putSection(w, 'client_stages', [stageRow(w, { demanded: 200_600_000, received: 10_000_000 })]);
    expect(res.json().message).toContain('₹2,00,600');
    ok(await putSection(w, 'client_stages', [stageRow(w, { demanded: 20_060_000, received: 10_000_000 })]));
  });

  it('a demand on that stage is refused', async () => {
    const w = await world();
    ok(await putSection(w, 'client_stages', [stageRow(w, { received: 10_000_000 })]));
    fails(
      await call(w.app, w.accountant, 'POST', `/api/bookings/${w.booking.id}/stages/${w.stages[0]!.id}/demand`, { invoiceDate: today, earlyReason: 'Fictional early demand' }),
      409,
      'STAGE_BEFORE_ERP',
    );
    // A stage already demanded in the app cannot be entered as before the ERP.
    ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${w.booking.id}/stages/${w.stages[1]!.id}/demand`, { invoiceDate: today, earlyReason: 'Fictional early demand' }), 201);
    fails(await putSection(w, 'client_stages', [stageRow(w, { stage: 1, received: 1_000_000 })]), 409, 'ALREADY_DEMANDED');
  });

  it('a token before the ERP can be adjusted', async () => {
    const w = await world();
    ok(await putSection(w, 'client_stages', [
      stageRow(w, { kind: 'advance', received: 5_000_000, docNo: 'T-3' }),
      stageRow(w, { stage: 0, demanded: 4_000_000, received: 0, docNo: 'D-2' }),
    ]));
    await balanceAndPost(w, 5_000_000, 4_000_000);
    const b = await booking(w);
    expect(b.money.advanceHeldPaise).toBe(5_000_000);
    expect(b.money.outstandingPaise).toBe(4_000_000);
    expect(b.beforeErp).toMatchObject([{ kind: 'advance', docNo: 'T-3', receivedPaise: 5_000_000, posted: true }]);
    const adjust = (amountPaise: number) =>
      call(w.app, w.accountant, 'POST', `/api/bookings/${w.booking.id}/adjust-advance`, { date: today, amountPaise, requestId: crypto.randomUUID(), expectedOperatorId: w.accountant.id });
    fails(await adjust(5_000_000), 422, 'NOTHING_DUE');
    ok(await adjust(4_000_000), 201);
  });

  it('supervisor gets 403', async () => {
    const w = await world();
    expect((await putSection(w, 'client_stages', [stageRow(w, { received: 10_000_000 })], w.supervisor)).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'GET', `/api/bookings/${w.booking.id}`)).statusCode).toBe(403);
  });
});
