import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parties, projects } from '../db/schema/masters.js';
import { leads, quotations } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import type { SearchResult } from './search.js';

// Pass 11, 4.11 (research AN2, U2): one search box.
let w: VoucherWorld;
let otherProjectId: string;
const find = async (user: Signed, q: string): Promise<SearchResult[]> => {
  const res = await call(w.app, user, 'GET', `/api/search?q=${encodeURIComponent(q)}`);
  expect(res.statusCode, res.body).toBe(200);
  return JSON.parse(res.body).results;
};

beforeAll(async () => {
  w = await voucherWorld();
  const [lead] = await w.db.insert(leads).values({ leadNo: 'LD/S/' + randomUUID().slice(0, 6), name: 'Mr R. Khanna (fictional)', phone: '+91 98765-43210', source: 'walk_in', createdBy: w.owner.id }).returning();
  await w.db.insert(quotations).values({ leadId: lead!.id, docNo: 'QT/26-27/0042', quoteDate: '2026-11-01', validUntil: '2026-12-01', builtUpSqft: '2000', gstBps: 1800, createdBy: w.owner.id });
  // Seven vendors with one word in common, for the limit.
  for (let i = 1; i <= 7; i++) await w.db.insert(parties).values({ type: 'vendor', name: `Khanna Hardware ${i} (fictional)` });
  await w.db.insert(vouchers).values({ type: 'payment', date: '2026-12-01', narration: 'Paid Khanna Hardware (fictional)', createdBy: w.accountant.id });
  await w.db.insert(vouchers).values({ type: 'payment', date: '2026-12-02', narration: 'Paid 25,000 to Verma (fictional), Rs. 1,250.50 more on 3 Dec', createdBy: w.accountant.id });
  const [other] = await w.db.insert(projects).values({ code: 'KH-02', name: 'Khanna second site (fictional)', type: 'turnkey', siteAddress: 'Indore', stateCode: '23' }).returning();
  otherProjectId = other!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('search', () => {
  it("a client's phone finds his lead and his quotation", async () => {
    for (const q of ['9876543210', '+91 98765 43210', '09876543210']) {
      const results = await find(w.accountant, q);
      expect(results.find((r) => r.kind === 'lead'), q).toMatchObject({ title: 'Mr R. Khanna (fictional)' });
      expect(results.find((r) => r.kind === 'quotation'), q).toMatchObject({ title: 'QT/26-27/0042', subtitle: 'Quotation for Mr R. Khanna (fictional)' });
    }
    const byName = await find(w.manager, 'khanna');
    expect(byName.map((r) => r.kind)).toEqual(expect.arrayContaining(['lead', 'quotation', 'party', 'voucher', 'project']));
    // No amounts anywhere.
    expect(JSON.stringify(byName)).not.toMatch(/₹|paise|amount/i);
  });

  it('a supervisor finds no sales or money records, and only his projects', async () => {
    const mine = await find(w.supervisor, 'khanna');
    expect(mine.filter((r) => r.kind !== 'project')).toEqual([]);
    expect(mine.some((r) => r.id === otherProjectId)).toBe(false);
    const own = await find(w.supervisor, 'a');
    expect(own).toEqual([]);
    const [project] = await w.db.select().from(projects).where((await import('drizzle-orm')).eq(projects.id, w.projectId));
    const found = await find(w.supervisor, project!.code);
    expect(found.map((r) => r.id)).toEqual([w.projectId]);
    expect(found[0]!.link).toBe(`/projects/${w.projectId}/setup`);
  });

  it('five of each at most', async () => {
    const results = await find(w.owner, 'khanna hardware');
    expect(results.filter((r) => r.kind === 'party')).toHaveLength(5);
    // Newest first.
    expect(results.find((r) => r.kind === 'party')!.title).toBe('Khanna Hardware 7 (fictional)');
    // The wildcards are taken literally.
    expect(await find(w.owner, '%%')).toEqual([]);
  });

  it('needs a sign-in', async () => {
    const res = await w.app.inject({ method: 'GET', url: '/api/search?q=khanna' });
    expect(res.statusCode).toBe(401);
  });

  it('review M-13: a narration shows no amounts, and none at all to a role that cannot open vouchers', async () => {
    const accountant = (await find(w.accountant, 'verma')).find((r) => r.kind === 'voucher')!;
    expect(accountant.subtitle).toContain('Paid … to Verma (fictional)');
    expect((accountant.subtitle ?? '').split(' · ').slice(2).join(' · ')).not.toMatch(/\d/);
    const manager = (await find(w.manager, 'verma')).find((r) => r.kind === 'voucher')!;
    expect(manager.subtitle).toBe('Payment · 2026-12-02');
  });
});
