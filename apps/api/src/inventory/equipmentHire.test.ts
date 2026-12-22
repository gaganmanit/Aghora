import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

    const hire = ok(await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'JCB 3DX with operator', qty: '1', ratePaise: 450_000, ratePer: 'day', onHire: '2026-12-01',
    }), 201);
    expect(hire).not.toHaveProperty('ratePaise');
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
      projectId: w.otherProjectId, partyId: w.vendorId, description: 'Mixer', qty: '1', ratePaise: 80_000, ratePer: 'day', onHire: day(1),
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
