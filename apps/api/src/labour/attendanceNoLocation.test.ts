import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 11, 4.2 (research R2): attendance with no position is saved and marked, never refused. */
let w: BillWorld;
let ramesh: string;
let suresh: string;

beforeAll(async () => {
  w = await billWorld();
  const labourer = async (name: string) =>
    (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise: 60_000 }).returning({ id: parties.id }))[0]!.id;
  ramesh = await labourer('Ramesh (fictional)');
  suresh = await labourer('Suresh (fictional)');
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

const rowOf = async (partyId: string) =>
  (await w.db.select().from(attendance).where(and(eq(attendance.partyId, partyId), eq(attendance.date, todayIst()))))[0]!;

describe('attendance without a position', () => {
  it('no position at a fenced site saves and is marked', async () => {
    await w.db.update(projects).set({ geofenceLat: 23.2599, geofenceLng: 77.4126, geofenceRadiusM: 200 }).where(eq(projects.id, w.projectId));
    const res = await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${todayIst()}`, {
      entries: [{ partyId: ramesh, status: 'P', otHours: '0' }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await rowOf(ramesh)).locationMissing).toBe(true);
    const grid = await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/attendance?from=${todayIst()}&to=${todayIst()}`);
    expect(grid.json().labourers[0].days[todayIst()].locationMissing).toBe(true);
    // With a position the mark goes.
    const again = await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${todayIst()}`, {
      entries: [{ partyId: ramesh, status: 'P', otHours: '0' }],
      lat: 23.2599,
      lng: 77.4126,
    });
    expect(again.statusCode, again.body).toBe(200);
    expect((await rowOf(ramesh)).locationMissing).toBe(false);
  });

  it('no fence: not marked', async () => {
    await w.db.update(projects).set({ geofenceLat: null, geofenceLng: null, geofenceRadiusM: null }).where(eq(projects.id, w.projectId));
    const res = await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/attendance/${todayIst()}`, {
      entries: [{ partyId: suresh, status: 'P', otHours: '0' }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await rowOf(suresh)).locationMissing).toBe(false);
  });
});
