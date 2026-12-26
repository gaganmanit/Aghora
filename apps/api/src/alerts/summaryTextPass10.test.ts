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
 * Pass 10, 4.10: the sources added in Pass 10 get their own summary lines. MSME bills and retention
 * are money (office only); defect tickets, hires, wages and completion dates reach the site; TDS
 * certificates count on their own line within the statutory source.
 */
beforeAll(async () => {
  w = await voucherWorld();
  const since = new Date('2026-12-20T00:00:00Z');
  const ticket = (source: string, n: number, projectId: string | null, entityId = (i: number) => `${source}-${i}`) =>
    Array.from({ length: n }, (_, i) => ({ source, entityType: source, entityId: entityId(i), title: `Fictional ${source} ${i}`, projectId, since, level: 1 }));
  await w.db.insert(escalationTickets).values([
    ...ticket('msme_year_end', 2, null),
    ...ticket('retention_due', 1, w.projectId),
    ...ticket('dlp_ticket_overdue', 1, w.projectId),
    ...ticket('hire_overdue', 1, w.projectId),
    ...ticket('wages_unpaid', 1, w.projectId),
    ...ticket('completion_near', 1, w.projectId),
    ...ticket('statutory_due', 1, null, () => 'tds_certificate:2026-Q3'),
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('summary text, Pass 10 sources', () => {
  it('owner summary lists the new counts', async () => {
    const text = await summary(w.owner);
    for (const line of [
      'MSME bills to pay before 31 March: 2',
      'Retention falling due: 1',
      'Defect tickets past due: 1',
      'Hires past return date: 1',
      'Wages not paid on time: 1',
      'Completion date near: 1',
      'TDS certificates to give: 1',
    ])
      expect(text).toContain(line);
    expect(text).not.toContain('Returns or deposits due');
    expect(text).not.toContain('Other alerts');
  });

  it('supervisor summary has site items and no money', async () => {
    const text = await summary(w.supervisor);
    for (const line of ['Hires past return date: 1', 'Defect tickets past due: 1', 'Wages not paid on time: 1', 'Completion date near: 1']) expect(text).toContain(line);
    expect(text.includes('₹')).toBe(false);
    expect(text).not.toContain('Retention');
    expect(text).not.toContain('MSME');
    expect(text).not.toContain('TDS');
    expect(text).not.toContain('Other alerts');
  });

  it('the new sources get their own labels, not other alerts', () => {
    expect(summaryText([{ source: 'hire_overdue', count: 3 }, { source: 'tds_certificate_due', count: 2 }])).toBe('TDS certificates to give: 2\nHires past return date: 3');
  });
});
