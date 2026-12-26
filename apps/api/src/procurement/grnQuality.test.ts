import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 13, 1.6: brand, batch and test certificate on cement and steel deliveries. */
let w: BillWorld;
let tmt: string;
let sand: string;
const today = todayIst();
const go = (u: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function order(itemId: string) {
  let po = ok(await go(w.accountant, 'POST', '/api/purchase-orders', { vendorId: w.vendorId, projectId: w.projectId, poDate: today, lines: [{ itemId, qty: '1000', ratePaise: 6000, gstBps: 1800 }] }), 201);
  for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) po = ok(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${verb}`, {}));
  return po;
}
async function delivery(itemId: string) {
  const po = await order(itemId);
  return ok(await go(w.supervisor, 'POST', '/api/grns', { purchaseOrderId: po.id, grnDate: today, lines: [{ poLineId: po.lines[0].id, receivedQty: '500', rejectedQty: '0' }] }), 201);
}
const quality = (grnId: string, body: unknown) => go(w.supervisor, 'PUT', `/api/grns/${grnId}/lines/1/quality`, body);
const submit = (grnId: string) => go(w.supervisor, 'POST', `/api/grns/${grnId}/submit`, {});

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  const item = async (code: string, name: string, uom: string) => ok(await go(w.accountant, 'POST', '/api/items', { code, name, category: 'material', uom, gstBps: 1800 }), 201);
  const steel = await item('Q-TMT12', 'TMT bar 12 mm', 'kg');
  tmt = steel.id;
  // No item is marked by default; the office marks TMT.
  expect(steel.needsCertificate).toBe(false);
  expect(ok(await go(w.accountant, 'PATCH', `/api/items/${tmt}`, { needsCertificate: true })).needsCertificate).toBe(true);
  sand = (await item('Q-SAND', 'River sand', 'cft')).id;
  for (const id of [tmt, sand]) ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId: id, ratePaise: 6000, gstBps: 1800, preferredRank: 1, validFrom: today }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('quality on a delivery line', () => {
  it('a TMT delivery without a certificate or reason cannot be submitted', async () => {
    const g = await delivery(tmt);
    expect(g.lines[0]).toMatchObject({ needsCertificate: true, brand: null, batch: null, certificateFileId: null });
    // The draft saves without them.
    ok(await quality(g.id, { brand: 'Fictional Steel', grade: 'Fe 500D', batch: 'H-2231' }));
    const res = ok(await submit(g.id), 422);
    expect(res).toMatchObject({ code: 'CERTIFICATE_OR_REASON', message: ERROR_MESSAGES.CERTIFICATE_OR_REASON('TMT bar 12 mm') });
    // A certificate photo on the delivery lets it through.
    const file = ok(await upload(w.app, w.supervisor, { docType: 'grn', docId: g.id }, { filename: 'mtc.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    const line = ok(await quality(g.id, { brand: 'Fictional Steel', grade: 'Fe 500D', batch: 'H-2231', certificateFileId: file.id }));
    expect(line).toMatchObject({ brand: 'Fictional Steel', grade: 'Fe 500D', batch: 'H-2231', certificateFileId: file.id });
    const posted = ok(await submit(g.id));
    expect(posted.status).toBe('posted');
    // A posted delivery's line is not changed.
    expect((await quality(g.id, { brand: 'Other' })).statusCode).toBe(409);
  });

  it('with a reason it can', async () => {
    const g = await delivery(tmt);
    ok(await quality(g.id, { brand: 'Fictional Steel', batch: 'H-2240', noCertificateReason: 'Dealer will send it next week' }));
    expect(ok(await submit(g.id)).status).toBe('posted');
    // A certificate from another delivery is not this line's.
    const other = await delivery(tmt);
    expect(ok(await quality(other.id, { certificateFileId: '00000000-0000-4000-8000-000000000000' }), 422).code).toBe('CERTIFICATE_NOT_ON_DELIVERY');
  });

  it('an unmarked item asks nothing', async () => {
    const g = await delivery(sand);
    expect(g.lines[0].needsCertificate).toBe(false);
    expect(ok(await submit(g.id)).status).toBe('posted');
  });

  it('a failed cube lists the batches its pour named', async () => {
    const pour = ok(await go(w.supervisor, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn: today, element: 'Ground floor slab', grade: 'M25', volumeCum: '10', samples: 2 }), 201);
    const options = ok(await go(w.supervisor, 'GET', `/api/cube-samples/${pour.id}/delivery-options`)) as Array<{ grnLineId: string; batch: string | null; needsCertificate: boolean }>;
    const steel = options.find((o) => o.batch === 'H-2231')!;
    expect(steel.needsCertificate).toBe(true);
    expect(JSON.stringify(options)).not.toMatch(/Paise/);
    ok(await go(w.supervisor, 'PUT', `/api/cube-samples/${pour.id}/deliveries`, { grnLineIds: [steel.grnLineId] }));
    const failed = ok(await go(w.supervisor, 'PATCH', `/api/cube-samples/${pour.id}`, { result28Mpa: '21.0', tested28On: today }));
    expect(failed.status).toBe('below_grade');
    expect(failed.deliveries).toEqual([expect.objectContaining({ itemName: 'TMT bar 12 mm', brand: 'Fictional Steel', grade: 'Fe 500D', batch: 'H-2231' })]);
    // A line from another site's delivery is refused.
    expect(ok(await go(w.supervisor, 'PUT', `/api/cube-samples/${pour.id}/deliveries`, { grnLineIds: ['00000000-0000-4000-8000-000000000000'] }), 422).code).toBe('POUR_DELIVERY_SITE');
  });

  it('0165 runs twice', async () => {
    const file = readFileSync(new URL('../db/migrations/0165_grn_line_quality.sql', import.meta.url), 'utf8');
    for (let i = 0; i < 2; i++) for (const stmt of file.split('--> statement-breakpoint')) if (stmt.trim()) await w.db.execute(sql.raw(stmt));
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from items where needs_certificate`);
    expect(rows.rows[0]!.n).toBe(1);
  });
});
