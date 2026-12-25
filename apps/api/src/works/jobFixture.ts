import { expect } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { addDays } from '../sales/common.js';
import { call, SAMPLE, upload, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { userProjects } from '../db/schema/identity.js';

/** Pass 12: a works quotation drafted, approved, sent, accepted and converted. Fictional names and rates. */
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

export const JOB_FIXTURE_LINES = [
  { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10', ratePaise: 750_000 },
  { trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '2500', ratePaise: 3_000 },
  { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', qty: '4000', ratePaise: 2_500 },
];

export async function bookedWorks(world: VoucherWorld, name: string, phone: string, lines: unknown[] = JOB_FIXTURE_LINES) {
  const g = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(world.app, user, method, path, body);
  const lead = ok(await g(world.accountant, 'POST', '/api/leads', { name, phone, source: 'referral', location: 'Kolar Road, Bhopal' }), 201);
  const q = ok(await g(world.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: todayIst(), validUntil: addDays(todayIst(), 30), siteLocation: 'Kolar Road, Bhopal', lines, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }] }), 201);
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await g(world.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/accept`, {}));
  const b = ok(await g(world.accountant, 'POST', `/api/leads/${lead.id}/convert`, {
    quotationId: q.id, client: { partyId: world.clientId },
    project: { code: `JOB-${phone.slice(-4)}`, name: 'Fictional repaint', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
    bookingDate: todayIst(),
  }), 201);
  return { quotation: q, booking: b };
}


/** A turnkey quotation accepted in the smart tier and converted. */
export async function bookedTurnkey(world: VoucherWorld, name: string, phone: string) {
  const g = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(world.app, user, method, path, body);
  const lead = ok(await g(world.accountant, 'POST', '/api/leads', { name, phone, source: 'referral' }), 201);
  const q = ok(await g(world.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: todayIst(), validUntil: addDays(todayIst(), 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }],
    stages: [{ name: 'Advance', bps: 10000 }],
  }), 201);
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await g(world.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  ok(await g(world.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'smart' }));
  const b = ok(await g(world.accountant, 'POST', `/api/leads/${lead.id}/convert`, {
    quotationId: q.id, tier: 'smart', client: { partyId: world.clientId },
    project: { code: `TK-${phone.slice(-4)}`, name: 'Fictional house', siteAddress: 'Bhopal', stateCode: '23' }, bookingDate: todayIst(),
  }), 201);
  return { quotation: q, booking: b };
}

/** Puts `userId` on the site `projectId` (a supervisor sees only their sites). */
export async function onSite(world: VoucherWorld, userId: string, projectId: string) {
  await world.db.insert(userProjects).values({ userId, projectId }).onConflictDoNothing();
}

/** A site photo on a draft document, uploaded as `user`. */
export async function photo(world: VoucherWorld, user: Signed, docType: string, docId: string) {
  const res = await upload(world.app, user, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  expect(res.statusCode, res.body).toBe(201);
}
