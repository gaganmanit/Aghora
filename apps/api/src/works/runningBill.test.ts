import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { journalEntries } from '../db/schema/accounting.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { attended, daysAgo, ok, PAINT_ONLY, postedOpening, postInvoice, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/** Pass 12, 2.2: the running bill, from what was measured, at the quoted rates. Fictional names and rates. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const bill = (bookingId: string, body: Record<string, unknown> = {}) => go(w.accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit', ...body });
const invoice = async (id: string) => ok(await go(w.accountant, 'GET', `/api/sales-invoices/${id}`));
const preview = async (bookingId: string, billDate = today) => ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}/running-bill/preview?billDate=${billDate}`));

/** Interior paint only, 1,000 sq ft at ₹12; `sqft` measured and verified (a wall `sqft / 10` ft long). */
async function measured(sqft: number) {
  const j = await worksJob(w, PAINT_ONLY);
  await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, String(sqft / 10))]);
  return j;
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('the running bill (2.2)', () => {
  it('quoted 1,000 sq ft at ₹12; 400 measured gives a bill of ₹4,800 plus GST', async () => {
    const j = await measured(400);
    const b = ok(await bill(j.booking.id), 201);
    expect(b).toMatchObject({ billNo: 1, kind: 'running', grossPaise: 480_000, advanceRecoveredPaise: 0, taxablePaise: 480_000 });
    const inv = await invoice(b.salesInvoiceId);
    expect(inv).toMatchObject({ status: 'draft', taxablePaise: 480_000, cgstPaise: 43_200, sgstPaise: 43_200, notes: `Running bill 1 under ${j.booking.bookingNo}` });
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0]).toMatchObject({ taxablePaise: 480_000, gstBps: 1800 });
    expect(inv.lines[0].description).toMatch(/^Painting: Interior paint, 400 sq ft at ₹12\.00 \(measured to \d{1,2} [A-Z][a-z]{2} \d{4}\)$/);
  });

  it('650 measured later gives ₹3,000 only', async () => {
    const j = await measured(400);
    ok(await bill(j.booking.id), 201);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '25', 'Bedroom 1')]);
    const second = ok(await bill(j.booking.id), 201);
    expect(second).toMatchObject({ billNo: 2, grossPaise: 300_000, taxablePaise: 300_000 });
    expect(second.lines).toEqual([expect.objectContaining({ jobLineId: j.lines[0]!.id, qty: '250.000', ratePaise: 1_200, amountPaise: 300_000 })]);
  });

  it('no quantity can be billed twice', async () => {
    const j = await measured(400);
    ok(await bill(j.booking.id), 201);
    refused(await bill(j.booking.id), 422, 'NOTHING_TO_BILL');
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '10', 'Bedroom 2')]);
    const res = refused(await bill(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, qty: '110' }] }), 422, 'WORKS_BILL_MORE_THAN_MEASURED');
    expect(res.message).toContain('Interior paint');
    expect(res.message).toContain('100');
  });

  it('the preview lists measured, billed and available, and writes nothing', async () => {
    const j = await measured(400);
    ok(await bill(j.booking.id, { lines: [{ jobLineId: j.lines[0]!.id, qty: '150' }] }), 201);
    const p = await preview(j.booking.id);
    expect(p.lines[0]).toMatchObject({ agreedQty: '1000.000', measuredQty: '400.000', billedQty: '150.000', availableQty: '250.000', overQty: '0.000', ratePaise: 1_200, amountPaise: 300_000 });
    expect(p).toMatchObject({ billNo: 2, grossPaise: 300_000, taxablePaise: 300_000, gstPaise: 54_000 });
    expect(p.sheets).toEqual([expect.objectContaining({ signed: false })]);
    expect((await preview(j.booking.id)).billNo).toBe(2);
  });

  it('cancelling the invoice frees its quantity', async () => {
    const j = await measured(400);
    const first = ok(await bill(j.booking.id), 201);
    ok(await go(w.accountant, 'POST', `/api/sales-invoices/${first.salesInvoiceId}/discard`, {}));
    expect((await preview(j.booking.id)).lines[0]).toMatchObject({ billedQty: '0.000', availableQty: '400.000' });
    const again = ok(await bill(j.booking.id), 201);
    expect(again).toMatchObject({ billNo: 2, grossPaise: 480_000 });
  });

  it('more than agreed is not billed', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '105')], today, 'Client asked for the porch wall too');
    const p = await preview(j.booking.id);
    expect(p.lines[0]).toMatchObject({ measuredQty: '1050.000', availableQty: '1000.000', overQty: '50.000' });
    const b = ok(await bill(j.booking.id), 201);
    expect(b.lines[0]).toMatchObject({ qty: '1000.000', amountPaise: 1_200_000 });
  });

  it('a 50% start-of-work advance is recovered in proportion', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await attended(w, j.booking.projectId, daysAgo(1));
    const start = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages.find((s: { name: string }) => s.name === 'Start of work');
    const adv = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${start.id}/demand`, { invoiceDate: today }), 201);
    await postInvoice(w, adv.invoiceId);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40')]);
    const b = ok(await bill(j.booking.id), 201);
    expect(b).toMatchObject({ grossPaise: 480_000, advanceRecoveredPaise: 240_000, taxablePaise: 240_000 });
    const inv = await invoice(b.salesInvoiceId);
    expect(inv.taxablePaise).toBe(240_000);
    expect(inv.lines[0].description).toContain(', less ₹2,400.00 billed in advance');
    // The rest of the work recovers the rest of the advance, never more.
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '60', 'Bedroom 1')]);
    const last = ok(await bill(j.booking.id), 201);
    expect(last).toMatchObject({ grossPaise: 720_000, advanceRecoveredPaise: 360_000, taxablePaise: 360_000 });
  });

  it('an advance that covers the whole bill raises nothing', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    const stages = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ id: string }>;
    for (const s of stages) ok(await go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/stages/${s.id}/works-trigger`, { trigger: 'on_booking' }));
    for (const s of stages) await postInvoice(w, ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${s.id}/demand`, { invoiceDate: today }), 201).invoiceId);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'measurement' }));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40')]);
    refused(await bill(j.booking.id), 422, 'WORKS_BILL_COVERED_BY_ADVANCE');
  });

  it('an unsigned sheet needs a reason', async () => {
    const j = await measured(400);
    refused(await bill(j.booking.id, { unsignedReason: undefined }), 422, 'WORKS_BILL_UNSIGNED_REASON');
    refused(await bill(j.booking.id, { unsignedReason: 'no' }), 422, 'WORKS_BILL_UNSIGNED_REASON');
    const b = ok(await bill(j.booking.id, { unsignedReason: 'Client away, signs next visit' }), 201);
    expect(b.unsignedReason).toBe('Client away, signs next visit');
  });

  it('by stages, no running bill', async () => {
    const j = await measured(400);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    refused(await bill(j.booking.id), 409, 'BOOKING_BILLED_BY_STAGES');
  });

  it('the invoice cannot be edited', async () => {
    const j = await measured(400);
    const b = ok(await bill(j.booking.id), 201);
    refused(await go(w.accountant, 'PATCH', `/api/sales-invoices/${b.salesInvoiceId}`, { notes: 'Changed by hand' }), 409, 'INVOICE_FROM_WORKS_BILL');
  });

  it('a billed sheet cannot be cancelled', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const sheet = await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40')]);
    const b = ok(await bill(j.booking.id), 201);
    refused(await go(w.owner, 'POST', `/api/job-measurements/${sheet.id}/cancel`, { comment: 'Measured the wrong wall' }), 409, 'JOB_MEASUREMENT_BILLED');
    // Once the invoice is discarded, the sheet bills nothing and may be cancelled.
    ok(await go(w.accountant, 'POST', `/api/sales-invoices/${b.salesInvoiceId}/discard`, {}));
    ok(await go(w.owner, 'POST', `/api/job-measurements/${sheet.id}/cancel`, { comment: 'Measured the wrong wall' }));
  });

  it('retry returns the first bill', async () => {
    const j = await measured(400);
    const requestId = randomUUID();
    const first = ok(await bill(j.booking.id, { requestId }), 201);
    const again = ok(await bill(j.booking.id, { requestId }), 200);
    expect(again.id).toBe(first.id);
    expect((await preview(j.booking.id)).lines[0].billedQty).toBe('400.000');
  });

  it('a changed retry is refused', async () => {
    const j = await measured(400);
    const requestId = randomUUID();
    ok(await bill(j.booking.id, { requestId, lines: [{ jobLineId: j.lines[0]!.id, qty: '100' }] }), 201);
    refused(await bill(j.booking.id, { requestId, lines: [{ jobLineId: j.lines[0]!.id, qty: '200' }] }), 409, 'WORKS_BILL_REQUEST_CHANGED');
  });

  it('approving the invoice posts once through postEntry', async () => {
    const j = await measured(400);
    const b = ok(await bill(j.booking.id), 201);
    await postInvoice(w, b.salesInvoiceId);
    const entries = await w.db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.sourceType, 'sales_invoice'), eq(journalEntries.sourceId, b.salesInvoiceId)));
    expect(entries).toHaveLength(1);
    const booking = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`));
    expect(booking.money.demandedPaise).toBe(566_400);
    expect(booking.worksBills).toEqual([expect.objectContaining({ billNo: 1, invoiceStatus: 'posted', taxablePaise: 480_000 })]);
  });

  it('a supervisor cannot raise or preview a bill', async () => {
    const j = await measured(400);
    refused(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/running-bill/preview?billDate=${today}`), 403, 'FORBIDDEN');
    refused(await go(w.supervisor, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID() }), 403, 'FORBIDDEN');
  });

  // Last: a posted opening refuses every posting before its day for the rest of this file.
  it('a bill dated before the opening is refused', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40')], daysAgo(2));
    await postedOpening(w, today);
    const res = refused(await bill(j.booking.id, { billDate: daysAgo(1) }), 422, 'BEFORE_OPENING');
    expect(res.message).toMatch(/^The books start on /);
  });
});
