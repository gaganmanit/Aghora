import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { attended, daysAgo, ok, PAINT_TILES, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';
import { bookedTurnkey } from '../test/worksJobs.js';

/** Pass 12, 2.1: works stages read from the site's records, and how the job is billed. Fictional names. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const detail = async (id: string) => ok(await go(w.accountant, 'GET', `/api/bookings/${id}`));
const stage = (b: { stages: Array<{ name: string }> }, name: string) => b.stages.find((s) => s.name === name) as any;
const demand = (bookingId: string, stageId: string, extra: Record<string, unknown> = {}) => go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: today, ...extra });
const ready = async (bookingId: string) => (ok(await go(w.accountant, 'GET', '/api/sales/ready-to-demand')) as Array<{ bookingId: string; stageName: string; siteDoneOn: string }>).filter((r) => r.bookingId === bookingId);

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('works stages from the site records (2.1)', () => {
  it('converting sets the triggers by name and bills by measurement', async () => {
    const j = await worksJob(w);
    const b = await detail(j.booking.id);
    expect(stage(b, 'Start of work').worksTrigger).toBe('start_of_work');
    expect(stage(b, 'On completion').worksTrigger).toBe('all_measured');
    expect(b.billing).toMatchObject({ mode: 'measurement' });
  });

  it('Start of work becomes ready after the first attendance, with no early reason', async () => {
    const j = await worksJob(w);
    const start = stage(await detail(j.booking.id), 'Start of work');
    expect(start.siteDone).toBeNull();
    expect(await ready(j.booking.id)).toEqual([]);
    refused(await demand(j.booking.id, start.id), 422, 'STAGE_NOT_DONE_ON_SITE');
    await attended(w, j.booking.projectId, daysAgo(1));
    expect(stage(await detail(j.booking.id), 'Start of work').siteDone).toEqual({ source: 'attendance', date: daysAgo(1) });
    expect((await ready(j.booking.id)).map((r) => [r.stageName, r.siteDoneOn])).toEqual([['Start of work', daysAgo(1)]]);
    ok(await demand(j.booking.id, start.id), 201);
  });

  it('a first verified measurement also starts the work', async () => {
    const j = await worksJob(w);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '30')], daysAgo(2));
    expect(stage(await detail(j.booking.id), 'Start of work').siteDone).toEqual({ source: 'measurement', date: daysAgo(2) });
    expect((await ready(j.booking.id)).map((r) => r.stageName)).toEqual(['Start of work']);
  });

  it('On completion stays early while any line is short, and is ready on the day the last line is measured', async () => {
    const j = await worksJob(w);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    const done = stage(await detail(j.booking.id), 'On completion');
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')], daysAgo(3));
    refused(await demand(j.booking.id, done.id), 422, 'STAGE_NOT_DONE_ON_SITE');
    expect((await ready(j.booking.id)).map((r) => r.stageName)).toEqual(['Start of work']);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[1]!.id, '60')], daysAgo(1));
    expect(stage(await detail(j.booking.id), 'On completion').siteDone).toEqual({ source: 'measurement', date: daysAgo(1) });
    expect((await ready(j.booking.id)).map((r) => [r.stageName, r.siteDoneOn])).toEqual([['Start of work', daysAgo(3)], ['On completion', daysAgo(1)]]);
    ok(await demand(j.booking.id, done.id), 201);
  });

  it('a turnkey booking is unchanged', async () => {
    const { booking } = await bookedTurnkey(w, 'Mr R. Verma (fictional)', '9826029901');
    await attended(w, booking.projectId);
    const b = await detail(booking.id);
    expect(b.billing).toBeNull();
    expect(stage(b, 'Advance')).toMatchObject({ worksTrigger: null, siteDone: null });
    refused(await demand(booking.id, stage(b, 'Advance').id), 422, 'STAGE_NOT_DONE_ON_SITE');
    refused(await go(w.manager, 'PUT', `/api/bookings/${booking.id}/billing-mode`, { mode: 'measurement' }), 422, 'JOB_NOT_WORKS');
  });

  it('by measurement, On completion cannot be demanded', async () => {
    const j = await worksJob(w);
    const done = stage(await detail(j.booking.id), 'On completion');
    refused(await demand(j.booking.id, done.id, { earlyReason: 'Client asked for the bill now' }), 409, 'STAGE_BILLED_BY_MEASUREMENT');
  });

  it('a booking made before this pass reads by stages', async () => {
    const j = await worksJob(w);
    // As a works booking converted before Pass 12: no mode and no triggers.
    await w.db.update(bookings).set({ billingMode: null }).where(eq(bookings.id, j.booking.id));
    await w.db.update(bookingStages).set({ worksTrigger: null }).where(eq(bookingStages.bookingId, j.booking.id));
    await attended(w, j.booking.projectId);
    const b = await detail(j.booking.id);
    expect(b.billing).toMatchObject({ mode: 'stages' });
    expect(stage(b, 'Start of work')).toMatchObject({ worksTrigger: null, siteDone: null });
    // Matched by name as before: nothing on site is called "On completion", so it needs a reason, not a running bill.
    refused(await demand(j.booking.id, stage(b, 'On completion').id), 422, 'STAGE_NOT_DONE_ON_SITE');
  });

  it("a stage's trigger changes until it is demanded", async () => {
    const j = await worksJob(w);
    const start = stage(await detail(j.booking.id), 'Start of work');
    ok(await go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/stages/${start.id}/works-trigger`, { trigger: 'on_booking' }));
    const now = stage(await detail(j.booking.id), 'Start of work');
    expect(now).toMatchObject({ worksTrigger: 'on_booking', siteDone: { source: 'booking', date: today } });
    ok(await demand(j.booking.id, start.id), 201);
    refused(await go(w.accountant, 'PUT', `/api/bookings/${j.booking.id}/stages/${start.id}/works-trigger`, { trigger: null }), 409, 'ALREADY_DEMANDED');
    refused(await go(w.supervisor, 'PUT', `/api/bookings/${j.booking.id}/stages/${start.id}/works-trigger`, { trigger: null }), 403, 'FORBIDDEN');
  });

  it('by measurement is refused while a stage other than the advance has a live demand', async () => {
    const j = await worksJob(w);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    const done = stage(await detail(j.booking.id), 'On completion');
    ok(await demand(j.booking.id, done.id, { earlyReason: 'Client asked for the bill now' }), 201);
    const res = refused(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'measurement' }), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toContain('On completion');
    expect((await detail(j.booking.id)).billing).toMatchObject({ mode: 'stages', canChange: false });
    refused(await go(w.supervisor, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'measurement' }), 403, 'FORBIDDEN');
  });

  it('the mode switches back and forth while nothing holds it', async () => {
    const j = await worksJob(w, PAINT_TILES);
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'measurement' }));
    expect((await detail(j.booking.id)).billing).toMatchObject({ mode: 'measurement', canChange: true });
  });

  it('the mode cannot change once a running bill is live', async () => {
    const j = await worksJob(w);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40')]);
    const bill = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: crypto.randomUUID(), unsignedReason: 'Client away, signs next visit' }), 201);
    const res = refused(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }), 409, 'BILLING_MODE_LOCKED');
    expect(res.message).toContain('Running bill 1');
    expect((await detail(j.booking.id)).billing).toMatchObject({ mode: 'measurement', canChange: false });
    // Discarding the bill's invoice frees the mode.
    ok(await go(w.accountant, 'POST', `/api/sales-invoices/${bill.salesInvoiceId}/discard`, {}));
    ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
  });
});
