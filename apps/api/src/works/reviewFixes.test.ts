import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { bookings, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { daysAgo, ok, PAINT_ONLY, postInvoice, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/**
 * Pass 12 review, C-1 to I-3 and M-2: each reviewer scenario, reproduced. Interior paint 1,000 sq ft
 * at ₹12 (₹12,000 + 18% GST), two stages of ₹6,000: Start of work and On completion. Fictional names,
 * rates and papers.
 */
const today = todayIst();

/** Review I-4: docs/reviews/pass-12/precheck.sql, read section by section as psql runs it after the deploy. */
const PRECHECK = readFileSync(fileURLToPath(new URL('../../../../docs/reviews/pass-12/precheck.sql', import.meta.url)), 'utf8');

/** The statements of a pre-check section after the deploy: from its `\echo '== id.` line, past an `\if`, to the next psql line. */
function section(id: string): string[] {
  const lines = PRECHECK.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`) && !l.includes('Before the deploy'));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('\\if')) continue;
    if (l.startsWith('\\') || l.startsWith('rollback;')) break;
    body.push(l);
  }
  return body.join('\n').split(/;\s*\n/).map((q) => q.trim()).filter((q) => q && !q.startsWith('--'));
}

async function precheck(v: VoucherWorld, id: string, n = 0) {
  return (await v.db.execute(sql.raw(section(id)[n]!))).rows as Array<Record<string, unknown>>;
}

describe('I-4: the Pass 12 pre-check', () => {
  it('is read-only and ends in ROLLBACK', () => {
    expect(PRECHECK).toMatch(/^begin transaction isolation level repeatable read read only;$/m);
    expect(PRECHECK.trim().endsWith('rollback;')).toBe(true);
    expect(PRECHECK).not.toMatch(/^\s*(insert|update|delete|alter|create|drop|truncate)\b/im);
    expect(PRECHECK).not.toMatch(/theka/i);
  });
});
type Go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => ReturnType<typeof call>;

function helpers(get: () => VoucherWorld) {
  const go: Go = (user, method, path, body) => call(get().app, user, method, path, body);
  const w = () => get();
  return {
    go,
    detail: async (id: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${id}`)),
    stageId: async (bookingId: string, name: string) => (ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}`)).stages as Array<{ id: string; name: string }>).find((s) => s.name === name)!.id,
    demandStage: async (bookingId: string, stageId: string) => {
      ok(await go(w().accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
      const s = (ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}`)).stages as Array<{ id: string; invoiceId: string }>).find((x) => x.id === stageId)!;
      await postInvoice(w(), s.invoiceId);
      return s.invoiceId;
    },
    mode: (bookingId: string, mode: 'stages' | 'measurement') => go(w().manager, 'PUT', `/api/bookings/${bookingId}/billing-mode`, { mode }),
    account: async (bookingId: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}/works-final-account`)),
    bill: (bookingId: string, lines?: Array<{ jobLineId: string; qty: string }>) =>
      go(w().accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit', ...(lines ? { lines } : {}) }),
    sign: async (bookingId: string, projectId: string) => {
      const [doc] = await w().db.insert(dmsDocuments).values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w().manager.id }).returning({ id: dmsDocuments.id });
      return go(w().manager, 'POST', `/api/bookings/${bookingId}/works-final-account/sign`, { signedDocumentId: doc!.id, signedOn: today });
    },
    receive: async (bookingId: string, amountPaise: number) => {
      const { voucherId } = ok(await go(w().accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w().A['1110'], amountPaise }), 201);
      await attachReceipt(w(), voucherId);
      ok(await go(w().accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
      ok(await go(w().manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
      ok(await go(w().owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
    },
  };
}

async function newWorld() {
  const v = await voucherWorld();
  await setSetting(v.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(v.db, 'cash.receipt_limit_paise', 100_000_000_000);
  return v;
}

/** A works job whose agreement is signed, so extras can be added. */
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

/** An agreed extra on the booking: by quantity (`lines`) or a lump sum (`amountPaise`). */
async function agreedExtra(v: VoucherWorld, bookingId: string, extra: Record<string, unknown>) {
  const e = ok(await call(v.app, v.accountant, 'POST', `/api/bookings/${bookingId}/extras`, extra), 201);
  ok(await call(v.app, v.manager, 'POST', `/api/booking-extras/${e.id}/agree`, { note: 'Client replied YES (fictional)', documentId: await clientReply(v) }));
  return e as { id: string; extraNo: number };
}

describe('C-1: stages demanded before the ERP are billed already', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  const jobs: Record<'stages' | 'switch' | 'advanceSwitch' | 'advance', Awaited<ReturnType<typeof worksJob>>> = {} as never;

  beforeAll(async () => {
    w = await newWorld();
    jobs.stages = await worksJob(w, PAINT_ONLY);
    jobs.switch = await worksJob(w, PAINT_ONLY);
    jobs.advanceSwitch = await worksJob(w, PAINT_ONLY);
    jobs.advance = await worksJob(w, PAINT_ONLY);
    for (const j of [jobs.stages, jobs.switch, jobs.advanceSwitch]) ok(await h.mode(j.booking.id, 'stages'));
    const [proof] = await w.db.insert(dmsDocuments).values({ title: 'Old bill B-9 and receipt (fictional)', category: 'client', partyId: w.clientId, createdBy: w.owner.id }).returning({ id: dmsDocuments.id });
    const partner = ok(await h.go(w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mr B. Verma (fictional)', profitShareBps: 10_000 }), 201);
    const openingId = ok(await h.go(w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: randomUUID() }), 201).opening.id as string;
    const put = async (section: string, rows: unknown[]) => {
      const now = ok(await h.go(w.accountant, 'GET', '/api/opening-balances/current'));
      ok(await h.go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt }));
    };
    // Bill B-9 and the like: each stage's ₹7,080 demanded and received before the ERP.
    const row = async (j: Awaited<ReturnType<typeof worksJob>>, stage: string, docNo: string) => ({
      partyId: w.clientId,
      projectId: j.booking.projectId,
      debitPaise: 0,
      creditPaise: 0,
      docNo,
      docDate: daysAgo(10),
      ref: { bookingId: j.booking.id, stageId: await h.stageId(j.booking.id, stage), kind: 'stage', demandedPaise: 708_000, receivedPaise: 708_000, proofDocumentId: proof!.id },
    });
    await put('client_stages', [
      await row(jobs.stages, 'On completion', 'B-9'),
      await row(jobs.switch, 'On completion', 'B-10'),
      await row(jobs.advanceSwitch, 'Start of work', 'B-11'),
      await row(jobs.advance, 'Start of work', 'B-12'),
    ]);
    await put('cash_bank', [{ accountId: w.A['1110'], debitPaise: 4 * 708_000 }]);
    await put('partners', [{ partyId: partner.id, creditPaise: 4 * 708_000, ref: { ledger: 'capital' } }]);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      ok(await h.go(user, 'POST', `/api/opening-balances/${openingId}/${action}`));
    }
  }, 180_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('by stages, the final account counts the before-ERP stage as billed, and signing raises no final bill for it', async () => {
    const j = jobs.stages;
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_200_000, billedTaxablePaise: 1_200_000, billedPaise: 1_416_000, toBillPaise: 0, receivedPaise: 708_000, totalPaise: 1_416_000, balancePaise: 708_000 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toBeNull();
    expect(signed.creditNotes).toEqual([]);
    expect(signed.snapshot).toMatchObject({ toBillPaise: 0 });
  });

  it('the switch to measurement is refused while a stage was demanded before the ERP', async () => {
    const res = refused(await h.mode(jobs.switch.booking.id, 'measurement'), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toBe('The On completion stage was demanded before the ERP, so this job stays billed by stages. Billing it by measurement would bill that work again.');
    expect((await h.detail(jobs.switch.booking.id)).billing).toMatchObject({ mode: 'stages', canChange: false, lockedMessage: res.message });
  });

  it('an advance stage demanded before the ERP also holds the switch', async () => {
    const res = refused(await h.mode(jobs.advanceSwitch.booking.id, 'measurement'), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toContain('The Start of work stage was demanded before the ERP');
  });

  it('by measurement, running bills recover an advance demanded before the ERP, and the account nets to nothing to bill', async () => {
    const j = jobs.advance;
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const plan = ok(await h.go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/running-bill/preview?billDate=${today}`));
    expect(plan.advance).toMatchObject({ billedPaise: 600_000, recoveredBeforePaise: 0, thisBillPaise: 600_000 });
    const b = ok(await h.bill(j.booking.id), 201);
    expect(b).toMatchObject({ grossPaise: 1_200_000, advanceRecoveredPaise: 600_000, taxablePaise: 600_000 });
    await postInvoice(w, b.salesInvoiceId);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ billedTaxablePaise: 1_200_000, toBillPaise: 0 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toBeNull();
  });

  it('I-4: the pre-check counts and lists the works bookings with a stage demanded before the ERP, and none of them by measurement', async () => {
    expect(Number((await precheck(w, '4a'))[0]!.works_bookings_with_before_erp_stages)).toBe(4);
    const rows = await precheck(w, '4b');
    expect(rows.map((r) => [r.stage, r.old_bill, Number(r.demanded_paise), Number(r.received_paise), r.opening])).toEqual(
      expect.arrayContaining([
        ['On completion', 'B-9', 708_000, 708_000, 'posted'],
        ['On completion', 'B-10', 708_000, 708_000, 'posted'],
        ['Start of work', 'B-11', 708_000, 708_000, 'posted'],
        ['Start of work', 'B-12', 708_000, 708_000, 'posted'],
      ]),
    );
    expect(rows).toHaveLength(4);
    expect(Number((await precheck(w, '4c'))[0]!.measurement_with_before_erp_expect_0)).toBe(0);
  });
});

