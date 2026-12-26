import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { bookings, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, PAINT_TILES, refused, verifiedSheet, wall, worksJob as converted } from '../test/worksBills.js';

/** Pass 12, 3.1: extra work by quantity at list rate. Fictional names and rates. */
let w: VoucherWorld;
let tileRateId: string;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const bill = (bookingId: string) => go(w.accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' });

async function clientReply(partyId: string) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

async function agree(extraId: string) {
  return ok(await go(w.manager, 'POST', `/api/booking-extras/${extraId}/agree`, { note: 'Client replied YES (fictional)', documentId: await clientReply(w.clientId) }));
}

const tiles20 = () => ({ tradeRateId: tileRateId, description: 'Vitrified tile flooring', qty: '20' });
const addExtra = (bookingId: string, lines: unknown[], extra: Record<string, unknown> = {}) =>
  go(w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Extra flooring in the store room', lines, ...extra });
const jobLines = async (bookingId: string) => ok(await go(w.manager, 'GET', `/api/bookings/${bookingId}/job-lines`)) as Array<{ id: string; lineNo: number; source: string; qty: string; agreedQty: string; ratePaise: number; description: string }>;

/** A converted works job whose agreement is signed (extras come after the agreement). */
async function worksJob(world: VoucherWorld, lines: unknown[]) {
  const j = await converted(world, lines);
  await world.db.update(bookings).set({ stage: 'booked', agreementDate: today }).where(eq(bookings.id, j.booking.id));
  return j;
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  const [r] = await w.db
    .insert(tradeRates)
    .values({ trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', costRatePaise: 3_000, sellRatePaise: 4_500, sac: '995454', gstBps: 1800, createdBy: w.owner.id, updatedBy: w.owner.id })
    .returning({ id: tradeRates.id });
  tileRateId = r!.id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('extra work by quantity (3.1)', () => {
  it("20 sq ft of flooring at list rate: the client's sheet shows unit, quantity and rate", async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    expect(e.amountPaise).toBe(90_000);
    expect(e.lines).toEqual([expect.objectContaining({ lineNo: 1, trade: 'flooring_tiling', unit: 'sqft', qty: '20.000', ratePaise: 4_500, listRatePaise: 4_500, amountPaise: 90_000, sac: '995454', gstBps: 1800 })]);
    const share = ok(await go(w.accountant, 'GET', `/api/booking-extras/${e.id}/share-text`));
    expect(share.text).toContain('1. Vitrified tile flooring: 20 sq ft at ₹45 = ₹900');
    expect(share.text).toContain('Extra cost ₹900 + GST');
    expect(share.text).not.toMatch(/cost rate|margin|₹30\b/i);
  });

  it('after agreement it is measured and billed like a quoted line', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    await agree(e.id);
    const lines = await jobLines(j.booking.id);
    expect(lines).toHaveLength(3);
    const added = lines[2]!;
    expect(added).toMatchObject({ lineNo: 3, source: 'extra', qty: '20.000', agreedQty: '20.000', ratePaise: 4_500 });
    await verifiedSheet(w, j.booking.id, [wall(added.id, '2', 'Store room')]);
    const b = ok(await bill(j.booking.id), 201);
    expect(b.lines).toEqual([expect.objectContaining({ jobLineId: added.id, qty: '20.000', ratePaise: 4_500, amountPaise: 90_000 })]);
  });

  it('an excess measured on a line and agreed as an extra is billed once', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const paint = j.lines[0]!;
    // 1,020 sq ft measured against 1,000 agreed: the verifier accepts it with a reason.
    await verifiedSheet(w, j.booking.id, [wall(paint.id, '102', 'Whole house')], today, 'Measured with the client; extra to follow');
    const first = ok(await bill(j.booking.id), 201);
    expect(first.lines).toEqual([expect.objectContaining({ jobLineId: paint.id, qty: '1000.000' })]);
    // Add extra for the excess: 20 sq ft at the line's quoted rate, as a typed line of its trade.
    const e = ok(await addExtra(j.booking.id, [{ trade: 'painting', unit: 'sqft', description: 'Interior paint (excess over the quotation)', qty: '20', ratePaise: 1_200 }]), 201);
    await agree(e.id);
    const added = (await jobLines(j.booking.id)).find((l) => l.source === 'extra')!;
    await verifiedSheet(w, j.booking.id, [wall(added.id, '2', 'Whole house')]);
    const second = ok(await bill(j.booking.id), 201);
    expect(second.lines).toEqual([expect.objectContaining({ jobLineId: added.id, qty: '20.000', amountPaise: 24_000 })]);
    refused(await bill(j.booking.id), 422, 'NOTHING_TO_BILL');
    const fa = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/works-final-account`));
    const finalQty = (fa.lines as Array<{ jobLineId: string; finalQty: string }>).filter((l) => l.jobLineId === paint.id || l.jobLineId === added.id).map((l) => Number(l.finalQty));
    expect(finalQty.reduce((s, q) => s + q, 0)).toBe(1020);
    expect(fa.current.extrasPaise).toBe(0);
  });

  it("a reduction of 50 lowers the line's agreed quantity", async () => {
    const j = await worksJob(w, PAINT_TILES);
    const paint = j.lines[0]!;
    const e = ok(await addExtra(j.booking.id, [tiles20(), { reducesJobLineId: paint.id, description: 'Less painting in the store room', qty: '50' }]), 201);
    expect(e.amountPaise).toBe(90_000 - 60_000);
    expect(e.lines[1]).toMatchObject({ reducesJobLineId: paint.id, trade: 'painting', unit: 'sqft', qty: '-50.000', ratePaise: 1_200, amountPaise: -60_000 });
    await agree(e.id);
    const lines = await jobLines(j.booking.id);
    expect(lines[0]).toMatchObject({ qty: '1000.000', agreedQty: '950.000' });
    expect(lines).toHaveLength(3);
  });

  it('a lump-sum extra and an extra by quantity with a reduction on one job: the final account counts each once (4.10)', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const paint = j.lines[0]!;
    // ₹500 lump sum, with no lines.
    const lump = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/extras`, { description: 'Puja room shelf (fictional)', amountPaise: 50_000 }), 201);
    await agree(lump.id);
    // 20 sq ft of tiles (₹900) less 50 sq ft of painting (₹600): ₹300 net, carried by the job's lines.
    const byQty = ok(await addExtra(j.booking.id, [tiles20(), { reducesJobLineId: paint.id, description: 'Less painting in the store room', qty: '50' }]), 201);
    await agree(byQty.id);
    const fa = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/works-final-account`));
    // Only the lump sum is an extra without lines; the tiles and the reduction are in the lines.
    expect(fa.current.extrasPaise).toBe(50_000);
  });

  it('a reduction below what is billed is refused', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const paint = j.lines[0]!;
    await verifiedSheet(w, j.booking.id, [wall(paint.id, '98')]);
    ok(await bill(j.booking.id), 201);
    const res = refused(await addExtra(j.booking.id, [tiles20(), { reducesJobLineId: paint.id, description: 'Less painting', qty: '50' }]), 422, 'EXTRA_REDUCES_BELOW_DONE');
    expect(res.message).toContain('980');
  });

  it('an extra that only reduces is refused', async () => {
    const j = await worksJob(w, PAINT_TILES);
    refused(await addExtra(j.booking.id, [{ reducesJobLineId: j.lines[0]!.id, description: 'Less painting', qty: '50' }]), 422, 'EXTRA_NOT_ABOVE_ZERO');
  });

  it('a reduction of a line not on the job is refused', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const other = await worksJob(w, PAINT_TILES);
    refused(await addExtra(j.booking.id, [tiles20(), { reducesJobLineId: other.lines[0]!.id, description: 'Less painting', qty: '5' }]), 422, 'EXTRA_REDUCES_UNKNOWN_LINE');
  });

  it('lines and a lump sum together are refused', async () => {
    const j = await worksJob(w, PAINT_TILES);
    refused(await addExtra(j.booking.id, [tiles20()], { amountPaise: 90_000 }), 422, 'EXTRA_AMOUNT_FROM_LINES');
  });

  it('by measurement, the extra is not demanded on its own', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    await agree(e.id);
    refused(await go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 409, 'EXTRA_BILLED_BY_MEASUREMENT');
  });

  it('by stages, the extra is demanded as one line of its total', async () => {
    const j = await worksJob(w, PAINT_TILES);
    ok(await go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    await agree(e.id);
    const d = ok(await go(w.accountant, 'POST', `/api/booking-extras/${e.id}/demand`, { invoiceDate: today }), 201);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${d.invoiceId}`));
    expect(inv.lines).toEqual([expect.objectContaining({ taxablePaise: 90_000 })]);
  });

  it('the list is unchanged after an edited rate', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [{ ...tiles20(), ratePaise: 5_000 }]), 201);
    expect(e.lines[0]).toMatchObject({ ratePaise: 5_000, listRatePaise: 4_500, amountPaise: 100_000 });
    const [list] = await w.db.select().from(tradeRates).where(eq(tradeRates.id, tileRateId));
    expect(list).toMatchObject({ sellRatePaise: 4_500, costRatePaise: 3_000 });
  });

  it('a measured extra cannot be withdrawn', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    await agree(e.id);
    const added = (await jobLines(j.booking.id)).find((l) => l.source === 'extra')!;
    await verifiedSheet(w, j.booking.id, [wall(added.id, '2')]);
    refused(await go(w.accountant, 'POST', `/api/booking-extras/${e.id}/withdraw`, { reason: 'Client changed his mind' }), 409, 'EXTRA_LINES_MEASURED');
  });

  it('a withdrawn agreed extra takes its lines off the job', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const paint = j.lines[0]!;
    const e = ok(await addExtra(j.booking.id, [tiles20(), { reducesJobLineId: paint.id, description: 'Less painting', qty: '50' }]), 201);
    await agree(e.id);
    ok(await go(w.accountant, 'POST', `/api/booking-extras/${e.id}/withdraw`, { reason: 'Client changed his mind' }));
    const lines = await jobLines(j.booking.id);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ agreedQty: '1000.000' });
  });

  it('the accountant sees no cost on the extra', async () => {
    const j = await worksJob(w, PAINT_TILES);
    const e = ok(await addExtra(j.booking.id, [tiles20()]), 201);
    expect(JSON.stringify(e)).not.toContain('costRatePaise');
    const asAccountant = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/extras`));
    expect(JSON.stringify(asAccountant)).not.toMatch(/costRatePaise|marginPaise/);
    const asManager = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/extras`));
    expect(asManager.extras[0].lines[0]).toMatchObject({ costRatePaise: 3_000 });
    expect(asManager.extras[0]).toMatchObject({ costPaise: 60_000, marginPaise: 30_000 });
    const booking = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`));
    expect(booking.extras[0].lines[0]).toMatchObject({ qty: '20.000', ratePaise: 4_500 });
    expect(JSON.stringify(booking.extras)).not.toContain('costRatePaise');
  });
});
