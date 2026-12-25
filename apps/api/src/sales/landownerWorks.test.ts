import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { units } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, verifiedSheet, wall } from '../works/billFixture.js';
import { onSite } from '../works/jobFixture.js';
import { addDays } from './common.js';

/** Pass 12, 3.3: extra work for a land owner in their own unit. Fictional names and rates. */
let w: VoucherWorld;
let jvProject: string;
let ownerUnit: string;
let saleUnit: string;
let phone = 9826030000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const TILING = [{ trade: 'flooring_tiling', description: 'Extra wall tiling in the kitchen', unit: 'sqft', qty: '200', ratePaise: 6_000 }];

async function quote(forUnitId: string) {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: `Mr R. Gupta ${++phone} (fictional)`, phone: String(phone), source: 'referral' }), 201);
  const res = await go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), forUnitId, lines: TILING, stages: [{ name: 'On completion', bps: 10000 }] });
  return { lead, res };
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  const [p] = await w.db.insert(projects).values({ code: 'JV-FIX', name: 'Fictional JV apartments', type: 'development', siteAddress: 'Bhopal (fictional)', stateCode: '23' }).returning({ id: projects.id });
  jvProject = p!.id;
  const unit = async (unitNo: string, share: 'sale' | 'landowner') =>
    (await w.db.insert(units).values({ projectId: jvProject, unitNo, unitType: '2BHK', areaSqft: '1000', ratePaise: 6_000_000_000, share, createdBy: w.owner.id } as never).returning({ id: units.id }))[0]!.id;
  ownerUnit = await unit('201', 'landowner');
  saleUnit = await unit('202', 'sale');
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("a land owner's works job (3.3)", () => {
  it('quote extra tiling for unit 201: it bills to the land owner, the cost lands on the JV project, and the unit is still not saleable', async () => {
    const { lead, res } = await quote(ownerUnit);
    const q = ok(res, 201);
    expect(q).toMatchObject({ forUnitId: ownerUnit, forUnit: { unitNo: '201', projectName: 'Fictional JV apartments' } });
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, {}));
    const before = await w.db.select({ id: projects.id }).from(projects);
    const b = ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/convert`, { quotationId: q.id, client: { partyId: w.clientId }, bookingDate: today }), 201);
    expect(b).toMatchObject({ kind: 'turnkey', projectId: jvProject, unitId: null, forUnitId: ownerUnit, clientPartyId: w.clientId });
    expect(await w.db.select({ id: projects.id }).from(projects)).toHaveLength(before.length);
    const lines = ok(await go(w.manager, 'GET', `/api/bookings/${b.id}/job-lines`));
    expect(lines).toEqual([expect.objectContaining({ trade: 'flooring_tiling', qty: '200.000' })]);
    // Measured and billed: the invoice is the land owner's (the quotation's client), on the JV project.
    await onSite(w, w.supervisor.id, jvProject);
    await verifiedSheet(w, b.id, [wall(lines[0].id, '20', 'Kitchen')]);
    const bill = ok(await go(w.accountant, 'POST', `/api/bookings/${b.id}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Land owner signs next visit' }), 201);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${bill.salesInvoiceId}`));
    expect(inv).toMatchObject({ partyId: w.clientId, projectId: jvProject, taxablePaise: 1_200_000 });
    const [u] = await w.db.select().from(units).where(eq(units.id, ownerUnit));
    expect(u).toMatchObject({ share: 'landowner', status: 'available', bookingId: null });
    refused(await go(w.accountant, 'POST', '/api/bookings', { unitId: ownerUnit, client: { name: 'Fictional unit buyer' }, bookingDate: today, agreementValuePaise: 400_000_000, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] }), 409, 'UNIT_LANDOWNER_SHARE');
  });

  it('a sale unit cannot be named', async () => {
    const { res } = await quote(saleUnit);
    refused(res, 422, 'UNIT_NOT_LANDOWNER');
  });

  it('no new project is made', async () => {
    const { lead, res } = await quote(ownerUnit);
    const q = ok(res, 201);
    for (const [who, step] of [[w.accountant, 'submit'], [w.owner, 'approve'], [w.accountant, 'send'], [w.accountant, 'accept']] as const) ok(await go(who, 'POST', `/api/quotations/${q.id}/${step}`, {}));
    const count = (await w.db.select({ id: projects.id }).from(projects)).length;
    // A project in the body is ignored: the job belongs to the unit's project.
    const b = ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/convert`, { quotationId: q.id, client: { partyId: w.clientId }, bookingDate: today, project: { code: 'LO-201', name: 'Should not be made', siteAddress: 'x', stateCode: '23' } }), 201);
    expect(b.projectId).toBe(jvProject);
    expect((await w.db.select({ id: projects.id }).from(projects)).length).toBe(count);
  });
});
