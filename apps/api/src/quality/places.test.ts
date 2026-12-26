import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookings, leads, quotationFloors, quotations } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 11, 4.4 (research QA1): one name for each place on a site. */
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** A booked G+1 quotation on the project: Ground floor and First floor. */
async function bookedGPlusOne(projectId: string) {
  const [lead] = await w.db.insert(leads).values({ leadNo: 'LD/' + randomUUID().slice(0, 8), name: 'Mrs A. Sharma (fictional)', phone: '9876500001', source: 'walk_in', createdBy: w.owner.id }).returning();
  const [q] = await w.db.insert(quotations).values({ leadId: lead!.id, quoteDate: '2026-11-01', validUntil: '2026-12-01', builtUpSqft: '2000', gstBps: 1800, createdBy: w.owner.id }).returning();
  await w.db.insert(quotationFloors).values([
    { quotationId: q!.id, lineNo: 1, name: 'Ground floor', areaSqft: '1000' },
    { quotationId: q!.id, lineNo: 2, name: 'First floor', areaSqft: '1000' },
  ]);
  await w.db.insert(bookings).values({
    bookingNo: 'BK/PL/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId, clientPartyId: w.gstClientId, quotationId: q!.id,
    bookingDate: '2026-11-05', agreementDate: '2026-11-05', agreementValuePaise: 500_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  });
}

const snag = (placeId: string | null, location: string) =>
  call(w.app, w.supervisor, 'POST', '/api/snags', {
    projectId: w.projectId, unit: 'Villa 1', location, description: 'Tile cracked near the door', category: 'civil', severity: 'minor',
    assigneeType: 'user', assigneeUserId: w.supervisor.id, ...(placeId ? { placeId } : {}),
  });

beforeAll(async () => {
  w = await billWorld();
  await bookedGPlusOne(w.projectId);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('places on a site', () => {
  it('a G+1 project offers ground floor and first floor', async () => {
    const filled = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/places/fill`, {}));
    const names: string[] = filled.places.map((p: { name: string }) => p.name);
    expect(names).toContain('Ground floor');
    expect(names).toContain('First floor');
    expect(names).toContain('Ground floor, Kitchen');
    expect(names).toContain('First floor, Bedroom 2');
    expect(names.filter((n) => n === 'Terrace')).toHaveLength(1);
    expect(names).toContain('Parking');
    expect(names).toContain('Outside');
    // Filling again adds nothing.
    const again = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/places/fill`, {}));
    expect(again.added).toBe(0);
    expect(again.places).toHaveLength(names.length);
    // The supervisor on the site reads the list.
    expect(ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/places`))).toHaveLength(names.length);
    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/places`)).statusCode).toBe(403);
  });

  it('snags on one place filter together', async () => {
    const places = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/places`));
    const kitchen = places.find((p: { name: string }) => p.name === 'Ground floor, Kitchen');
    const bath = places.find((p: { name: string }) => p.name === 'Ground floor, Bath');
    const a = ok(await snag(kitchen.id, 'typed differently'), 201);
    expect(a.location).toBe('Ground floor, Kitchen');
    expect(a.placeId).toBe(kitchen.id);
    ok(await snag(kitchen.id, 'Ground floor, Kitchen'), 201);
    ok(await snag(bath.id, 'Ground floor, Bath'), 201);
    const list = ok(await call(w.app, w.supervisor, 'GET', `/api/snags?projectId=${w.projectId}&placeId=${kitchen.id}`));
    expect(list).toHaveLength(2);
    // A place of another site is refused.
    const other = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.otherProjectId}/places`, { name: 'Ground floor, Kitchen' }), 201);
    const bad = await snag(other.id, 'x');
    expect(bad.statusCode).toBe(422);
    expect(bad.json().code).toBe('PLACE_NOT_ON_SITE');
  });

  it('Other keeps the typed text', async () => {
    const s = ok(await snag(null, 'Near the overhead tank'), 201);
    expect(s.location).toBe('Near the overhead tank');
    expect(s.placeId).toBeNull();
  });

  it('a supervisor picks but cannot add places', async () => {
    expect((await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/places`, { name: 'Pooja room' })).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', `/api/projects/${w.projectId}/places/fill`, {})).statusCode).toBe(403);
    const added = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/places`, { name: 'Pooja room', floor: 'Ground floor' }), 201);
    expect((await call(w.app, w.supervisor, 'PATCH', `/api/places/${added.id}`, { active: false })).statusCode).toBe(403);
    const dup = await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/places`, { name: ' pooja ROOM ' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('PLACE_EXISTS');
    const off = ok(await call(w.app, w.manager, 'PATCH', `/api/places/${added.id}`, { active: false }));
    expect(off.active).toBe(false);
    const listed = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/places`));
    expect(listed.some((p: { name: string }) => p.name === 'Pooja room')).toBe(false);
  });

  it('an inspection picks a place too', async () => {
    const places = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/places`));
    const first = places.find((p: { name: string }) => p.name === 'First floor');
    const templates = ok(await call(w.app, w.supervisor, 'GET', '/api/qa-templates'));
    const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId, templateId: templates[0].id, inspectionDate: '2026-12-08', location: 'x', placeId: first.id,
    }), 201);
    expect(q.location).toBe('First floor');
    expect(q.placeId).toBe(first.id);
  });
});
