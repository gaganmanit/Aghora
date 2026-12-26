import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { parties, projects } from '../db/schema/masters.js';
import { snags } from '../db/schema/quality.js';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';

// Pass 8, 4.4 (research QA2): a contractor's open snags as one WhatsApp text, and when it was sent.
let w: VoucherWorld;
let ram: string, shyam: string, bulk: string, otherProjectId: string;
let n = 0;
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const snag = (contractorId: string, unit: string, location: string, description: string, dueDate: string | null, status: 'open' | 'fixed' | 'closed' = 'open', projectId = w.projectId) => ({
  docNo: `SNG/FX/${String(++n).padStart(4, '0')}`, projectId, unit, unitKey: unit.toLowerCase(), location, description, category: 'civil' as const, severity: 'minor' as const,
  assigneeType: 'contractor' as const, assigneeContractorId: contractorId, dueDate, status, closedAt: status === 'closed' ? new Date() : null, createdBy: w.manager.id,
});
const share = (user: Signed, contractorId: string, projectId = w.projectId) => go(user, 'GET', `/api/snags/share-text?projectId=${projectId}&contractorId=${contractorId}`);

beforeAll(async () => {
  w = await voucherWorld();
  const contractor = async (name: string, phone: string | null) => (await w.db.insert(parties).values({ type: 'contractor', name, phone }).returning({ id: parties.id }))[0]!.id;
  ram = await contractor('Fictional Ram Tiles', '9876500022');
  shyam = await contractor('Fictional Shyam Plumbing', null);
  bulk = await contractor('Fictional Bulk Painters', null);
  const [other] = await w.db.insert(projects).values({ code: 'P-8', name: 'Fictional other site', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  otherProjectId = other!.id;
  await w.db.insert(snags).values([
    snag(ram, 'Flat 302', 'Kitchen', 'Tile hollow near sink', '2026-12-28'),
    snag(ram, 'Flat 101', 'Bath', 'Grout missing', null),
    snag(ram, 'Flat 204', 'Balcony', 'Skirting chipped', '2026-12-24'),
    snag(ram, 'Flat 305', 'Hall', 'Closed one', '2026-12-20', 'closed'),
    snag(shyam, 'Flat 302', 'Bath', 'Tap leaking', '2026-12-26'),
    snag(ram, 'Flat 9', 'Hall', 'Other site snag', '2026-12-22', 'open', otherProjectId),
    ...Array.from({ length: 60 }, (_, i) => snag(bulk, `Villa ${i + 1}`, 'Bedroom wall', `Patch and repaint the damp area number ${i + 1} near the window`, '2027-01-15')),
  ]);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('snag list to a contractor', () => {
  it('three open snags in due order', async () => {
    const s = ok(await share(w.supervisor, ram));
    expect(s.count).toBe(3);
    expect(s.phone).toBe('9876500022');
    const lines = s.text.split('\n').filter((l: string) => /^\d+\. /.test(l));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^1\. SNG\/FX\/\d+ · Flat 204 · Balcony: Skirting chipped \(by 24 Dec 2026\)$/);
    expect(lines[1]).toContain('Flat 302 · Kitchen: Tile hollow near sink (by 28 Dec 2026)');
    expect(lines[2]).toContain('Flat 101 · Bath: Grout missing');
    expect(s.text).not.toContain('Closed one');
    expect(s.text).not.toContain('Other site snag');
    expect(s.text).not.toContain('Tap leaking');
    expect(s.text.includes('₹')).toBe(false);
  });

  it('sixty snags cut at 1000 characters', async () => {
    const s = ok(await share(w.manager, bulk));
    expect(s.count).toBe(60);
    expect(s.text.length).toBeLessThanOrEqual(1000);
    expect(s.text).toMatch(/…and \d+ more in the list$/);
    const shown = s.text.split('\n').filter((l: string) => /^\d+\. /.test(l)).length;
    expect(s.text.endsWith(`…and ${60 - shown} more in the list`)).toBe(true);
  });

  it('notified date recorded', async () => {
    const r = ok(await go(w.supervisor, 'POST', '/api/snags/notified', { projectId: w.projectId, contractorId: ram }));
    expect(r.count).toBe(3);
    const rows = await w.db.select().from(snags).where(eq(snags.assigneeContractorId, ram));
    for (const row of rows) {
      if (row.status === 'open' && row.projectId === w.projectId) expect(row).toMatchObject({ notifiedBy: w.supervisor.id, notifiedAt: expect.any(Date) });
      else expect(row.notifiedAt).toBeNull();
    }
    const list = ok(await go(w.supervisor, 'GET', `/api/snags?projectId=${w.projectId}`));
    const one = list.find((x: { assigneeId?: string; description: string }) => x.description === 'Tile hollow near sink');
    expect(one).toMatchObject({ notifiedByName: expect.any(String), notifiedAt: expect.any(String) });
  });

  it("supervisor of another site cannot read or mark that site's list", async () => {
    expect((await share(w.supervisor, ram, otherProjectId)).statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', '/api/snags/notified', { projectId: otherProjectId, contractorId: ram })).statusCode).toBe(403);
  });
});
