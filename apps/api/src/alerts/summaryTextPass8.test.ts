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
 * Pass 8, 4.9: one open ticket of each new source. Site sources carry the supervisor's project;
 * money sources carry none (as their sources do).
 */
beforeAll(async () => {
  w = await voucherWorld();
  const since = new Date('2026-12-20T00:00:00Z');
  const ticket = (source: string, n: number, projectId: string | null) =>
    Array.from({ length: n }, (_, i) => ({ source, entityType: source, entityId: `${source}-${i}`, title: `Fictional ${source} ${i}`, projectId, since, level: 1 }));
  await w.db.insert(escalationTickets).values([
    ...ticket('indent_not_ordered', 2, w.projectId),
    ...ticket('stage_late', 1, w.projectId),
    ...ticket('cube_test_due', 3, w.projectId),
    ...ticket('itc_180_days', 1, null),
    ...ticket('jv_tranche_due', 2, null),
    ...ticket('statutory_due', 2, null),
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('summary text, Pass 8 sources', () => {
  it('owner summary lists the new counts', async () => {
    const text = await summary(w.owner);
    for (const line of ['Indents not ordered: 2', 'Stages late: 1', 'Cube results due: 3', 'Bills near 180 days: 1', 'Land payments due: 2', 'Returns or deposits due: 2']) {
      expect(text).toContain(line);
    }
    expect(text).not.toContain('Other alerts');
  });

  it('supervisor summary has no money lines', async () => {
    const text = await summary(w.supervisor);
    expect(text.includes('₹')).toBe(false);
    expect(text).not.toContain('Bills near 180 days');
    expect(text).not.toContain('Land payments due');
    expect(text).not.toContain('Returns or deposits due');
    expect(text).toContain('Indents not ordered: 2');
    expect(text).toContain('Stages late: 1');
    expect(text).toContain('Cube results due: 3');
  });

  it('land-payment tickets get their own label, not other alerts', () => {
    expect(summaryText([{ source: 'jv_tranche_due', count: 4 }])).toBe('Land payments due: 4');
  });

  it('a money source with a project is still hidden from a supervisor', async () => {
    // Defence in depth: even if a future change tagged one with a site, the supervisor does not see it.
    await w.db.insert(escalationTickets).values([
      { source: 'statutory_due', entityType: 'compliance', entityId: 'tagged-1', title: 'Fictional tagged return', projectId: w.projectId, since: new Date('2026-12-20T00:00:00Z'), level: 1 },
      { source: 'itc_180_days', entityType: 'purchase_bill', entityId: 'tagged-2', title: 'Fictional tagged bill', projectId: w.projectId, since: new Date('2026-12-20T00:00:00Z'), level: 1 },
      { source: 'jv_tranche_due', entityType: 'jv_tranche', entityId: 'tagged-3', title: 'Fictional tagged tranche', projectId: w.projectId, since: new Date('2026-12-20T00:00:00Z'), level: 1 },
    ]);
    const text = await summary(w.supervisor);
    expect(text).not.toContain('Returns or deposits');
    expect(text).not.toContain('Bills near 180');
    expect(text).not.toContain('Land payments');
    expect(text).not.toContain('Other alerts');
  });
});
