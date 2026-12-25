import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, worksJob } from '../works/billFixture.js';
import { seedQaTemplates } from './starter-templates.js';

/** Pass 12, 3.10: checklists by trade, proposed from a works job's lines. Fictional names and rates. */
let w: VoucherWorld;
type Template = { id: string; code: string; name: string; trade: string | null; stage: string };
const templates = async () => ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')) as Template[];
const BRICK_PAINT = [
  { trade: 'brickwork', description: 'Boundary wall in 9 inch brick', unit: 'cft', qty: '400', ratePaise: 9_000 },
  { trade: 'painting', description: 'Exterior paint, two coats', unit: 'sqft', qty: '1200', ratePaise: 1_800 },
];

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('checklists by trade (3.10)', () => {
  it('a brickwork and painting job proposes those two checklists and no RCC ones', async () => {
    const j = await worksJob(w, BRICK_PAINT);
    const s = ok(await call(w.app, w.manager, 'GET', `/api/projects/${j.booking.projectId}/inspection-plan/suggested`));
    expect(s.templates.map((t: Template) => t.code)).toEqual(['BRICK', 'PAINT']);
    expect(s.trades).toEqual(['brickwork', 'painting']);
    // Nothing is planned until the office saves it through the plan.
    expect(ok(await call(w.app, w.manager, 'GET', `/api/projects/${j.booking.projectId}/inspection-plan`)).rows).toEqual([]);
    refused(await call(w.app, w.supervisor, 'GET', `/api/projects/${j.booking.projectId}/inspection-plan/suggested`), 403, 'FORBIDDEN');
    // A site with no works job proposes none.
    expect(ok(await call(w.app, w.manager, 'GET', `/api/projects/${w.projectId}/inspection-plan/suggested`)).templates).toEqual([]);
  });

  it('the new starters are added once, with their trade', async () => {
    const all = await templates();
    const pick = (code: string) => all.filter((t) => t.code === code);
    expect(pick('PAINT')).toEqual([expect.objectContaining({ trade: 'painting', stage: 'finishing' })]);
    expect(pick('FCEIL')).toEqual([expect.objectContaining({ trade: 'false_ceiling', stage: 'finishing' })]);
    expect(pick('DOORWIN')).toEqual([expect.objectContaining({ trade: 'doors_windows', stage: 'finishing' })]);
    expect(pick('DEMO')).toEqual([expect.objectContaining({ trade: 'demolition', stage: 'other' })]);
    expect(pick('BRICK')[0]!.trade).toBe('brickwork');
    expect(pick('FINISH')[0]!.trade).toBeNull();
    expect(await w.db.transaction((tx) => seedQaTemplates(tx))).toBe(0);
    expect((await templates()).length).toBe(all.length);
  });

  it('an edited starter keeps its edits', async () => {
    const paint = (await templates()).find((t) => t.code === 'PAINT')!;
    ok(await call(w.app, w.manager, 'PATCH', `/api/qa-templates/${paint.id}`, { name: 'Painting (our way)', trade: 'putty_pop' }));
    await w.db.transaction((tx) => seedQaTemplates(tx));
    const after = ok(await call(w.app, w.manager, 'GET', `/api/qa-templates/${paint.id}`));
    expect(after).toMatchObject({ name: 'Painting (our way)', trade: 'putty_pop' });
    refused(await call(w.app, w.manager, 'PATCH', `/api/qa-templates/${paint.id}`, { trade: 'masonry' }), 422, 'UNKNOWN_TRADE');
    ok(await call(w.app, w.manager, 'PATCH', `/api/qa-templates/${paint.id}`, { name: 'Painting', trade: 'painting' }));
  });
});
