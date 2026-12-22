import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { CONFLICT_MESSAGES, ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { hireCharge } from './hires.js';

let w: BillWorld;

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
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('hired equipment', () => {
  it('ten days of JCB hire', async () => {
    expect(hireCharge({ onHire: '2026-12-01', offHire: '2026-12-10', ratePaise: 450_000, ratePer: 'day', qty: '1.000' }, '2026-12-22')).toBe(4_500_000);
    // A month's rate is charged by the day, a month counted as 30 days.
    expect(hireCharge({ onHire: '2026-12-01', offHire: '2026-12-10', ratePaise: 3_000_000, ratePer: 'month', qty: '2.000' }, '2026-12-22')).toBe(2_000_000);

    const hire = ok(await call(w.app, w.accountant, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'JCB 3DX with operator', qty: '1', ratePaise: 450_000, ratePer: 'day', onHire: '2026-12-01',
    }), 201);
    expect(hire).toMatchObject({ ratePaise: 450_000, ratePer: 'day' });
    const off = ok(await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hire.id}/off-hire`, { offHire: '2026-12-10' }));
    expect(off).toMatchObject({ offHire: '2026-12-10', daysOnHire: 10 });
    expect(off).not.toHaveProperty('chargePaise');

    const rows = ok(await call(w.app, w.accountant, 'GET', `/api/equipment-hires?projectId=${w.projectId}`));
    expect(rows.find((r: { id: string }) => r.id === hire.id)).toMatchObject({
      description: 'JCB 3DX with operator', partyName: 'Shree Cement', ratePaise: 450_000, ratePer: 'day', daysOnHire: 10, chargePaise: 4_500_000, onHire: '2026-12-01', offHire: '2026-12-10',
    });
    // Off hire once only.
    const again = await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hire.id}/off-hire`, { offHire: '2026-12-11' });
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe('HIRE_ALREADY_OFF');
  });

  it('off-hire before on-hire is refused', async () => {
    const hire = ok(await call(w.app, w.manager, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Shuttering plates', qty: '200', ratePaise: 300, ratePer: 'day', onHire: '2026-12-05',
    }), 201);
    const res = await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hire.id}/off-hire`, { offHire: '2026-12-04' });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('HIRE_OFF_BEFORE_ON');
  });

  it('supervisor list has no rate', async () => {
    const rows = ok(await call(w.app, w.supervisor, 'GET', `/api/equipment-hires?projectId=${w.projectId}`));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r).not.toHaveProperty('ratePaise');
      expect(r).not.toHaveProperty('chargePaise');
      expect(JSON.stringify(r)).not.toMatch(/Paise/);
    }
    // Only their own sites.
    const other = await call(w.app, w.supervisor, 'GET', `/api/equipment-hires?projectId=${w.otherProjectId}`);
    expect(other.statusCode).toBe(403);
    const add = await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
      projectId: w.otherProjectId, partyId: w.vendorId, description: 'Mixer', qty: '1', onHire: day(1),
    });
    expect(add.statusCode).toBe(403);
  });

  it('still on hire counts to today', async () => {
    const hire = ok(await call(w.app, w.accountant, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Concrete mixer', qty: '1', ratePaise: 80_000, ratePer: 'day', onHire: day(4),
    }), 201);
    const rows = ok(await call(w.app, w.owner, 'GET', `/api/equipment-hires?projectId=${w.projectId}`));
    expect(rows.find((r: { id: string }) => r.id === hire.id)).toMatchObject({ offHire: null, daysOnHire: 5, chargePaise: 400_000 });
  });
});

describe('a hire without a rate, corrected by the office (I-9)', () => {
  const find = async (id: string, user = w.accountant) => ok(await call(w.app, user, 'GET', `/api/equipment-hires?projectId=${w.projectId}`)).find((r: { id: string }) => r.id === id);
  const patch = (user: typeof w.owner, id: string, body: unknown, revision?: string) =>
    w.app.inject({ method: 'PATCH', url: `/api/equipment-hires/${id}`, headers: { authorization: `Bearer ${user.token}`, ...(revision ? { 'if-match': JSON.stringify(revision) } : {}) }, payload: body as object });

  it('a supervisor records a hire without a rate, and cannot send one', async () => {
    const typed = await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Poclain', qty: '1', ratePaise: 900_000, ratePer: 'day', onHire: day(3),
    });
    expect(typed.statusCode, typed.body).toBe(422);
    expect(typed.json()).toEqual({ code: 'HIRE_RATE_BY_OFFICE', message: ERROR_MESSAGES.HIRE_RATE_BY_OFFICE });
    const hire = ok(await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Poclain', qty: '1', onHire: day(3),
    }), 201);
    expect(JSON.stringify(hire)).not.toMatch(/Paise|ratePer|rateMissing/);
    // The office sees the rate is still to be entered; no charge until it is.
    expect(await find(hire.id)).toMatchObject({ ratePaise: null, ratePer: null, chargePaise: null, rateMissing: true, daysOnHire: 4 });
  });

  it('a manager enters the rate later, with an audit trail; an accountant or supervisor cannot', async () => {
    const hire = ok(await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', { projectId: w.projectId, partyId: w.vendorId, description: 'Tipper', qty: '1', onHire: day(2) }), 201);
    const body = { ratePaise: 250_000, ratePer: 'day', reason: 'Rate from the supplier quote' };
    expect((await patch(w.accountant, hire.id, body)).statusCode).toBe(403);
    expect((await patch(w.supervisor, hire.id, body)).statusCode).toBe(403);
    const seen = await find(hire.id, w.manager);
    const saved = await patch(w.manager, hire.id, body, seen.updatedAt);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ ratePaise: 250_000, ratePer: 'day', rateMissing: false, daysOnHire: 3, chargePaise: 750_000 });
    // The screen that opened the hire before this save is refused.
    const stale = await patch(w.owner, hire.id, { ratePaise: 260_000, reason: 'Second correction' }, seen.updatedAt);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: 'HIRE_CHANGED', message: CONFLICT_MESSAGES.HIRE_CHANGED });
    const audit = await w.db.execute(sql`select action, before->>'ratePaise' as before_rate, after->>'ratePaise' as after_rate, after->>'reason' as reason from audit_log where entity = 'equipment_hires' and entity_id = ${hire.id} and action = 'correct'`);
    expect(audit.rows).toEqual([{ action: 'correct', before_rate: null, after_rate: '250000', reason: 'Rate from the supplier quote' }]);
  });

  it('the owner corrects the dates and undoes an off-hire', async () => {
    const hire = ok(await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', { projectId: w.projectId, partyId: w.vendorId, description: 'Roller', qty: '1', onHire: day(6) }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hire.id}/off-hire`, { offHire: day(5) }));
    const wrong = await patch(w.owner, hire.id, { onHire: day(4), reason: 'Came later than recorded' });
    expect(wrong.json().code).toBe('HIRE_OFF_BEFORE_ON');
    const fixed = await patch(w.owner, hire.id, { onHire: day(7), offHire: day(2), reason: 'Dates from the gate register' });
    expect(fixed.statusCode, fixed.body).toBe(200);
    expect(fixed.json()).toMatchObject({ onHire: day(7), offHire: day(2), daysOnHire: 6 });
    const undone = await patch(w.owner, hire.id, { offHire: null, reason: 'Marked off hire by mistake' });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({ offHire: null, daysOnHire: 8 });
    // Still on hire, so the site can mark it off again.
    ok(await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hire.id}/off-hire`, { offHire: day(1) }));
    expect((await patch(w.owner, hire.id, { reason: 'Nothing changes' })).statusCode).toBe(400);
    expect((await patch(w.owner, hire.id, { onHire: day(-3), reason: 'Future date' })).json().code).toBe('HIRE_FUTURE_DATE');
  });
});
