import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { projects } from '../db/schema/masters.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { summaryText } from './text.js';

let w: VoucherWorld;
const summary = async (user: Signed) => {
  const res = await call(w.app, user, 'GET', '/api/alerts/summary-text');
  expect(res.statusCode, res.body).toBe(200);
  return res.json().text as string;
};

/**
 * Pass 11, 4.14: the WhatsApp summary counts the sites whose headcount reached the watch (3.6) on its
 * own line, for the office and for the supervisor of that site. It is not a money source.
 */
beforeAll(async () => {
  w = await voucherWorld();
  const [other] = await w.db.insert(projects).values({ code: 'P-2', name: 'Other site (fictional)', type: 'turnkey', siteAddress: 'Indore', stateCode: '23' }).returning();
  const since = new Date('2026-12-20T00:00:00Z');
  await w.db.insert(escalationTickets).values([
    { source: 'headcount_reached', entityType: 'project', entityId: w.projectId, title: 'P-1: 12 workers on 20 Dec 2026. Ask your labour consultant about registration.', projectId: w.projectId, since, level: 1 },
    { source: 'headcount_reached', entityType: 'project', entityId: other!.id, title: 'P-2: 11 workers on 20 Dec 2026. Ask your labour consultant about registration.', projectId: other!.id, since, level: 1 },
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('summary text, Pass 11', () => {
  it('the office counts every site to ask about', async () => {
    const text = await summary(w.owner);
    expect(text).toContain('Workers to ask about registration: 2');
    expect(text).not.toContain('Other alerts');
  });

  it('the supervisor counts his own site, with no money', async () => {
    const text = await summary(w.supervisor);
    expect(text).toContain('Workers to ask about registration: 1');
    expect(text).not.toContain('₹');
  });

  it('the line reads plainly', () => {
    expect(summaryText([{ source: 'headcount_reached', count: 3 }])).toBe('Workers to ask about registration: 3');
  });
});
