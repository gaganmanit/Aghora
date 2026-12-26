import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raiseEscalation } from './escalations.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { voucherWorld, call, attachReceipt, type VoucherWorld } from '../test/fixtures.js';
import { projects } from '../db/schema/masters.js';
import { eq } from 'drizzle-orm';

/** Pass 11, 4.7 (research D2): the count of what waits for a person, with no names or amounts. */
let w: VoucherWorld;
let otherProjectId: string;

const count = (who: VoucherWorld['owner']) => call(w.app, who, 'GET', '/api/alerts/waiting-count');

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-9', name: 'Other site (fictional)', type: 'turnkey', siteAddress: 'Indore', stateCode: '23' }).returning({ id: projects.id });
  otherProjectId = p!.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the waiting count', () => {
  it('the count is approvals plus tickets', async () => {
    expect((await count(w.owner)).json()).toEqual({ approvals: 0, tickets: 0, total: 0 });
    // A voucher submitted by the accountant waits for the manager to verify.
    const v = await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: '2026-12-20', narration: 'Cement advance',
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 100_000 },
        { accountId: w.A['1110'], creditPaise: 100_000 },
      ],
    });
    expect(v.statusCode, v.body).toBe(201);
    await attachReceipt(w, v.json().id);
    expect((await call(w.app, w.accountant, 'POST', `/api/vouchers/${v.json().id}/submit`, {})).statusCode).toBe(200);
    await raiseEscalation(w.db, { source: 'manual', entityType: 'site_incident', entityId: w.projectId, title: 'Crane breakdown', level: 1, roles: ['manager'], projectId: w.projectId });
    const res = await count(w.manager);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ approvals: 1, tickets: 1, total: 2 });
  });

  it("a supervisor counts only his sites' tickets and no approvals", async () => {
    await raiseEscalation(w.db, { source: 'manual', entityType: 'site_incident', entityId: otherProjectId, title: 'Water tank leak', level: 1, roles: ['manager'], projectId: otherProjectId });
    const open = await w.db.select().from(escalationTickets).where(eq(escalationTickets.status, 'open'));
    expect(open).toHaveLength(2);
    expect((await count(w.supervisor)).json()).toEqual({ approvals: 0, tickets: 1, total: 1 });
    expect((await w.app.inject({ method: 'GET', url: '/api/alerts/waiting-count' })).statusCode).toBe(401);
  });
});
