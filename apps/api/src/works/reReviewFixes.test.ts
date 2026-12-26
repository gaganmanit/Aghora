import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { bookings, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { lockBooking } from '../sales/bookings.js';
import { attachReceipt, call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { backendPid, waitForBlocked } from '../test/locks.js';
import { daysAgo, ok, PAINT_ONLY, postInvoice, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';
import { signWorksFinalAccount } from './finalAccount.js';

/**
 * Pass 12 re-review, N-1 to N-3, the related Minors and deploy note 2: each reviewer scenario,
 * reproduced. Interior paint 1,000 sq ft at ₹12 (₹12,000 + 18% GST), two stages of ₹6,000: Start of
 * work and On completion. Fictional names, rates and papers.
 */
const today = todayIst();
const PRECHECK = readFileSync(fileURLToPath(new URL('../../../../docs/reviews/pass-12/precheck.sql', import.meta.url)), 'utf8');

/** The statements of a pre-check section as psql runs it: from its `\echo '== id.` line to the next psql line. */
function section(id: string): string[] {
  const lines = PRECHECK.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('\\') || l.startsWith('rollback;')) break;
    body.push(l);
  }
  return body.join('\n').split(/;\s*\n/).map((q) => q.trim()).filter((q) => q && !q.startsWith('--'));
}

type Go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => ReturnType<typeof call>;
type Job = Awaited<ReturnType<typeof worksJob>>;

function helpers(get: () => VoucherWorld) {
  const go: Go = (user, method, path, body) => call(get().app, user, method, path, body);
  const w = () => get();
  const detail = async (id: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${id}`));
  const stageId = async (bookingId: string, name: string) => ((await detail(bookingId)).stages as Array<{ id: string; name: string }>).find((s) => s.name === name)!.id;
  const signDoc = async (projectId: string) =>
    (await w().db.insert(dmsDocuments).values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w().manager.id }).returning({ id: dmsDocuments.id }))[0]!.id;
  return {
    go,
    detail,
    stageId,
    signDoc,
    raiseStage: (bookingId: string, id: string) => go(w().accountant, 'POST', `/api/bookings/${bookingId}/stages/${id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }),
    demandStage: async (bookingId: string, id: string) => {
      ok(await go(w().accountant, 'POST', `/api/bookings/${bookingId}/stages/${id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
      const s = ((await detail(bookingId)).stages as Array<{ id: string; invoiceId: string }>).find((x) => x.id === id)!;
      await postInvoice(w(), s.invoiceId);
      return s.invoiceId;
    },
    mode: (bookingId: string, mode: 'stages' | 'measurement') => go(w().manager, 'PUT', `/api/bookings/${bookingId}/billing-mode`, { mode }),
    account: async (bookingId: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}/works-final-account`)),
    bill: (bookingId: string, lines?: Array<{ jobLineId: string; qty: string }>) =>
      go(w().accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit', ...(lines ? { lines } : {}) }),
    sign: async (bookingId: string, projectId: string) => go(w().manager, 'POST', `/api/bookings/${bookingId}/works-final-account/sign`, { signedDocumentId: await signDoc(projectId), signedOn: today }),
    reopen: (bookingId: string) => go(w().owner, 'POST', `/api/bookings/${bookingId}/works-final-account/reopen`, { reason: 'Client found a wrong wall (fictional)' }),
    ready: async () => ok(await go(w().accountant, 'GET', '/api/sales/ready-to-demand')) as Array<{ bookingId: string; stageName: string }>,
    receive: async (bookingId: string, amountPaise: number) => {
      const { voucherId } = ok(await go(w().accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w().A['1110'], amountPaise }), 201);
      await attachReceipt(w(), voucherId);
      ok(await go(w().accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
      ok(await go(w().manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
      ok(await go(w().owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
    },
    /** Posts a document signing raised, made by the manager: he submits, and the owner verifies and approves. */
    postManagers: async (path: 'sales-invoices' | 'sales-credit-notes', id: string) => {
      for (const [user, action] of [[w().manager, 'submit'], [w().owner, 'verify'], [w().owner, 'approve']] as const) ok(await go(user, 'POST', `/api/${path}/${id}/${action}`, {}));
    },
    jobStatus: async (bookingId: string) => (ok(await go(w().accountant, 'GET', '/api/works-jobs?status=all')) as Array<{ bookingId: string; status: string }>).find((r) => r.bookingId === bookingId)?.status,
  };
}

async function newWorld() {
  const v = await voucherWorld();
  await setSetting(v.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(v.db, 'cash.receipt_limit_paise', 100_000_000_000);
  return v;
}

/** A works job whose agreement is signed, so extras and credits can be added. */
async function signedJob(v: VoucherWorld, lines: unknown[] = PAINT_ONLY) {
  const j = await worksJob(v, lines);
  await v.db.update(bookings).set({ stage: 'booked', agreementDate: today }).where(eq(bookings.id, j.booking.id));
  return j;
}

async function clientReply(v: VoucherWorld) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId: v.clientId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await v.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${v.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

/** An extra the client agreed to: by quantity (`lines`) or a lump sum (`amountPaise`). */
async function agreedExtra(v: VoucherWorld, bookingId: string, extra: Record<string, unknown>) {
  const e = ok(await call(v.app, v.accountant, 'POST', `/api/bookings/${bookingId}/extras`, extra), 201);
  ok(await call(v.app, v.manager, 'POST', `/api/booking-extras/${e.id}/agree`, { note: 'Client replied YES (fictional)', documentId: await clientReply(v) }));
  return e as { id: string; extraNo: number };
}

const SIGNED_NO_DEMAND = ERROR_MESSAGES.WORKS_SIGNED_NO_DEMAND;

describe('N-1: once the works final account is signed, its stages and extras by quantity are not demanded again', () => {
  let w: VoucherWorld;
  let tileRateId: string;
  const h = helpers(() => w);
  beforeAll(async () => {
    w = await newWorld();
    const [r] = await w.db
      .insert(tradeRates)
      .values({ trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', costRatePaise: 3_000, sellRatePaise: 4_500, sac: '995454', gstBps: 1800, createdBy: w.owner.id, updatedBy: w.owner.id })
      .returning({ id: tradeRates.id });
    tileRateId = r!.id;
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('by stages: On completion leaves Ready to demand, and its demand is refused, once the account bills it', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    ok(await h.mode(j.booking.id, 'stages'));
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    // All measured, so On completion is done on site and listed before signing.
    expect((await h.ready()).filter((r) => r.bookingId === j.booking.id).map((r) => r.stageName)).toEqual(['On completion']);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ grossPaise: 1_200_000, advanceRecoveredPaise: 600_000, taxablePaise: 600_000 });
    await h.postManagers('sales-invoices', signed.finalBill.salesInvoiceId);
    expect((await h.ready()).filter((r) => r.bookingId === j.booking.id)).toEqual([]);
    const d = await h.detail(j.booking.id);
    expect(d.billing).toMatchObject({ mode: 'stages', finalAccountSigned: true });
    const res = refused(await h.raiseStage(j.booking.id, await h.stageId(j.booking.id, 'On completion')), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(res.message).toBe(SIGNED_NO_DEMAND);
    expect(res.message).toBe('The final account by trade is signed, and it already bills this work. Reopen the final account first, then raise the demand.');
    // Billed once: ₹12,000 for ₹12,000 of work, and nothing left to bill.
    expect((await h.account(j.booking.id)).current).toMatchObject({ billedTaxablePaise: 1_200_000, toBillPaise: 0 });
  });

  it('by measurement: the advance stage is not demanded after the running bills and the signature', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    expect((await h.detail(j.booking.id)).billing.mode).toBe('measurement');
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const b = ok(await h.bill(j.booking.id), 201);
    expect(b).toMatchObject({ grossPaise: 1_200_000, advanceRecoveredPaise: 0, taxablePaise: 1_200_000 });
    await postInvoice(w, b.salesInvoiceId);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toBeNull();
    expect((await h.ready()).filter((r) => r.bookingId === j.booking.id)).toEqual([]);
    refused(await h.raiseStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work')), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect((await h.account(j.booking.id)).current).toMatchObject({ billedTaxablePaise: 1_200_000, toBillPaise: 0 });
  });

  it('an extra by quantity on the final bill is not demanded on its own; after reopening it can be', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    const e = await agreedExtra(w, j.booking.id, { description: 'Floor tiles in the store room (fictional)', lines: [{ tradeRateId: tileRateId, description: 'Floor tiles laying', qty: '20' }] });
    const lines = ok(await h.go(w.manager, 'GET', `/api/bookings/${j.booking.id}/job-lines`)) as Array<{ id: string; source: string }>;
    const tiles = lines.find((l) => l.source === 'extra')!;
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100'), { jobLineId: tiles.id, place: 'Store', length: '4', breadth: '5' }]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ grossPaise: 1_290_000, advanceRecoveredPaise: 0, taxablePaise: 1_290_000 });
    const res = refused(await h.go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(res.message).toBe(SIGNED_NO_DEMAND);
    // The final bill is still a draft, so the owner can reopen; then the extra can be demanded.
    ok(await h.reopen(j.booking.id));
    ok(await h.go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 201);
  });

  it('an extra by quantity cannot be agreed while the account is signed', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    ok(await h.sign(j.booking.id, j.booking.projectId));
    const e = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/extras`, { description: 'Store room tiles (fictional)', lines: [{ tradeRateId: tileRateId, description: 'Floor tiles laying', qty: '20' }] }), 201);
    const res = refused(await h.go(w.manager, 'POST', `/api/booking-extras/${e.id}/agree`, { note: 'Client replied YES (fictional)', documentId: await clientReply(w) }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(res.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_NO_LINES);
    expect((await h.account(j.booking.id)).lines).toHaveLength(1);
  });

  it('a lump-sum extra agreed after the account is signed and in use is billed once, by its own demand', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    await h.postManagers('sales-invoices', signed.finalBill.salesInvoiceId);
    refused(await h.reopen(j.booking.id), 409, 'WORKS_FINAL_ACCOUNT_IN_USE');
    // The correction the refusal names: a lump-sum extra. The final bill never carries one.
    const e = await agreedExtra(w, j.booking.id, { description: 'Gate painting (fictional)', amountPaise: 250_000 });
    const d = ok(await h.go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 201);
    await postInvoice(w, d.invoiceId);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_450_000, billedTaxablePaise: 1_450_000, toBillPaise: 0 });
    refused(await h.go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 409, 'EXTRA_ALREADY_DEMANDED');
  });

  it('a credit agreed after signing is given by its credit note at once, and the account still settles', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    await h.postManagers('sales-invoices', signed.finalBill.salesInvoiceId);
    const c = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Skirting left out (fictional)', amountPaise: 100_000 }), 201);
    const agreed = ok(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/agree`, { agreedDocumentId: await clientReply(w) }));
    // No stage demand will follow a signed account, so the credit does not wait for one.
    expect(agreed.creditNoteId).toEqual(expect.any(String));
    await h.postManagers('sales-credit-notes', agreed.creditNoteId);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_100_000, billedTaxablePaise: 1_100_000, toBillPaise: 0 });
    await h.receive(j.booking.id, fa.current.balancePaise);
    expect((await h.account(j.booking.id)).settled).toBe(true);
  });

  it("a waiting credit the signed account took off gets no second credit note", async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work'));
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'On completion'));
    const c = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Skirting left out (fictional)', amountPaise: 100_000 }), 201);
    const agreed = ok(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/agree`, { agreedDocumentId: await clientReply(w) }));
    ok(await h.go(w.manager, 'POST', `/api/sales-credit-notes/${agreed.creditNoteId}/discard`, { comment: 'Drafted twice (fictional)' }));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    // The account takes the waiting credit off: billed ₹12,000 for ₹11,000, so signing drafts a ₹1,000 note.
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.snapshot.toBillPaise).toBe(-100_000);
    expect(signed.creditNotes).toEqual([expect.objectContaining({ taxablePaise: 100_000, status: 'draft' })]);
    const credits = ok(await h.go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/credits`)).credits as Array<{ id: string; state: string; noteAgain: boolean }>;
    expect(credits.find((x) => x.id === c.id)).toMatchObject({ state: 'waiting', noteAgain: false });
    const res = refused(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/credit-note`, {}), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(res.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_NO_CREDIT_NOTE);
  });

  it('once signed, an agreed credit or an agreed extra by quantity cannot be withdrawn; a proposed one can', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    const credit = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Skirting left out (fictional)', amountPaise: 100_000 }), 201);
    ok(await h.go(w.manager, 'POST', `/api/booking-credits/${credit.id}/agree`, { agreedDocumentId: await clientReply(w) }));
    const tiles = await agreedExtra(w, j.booking.id, { description: 'Store room tiles (fictional)', lines: [{ tradeRateId: tileRateId, description: 'Floor tiles laying', qty: '20' }] });
    const proposed = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Door frame left out (fictional)', amountPaise: 50_000 }), 201);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    // The waiting credit is off the final bill: ₹12,000 less ₹1,000.
    expect(signed.finalBill).toMatchObject({ grossPaise: 1_200_000, advanceRecoveredPaise: 100_000, taxablePaise: 1_100_000 });
    expect(signed.snapshot).toMatchObject({ creditsPaise: 100_000, toBillPaise: 1_100_000 });
    const c = refused(await h.go(w.accountant, 'POST', `/api/booking-credits/${credit.id}/withdraw`, { reason: 'Client changed his mind (fictional)' }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(c.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_CREDIT_FIXED);
    const e = refused(await h.go(w.accountant, 'POST', `/api/booking-extras/${tiles.id}/withdraw`, { reason: 'Client changed his mind (fictional)' }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(e.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_LINES_FIXED);
    ok(await h.go(w.accountant, 'POST', `/api/booking-credits/${proposed.id}/withdraw`, { reason: 'Not needed (fictional)' }));
  });

  it('a demand waits for a signing in flight on the booking lock, then is refused', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    ok(await h.mode(j.booking.id, 'stages'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const onCompletion = await h.stageId(j.booking.id, 'On completion');
    const docId = await h.signDoc(j.booking.projectId);
    let pending: ReturnType<Go> | null = null;
    await w.db.transaction(async (tx) => {
      await lockBooking(tx, j.booking.id);
      const holder = await backendPid(tx);
      pending = h.raiseStage(j.booking.id, onCompletion);
      await waitForBlocked(w.db, { by: holder, what: 'the stage demand' });
      await signWorksFinalAccount(tx, j.booking.id, { signedDocumentId: docId, signedOn: today }, { id: w.manager.id, role: 'manager' });
    });
    refused(await pending!, 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
  });
});

describe('N-2: paisa rounding across running bills never blocks signing', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  beforeAll(async () => {
    w = await newWorld();
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  const job = () => worksJob(w, [{ trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '300.003', ratePaise: 1_250 }]);

  it('200.002 sq ft at ₹12.50 billed in two parts signs with no final bill, and settles once paid', async () => {
    const j = await worksJob(w, [{ trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '200.002', ratePaise: 1_250 }]);
    await verifiedSheet(w, j.booking.id, [{ jobLineId: j.lines[0]!.id, place: 'Hall', length: '200.002', breadth: '1' }]);
    for (let i = 0; i < 2; i++) {
      const b = ok(await h.bill(j.booking.id, [{ jobLineId: j.lines[0]!.id, qty: '100.001' }]), 201);
      expect(b).toMatchObject({ grossPaise: 125_001, taxablePaise: 125_001 });
      await postInvoice(w, b.salesInvoiceId);
    }
    const fa = await h.account(j.booking.id);
    // The line's value is what its bills carry: ₹1,250.01 twice.
    expect(fa.lines[0]).toMatchObject({ finalQty: '200.002', billedQty: '200.002', amountPaise: 250_002 });
    expect(fa.current).toMatchObject({ linesValuePaise: 250_002, billedTaxablePaise: 250_002, toBillPaise: 0 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toBeNull();
    expect(signed.creditNotes).toEqual([]);
    await h.receive(j.booking.id, signed.current.balancePaise);
    const paid = await h.account(j.booking.id);
    expect(paid.current.balancePaise).toBe(0);
    expect(paid.settled).toBe(true);
    expect(await h.jobStatus(j.booking.id)).toBe('settled');
  });

  it('300.003 sq ft with 200.002 billed in two parts: the final bill carries the rest to the paisa', async () => {
    const j = await job();
    await verifiedSheet(w, j.booking.id, [{ jobLineId: j.lines[0]!.id, place: 'Hall', length: '300.003', breadth: '1' }]);
    for (let i = 0; i < 2; i++) {
      const b = ok(await h.bill(j.booking.id, [{ jobLineId: j.lines[0]!.id, qty: '100.001' }]), 201);
      await postInvoice(w, b.salesInvoiceId);
    }
    const before = await h.account(j.booking.id);
    expect(before.current.toBillPaise).toBe(125_001);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ grossPaise: 125_001, advanceRecoveredPaise: 0, taxablePaise: 125_001 });
    await h.postManagers('sales-invoices', signed.finalBill.salesInvoiceId);
    const after = await h.account(j.booking.id);
    expect(after.current).toMatchObject({ billedTaxablePaise: 375_003, toBillPaise: 0 });
    await h.receive(j.booking.id, after.current.balancePaise);
    expect((await h.account(j.booking.id)).settled).toBe(true);
  });
});

describe('N-3 and the related Minors: stages demanded before the ERP', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  let openingId: string;
  let proofId: string;
  const jobs: Record<'trigger' | 'unposted' | 'race', Job> = {} as never;

  const put = async (section: string, rows: unknown[]) => {
    const now = ok(await h.go(w.accountant, 'GET', '/api/opening-balances/current'));
    return h.go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt });
  };
  const stageRow = async (j: Job, stage: string, docNo: string) => ({
    partyId: w.clientId,
    projectId: j.booking.projectId,
    debitPaise: 0,
    creditPaise: 0,
    docNo,
    docDate: daysAgo(10),
    ref: { bookingId: j.booking.id, stageId: await h.stageId(j.booking.id, stage), kind: 'stage', demandedPaise: 708_000, receivedPaise: 708_000, proofDocumentId: proofId },
  });

  beforeAll(async () => {
    w = await newWorld();
    jobs.trigger = await worksJob(w, PAINT_ONLY);
    jobs.unposted = await worksJob(w, PAINT_ONLY);
    jobs.race = await worksJob(w, PAINT_ONLY);
    ok(await h.mode(jobs.unposted.booking.id, 'stages'));
    ok(await h.mode(jobs.race.booking.id, 'stages'));
    const [proof] = await w.db.insert(dmsDocuments).values({ title: 'Old bill B-12 and receipt (fictional)', category: 'client', partyId: w.clientId, createdBy: w.owner.id }).returning({ id: dmsDocuments.id });
    proofId = proof!.id;
    openingId = ok(await h.go(w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: randomUUID() }), 201).opening.id as string;
  }, 180_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it("a stage entered as demanded before the ERP keeps its trigger (N-3)", async () => {
    const j = jobs.trigger;
    ok(await put('client_stages', [await stageRow(j, 'Start of work', 'B-12')]));
    const res = refused(await h.go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/stages/${await h.stageId(j.booking.id, 'Start of work')}/works-trigger`, { trigger: 'all_measured' }), 409, 'STAGE_BEFORE_ERP');
    expect(res.message).toBe(ERROR_MESSAGES.STAGE_BEFORE_ERP);
    // Another stage of the same job can still change.
    ok(await h.go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/stages/${await h.stageId(j.booking.id, 'On completion')}/works-trigger`, { trigger: 'all_measured' }));
  });

  it('signing is refused while an opening that is not approved holds a stage of the booking', async () => {
    const j = jobs.unposted;
    ok(await put('client_stages', [await stageRow(j, 'On completion', 'B-13')]));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const res = refused(await h.sign(j.booking.id, j.booking.projectId), 409, 'WORKS_FINAL_ACCOUNT_OPENING_OPEN');
    expect(res.message).toBe('The opening balances hold money of this booking from before the ERP, and they are not approved yet. Approve the opening, or take that row out, then sign.');
    // Taken out of the opening, the account signs.
    ok(await put('client_stages', []));
    ok(await h.sign(j.booking.id, j.booking.projectId));
    // Signed, none of its stages can be entered as demanded before the ERP.
    const late = refused(await put('client_stages', [await stageRow(j, 'On completion', 'B-13')]), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(late.message).toBe(ERROR_MESSAGES.OPENING_STAGE_SIGNED(1));
  });

  it('an opening row save waits on the booking lock, so it sees a switch to measurement made meanwhile', async () => {
    const j = jobs.race;
    const row = await stageRow(j, 'On completion', 'B-14');
    let pending: ReturnType<typeof put> | null = null;
    await w.db.transaction(async (tx) => {
      await lockBooking(tx, j.booking.id);
      const holder = await backendPid(tx);
      pending = put('client_stages', [row]);
      await waitForBlocked(w.db, { by: holder, what: 'the opening row save' });
      await tx.update(bookings).set({ billingMode: 'measurement' }).where(eq(bookings.id, j.booking.id));
    });
    refused(await pending!, 422, 'OPENING_STAGE_BY_MEASUREMENT');
  });
});

describe('Deploy note 2: old client invoices in the opening for a works client', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  let openingId: string;
  const put = async (rows: unknown[]) => {
    const now = ok(await h.go(w.accountant, 'GET', '/api/opening-balances/current'));
    return h.go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/party_dues`, { rows, expectedRevision: now.opening.updatedAt });
  };
  const invoice = (projectId: string | null, docNo: string) => ({ partyId: w.clientId, projectId, debitPaise: 236_000, creditPaise: 0, docNo, docDate: daysAgo(30), ref: { kind: 'invoice' } });
  beforeAll(async () => {
    w = await newWorld();
    openingId = ok(await h.go(w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: randomUUID() }), 201).opening.id as string;
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it("signing is refused while the opening holds an old invoice of the client for the job's site", async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const other = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    ok(await put([invoice(j.booking.projectId, 'B-7')]));
    const bookingNo = (await h.detail(j.booking.id)).bookingNo as string;
    const found = (await w.db.execute(sql.raw(section('18')[0]!))).rows as Array<Record<string, unknown>>;
    expect(found.filter((r) => r.booking_no === bookingNo).map((r) => [r.doc_no, Number(r.debit_paise), r.status])).toEqual([['B-7', 236_000, 'draft']]);
    const res = refused(await h.sign(j.booking.id, j.booking.projectId), 409, 'WORKS_FINAL_ACCOUNT_OLD_INVOICE');
    expect(res.message).toBe(ERROR_MESSAGES.WORKS_FINAL_ACCOUNT_OLD_INVOICE('B-7'));
    // An invoice for another site does not hold this one.
    ok(await put([invoice(other.booking.projectId, 'B-8')]));
    ok(await h.sign(j.booking.id, j.booking.projectId));
    // Pass 13 T-1: one for no site no longer holds every works job of the client.
    ok(await put([invoice(null, 'B-9')]));
    await verifiedSheet(w, other.booking.id, [wall(other.lines[0]!.id, '100')]);
    expect((await h.account(other.booking.id)).oldInvoices).toEqual([]);
    ok(await h.sign(other.booking.id, other.booking.projectId));
  });

  it('Pass 13 T-1: an old invoice in an opening not yet approved is corrected there, not checked by the owner', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    ok(await put([invoice(j.booking.projectId, 'B-21')]));
    const fa = await h.account(j.booking.id);
    expect(fa.oldInvoices).toEqual([expect.objectContaining({ docNo: 'B-21', openingPosted: false, checked: null })]);
    const res = refused(await h.sign(j.booking.id, j.booking.projectId), 409, 'WORKS_FINAL_ACCOUNT_OLD_INVOICE');
    expect(res.message).toBe('The opening balances hold old invoice B-21 of this client for this site, and they are not approved yet. The final account cannot tell what work it billed, so signing could bill that work again. Correct the opening first: enter that bill as a stage demanded before the ERP, or put it on its own site.');
    const check = refused(await h.go(w.owner, 'POST', `/api/bookings/${j.booking.id}/works-final-account/old-invoices/check`, { openingRowIds: [fa.oldInvoices[0].openingRowId], reason: 'Old gate job (fictional)', requestId: randomUUID() }), 409, 'WORKS_OLD_INVOICE_OPENING_OPEN');
    expect(check.message).toBe(ERROR_MESSAGES.WORKS_OLD_INVOICE_OPENING_OPEN);
    ok(await put([]));
  });
});
