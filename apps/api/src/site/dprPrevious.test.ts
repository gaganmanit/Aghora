import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let mason: string;
let carpenter: string;
let woItemId: string;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  w = await billWorld();
  mason = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Gupta Masonry', pan: 'ABCPG1234K', profile: { model: 'labour_only' } }), 201).id;
  carpenter = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Sharma Shuttering', pan: 'ABCPS1234K', profile: { model: 'labour_only' } }), 201).id;
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: mason, title: 'Masonry rates', validFrom: '2026-11-01',
    items: [{ description: 'Brickwork 230 mm', uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: mason, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only',
    title: 'Brickwork', woDate: '2026-11-15', retentionBps: 500, items: [{ rateItemId: card.items[0].id, qty: '100' }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  woItemId = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {})).items[0].id;
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('starting a report from the last one', () => {
  it("previous returns yesterday's crews and work lines", async () => {
    const dpr = ok(await call(w.app, w.supervisor, 'POST', '/api/dpr', {
      projectId: w.projectId,
      reportDate: day(1),
      weather: 'light_rain',
      machinery: 'Mixer 1, vibrator 2',
      manpower: [
        { contractorId: mason, trade: 'Mason', headcount: 6 },
        { contractorId: mason, trade: 'Helper', headcount: 8 },
        { contractorId: carpenter, trade: 'Carpenter', headcount: 3 },
      ],
      work: [
        { activity: 'Brickwork 230 mm, first floor', woItemId, qty: '4.5', uom: 'cum' },
        { activity: 'Shuttering for lintel', qty: '20', uom: 'sqm', contractorId: carpenter },
      ],
      hindrances: [{ category: 'weather', description: 'Rain after lunch', hoursLost: 2 }],
    }), 201);
    ok(await upload(w.app, w.supervisor, { docType: 'dpr', docId: dpr.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/dpr/${dpr.id}/submit`, {}));

    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${day(0)}`));
    expect(ctx.previous).toEqual({
      date: day(1),
      crews: [
        { contractorId: mason, trade: 'Mason', headcount: 6 },
        { contractorId: mason, trade: 'Helper', headcount: 8 },
        { contractorId: carpenter, trade: 'Carpenter', headcount: 3 },
      ],
      machinery: 'Mixer 1, vibrator 2',
      workLines: [
        { woItemId, description: 'Brickwork 230 mm, first floor' },
        { woItemId: null, description: 'Shuttering for lintel' },
      ],
    });
    for (const line of ctx.previous.workLines) expect(line).not.toHaveProperty('qty');
  });

  it('draft reports are not used', async () => {
    ok(await call(w.app, w.supervisor, 'POST', '/api/dpr', {
      projectId: w.projectId,
      reportDate: day(3),
      weather: 'clear',
      manpower: [{ contractorId: mason, trade: 'Mason', headcount: 2 }],
      work: [{ activity: 'Plinth filling' }],
    }), 201);
    const ctx = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/dpr-context/${day(2)}`));
    expect(ctx.previous).toBeNull();
  });
});
