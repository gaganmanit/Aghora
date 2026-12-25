import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_HANDOVER_CHECKLIST, DEFAULT_WORKS_HANDOVER_CHECKLIST, ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { quotations } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, PAINT_ONLY, refused, verifiedSheet, wall, worksJob } from '../works/billFixture.js';

/** Pass 12, 3.11: a works completion note, and the defect months the quotation offers. Fictional names. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const checklist = DEFAULT_WORKS_HANDOVER_CHECKLIST.map((label) => ({ label, handed: true }));
const note = (bookingId: string, extra: Record<string, unknown> = {}) =>
  go(w.manager, 'POST', `/api/bookings/${bookingId}/works-handover`, { handoverDate: today, receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 0, checklist, ...extra });

async function jobQuoting(months: number | null) {
  const j = await worksJob(w, PAINT_ONLY);
  await w.db.update(quotations).set({ defectMonths: months }).where(eq(quotations.id, j.quotation.id));
  return j;
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a works completion note (3.11)', () => {
  it('no unit or door keys asked', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    // A new works quotation offers 0 months unless it says otherwise.
    expect(ok(await go(w.manager, 'GET', `/api/quotations/${j.quotation.id}`)).defectMonths).toBe(0);
    const d = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/works-handover/default`));
    expect(d).toMatchObject({ months: 0, source: 'quotation', checklist: [...DEFAULT_WORKS_HANDOVER_CHECKLIST] });
    const h = ok(await note(j.booking.id), 201);
    expect(h).toMatchObject({ kind: 'works', unit: j.booking.bookingNo, bookingId: j.booking.id, dlpSource: 'quotation', dlpMonths: 0 });
    expect(h.checklist.map((c: { label: string }) => c.label)).toEqual([...DEFAULT_WORKS_HANDOVER_CHECKLIST]);
    expect(h.checklist.map((c: { label: string }) => c.label)).not.toContain(DEFAULT_HANDOVER_CHECKLIST[0]);
    // One live note per job.
    refused(await note(j.booking.id), 409, 'UNIT_HANDOVER_EXISTS');
    // Its unit stays the booking number.
    const r = refused(await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { unit: 'Flat 1' }), 422, 'WORKS_HANDOVER_UNIT');
    expect(r.message).toBe(ERROR_MESSAGES.WORKS_HANDOVER_UNIT);
    ok(await call(w.app, w.manager, 'PATCH', `/api/handovers/${h.id}`, { unit: j.booking.bookingNo, notes: 'Keys not involved' }));
  });

  it('the months on the note match the printed terms', async () => {
    const j = await jobQuoting(6);
    const d = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/works-handover/default`));
    expect(d).toMatchObject({ months: 6, source: 'quotation' });
    const h = ok(await note(j.booking.id, { dlpMonths: 6 }), 201);
    expect(h).toMatchObject({ dlpMonths: 6, dlpSource: 'quotation' });
    const n = ok(await go(w.manager, 'GET', `/api/handovers/${h.id}/works-note`));
    expect(n.defectText).toBe('Defect repair: 6 months from the completion date.');
  });

  it('none is allowed and printed', async () => {
    const j = await jobQuoting(null);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '20')]);
    const h = ok(await note(j.booking.id), 201);
    const n = ok(await go(w.supervisor, 'GET', `/api/handovers/${h.id}/works-note`));
    expect(n.defectText).toBe('No defect repair period.');
    expect(n.lines).toEqual([expect.objectContaining({ lineNo: 1, description: 'Interior paint', unit: 'sqft', finalQty: '200.000', from: 'measured' })]);
    expect(n.clientMaterialLeft).toEqual([]);
    expect(JSON.stringify(n)).not.toMatch(/paise|rate|₹/i);
  });

  it('a line measured past its agreed quantity prints at most the agreed quantity, as the final account counts it', async () => {
    // 1,020 sq ft measured on 1,000 agreed: the 20 over goes on an extra line of its own, so the note
    // must not print them twice.
    const j = await jobQuoting(0);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '102')], today, 'Measured with the client; extra to follow');
    const h = ok(await note(j.booking.id), 201);
    const n = ok(await go(w.manager, 'GET', `/api/handovers/${h.id}/works-note`));
    expect(n.lines).toEqual([expect.objectContaining({ lineNo: 1, finalQty: '1000.000', from: 'measured' })]);
  });

  it('fewer months than quoted need a reason', async () => {
    const j = await jobQuoting(6);
    const r = refused(await note(j.booking.id, { dlpMonths: 3 }), 422, 'DLP_SHORTER_REASON');
    const q = ok(await go(w.manager, 'GET', `/api/quotations/${j.quotation.id}`));
    expect(r.message).toBe(ERROR_MESSAGES.DLP_SHORTER_THAN_QUOTED(6, `${q.docNo} v${q.version}`));
    ok(await note(j.booking.id, { dlpMonths: 3, dlpReason: 'Client agreed to 3 months in writing' }), 201);
  });

  it('a unit handover is unchanged', async () => {
    const h = ok(await go(w.manager, 'POST', '/api/handovers', { projectId: w.projectId, unit: 'Villa 9', handoverDate: today, receivedBy: 'Mr B (fictional)', dlpMonths: 12, checklist: DEFAULT_HANDOVER_CHECKLIST.map((label) => ({ label, handed: true })) }), 201);
    expect(h).toMatchObject({ kind: 'unit', unit: 'Villa 9', dlpSource: 'setting', dlpMonths: 12 });
    refused(await go(w.manager, 'GET', `/api/handovers/${h.id}/works-note`), 422, 'JOB_NOT_WORKS');
    // A turnkey quotation takes no defect months.
    const res = await go(w.accountant, 'POST', '/api/quotations', { leadId: (await go(w.accountant, 'POST', '/api/leads', { name: 'Mr C (fictional)', phone: '9826099111', source: 'referral' })).json().id, quoteDate: today, validUntil: today, floors: [{ name: 'Ground', areaSqft: '900' }], tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }], stages: [{ name: 'Advance', bps: 10000 }], defectMonths: 6 });
    expect(res.statusCode).toBe(400);
  });
});
