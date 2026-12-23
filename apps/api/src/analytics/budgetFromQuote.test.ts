import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { bookings, leads, quotations, quotationTiers } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 8, 4.7 (research AN1): fill a project's budget from the accepted quotation's cost.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const SPLIT = { material: 5500, labour: 1500, subcontract: 2500, other: 500 };
const fill = (projectId: string, body: object = {}) => call(w.app, w.owner, 'POST', `/api/projects/${projectId}/budget/from-quotation`, body);
const setSplit = (value: unknown) => call(w.app, w.owner, 'PUT', '/api/settings/budget.split_bps', { value });

/** A turnkey booking on the project from a quotation of `sqft` with a cost rate on its tier. */
async function quotedBooking(projectId: string, costRatePaise: number | null, sqft = '2000') {
  const [lead] = await w.db.insert(leads).values({ leadNo: 'LD/' + randomUUID().slice(0, 8), name: 'Fictional client', phone: '9876500000', source: 'walk_in', createdBy: w.owner.id }).returning();
  const [q] = await w.db.insert(quotations).values({ leadId: lead!.id, quoteDate: '2026-11-01', validUntil: '2026-12-01', builtUpSqft: sqft, gstBps: 1800, createdBy: w.owner.id }).returning();
  await w.db.insert(quotationTiers).values({
    quotationId: q!.id, tier: 'smart', label: 'Smart', listRatePaise: 250_000, ratePaise: 250_000, costRatePaise, specs: [],
    constructionPaise: 500_000_000, extrasPaise: 0, taxablePaise: 500_000_000, cgstPaise: 0, sgstPaise: 0, roundOffPaise: 0, totalPaise: 500_000_000,
  });
  await w.db.insert(bookings).values({
    bookingNo: 'BK/BQ/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId, clientPartyId: w.gstClientId, quotationId: q!.id, tier: 'smart',
    bookingDate: '2026-11-05', agreementDate: '2026-11-05', agreementValuePaise: 500_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  });
}

beforeAll(async () => {
  w = await billWorld();
  await quotedBooking(w.projectId, 180_000);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('budget from the quotation', () => {
  it('no split set', async () => {
    fails(await fill(w.projectId), 409, 'BUDGET_SPLIT_NOT_SET');
  });

  it('cost times area split by the setting', async () => {
    ok(await setSplit(SPLIT));
    const row = ok(await fill(w.projectId));
    const by = Object.fromEntries(row.heads.map((h: { head: string; budgetPaise: number }) => [h.head, h.budgetPaise]));
    expect(by).toEqual({ material: 198_000_000, labour: 54_000_000, subcontract: 90_000_000, assets: 0, wastage: 0, other: 18_000_000 });
    expect(row.budgetPaise).toBe(360_000_000);
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entityId, w.projectId));
    expect(audit.some((a) => a.entity === 'project_budgets' && (a.after as { source?: string }).source === 'quotation')).toBe(true);
  });

  it('existing budget needs replace', async () => {
    fails(await fill(w.projectId), 409, 'BUDGET_EXISTS');
    ok(await fill(w.projectId, { replace: true }));
  });

  it('rounding leaves the remainder on material', async () => {
    ok(await setSplit({ material: 3334, labour: 3333, subcontract: 3333 }));
    const p = ok(await call(w.app, w.owner, 'POST', '/api/projects', { code: 'BQ-R', name: 'Fictional rounding site', type: 'turnkey', siteAddress: 'Fictional', stateCode: '23' }), 201).id;
    await quotedBooking(p, 100_001, '1');
    const row = ok(await fill(p));
    const by = Object.fromEntries(row.heads.map((h: { head: string; budgetPaise: number }) => [h.head, h.budgetPaise]));
    // ₹1,000.01 × 1 sq ft: 100,001 × 3,333 / 10,000 = 33,330.3 → 33,330; material 33,340.3 → 33,340, plus the 1 paisa left.
    expect(by).toMatchObject({ labour: 33_330, subcontract: 33_330, material: 33_341 });
  });

  it('no cost on the tier', async () => {
    const p = ok(await call(w.app, w.owner, 'POST', '/api/projects', { code: 'BQ-N', name: 'Fictional no-cost site', type: 'turnkey', siteAddress: 'Fictional', stateCode: '23' }), 201).id;
    await quotedBooking(p, null);
    fails(await fill(p), 409, 'NO_QUOTE_COST');
  });

  it('a split that does not add up to 100% is refused, and an accountant cannot fill the budget', async () => {
    fails(await setSplit({ material: 5000, labour: 1000 }), 400, 'VALIDATION');
    fails(await call(w.app, w.accountant, 'POST', `/api/projects/${w.projectId}/budget/from-quotation`, {}), 403, 'FORBIDDEN');
  });
});
