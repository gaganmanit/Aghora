import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { salesInvoices } from '../db/schema/bills.js';
import { parties } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { gstr1Summary } from '../gst/outward.js';
import { gstSummary } from '../reports/gst-summary.js';
import { billWorld, call, entryLines, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 10, 2.2 (research B2): agreed credits and the sales credit note.
let w: BillWorld;
let signedChange: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const propose = (bookingId: string, body: object = {}) =>
  go(w.accountant, 'POST', `/api/bookings/${bookingId}/credits`, { description: 'Teak doors replaced by flush doors (fictional)', amountPaise: 3_000_000, ...body });
const agree = (creditId: string, agreedDocumentId?: string | null, user: Signed = w.manager) => go(user, 'POST', `/api/booking-credits/${creditId}/agree`, { agreedDocumentId });

/** A booked turnkey booking: Slab ₹6,00,000 and Handover ₹4,00,000, at 18% GST, in MP. */
async function booking() {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  const stages = await w.db.insert(bookingStages).values([
    { bookingId: b!.id, lineNo: 1, name: 'Slab', bps: 6000, amountPaise: 60_000_000 },
    { bookingId: b!.id, lineNo: 2, name: 'Handover', bps: 4000, amountPaise: 40_000_000 },
  ]).returning();
  return { id: b!.id, slabId: stages[0]!.id, handoverId: stages[1]!.id };
}
const demand = async (bookingId: string, stageId: string) =>
  ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: '2026-12-20', earlyReason: 'Fictional stage done' }), 201).invoiceId as string;
async function postInvoice(invoiceId: string) {
  ok(await go(w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
}
async function document(meta: object) {
  const body = multipart({ meta: JSON.stringify({ title: 'Signed change (fictional)', ...meta }) }, { filename: 'change.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}
const money = async (bookingId: string) => ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`)).money;

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9826012345' }).where(eq(parties.id, w.gstClientId));
  signedChange = await document({ category: 'project', projectId: w.projectId });
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('agreed credits', () => {
  it('credit before the last demand lowers that demand', async () => {
    const b = await booking();
    const credit = ok(await propose(b.id), 201);
    expect(credit).toMatchObject({ creditNo: 1, status: 'proposed', amountPaise: 3_000_000 });
    const agreed = ok(await agree(credit.id, signedChange));
    expect(agreed).toMatchObject({ status: 'agreed', agreedDocumentId: signedChange, creditNoteId: null, stageId: null });
    expect(await money(b.id)).toMatchObject({ creditsAgreedPaise: 3_000_000, creditsWaitingPaise: 3_000_000, creditedPaise: 0, contractTotalPaise: 118_000_000 - 3_540_000 });

    const invoiceId = await demand(b.id, b.handoverId);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}`));
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0]).toMatchObject({ taxablePaise: 37_000_000 });
    expect(inv.lines[0].description).toContain('Handover stage less agreed credit CR-1');
    const after = ok(await go(w.accountant, 'GET', `/api/bookings/${b.id}/credits`));
    expect(after.credits[0]).toMatchObject({ stageId: b.handoverId });
    expect((await money(b.id)).creditsWaitingPaise).toBe(0);
  });

  it('a credit more than the last stage is refused', async () => {
    const b = await booking();
    const credit = ok(await propose(b.id, { amountPaise: 40_000_001 }), 201);
    fails(await agree(credit.id, signedChange), 422, 'CREDIT_MORE_THAN_LAST_STAGE');
  });

  it('credit without the signed change is refused', async () => {
    const b = await booking();
    const credit = ok(await propose(b.id), 201);
    fails(await agree(credit.id, null), 422, 'CREDIT_NEEDS_SIGNED_CHANGE');
    const otherClients = await document({ category: 'client', partyId: w.clientId });
    fails(await agree(credit.id, otherClients), 422, 'CREDIT_NEEDS_SIGNED_CHANGE');
    const clientsOwn = await document({ category: 'client', partyId: w.gstClientId });
    ok(await agree(credit.id, clientsOwn));
  });

  it('supervisor cannot see credits', async () => {
    const b = await booking();
    fails(await go(w.supervisor, 'GET', `/api/bookings/${b.id}/credits`), 403, 'FORBIDDEN');
    fails(await go(w.supervisor, 'POST', `/api/bookings/${b.id}/credits`, { description: 'Fictional credit', amountPaise: 100 }), 403, 'FORBIDDEN');
    fails(await go(w.supervisor, 'GET', '/api/sales-credit-notes'), 403, 'FORBIDDEN');
  });
});

