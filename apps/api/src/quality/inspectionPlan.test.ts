import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/** Pass 11, 4.5 (research QA2): the inspections to do on a site, in build order. */
let w: BillWorld;
let templates: Array<{ id: string; code: string; stage: string }>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const id = (code: string) => templates.find((t) => t.code === code)!.id;
const del = (rowId: string) =>
  w.app.inject({ method: 'DELETE', url: `/api/inspection-plan/${rowId}`, headers: { authorization: `Bearer ${w.manager.token}` } });
const plan = () => call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/inspection-plan`);
const setPlan = (templateIds: string[], extra: Record<string, unknown> = {}) =>
  call(w.app, w.manager, 'PUT', `/api/projects/${w.projectId}/inspection-plan`, { templateIds, ...extra });

beforeAll(async () => {
  w = await billWorld();
  templates = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates'));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the inspection plan', () => {
  it('a site with no plan suggests the active checklists in build order', async () => {
    const empty = ok(await plan());
    expect(empty.rows).toEqual([]);
    const codes = empty.suggested.map((s: { code: string }) => s.code);
    expect(codes.slice(0, 5)).toEqual(['EXC', 'PCC', 'RCC-FTG', 'RCC-COL', 'RCC-SLAB']);
  });

  it('choosing six lists six not started', async () => {
    // Given out of order, they are kept in build order.
    const six = ['FLOOR', 'BRICK', 'RCC-SLAB', 'RCC-FTG', 'RCC-COL', 'PLASTER'].map(id);
    ok(await setPlan(six, { stageNames: { [id('RCC-FTG')]: 'Plinth' } }));
    const p = ok(await plan());
    expect(p.rows.map((r: { code: string }) => r.code)).toEqual(['RCC-FTG', 'RCC-COL', 'RCC-SLAB', 'BRICK', 'PLASTER', 'FLOOR']);
    expect(p.rows.every((r: { state: string; label: string }) => r.state === 'not_started' && r.label === 'Not started')).toBe(true);
    expect(p.rows[0].stageName).toBe('Plinth');
    expect((await call(w.app, w.supervisor, 'PUT', `/api/projects/${w.projectId}/inspection-plan`, { templateIds: six })).statusCode).toBe(403);
    // The manager's own order is kept when asked.
    ok(await setPlan([id('RCC-COL'), id('RCC-FTG')].concat(['RCC-SLAB', 'BRICK', 'PLASTER', 'FLOOR'].map(id)), { keepOrder: true }));
    expect(ok(await plan()).rows.map((r: { code: string }) => r.code).slice(0, 2)).toEqual(['RCC-COL', 'RCC-FTG']);
  });

  it('starting one moves it', async () => {
    const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { projectId: w.projectId, templateId: id('RCC-FTG'), inspectionDate: '2026-12-08', location: 'Footings, grid A' }), 201);
    const row = ok(await plan()).rows.find((r: { code: string }) => r.code === 'RCC-FTG');
    expect(row.inspectionId).toBe(q.id);
    expect(row.state).toBe('started');
    expect(row.label).toBe('Started 8 Dec 2026');
    // A second inspection of the same checklist does not take another row.
    ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { projectId: w.projectId, templateId: id('RCC-FTG'), inspectionDate: '2026-12-09', location: 'Footings, grid B' }), 201);
    expect(ok(await plan()).rows.find((r: { code: string }) => r.code === 'RCC-FTG').inspectionId).toBe(q.id);
  });

  it('removing one before any work needs no reason', async () => {
    const before = ok(await plan()).rows;
    const floor = before.find((r: { code: string }) => r.code === 'FLOOR');
    ok(await del(floor.id));
    expect(ok(await plan()).rows.map((r: { code: string }) => r.code)).not.toContain('FLOOR');
    // Dropped from the list too.
    ok(await setPlan(before.filter((r: { code: string }) => !['FLOOR', 'PLASTER'].includes(r.code)).map((r: { templateId: string }) => r.templateId), { keepOrder: true }));
    expect(ok(await plan()).rows).toHaveLength(4);
  });

  it('removing a started one is refused', async () => {
    const ftg = ok(await plan()).rows.find((r: { code: string }) => r.code === 'RCC-FTG');
    const res = await del(ftg.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('PLAN_HAS_INSPECTION');
    const put = await setPlan([id('RCC-COL')]);
    expect(put.statusCode).toBe(409);
    expect(put.json().code).toBe('PLAN_HAS_INSPECTION');
    expect(ok(await plan()).rows).toHaveLength(4);
  });
});
