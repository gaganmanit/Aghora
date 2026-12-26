import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, worksJob } from '../test/worksBills.js';

/** Pass 12, 3.9: material the client supplies, by quantity only. Fictional names. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const TILES = { material: 'Vitrified tiles 600 x 600 (client\u2019s)', unit: 'nos' };

async function sitePhoto(projectId: string, user: Signed = w.supervisor) {
  const body = multipart({ meta: JSON.stringify({ title: 'Tiles at the gate (fictional)', category: 'project', projectId }) }, { filename: 'tiles.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}
const move = (bookingId: string, kind: string, qty: string, extra: Record<string, unknown> = {}, user: Signed = w.supervisor) =>
  go(user, 'POST', `/api/bookings/${bookingId}/client-material`, { ...TILES, movedOn: today, kind, qty, requestId: randomUUID(), ...extra });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("material the client supplies (3.9)", () => {
  it('receive 500 tiles, use 470, return 30: the balance is zero and no journal entry exists', async () => {
    const j = await worksJob(w);
    const before = Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from journal_entries`)).rows[0]!.n);
    const photo = await sitePhoto(j.booking.projectId);
    ok(await move(j.booking.id, 'received', '500', { photoDocumentId: photo }), 201);
    ok(await move(j.booking.id, 'used', '470'), 201);
    ok(await move(j.booking.id, 'returned', '30', { note: 'Spare boxes back to the client' }), 201);
    const r = ok(await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/client-material`));
    expect(r.materials).toEqual([{ material: TILES.material, unit: 'nos', receivedQty: '500.000', usedQty: '470.000', returnedQty: '30.000', brokenQty: '0.000', balanceQty: '0.000' }]);
    expect(r.moves).toHaveLength(3);
    const after = Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from journal_entries`)).rows[0]!.n);
    expect(after).toBe(before);
    const stock = Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from stock_movements where project_id = ${j.booking.projectId}`)).rows[0]!.n);
    expect(stock).toBe(0);
  });

  it('using more than held is refused', async () => {
    const j = await worksJob(w);
    const photo = await sitePhoto(j.booking.projectId);
    ok(await move(j.booking.id, 'received', '100', { photoDocumentId: photo }), 201);
    ok(await move(j.booking.id, 'broken', '2', { photoDocumentId: photo }), 201);
    const res = refused(await move(j.booking.id, 'used', '99'), 422, 'CLIENT_MATERIAL_MORE_THAN_HELD');
    expect(res.message).toBe(ERROR_MESSAGES.CLIENT_MATERIAL_MORE_THAN_HELD('98 nos'));
    // Another material is held separately.
    refused(await move(j.booking.id, 'used', '1', { material: 'Wash basin (client\u2019s)' }), 422, 'CLIENT_MATERIAL_MORE_THAN_HELD');
  });

  it('received without a photo is refused', async () => {
    const j = await worksJob(w);
    refused(await move(j.booking.id, 'received', '10'), 422, 'CLIENT_MATERIAL_PHOTO');
    // A photo filed on another site is not this site's.
    const other = await worksJob(w);
    const elsewhere = await sitePhoto(other.booking.projectId);
    refused(await move(j.booking.id, 'received', '10', { photoDocumentId: elsewhere }), 422, 'CLIENT_MATERIAL_PHOTO');
    refused(await move(j.booking.id, 'broken', '1'), 422, 'CLIENT_MATERIAL_PHOTO');
  });

  it("the supervisor's body has no money", async () => {
    const j = await worksJob(w);
    const photo = await sitePhoto(j.booking.projectId);
    ok(await move(j.booking.id, 'received', '40', { photoDocumentId: photo }), 201);
    const res = await go(w.supervisor, 'GET', `/api/bookings/${j.booking.id}/client-material`);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toMatch(/paise|rate|amount|value|₹/i);
  });

  it('retry returns the first move', async () => {
    const j = await worksJob(w);
    const photo = await sitePhoto(j.booking.projectId);
    const requestId = randomUUID();
    const first = ok(await move(j.booking.id, 'received', '25', { photoDocumentId: photo, requestId }), 201);
    const again = ok(await move(j.booking.id, 'received', '25', { photoDocumentId: photo, requestId }));
    expect(again.id).toBe(first.id);
    refused(await move(j.booking.id, 'received', '26', { photoDocumentId: photo, requestId }), 409, 'CLIENT_MATERIAL_REQUEST_CHANGED');
    const r = ok(await go(w.manager, 'GET', `/api/bookings/${j.booking.id}/client-material`));
    expect(r.materials[0].receivedQty).toBe('25.000');
  });
});
