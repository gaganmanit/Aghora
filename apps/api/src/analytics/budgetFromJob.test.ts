import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { projectBudgets } from '../db/schema/analytics.js';
import { bookings, jobLines, tradeRates } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, worksJob } from '../works/billFixture.js';

/** Pass 12, 4.6 (research AN2, U4): a works job's budget from its lines at our cost rate. Fictional names and rates. */
let w: VoucherWorld;
const SPLIT = { material: 5500, labour: 1500, subcontract: 2500, other: 500 };
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const fill = (projectId: string, body: object = {}) => go(w.owner, 'POST', `/api/projects/${projectId}/budget/from-quotation`, body);
const heads = async (projectId: string) =>
  Object.fromEntries((await w.db.select().from(projectBudgets).where(eq(projectBudgets.projectId, projectId))).map((b) => [b.head, b.amountPaise]));

// ₹8,000 of brickwork (10 cum at ₹800) and ₹12,000 of plaster (2,500 sq ft at ₹4.80) at our cost.
const BRICK = { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10', ratePaise: 100_000 };
const PLASTER = { trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '2500', ratePaise: 650 };
const COST: Record<string, number> = { [BRICK.description]: 80_000, [PLASTER.description]: 480 };
const SKIRTING = { trade: 'flooring_tiling', description: 'Skirting', unit: 'rft', qty: '100', ratePaise: 9_000 };

async function signed(lines: unknown[]) {
  const j = await worksJob(w, lines);
  await w.db.update(bookings).set({ stage: 'booked', agreementDate: todayIst() }).where(eq(bookings.id, j.booking.id));
  // Our cost per line, as the trade rate list would have given it (Skirting has none).
  for (const l of await w.db.select().from(jobLines).where(eq(jobLines.bookingId, j.booking.id))) {
    await w.db.update(jobLines).set({ costRatePaise: COST[l.description] ?? null }).where(eq(jobLines.id, l.id));
  }
  return j;
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  ok(await go(w.owner, 'PUT', '/api/settings/budget.split_bps', { value: SPLIT }));
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('budget from a works job (4.6)', () => {
  it('two lines of ₹8,000 and ₹12,000 cost give a ₹20,000 budget, split as the setting says', async () => {
    const j = await signed([BRICK, PLASTER]);
    const row = ok(await fill(j.booking.projectId));
    expect(row.notInBudget).toEqual([]);
    expect(await heads(j.booking.projectId)).toEqual({ material: 1_100_000, labour: 300_000, subcontract: 500_000, other: 100_000 });
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'project_budgets'), eq(auditLog.entityId, j.booking.projectId)));
    expect(audit!.after).toMatchObject({ source: 'job_lines', bookingNo: j.booking.bookingNo });
  });

  it('a line with no cost rate is named and left out', async () => {
    const j = await signed([BRICK, PLASTER, SKIRTING]);
    const row = ok(await fill(j.booking.projectId));
    expect(row.notInBudget).toEqual([{ lineNo: 3, description: 'Skirting' }]);
    expect(Object.values(await heads(j.booking.projectId)).reduce((s, v) => s + v, 0)).toBe(2_000_000);
    // Every line without a cost: nothing to fill from.
    const none = await signed([SKIRTING]);
    const res = refused(await fill(none.booking.projectId), 409, 'NO_QUOTE_COST');
    expect(res.message).toBe(ERROR_MESSAGES.NO_QUOTE_COST);
  });

  it("an agreed extra's line is counted", async () => {
    const [rate] = await w.db
      .insert(tradeRates)
      .values({ trade: 'flooring_tiling', description: 'Vitrified tile flooring', unit: 'sqft', costRatePaise: 3_000, sellRatePaise: 4_500, sac: '995454', gstBps: 1800, createdBy: w.owner.id, updatedBy: w.owner.id })
      .returning({ id: tradeRates.id });
    const j = await signed([BRICK]);
    const e = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/extras`, { description: 'Extra flooring in the store room', lines: [{ tradeRateId: rate!.id, description: 'Vitrified tile flooring', qty: '20' }] }), 201);
    const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId: w.clientId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    const doc = ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201);
    ok(await go(w.manager, 'POST', `/api/booking-extras/${e.id}/agree`, { note: 'Client replied YES (fictional)', documentId: doc.id }));
    ok(await fill(j.booking.projectId));
    // ₹8,000 of brickwork and 20 sq ft of tiles at ₹30.
    expect(Object.values(await heads(j.booking.projectId)).reduce((s, v) => s + v, 0)).toBe(800_000 + 60_000);
  });
});
