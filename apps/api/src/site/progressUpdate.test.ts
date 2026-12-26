import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { attachments } from '../db/schema/files.js';
import { parties } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { dailyReports, dprWork } from '../db/schema/site.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
const url = () => `/api/projects/${w.projectId}/progress-update?from=2026-12-15&to=2026-12-21`;

/** A daily report on `date` with work lines and `photos` site photos. */
async function report(date: string, status: 'draft' | 'submitted' | 'posted', work: Array<{ activity: string; location?: string; pct?: number }>, photos: number) {
  const [d] = await w.db
    .insert(dailyReports)
    .values({ projectId: w.projectId, reportDate: date, weather: 'clear', status, docNo: status === 'draft' ? null : `DPR/TEST/${date}`, createdBy: w.supervisor.id })
    .returning();
  if (work.length) {
    await w.db.insert(dprWork).values(work.map((l, n) => ({ dprId: d!.id, lineNo: n + 1, activity: l.activity, location: l.location ?? null, pctComplete: l.pct ?? null })));
  }
  for (let n = 0; n < photos; n++) {
    await w.db.insert(attachments).values({
      docType: 'dpr', docId: d!.id, filename: `site-${date}-${n}.jpg`, mime: 'image/jpeg', size: 10, storageKey: randomUUID(), uploadedBy: w.supervisor.id, at: new Date(`${date}T1${n}:00:00+05:30`),
    });
  }
  return d!.id;
}

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, w.clientId));
  await w.db.insert(bookings).values({ bookingNo: 'BK-TEST-1', kind: 'turnkey', projectId: w.projectId, clientPartyId: w.clientId, bookingDate: '2026-10-01', agreementValuePaise: 1_00_00_000_00, gstBps: 1800, createdBy: w.owner.id });
  await report('2026-12-14', 'posted', [{ activity: 'Before the week' }], 1);
  await report('2026-12-15', 'posted', [{ activity: 'Plinth beam shuttering', location: 'Block A' }, { activity: 'Brickwork', location: 'Ground floor', pct: 40 }], 3);
  await report('2026-12-16', 'submitted', [{ activity: 'Plinth beam casting', location: 'Block A' }], 3);
  await report('2026-12-17', 'posted', [{ activity: 'Curing' }], 3);
  await report('2026-12-18', 'posted', [{ activity: 'Column starters' }], 3);
  await report('2026-12-20', 'posted', [{ activity: 'Backfilling' }], 2);
  await report('2026-12-21', 'draft', [{ activity: 'Not yet submitted' }], 2);
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('weekly progress update for the client', () => {
  it("week's work and photos", async () => {
    const res = await call(w.app, w.manager, 'GET', url());
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.project).toMatchObject({ code: expect.any(String), name: expect.any(String) });
    expect(body.days.map((d: { date: string }) => d.date)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']);
    expect(body.days[0].work).toEqual(['Plinth beam shuttering, Block A', 'Brickwork, Ground floor (40% done)']);
    expect(body.days[1].work).toEqual(['Plinth beam casting, Block A']);
    expect(body.days[4].work).toEqual([]);
    // A draft report is not the client's to see.
    expect(body.days[6].work).toEqual([]);
    expect(body.photos).toHaveLength(12);
    expect(body.photos[0].date).toBe('2026-12-20');
    expect(body.photos.every((p: { date: string }) => p.date >= '2026-12-15' && p.date <= '2026-12-20')).toBe(true);
    expect(body.client).toEqual({ name: 'Mr Verma', mobile: '9876543210' });
  });

  it('stages done in the week', async () => {
    const ok = (r: { statusCode: number; body: string }, status = 200) => {
      expect(r.statusCode, r.body).toBe(status);
      return JSON.parse(r.body);
    };
    const contractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Gupta Masonry', pan: 'ABCPG1234K', profile: { model: 'labour_only' } }), 201).id;
    const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
      contractorId, title: 'Labour', validFrom: '2026-11-01',
      items: [{ description: 'Brickwork labour', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
    }), 201);
    const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Masonry', woDate: '2026-11-15', retentionBps: 0,
      items: [{ rateItemId: card.items[0].id, qty: '100' }], milestones: [{ name: 'Plinth complete' }, { name: 'First slab' }, { name: 'Roof' }],
    }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
    const issued = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
    const [plinth, slab] = issued.milestones;
    ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${plinth.id}/achieve`, { achievedOn: '2026-12-17' }));
    ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${slab.id}/achieve`, { achievedOn: '2026-12-10' }));
    const body = (await call(w.app, w.manager, 'GET', url())).json();
    expect(body.stagesDone).toEqual([{ name: 'Plinth complete', date: '2026-12-17' }]);
  });

  it('no money in the update', async () => {
    const body = (await call(w.app, w.owner, 'GET', url())).json();
    expect(JSON.stringify(body)).not.toMatch(/Paise|rate/i);
  });

  it('supervisor gets 403', async () => {
    const res = await call(w.app, w.supervisor, 'GET', url());
    expect(res.statusCode, res.body).toBe(403);
  });
});