describe('the sales credit note', () => {
  let b: Awaited<ReturnType<typeof booking>>;
  let noteId: string;
  let outstandingBefore: number;
  let outputBefore: { cgst: number; sgst: number };

  it('credit after the last demand makes a credit note', async () => {
    b = await booking();
    await postInvoice(await demand(b.id, b.slabId));
    await postInvoice(await demand(b.id, b.handoverId));
    outstandingBefore = (await money(b.id)).outstandingPaise;
    const credit = ok(await propose(b.id), 201);
    const agreed = ok(await agree(credit.id, signedChange));
    expect(agreed.creditNoteId).toEqual(expect.any(String));
    noteId = agreed.creditNoteId;
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${noteId}`));
    expect(note).toMatchObject({ taxablePaise: 3_000_000, cgstPaise: 270_000, sgstPaise: 270_000, igstPaise: 0, totalPaise: 3_540_000, status: 'draft', partyId: w.gstClientId, projectId: w.projectId });
    expect(note.gstNote).toBe('Credit note under section 34 of the CGST Act. CA to confirm.');
  });

  it('credit note is numbered on approval only', async () => {
    const draft = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${noteId}`));
    expect(draft.docNo).toBeNull();
    const month = draft.noteDate.slice(0, 7) as string;
    const s = await gstSummary(w.db, month);
    outputBefore = { cgst: s.output.totals.cgst, sgst: s.output.totals.sgst };
    ok(await go(w.manager, 'POST', `/api/sales-credit-notes/${noteId}/submit`, {}));
    fails(await go(w.manager, 'POST', `/api/sales-credit-notes/${noteId}/verify`, {}), 403, 'SELF_VERIFY');
    ok(await go(w.owner, 'POST', `/api/sales-credit-notes/${noteId}/verify`, {}));
    const posted = ok(await go(w.owner, 'POST', `/api/sales-credit-notes/${noteId}/approve`, {}));
    expect(posted).toMatchObject({ status: 'posted', docNo: 'CN/26-27/00001' });
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines.map(({ code, debit, credit }) => ({ code, debit, credit }))).toEqual([
      { code: '1130', debit: 0, credit: 3_540_000 },
      { code: '2130', debit: 270_000, credit: 0 },
      { code: '2131', debit: 270_000, credit: 0 },
      { code: '4100', debit: 3_000_000, credit: 0 },
    ]);
    expect(lines.find((l) => l.code === '1130')).toMatchObject({ partyId: w.gstClientId, projectId: w.projectId });
    expect(lines.find((l) => l.code === '4100')).toMatchObject({ projectId: w.projectId });
    expect((await money(b.id)).outstandingPaise).toBe(outstandingBefore - 3_540_000);
    expect(await money(b.id)).toMatchObject({ creditedPaise: 3_540_000, creditsAgreedPaise: 3_000_000, creditsWaitingPaise: 0 });
  });

  it("month's output tax falls by the note", async () => {
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${noteId}`));
    const s = await gstSummary(w.db, note.noteDate.slice(0, 7));
    expect(s.output.totals.cgst).toBe(outputBefore.cgst - 270_000);
    expect(s.output.totals.sgst).toBe(outputBefore.sgst - 270_000);
  });

  it('documents issued lists credit notes', async () => {
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${noteId}`));
    const r = await gstr1Summary(w.db, note.noteDate.slice(0, 7));
    expect(r.documents).toContainEqual({ nature: 'Credit note', from: 'CN/26-27/00001', to: 'CN/26-27/00001', total: 1, cancelled: 0 });
    expect(r.creditNotes).toEqual([expect.objectContaining({ noteNo: 'CN/26-27/00001', gstin: '23AAACV1234K1Z2', valuePaise: 3_540_000, taxablePaise: 3_000_000, cgstPaise: 270_000, sgstPaise: 270_000 })]);
  });

  it('a credit note cannot exceed its invoice', async () => {
    // Review M-4: more than any one demand of the booking can take (the slab's ₹7,08,000 is the largest).
    const credit = ok(await propose(b.id, { amountPaise: 65_000_000, description: 'Whole terrace left out (fictional)' }), 201);
    fails(await agree(credit.id, signedChange), 422, 'CREDIT_NOTE_MORE_THAN_INVOICE');
  });

  it('cancelling the note reverses it and the credit can be withdrawn', async () => {
    const [inv] = await w.db.select().from(salesInvoices).where(eq(salesInvoices.id, (await go(w.accountant, 'GET', `/api/sales-credit-notes/${noteId}`)).json().invoiceId));
    expect(inv!.status).toBe('posted');
    const cancelled = ok(await go(w.owner, 'POST', `/api/sales-credit-notes/${noteId}/cancel`, { comment: 'Raised on the wrong booking (fictional)' }));
    expect(cancelled.status).toBe('cancelled');
    expect((await money(b.id)).creditedPaise).toBe(0);
    const credits = ok(await go(w.accountant, 'GET', `/api/bookings/${b.id}/credits`)).credits;
    const first = credits.find((c: { creditNo: number }) => c.creditNo === 1);
    ok(await go(w.manager, 'POST', `/api/booking-credits/${first.id}/withdraw`, { reason: 'Client changed his mind (fictional)' }));
  });
});
