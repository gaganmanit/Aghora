import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userProjects } from '../db/schema/identity.js';
import { signedBooking } from '../sales/signedBookingFixture.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 10, 4.8 (research D2): every record of a finished house in one list, each Filed or Missing.
let w: BillWorld;
let booking: Awaited<ReturnType<typeof signedBooking>>;
let handoverId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function send(app: FastifyInstance, user: Signed, url: string, fields: Record<string, string>, file: { filename: string; content: Buffer }) {
  const body = multipart(fields, file);
  return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const fileDoc = async (title: string, folder: string, extra: Record<string, unknown> = {}, by: Signed = w.manager) =>
  ok(await send(w.app, by, '/api/dms/documents', { meta: JSON.stringify({ title, category: 'project', projectId: booking.projectId, folder, ...extra }) }, { filename: 'scan.pdf', content: SAMPLE.pdf }), 201).id as string;
type Entry = { key: string; label: string; state: 'filed' | 'missing'; link: string | null; count?: number };
const file = async (user: Signed) => ok(await call(w.app, user, 'GET', `/api/projects/${booking.projectId}/file`)) as Entry[];
const entry = (rows: Entry[], key: string) => rows.find((r) => r.key === key);

beforeAll(async () => {
  w = await billWorld();
  booking = await signedBooking(w);
  const h = ok(await call(w.app, w.manager, 'POST', '/api/handovers', { projectId: booking.projectId, unit: 'Villa', handoverDate: '2026-12-20', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: [] }), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, { acknowledgeDuesPaise: 200_600_000, note: 'Client will pay on handover day (fictional)' }));
  handoverId = h.id;
}, 180_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the project file', () => {
  it('missing until the signed certificate is filed', async () => {
    const before = await file(w.owner);
    expect(entry(before, `booking:${booking.id}:agreement`)).toMatchObject({ label: `Signed agreement ${booking.bookingNo}`, state: 'filed', link: `/bookings/${booking.id}` });
    expect(entry(before, `booking:${booking.id}:final_account`)).toMatchObject({ label: `Final account signed ${booking.bookingNo}`, state: 'missing' });
    expect(entry(before, `handover:${handoverId}:signed_certificate`)).toMatchObject({ label: 'Signed handover certificate Villa', state: 'missing', link: `/handover/${handoverId}` });
    expect(entry(before, `handover:${handoverId}:test_records`)).toMatchObject({ label: 'Test records Villa', state: 'missing' });
    expect(entry(before, 'warranties')).toMatchObject({ label: 'Warranties', state: 'missing', count: 0 });
    expect(entry(before, 'completion')).toMatchObject({ label: 'Completion or occupancy papers', state: 'missing' });

    const scan = await fileDoc('Signed handover certificate, Villa (fictional)', 'Handover');
    ok(await call(w.app, w.manager, 'PUT', `/api/handovers/${handoverId}/papers`, { kind: 'signed_certificate', documentId: scan }));
    const after = await file(w.manager);
    expect(entry(after, `handover:${handoverId}:signed_certificate`)).toMatchObject({ state: 'filed', link: `/documents?doc=${scan}` });
    const completion = await fileDoc('Completion certificate (fictional)', 'Handover', { tags: ['completion'] });
    expect(entry(await file(w.accountant), 'completion')).toMatchObject({ state: 'filed', count: 1, link: `/documents?doc=${completion}` });
  });

  it('supervisor sees only what they may open', async () => {
    await w.db.insert(userProjects).values({ userId: w.supervisor.id, projectId: booking.projectId });
    await fileDoc('Structural drawing, office only (fictional)', 'Drawings', { allowedRoles: ['manager', 'accountant'] });
    const office = await file(w.manager);
    expect(entry(office, 'drawings')).toMatchObject({ state: 'filed', count: 1 });
    const site = await file(w.supervisor);
    expect(entry(site, 'drawings')).toMatchObject({ state: 'missing', count: 0 });
    expect(site.some((e) => e.key.startsWith('booking:'))).toBe(false);
    expect(entry(site, `handover:${handoverId}:test_records`)).toMatchObject({ state: 'missing' });
    // The signed certificate was filed for the office only: the supervisor's list leaves it out.
    expect(entry(site, `handover:${handoverId}:signed_certificate`)).toBeUndefined();
    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/file`)).statusCode).toBe(403);
  });

  it('drawings folder counts', async () => {
    const first = await fileDoc('Site plan (fictional)', 'Drawings', { allowedRoles: ['manager', 'accountant', 'supervisor'] });
    await fileDoc('Elevation (fictional)', 'Drawings', { allowedRoles: ['manager', 'accountant', 'supervisor'] });
    expect(entry(await file(w.owner), 'drawings')).toMatchObject({ state: 'filed', count: 3 });
    const site = entry(await file(w.supervisor), 'drawings');
    expect(site).toMatchObject({ state: 'filed', count: 2 });
    expect(site?.link).not.toBe(`/documents?doc=${first}`.replace(first, 'none'));
    expect(entry(await file(w.owner), 'approvals')).toMatchObject({ label: 'Approvals & NOC', state: 'missing', count: 0 });
  });
});
