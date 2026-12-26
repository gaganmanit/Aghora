import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { salesInvoices } from '../db/schema/bills.js';
import { projects } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let projectId: string;
let sequence = 0;
const date = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const post = (user: Signed, path: string, body: object = {}) => call(w.app, user, 'POST', path, body);
beforeAll(async () => {
  w = await billWorld();
  const [project] = await w.db.insert(projects).values({
    code: 'DEMAND-RECOVERY', name: 'Fictional recovery project', type: 'development', reraNo: 'P-BPL-26-0099', siteAddress: 'Fictional Bhopal site', stateCode: '23',
  }).returning({ id: projects.id });
  projectId = project!.id;
});
afterAll(async () => { await w?.ctx.close(); });

async function booking() {
  const unit = ok(await post(w.owner, '/api/units', {
    projectId, unitNo: 'REC-' + ++sequence, unitType: '2BHK', areaSqft: '1000', ratePaise: 10_000,
  }), 201);
  return ok(await post(w.accountant, '/api/bookings', {
    unitId: unit.id, client: { partyId: w.clientId }, bookingDate: date,
    agreementValuePaise: 10_000_000, gstBps: 500, stages: [{ name: 'Plinth', bps: 10000 }],
  }), 201);
}
const demand = (b: { id: string; stages: { id: string }[] }, user = w.accountant) =>
  post(user, `/api/bookings/${b.id}/stages/${b.stages[0]!.id}/demand`, { invoiceDate: date, earlyReason: 'Fictional booking stage' });

it('replaces a cancelled posted stage invoice while retaining its original accounting record', async () => {
  const b = await booking();
  const original = ok(await demand(b), 201).invoiceId;
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    ok(await post(user, `/api/sales-invoices/${original}/${action}`));
  const posted = ok(await call(w.app, w.accountant, 'GET', '/api/sales-invoices/' + original));
  expect(posted).toMatchObject({ status: 'posted', totalPaise: 10_500_000 });
  ok(await post(w.owner, `/api/sales-invoices/${original}/cancel`, { comment: 'Correct the demand date before reissuing' }));
  const reopened = ok(await call(w.app, w.accountant, 'GET', '/api/bookings/' + b.id));
  expect(reopened.stages[0]).toMatchObject({ state: 'pending', invoiceId: original, invoiceStatus: 'cancelled' });
  expect(reopened.money).toMatchObject({ demandedPaise: 0, outstandingPaise: 0 });
  const replacement = ok(await demand(b), 201).invoiceId;
  expect(replacement).not.toBe(original);
  const after = ok(await call(w.app, w.accountant, 'GET', '/api/bookings/' + b.id));
  expect(after.stages[0]).toMatchObject({ state: 'demanded', invoiceId: replacement, invoiceStatus: 'draft' });
  expect(after.money).toMatchObject({ demandedPaise: 0, outstandingPaise: 0 });
  expect(ok(await call(w.app, w.accountant, 'GET', '/api/sales-invoices/' + replacement)))
    .toMatchObject({ totalPaise: 10_500_000, partyId: b.clientPartyId, projectId });
  expect(ok(await call(w.app, w.accountant, 'GET', '/api/sales-invoices/' + original)))
    .toMatchObject({ status: 'cancelled', docNo: posted.docNo, journalEntryId: posted.journalEntryId });
});

it('allows one competing replacement after discard and refuses duplicate and manager demands', async () => {
  const b = await booking();
  const original = ok(await demand(b), 201).invoiceId;
  ok(await post(w.accountant, `/api/sales-invoices/${original}/discard`));
  const before = await w.db.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.projectId, projectId));
  const attempts = await Promise.all([demand(b), demand(b)]);
  expect(attempts.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(attempts.find((r) => r.statusCode === 409)!.json().code).toBe('ALREADY_DEMANDED');
  expect(await w.db.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.projectId, projectId))).toHaveLength(before.length + 1);
  const forbidden = await demand(b, w.manager);
  expect(forbidden.statusCode).toBe(403);
  expect(forbidden.json().code).toBe('FORBIDDEN');
});

it('refuses replacement after booking cancellation without creating an invoice or changing the stage', async () => {
  const b = await booking();
  const original = ok(await demand(b), 201).invoiceId;
  ok(await post(w.accountant, `/api/sales-invoices/${original}/discard`));
  ok(await post(w.owner, `/api/bookings/${b.id}/cancel`, { reason: 'Customer withdrew' }));
  const before = await w.db.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.projectId, projectId));
  const refused = await demand(b);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().code).toBe('BOOKING_CANCELLED');
  expect(await w.db.select({ id: salesInvoices.id }).from(salesInvoices).where(eq(salesInvoices.projectId, projectId))).toHaveLength(before.length);
  const after = ok(await call(w.app, w.accountant, 'GET', '/api/bookings/' + b.id));
  expect(after).toMatchObject({ stage: 'cancelled' });
  expect(after.stages[0]).toMatchObject({ state: 'pending', invoiceId: original, invoiceStatus: 'cancelled' });
});
