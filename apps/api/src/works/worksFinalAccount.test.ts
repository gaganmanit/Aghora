import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { daysAgo, ok, PAINT_ONLY, postInvoice, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/**
 * Pass 12, 2.4 (research B2; Pass 11 review I-1): the final account by trade. Interior paint only,
 * 1,000 sq ft at ₹12 (₹12,000 before GST at 18%). Fictional names, rates and papers.
 */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const account = async (bookingId: string) => ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}/works-final-account`));
const save = (bookingId: string, body: unknown, user: Signed = w.accountant) => go(user, 'PUT', `/api/bookings/${bookingId}/works-final-account`, body);
const sign = (bookingId: string, signedDocumentId: string, signedOn = today, user: Signed = w.manager) => go(user, 'POST', `/api/bookings/${bookingId}/works-final-account/sign`, { signedDocumentId, signedOn });
const reopen = (bookingId: string, user: Signed = w.owner) => go(user, 'POST', `/api/bookings/${bookingId}/works-final-account/reopen`, { reason: 'Client found a wrong wall (fictional)' });

async function paper(projectId: string) {
  const [doc] = await w.db
    .insert(dmsDocuments)
    .values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w.manager.id })
    .returning({ id: dmsDocuments.id });
  return doc!.id;
}

/** A works job billed by stages: both stages (₹6,000 each) demanded and posted, then `sqft` measured and verified. */
async function stageBilled(sqft: number) {
  const j = await worksJob(w, PAINT_ONLY);
  ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
  const stages = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ id: string; name: string }>;
  for (const s of stages) {
    ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${s.id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
  }
  const demanded = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ name: string; invoiceId: string }>;
  for (const s of demanded) await postInvoice(w, s.invoiceId);
  await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, String(sqft / 10))]);
  return { ...j, stageInvoices: demanded.map((s) => s.invoiceId) };
}

async function receive(bookingId: string, amountPaise: number) {
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}

async function postCreditNote(id: string) {
  ok(await go(w.manager, 'POST', `/api/sales-credit-notes/${id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/sales-credit-notes/${id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/sales-credit-notes/${id}/approve`, {}));
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the final account by trade (2.4)', () => {
  it('1,000 quoted, 920 measured, 1,000 billed by stage gives a credit note draft for 80 units', async () => {
    const j = await stageBilled(920);
    const fa = await account(j.booking.id);
    expect(fa.status).toBe('draft');
    expect(fa.lines).toEqual([expect.objectContaining({ jobLineId: j.lines[0]!.id, trade: 'painting', agreedQty: '1000.000', measuredQty: '920.000', finalQty: '920.000', ratePaise: 1_200, amountPaise: 1_104_000 })]);
    expect(fa.current).toMatchObject({ linesValuePaise: 1_104_000, beforeGstPaise: 1_104_000, gstPaise: 198_720, totalPaise: 1_302_720, billedTaxablePaise: 1_200_000, billedPaise: 1_416_000, toBillPaise: -96_000, receivedPaise: 0, balancePaise: 1_302_720 });
    const signed = ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    expect(signed.status).toBe('signed');
    expect(signed.finalBill).toBeNull();
    expect(signed.creditNotes).toHaveLength(1);
    const note = ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${signed.creditNotes[0].id}`));
    expect(note).toMatchObject({ status: 'draft', taxablePaise: 96_000, cgstPaise: 8_640, sgstPaise: 8_640, totalPaise: 113_280, invoiceId: j.stageInvoices[j.stageInvoices.length - 1] });
    expect(note.reason).toBe(`Final account of ${j.booking.bookingNo}: work billed above the final measurement`);
    expect(signed.snapshot).toMatchObject({ toBillPaise: -96_000, totalPaise: 1_302_720 });
  });

  it('the booking reads settled only when the balance is zero', async () => {
    const j = await stageBilled(920);
    const signed = ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    expect(signed.settled).toBe(false);
    await receive(j.booking.id, 1_302_720);
    expect((await account(j.booking.id)).settled).toBe(false);
    await postCreditNote(signed.creditNotes[0].id);
    const after = await account(j.booking.id);
    expect(after.current).toMatchObject({ billedTaxablePaise: 1_104_000, toBillPaise: 0, balancePaise: 0 });
    expect(after.settled).toBe(true);
  });

  it('more work than billed raises a final bill draft', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const running = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit', lines: [{ jobLineId: j.lines[0]!.id, qty: '800' }] }), 201);
    await postInvoice(w, running.salesInvoiceId);
    expect((await account(j.booking.id)).current).toMatchObject({ billedTaxablePaise: 960_000, toBillPaise: 240_000 });
    const signed = ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    expect(signed.creditNotes).toEqual([]);
    expect(signed.finalBill).toMatchObject({ kind: 'final', billNo: 2, grossPaise: 240_000, taxablePaise: 240_000, invoiceStatus: 'draft' });
    expect(signed.finalBill.lines).toEqual([expect.objectContaining({ jobLineId: j.lines[0]!.id, qty: '200.000', ratePaise: 1_200, amountPaise: 240_000 })]);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${signed.finalBill.salesInvoiceId}`));
    expect(inv).toMatchObject({ status: 'draft', notes: `Final bill under ${j.booking.bookingNo}` });
    expect(inv.lines[0].description).toMatch(/^Painting: Interior paint, 200 sq ft at ₹12\.00 \(final account signed \d{1,2} [A-Z][a-z]{2} \d{4}\)$/);
    // Signed, no more running bills.
    refused(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID() }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
  });

  it('a final quantity above agreed is refused', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const res = refused(await save(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, finalQty: '1001' }] }), 422, 'FINAL_QTY_ABOVE_AGREED');
    expect(res.message).toBe('Line 1 (Interior paint): the final quantity is above the agreed one. Add an extra for the excess first.');
    const saved = ok(await save(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, finalQty: '950', note: 'Two windows left out (fictional)' }] }));
    expect(saved.lines[0]).toMatchObject({ finalQty: '950.000', note: 'Two windows left out (fictional)' });
    // A stale save is refused with a recovery.
    const stale = refused(await save(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, finalQty: '940' }], expectedUpdatedAt: '2026-01-01T00:00:00.000Z' }), 409, 'WORKS_FINAL_ACCOUNT_CHANGED');
    expect(stale.message).toContain('Check the final quantities first.');
    ok(await save(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, finalQty: '940' }], expectedUpdatedAt: saved.updatedAt }));
  });

  it('a signed account cannot be saved', async () => {
    const j = await stageBilled(920);
    const signed = ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    refused(await save(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, finalQty: '900' }] }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    refused(await sign(j.booking.id, await paper(j.booking.projectId)), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');

    // reopen while the credit note is a draft
    refused(await reopen(j.booking.id, w.manager), 403, 'FORBIDDEN');
    const reopened = ok(await reopen(j.booking.id));
    expect(reopened).toMatchObject({ status: 'draft', creditNotes: [] });
    expect(ok(await go(w.accountant, 'GET', `/api/sales-credit-notes/${signed.creditNotes[0].id}`)).status).toBe('cancelled');

    // after it is posted, 409 WORKS_FINAL_ACCOUNT_IN_USE
    const again = ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    await postCreditNote(again.creditNotes[0].id);
    refused(await reopen(j.booking.id), 409, 'WORKS_FINAL_ACCOUNT_IN_USE');
  });

  it('handover readiness reads the final account by trade', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const moneyGate = async () => {
      const read = ok(await go(w.owner, 'GET', `/api/dashboard/handover-readiness?projectId=${j.booking.projectId}`));
      const house = read.projects.flatMap((p: { houses: Array<{ bookingId: string; gates: Array<{ id: string; detail: string }> }> }) => p.houses).find((h: { bookingId: string }) => h.bookingId === j.booking.id);
      return house.gates.find((g: { id: string }) => g.id === 'client_money').detail as string;
    };
    expect(await moneyGate()).toMatch(/\. Final account by trade: not signed$/);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    ok(await sign(j.booking.id, await paper(j.booking.projectId)));
    expect(await moneyGate()).toMatch(/\. Final account by trade: signed$/);
  });

  it('a draft bill on the booking holds the signing', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '50')]);
    ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' }), 201);
    const res = refused(await sign(j.booking.id, await paper(j.booking.projectId)), 409, 'WORKS_FINAL_ACCOUNT_DRAFTS_OPEN');
    expect(res.message).toContain('Running bill 1');
  });

  it('the area final account still refuses a works booking, with the new sentence', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const res = refused(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/final-account`), 409, 'FINAL_ACCOUNT_BY_TRADE_LATER');
    expect(res.message).toBe('A trade works booking has its own final account by trade. Open it from the booking.');
  });

  it('a supervisor gets 403', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    refused(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/works-final-account`), 403, 'FORBIDDEN');
    refused(await save(j.booking.id, { lines: [] }, w.supervisor), 403, 'FORBIDDEN');
    refused(await sign(j.booking.id, await paper(j.booking.projectId), today, w.supervisor), 403, 'FORBIDDEN');
    refused(await sign(j.booking.id, await paper(j.booking.projectId), today, w.accountant), 403, 'FORBIDDEN');
  });

  it('a turnkey booking has no final account by trade', async () => {
    const { bookedTurnkey } = await import('../test/worksJobs.js');
    const { booking } = await bookedTurnkey(w, 'Mr C. Rao (fictional)', '9826031111');
    refused(await go(w.accountant, 'GET', `/api/bookings/${booking.id}/works-final-account`), 422, 'JOB_NOT_WORKS');
  });
});

describe('the final account by trade and the opening (2.4)', () => {
  let v: VoucherWorld;
  let job: Awaited<ReturnType<typeof worksJob>>;
  beforeAll(async () => {
    v = await voucherWorld();
    await setSetting(v.db, 'company.gstin', COMPANY_GSTIN);
    job = await worksJob(v, PAINT_ONLY);
    const [proof] = await v.db.insert(dmsDocuments).values({ title: 'Old receipt R-9 (fictional)', category: 'client', partyId: v.clientId, createdBy: v.owner.id }).returning({ id: dmsDocuments.id });
    const openingId = ok(await call(v.app, v.accountant, 'POST', '/api/opening-balances', { asOf: today, requestId: randomUUID() }), 201).opening.id as string;
    const put = async (section: string, rows: unknown[]) => {
      const now = ok(await call(v.app, v.accountant, 'GET', '/api/opening-balances/current'));
      ok(await call(v.app, v.accountant, 'PUT', `/api/opening-balances/${openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt }));
    };
    // Before the ERP: a ₹5,000 advance taken in cash.
    await put('client_stages', [{ partyId: v.clientId, projectId: job.booking.projectId, debitPaise: 0, creditPaise: 500_000, docNo: 'T-9', docDate: daysAgo(10), ref: { bookingId: job.booking.id, stageId: null, kind: 'advance', demandedPaise: 0, receivedPaise: 500_000, proofDocumentId: proof!.id } }]);
    await put('cash_bank', [{ accountId: v.A['1110'], debitPaise: 500_000 }]);
    for (const [user, action] of [[v.accountant, 'submit'], [v.manager, 'verify'], [v.owner, 'approve']] as const) {
      ok(await call(v.app, user, 'POST', `/api/opening-balances/${openingId}/${action}`));
    }
  }, 120_000);
  afterAll(async () => {
    await v?.ctx.close();
  });

  it('money received before the ERP counts as received', async () => {
    const fa = ok(await call(v.app, v.accountant, 'GET', `/api/bookings/${job.booking.id}/works-final-account`));
    expect(fa.current).toMatchObject({ receivedPaise: 500_000, receivedBeforeErpPaise: 500_000 });
    expect(fa.current.beforeErpOpeningNo).toMatch(/^OB\//);
  });

  it('signing dated before the opening is refused', async () => {
    await verifiedSheet(v, job.booking.id, [wall(job.lines[0]!.id, '100')]);
    const [doc] = await v.db.insert(dmsDocuments).values({ title: 'Final account signed (fictional)', category: 'project', projectId: job.booking.projectId, createdBy: v.owner.id }).returning({ id: dmsDocuments.id });
    refused(await call(v.app, v.manager, 'POST', `/api/bookings/${job.booking.id}/works-final-account/sign`, { signedDocumentId: doc!.id, signedOn: daysAgo(1) }), 422, 'BEFORE_OPENING');
  });
});
