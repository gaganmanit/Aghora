import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { postEntry } from '../accounting/posting.js';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

/** Pass 9, 3.5: the 1% construction cess is a status per project, with an estimate. Nothing is posted. */
let w: VoucherWorld;
let other: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const cess = (actor = w.accountant, projectId = w.projectId) => call(w.app, actor, 'GET', `/api/projects/${projectId}/cess`);
const post = (lines: Parameters<typeof postEntry>[1]['lines']) =>
  w.db.transaction((tx) => postEntry(tx, { date: '2026-12-10', narration: 'Fictional site cost', sourceType: 'test', sourceId: randomUUID(), prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }));

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P902', name: 'Fictional Other Site', type: 'turnkey', siteAddress: 'Fictional Road', stateCode: '23' }).returning({ id: projects.id });
  other = p!.id;
  // ₹21,00,000 of material and ₹1,00,000 back: ₹20,00,000 of cost on the site.
  await post([{ accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 210_000_000 }, { accountId: w.A['1110']!, creditPaise: 210_000_000 }]);
  await post([{ accountId: w.A['1110']!, debitPaise: 10_000_000 }, { accountId: w.A['5100']!, projectId: w.projectId, creditPaise: 10_000_000 }]);
  // Another site's cost and office cost without a site do not count.
  await post([{ accountId: w.A['5100']!, projectId: other, debitPaise: 50_000_000 }, { accountId: w.A['5800']!, debitPaise: 7_000_000 }, { accountId: w.A['1110']!, creditPaise: 57_000_000 }]);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('construction cess', () => {
  it('one per cent of cost to date', async () => {
    expect(ok(await cess())).toEqual({ projectId: w.projectId, status: 'ca_to_confirm', reason: null, rateBps: 100, costToDatePaise: 200_000_000, estimatePaise: 2_000_000, updatedAt: null, updatedByName: null });
    const applies = ok(await call(w.app, w.owner, 'PUT', `/api/projects/${w.projectId}/cess`, { status: 'applies' }));
    expect(applies).toMatchObject({ status: 'applies', estimatePaise: 2_000_000 });
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'project_cess'), eq(auditLog.entityId, w.projectId)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'create', actorId: w.owner.id, after: expect.objectContaining({ status: 'applies' }) });
  });

  it('exempt needs a reason', async () => {
    const res = ok(await call(w.app, w.owner, 'PUT', `/api/projects/${w.projectId}/cess`, { status: 'exempt' }), 422);
    expect(res.message).toBe(ERROR_MESSAGES.CESS_EXEMPT_REASON);
    const exempt = ok(await call(w.app, w.owner, 'PUT', `/api/projects/${w.projectId}/cess`, { status: 'exempt', reason: 'Fictional owner’s own house, cost under ₹50 lakh' }));
    expect(exempt).toMatchObject({ status: 'exempt', estimatePaise: null, costToDatePaise: 200_000_000 });
    // Only the owner decides.
    expect((await call(w.app, w.accountant, 'PUT', `/api/projects/${w.projectId}/cess`, { status: 'applies' })).statusCode).toBe(403);
    // The other site still waits for the CA.
    expect(ok(await cess(w.manager, other))).toMatchObject({ status: 'ca_to_confirm', costToDatePaise: 50_000_000, estimatePaise: 500_000 });
  });

  it('the contracts summary lists each active site', async () => {
    const summary = ok(await call(w.app, w.accountant, 'GET', '/api/contracts/summary'));
    expect(summary.cess).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: w.projectId, status: 'exempt', reason: expect.stringContaining('own house'), costToDatePaise: 200_000_000, estimatePaise: null }),
        expect.objectContaining({ projectId: other, projectCode: 'P902', status: 'ca_to_confirm', rateBps: 100, costToDatePaise: 50_000_000, estimatePaise: 500_000 }),
      ]),
    );
  });

  it('supervisor cannot read it', async () => {
    expect((await cess(w.supervisor)).statusCode).toBe(403);
  });
});