describe('C-1: the opening refuses a non-advance stage of a job billed by measurement', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  beforeAll(async () => {
    w = await newWorld();
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('On completion cannot be entered as demanded before the ERP while the job is billed by measurement', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const [proof] = await w.db.insert(dmsDocuments).values({ title: 'Old bill B-20 (fictional)', category: 'client', partyId: w.clientId, createdBy: w.owner.id }).returning({ id: dmsDocuments.id });
    const openingId = ok(await h.go(w.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: randomUUID() }), 201).opening.id as string;
    const now = ok(await h.go(w.accountant, 'GET', '/api/opening-balances/current'));
    const rows = [
      { partyId: w.clientId, projectId: j.booking.projectId, debitPaise: 708_000, creditPaise: 0, docNo: 'B-20', docDate: daysAgo(5), ref: { bookingId: j.booking.id, stageId: await h.stageId(j.booking.id, 'On completion'), kind: 'stage', demandedPaise: 708_000, receivedPaise: 0, proofDocumentId: proof!.id } },
    ];
    const res = refused(await h.go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/client_stages`, { rows, expectedRevision: now.opening.updatedAt }), 422, 'OPENING_STAGE_BY_MEASUREMENT');
    expect(res.message).toBe('Row 1: this job is billed by measurement, so only an advance stage can be entered as demanded before the ERP. Set the job to bill by stages first.');
    // The advance stage is taken.
    rows[0]!.ref.stageId = await h.stageId(j.booking.id, 'Start of work');
    ok(await h.go(w.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/client_stages`, { rows, expectedRevision: now.opening.updatedAt }));
  });
});

