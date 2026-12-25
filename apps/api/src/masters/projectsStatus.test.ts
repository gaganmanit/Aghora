import { afterAll, beforeAll, expect, it } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

/** Pass 12, 4.8: the projects list by status; no parameter lists all, as before. Fictional names. */
let w: VoucherWorld;
beforeAll(async () => {
  w = await voucherWorld();
  await w.db.insert(projects).values({ code: 'P-OLD', name: 'Old fictional repaint', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23', status: 'closed' });
});
afterAll(async () => {
  await w?.ctx.close();
});

it('status=active leaves closed projects out; no parameter lists all', async () => {
  const codes = async (q: string) => (JSON.parse((await call(w.app, w.accountant, 'GET', `/api/projects${q}`)).body) as Array<{ code: string }>).map((p) => p.code);
  expect(await codes('')).toEqual(['P-1', 'P-OLD']);
  expect(await codes('?status=active')).toEqual(['P-1']);
  expect(await codes('?status=closed')).toEqual(['P-OLD']);
  expect((await call(w.app, w.accountant, 'GET', '/api/projects?status=gone')).statusCode).toBe(400);
});
