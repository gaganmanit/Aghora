import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';
import { summaryText } from './text.js';

let w: VoucherWorld;
const summary = async (user: Signed) => {
  const res = await call(w.app, user, 'GET', '/api/alerts/summary-text');
  expect(res.statusCode, res.body).toBe(200);
  return res.json().text as string;
};

/**
 * Pass 9, 4.7 (research D3): the sources added in Pass 9 get their own summary lines. Stages ready
 * to demand are money (office only); client choices due reach the site; a 26Q statement counts on
 * its own line within the statutory source.
 */
beforeAll(async () => {
  w = await voucherWorld();
  const since = new Date('2026-12-20T00:00:00Z');
  const ticket = (source: string, n: number, projectId: string | null, entityId = (i: number) => `${source}-${i}`) =>
    Array.from({ length: n }, (_, i) => ({ source, entityType: source, entityId: entityId(i), title: `Fictional ${source} ${i}`, projectId, since, level: 1 }));
  await w.db.insert(escalationTickets).values([
    ...ticket('demand_not_raised', 2, w.projectId),
    ...ticket('choice_due', 1, w.projectId),
    ...ticket('statutory_due', 1, null, () => 'gstr3b:2026-11'),
    ...ticket('statutory_due', 1, null, () => 'tds_return:2026-Q3'),
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('summary text, Pass 9 sources', () => {
  it('owner summary lists the new counts', async () => {
    const text = await summary(w.owner);
    for (const line of ['Stages ready to demand: 2', 'Client choices due: 1', 'Returns or deposits due: 1', 'TDS statement due: 1']) expect(text).toContain(line);
    expect(text).not.toContain('Other alerts');
  });

  it('supervisor summary has choices and no money', async () => {
    const text = await summary(w.supervisor);
    expect(text).toContain('Client choices due: 1');
    expect(text.includes('₹')).toBe(false);
    expect(text).not.toContain('Stages ready to demand');
    expect(text).not.toContain('TDS statement due');
    expect(text).not.toContain('Other alerts');
  });

  it('the new sources get their own labels, not other alerts', () => {
    expect(summaryText([{ source: 'demand_not_raised', count: 3 }, { source: 'choice_due', count: 2 }])).toBe('Stages ready to demand: 3\nClient choices due: 2');
  });
});