describe('the review fixes on one company with no opening', () => {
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

  it('C-1: an advance demanded in the ERP by stages nets once the job switches to measurement', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    ok(await h.mode(j.booking.id, 'stages'));
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work'));
    ok(await h.mode(j.booking.id, 'measurement'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const b = ok(await h.bill(j.booking.id), 201);
    expect(b).toMatchObject({ grossPaise: 1_200_000, advanceRecoveredPaise: 600_000, taxablePaise: 600_000 });
    await postInvoice(w, b.salesInvoiceId);
    expect((await h.account(j.booking.id)).current).toMatchObject({ beforeGstPaise: 1_200_000, billedTaxablePaise: 1_200_000, toBillPaise: 0 });
    expect(ok(await h.sign(j.booking.id, j.booking.projectId)).finalBill).toBeNull();
  });

  it('I-1: an extra by quantity demanded by stages holds the switch to measurement', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    const e = await agreedExtra(w, j.booking.id, { description: 'Floor tiles in the store room (fictional)', lines: [{ tradeRateId: tileRateId, description: 'Floor tiles laying', qty: '20' }] });
    const d = ok(await h.go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 201);
    await postInvoice(w, d.invoiceId);
    const res = refused(await h.mode(j.booking.id, 'measurement'), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toBe('Extra 1 is already demanded, so how this job is billed cannot change now. Cancel it first, then change the billing.');
    // By stages, the final bill does not bill the extra's 20 sq ft again.
    const lines = ok(await h.go(w.manager, 'GET', `/api/bookings/${j.booking.id}/job-lines`)) as Array<{ id: string; source: string }>;
    const tiles = lines.find((l) => l.source === 'extra')!;
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100'), { jobLineId: tiles.id, place: 'Store', length: '4', breadth: '5' }]);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_290_000, billedTaxablePaise: 90_000, toBillPaise: 1_200_000 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ grossPaise: 1_290_000, advanceRecoveredPaise: 90_000, taxablePaise: 1_200_000 });
  });

  it('I-2: signing bills an agreed lump-sum extra that was not demanded', async () => {
    const j = await signedJob(w);
    const e = await agreedExtra(w, j.booking.id, { description: 'Grill painting (fictional)', amountPaise: 500_000 });
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const rb = ok(await h.bill(j.booking.id, [{ jobLineId: j.lines[0]!.id, qty: '800' }]), 201);
    await postInvoice(w, rb.salesInvoiceId);
    expect((await h.account(j.booking.id)).current).toMatchObject({ beforeGstPaise: 1_700_000, billedTaxablePaise: 960_000, toBillPaise: 740_000 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.snapshot).toMatchObject({ toBillPaise: 740_000 });
    expect(signed.finalBill).toMatchObject({ grossPaise: 240_000, advanceRecoveredPaise: 0, taxablePaise: 240_000 });
    expect(signed.extraDemands).toEqual([expect.objectContaining({ extraId: e.id, extraNo: 1, taxablePaise: 500_000, invoiceStatus: 'draft' })]);
    const inv = ok(await h.go(w.accountant, 'GET', `/api/sales-invoices/${signed.extraDemands[0].invoiceId}`));
    expect(inv).toMatchObject({ invoiceDate: today, taxablePaise: 500_000, totalPaise: 590_000 });
    // Every agreed rupee once: the final bill and the extra's demand make up what was left to bill.
    expect(signed.finalBill.taxablePaise + signed.extraDemands[0].taxablePaise).toBe(740_000);
    // Signing made them as the manager: he submits, and a manager's document goes to the owner.
    for (const id of [signed.finalBill.salesInvoiceId, signed.extraDemands[0].invoiceId]) {
      for (const [user, action] of [[w.manager, 'submit'], [w.owner, 'verify'], [w.owner, 'approve']] as const) ok(await h.go(user, 'POST', `/api/sales-invoices/${id}/${action}`, {}));
    }
    const after = await h.account(j.booking.id);
    expect(after.current).toMatchObject({ billedTaxablePaise: 1_700_000, toBillPaise: 0, totalPaise: 2_006_000 });
    await h.receive(j.booking.id, 2_006_000);
    const paid = await h.account(j.booking.id);
    expect(paid.current.balancePaise).toBe(0);
    expect(paid.settled).toBe(true);
  });

  it('I-2: with an advance still to recover, the final bill recovers it and bills the extra too', async () => {
    const j = await signedJob(w);
    await h.demandStage(j.booking.id, await h.stageId(j.booking.id, 'Start of work'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const rb = ok(await h.bill(j.booking.id, [{ jobLineId: j.lines[0]!.id, qty: '500' }]), 201);
    expect(rb).toMatchObject({ grossPaise: 600_000, advanceRecoveredPaise: 300_000, taxablePaise: 300_000 });
    await postInvoice(w, rb.salesInvoiceId);
    await agreedExtra(w, j.booking.id, { description: 'Grill painting (fictional)', amountPaise: 500_000 });
    expect((await h.account(j.booking.id)).current).toMatchObject({ beforeGstPaise: 1_700_000, billedTaxablePaise: 900_000, toBillPaise: 800_000 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ grossPaise: 600_000, advanceRecoveredPaise: 300_000, taxablePaise: 300_000 });
    expect(signed.extraDemands).toEqual([expect.objectContaining({ taxablePaise: 500_000, invoiceStatus: 'draft' })]);
  });

  it('I-2: reopening discards the extra demand that signing raised, and signing again raises it again', async () => {
    const j = await signedJob(w);
    const e = await agreedExtra(w, j.booking.id, { description: 'Grill painting (fictional)', amountPaise: 500_000 });
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.extraDemands).toHaveLength(1);
    const reopened = ok(await h.go(w.owner, 'POST', `/api/bookings/${j.booking.id}/works-final-account/reopen`, { reason: 'Client found a wrong wall (fictional)' }));
    expect(reopened.extraDemands).toEqual([]);
    expect(ok(await h.go(w.accountant, 'GET', `/api/sales-invoices/${signed.extraDemands[0].invoiceId}`)).status).toBe('cancelled');
    const extras = ok(await h.go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/extras`)).extras as Array<{ id: string; invoiceStatus: string | null }>;
    expect(extras.find((x) => x.id === e.id)!.invoiceStatus).toBe('cancelled');
    const again = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(again.extraDemands).toEqual([expect.objectContaining({ extraId: e.id, invoiceStatus: 'draft' })]);
  });

  it('I-3: a job paid in full reads Settled when its invoices round to the rupee', async () => {
    const j = await worksJob(w, [{ trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '333', ratePaise: 1_250 }]);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '33.3')]);
    const rb = ok(await h.bill(j.booking.id), 201);
    expect(rb).toMatchObject({ taxablePaise: 416_250, invoiceTotalPaise: 491_200 });
    await postInvoice(w, rb.salesInvoiceId);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toBeNull();
    expect(signed.current).toMatchObject({ beforeGstPaise: 416_250, gstPaise: 74_926, roundOffPaise: 24, totalPaise: 491_200, toBillPaise: 0, balancePaise: 491_200 });
    await h.receive(j.booking.id, 491_200);
    const paid = await h.account(j.booking.id);
    expect(paid.current.balancePaise).toBe(0);
    expect(paid.settled).toBe(true);
    const row = (ok(await h.go(w.accountant, 'GET', '/api/works-jobs?status=all')) as Array<{ bookingId: string; status: string }>).find((r) => r.bookingId === j.booking.id);
    expect(row!.status).toBe('settled');
  });

  it('I-3: before signing, what is left to bill is counted as its invoice will round', async () => {
    const j = await worksJob(w, [{ trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1234.5', ratePaise: 1_250 }]);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '123.45')]);
    const fa = await h.account(j.booking.id);
    // ₹15,431.25 + CGST and SGST ₹1,388.81 each (₹1,388.8125) = ₹18,208.87, invoiced as ₹18,209.
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_543_125, toBillPaise: 1_543_125, totalPaise: 1_820_900, balancePaise: 1_820_900 });
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ taxablePaise: 1_543_125, invoiceTotalPaise: 1_820_900 });
  });

  it('M-2: the billing mode cannot change once the final account is signed', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    ok(await h.mode(j.booking.id, 'stages'));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.finalBill).toMatchObject({ invoiceStatus: 'draft' });
    const res = refused(await h.mode(j.booking.id, 'measurement'), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toBe('The final account by trade is signed, so how this job is billed cannot change now. The owner can reopen it while its final bill and credit notes are still drafts.');
  });

  it('M-3: an extra by quantity refuses a list rate that is no longer in use', async () => {
    const j = await signedJob(w);
    const [r] = await w.db
      .insert(tradeRates)
      .values({ trade: 'flooring_tiling', description: 'Old tile rate (fictional)', unit: 'sqft', costRatePaise: 3_000, sellRatePaise: 4_000, active: false, createdBy: w.owner.id, updatedBy: w.owner.id })
      .returning({ id: tradeRates.id });
    const res = refused(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/extras`, { description: 'Store room tiles (fictional)', lines: [{ tradeRateId: r!.id, description: 'Tiles', qty: '20' }] }), 422, 'TRADE_RATE_INACTIVE');
    expect(res.message).toBe('Line 1: this line of the trade rate list is no longer in use. Choose another line, or type the work.');
  });

  it('I-4: the pre-check lists a demanded extra by quantity on a job billed by stages, and an agreed lump sum not yet demanded', async () => {
    const j = await signedJob(w);
    ok(await h.mode(j.booking.id, 'stages'));
    const byQty = await agreedExtra(w, j.booking.id, { description: 'Store room tiles (fictional)', lines: [{ tradeRateId: tileRateId, description: 'Floor tiles laying', qty: '10' }] });
    const lump = await agreedExtra(w, j.booking.id, { description: 'Gate painting (fictional)', amountPaise: 250_000 });
    const bookingNo = (await h.detail(j.booking.id)).bookingNo as string;
    const mine = (rows: Array<Record<string, unknown>>) => rows.filter((r) => r.booking_no === bookingNo).map((r) => ('amount_paise' in r ? { ...r, amount_paise: Number(r.amount_paise) } : r));
    expect(mine(await precheck(w, '5'))).toEqual([]);
    expect(mine(await precheck(w, '6'))).toEqual([{ booking_no: bookingNo, extra_no: lump.extraNo, description: 'Gate painting (fictional)', amount_paise: 250_000 }]);
    const d = ok(await h.go(w.accountant, 'POST', `/api/booking-extras/${byQty.id}/demand`, { invoiceDate: today }), 201);
    await postInvoice(w, d.invoiceId);
    expect(mine(await precheck(w, '5'))).toEqual([{ booking_no: bookingNo, billing_mode: 'stages', extra_no: byQty.extraNo, demand: 'posted' }]);
    ok(await h.go(w.accountant, 'POST', `/api/booking-extras/${lump.id}/demand`, { invoiceDate: today }), 201);
    expect(mine(await precheck(w, '6'))).toEqual([]);
  });
});
