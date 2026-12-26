import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 12, 1.2: length, breadth and height on a quoted line. Fictional names and rates. */
let w: VoucherWorld;
let phone = 9826012000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** Two walls of 10 x 10 ft, less a door of 3 x 7 ft. */
const WALLS = [
  { place: 'Hall, north wall', length: '10', height: '10' },
  { place: 'Hall, east wall', length: '10', height: '10' },
  { place: 'Hall, door', length: '3', height: '7', deduction: true },
];
const paint = (measures?: unknown[], qty = '1') => ({ trade: 'painting', description: 'Plastic emulsion, 2 coats', unit: 'sqft', qty, ratePaise: 2_800, ...(measures ? { measures } : {}) });

async function draft(lines: unknown[]) {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma (fictional)', phone: String(++phone), source: 'referral' }), 201);
  return go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), lines, stages: [{ name: 'On completion', bps: 10000 }] });
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('measurement rows on a works line (1.2)', () => {
  it('two walls of 10 x 10 ft less a 3 x 7 ft door give 179 sq ft', async () => {
    const q = ok(await draft([paint(WALLS, '500')]), 201);
    expect(q.lines[0]).toMatchObject({ qty: '179.000', amountPaise: 179 * 2_800 });
    expect(q.lines[0].measures).toEqual([
      { rowNo: 1, place: 'Hall, north wall', nos: '1.000', length: '10.000', breadth: null, height: '10.000', qty: '100.000', deduction: false },
      { rowNo: 2, place: 'Hall, east wall', nos: '1.000', length: '10.000', breadth: null, height: '10.000', qty: '100.000', deduction: false },
      { rowNo: 3, place: 'Hall, door', nos: '1.000', length: '3.000', breadth: null, height: '7.000', qty: '-21.000', deduction: true },
    ]);
    expect(q.works.taxablePaise).toBe(179 * 2_800);
  });

  it('the rows are still there after revising', async () => {
    const q = ok(await draft([paint(WALLS)]), 201);
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    const rev = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/revise`, {}), 201);
    expect(rev.lines[0].qty).toBe('179.000');
    expect(rev.lines[0].measures.map((m: { place: string; qty: string }) => [m.place, m.qty])).toEqual([
      ['Hall, north wall', '100.000'],
      ['Hall, east wall', '100.000'],
      ['Hall, door', '-21.000'],
    ]);
    // An edit of the draft that keeps the line keeps its rows.
    const edited = ok(await go(w.accountant, 'PATCH', `/api/quotations/${rev.id}`, { notes: 'Two coats on fresh putty' }));
    expect(edited.lines[0].measures).toHaveLength(3);
  });

  it('a typed quantity with no rows still works', async () => {
    const q = ok(await draft([paint(undefined, '1450')]), 201);
    expect(q.lines[0]).toMatchObject({ qty: '1450.000', amountPaise: 1450 * 2_800, measures: [] });
  });

  it('rows that come to zero are refused', async () => {
    const res = await draft([paint([{ place: 'Hall', length: '3', height: '7' }, { place: 'Door', length: '3', height: '7', deduction: true }])]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('LINE_ROWS_NOT_ABOVE_ZERO');
  });

  it('a row without its second dimension says what is missing', async () => {
    const res = await draft([paint([{ place: 'Hall', length: '10' }])]);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().message).toMatch(/breadth/);
  });

  it('the PDF body has no rows', async () => {
    const q = ok(await draft([paint(WALLS)]), 201);
    const printed = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}?print=1`));
    expect(printed.lines[0].qty).toBe('179.000');
    expect(printed.lines[0]).not.toHaveProperty('measures');
    expect(JSON.stringify(printed)).not.toContain('north wall');
  });
});
