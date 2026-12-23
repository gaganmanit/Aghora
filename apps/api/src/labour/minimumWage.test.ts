import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';

// Pass 8, 4.2 (research L2): rates below the notified minimum for the labourer's skill are flagged, never blocked.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const minimum = { asFrom: '2026-10-01', unskilled: 40_000, semi_skilled: 45_000, skilled: 50_000, highly_skilled: null };
let skilled: string, unskilledFair: string, noSkill: string;

beforeAll(async () => {
  w = await voucherWorld();
  skilled = ok(await go(w.owner, 'POST', '/api/parties', { type: 'labour', name: 'Fictional mason', dailyRatePaise: 45_000, skill: 'skilled' }), 201).id;
  unskilledFair = ok(await go(w.owner, 'POST', '/api/parties', { type: 'labour', name: 'Fictional helper', dailyRatePaise: 42_000, skill: 'unskilled' }), 201).id;
  noSkill = ok(await go(w.owner, 'POST', '/api/parties', { type: 'labour', name: 'Fictional new hand', dailyRatePaise: 30_000 }), 201).id;
  for (const p of [skilled, unskilledFair, noSkill]) await w.db.insert(attendance).values({ projectId: w.projectId, partyId: p, date: day(1), status: 'P', markedBy: w.supervisor.id });
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('minimum daily wage by skill', () => {
  it('starts with no minimum set', async () => {
    const s = ok(await go(w.owner, 'GET', '/api/settings/labour.min_daily_wage'));
    expect(s.value).toEqual({ asFrom: null, unskilled: null, semi_skilled: null, skilled: null, highly_skilled: null });
  });

  it('no skill or no minimum, no flag', async () => {
    const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(1), to: day(1) }), 201);
    for (const l of sheet.lines) expect(l.belowMinimum).toBeNull();
    ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/discard`, {}));
  });

  it('only owner sets the minimum', async () => {
    const res = await go(w.manager, 'PUT', '/api/settings/labour.min_daily_wage', { value: minimum });
    expect(res.statusCode).toBe(403);
    ok(await go(w.owner, 'PUT', '/api/settings/labour.min_daily_wage', { value: minimum }));
  });

  it('below minimum is flagged', async () => {
    const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(1), to: day(1) }), 201);
    const by = (id: string) => sheet.lines.find((l: { partyId: string }) => l.partyId === id);
    expect(by(skilled).belowMinimum).toEqual({ skill: 'skilled', minimumPaise: 50_000 });
    expect(by(unskilledFair).belowMinimum).toBeNull();
    expect(by(noSkill).belowMinimum).toBeNull();
    // A warning only: the sheet was made at the agreed rate.
    expect(by(skilled).dailyRatePaise).toBe(45_000);
  });

  it('the skill is kept on the labourer and can be cleared', async () => {
    const p = ok(await go(w.owner, 'GET', `/api/parties/${skilled}`));
    expect(p.skill).toBe('skilled');
    const cleared = ok(await go(w.owner, 'PATCH', `/api/parties/${skilled}`, { skill: null }));
    expect(cleared.skill).toBeNull();
    const bad = await go(w.owner, 'PATCH', `/api/parties/${skilled}`, { skill: 'expert' });
    expect(bad.statusCode).toBe(400);
  });
});
