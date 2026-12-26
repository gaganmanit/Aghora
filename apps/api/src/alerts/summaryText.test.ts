import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';

let w: BillWorld;
let devId: string;
let sequence = 0;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const post = (user: Signed, path: string, body: object = {}) => call(w.app, user, 'POST', path, body);
const summary = async (user: Signed) => ok(await call(w.app, user, 'GET', '/api/alerts/summary-text')).text as string;

async function overdueDemand() {
  const unit = ok(await post(w.owner, '/api/units', { projectId: devId, unitNo: 'SUM-' + ++sequence, unitType: '2BHK', areaSqft: '1000', ratePaise: 10_000 }), 201);
  const b = ok(await post(w.accountant, '/api/bookings', {
    unitId: unit.id, client: { partyId: w.clientId }, bookingDate: '2026-12-01', agreementValuePaise: 10_000_000, gstBps: 500, stages: [{ name: 'Plinth', bps: 10000 }],
  }), 201);
  const { invoiceId } = ok(await post(w.accountant, `/api/bookings/${b.id}/stages/${b.stages[0].id}/demand`, { invoiceDate: '2026-12-01', dueDate: '2026-12-10', earlyReason: 'Fictional booking stage' }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await post(user, `/api/sales-invoices/${invoiceId}/${action}`));
}

beforeAll(async () => {
  w = await billWorld();
  const [site] = await w.db.insert(projects).values({ code: 'SITE-A', name: 'Fictional site A', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  const [dev] = await w.db.insert(projects).values({ code: 'DEV-S', name: 'Fictional towers', type: 'development', reraNo: 'P-BPL-26-0099', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  devId = dev!.id;
  const [labour] = await w.db.insert(parties).values({ type: 'labour', name: 'Fictional mason' }).returning({ id: parties.id });
  await w.db.insert(attendance).values({ projectId: site!.id, partyId: labour!.id, date: '2026-12-22', status: 'P', markedBy: w.owner.id });
  await overdueDemand();
  await overdueDemand();
  await evaluateEscalations(w.db, new Date('2026-12-22T14:00:00Z'));
}, 90_000);
afterAll(async () => { await w?.ctx.close(); });

describe("Today's summary to send on WhatsApp", () => {
  it('owner summary lists missing reports and overdue demands', async () => {
    const text = await summary(w.owner);
    expect(text).toContain('Daily reports missing: 1 (SITE-A)');
    expect(text).toContain('Client demands overdue: 2 (₹2,10,000)');
    expect(text.startsWith('Daily reports missing')).toBe(true);
  });

  it('supervisor summary has no money', async () => {
    const text = await summary(w.supervisor);
    expect(text.includes('₹')).toBe(false);
    expect(text).not.toContain('Client demands');
    expect(text).not.toContain('SITE-A');
  });

  it('says so when nothing needs attention', async () => {
    const quiet = await w.newUser('9800000031', 'supervisor');
    expect(await summary(quiet)).toBe('Nothing needs attention today.');
  });

  it('summary is at most 1000 characters', async () => {
    const many = await w.db.insert(projects).values(Array.from({ length: 200 }, (_, i) => ({ code: `BULK-${i + 1}`, name: `Fictional bulk site ${i + 1}`, type: 'turnkey' as const, siteAddress: 'Bhopal', stateCode: '23' }))).returning({ id: projects.id });
    await w.db.insert(escalationTickets).values(many.map((p) => ({ source: 'dpr_missing', entityType: 'project_day', entityId: `${p.id}:2026-12-22`, title: 'No daily report by 7 pm', projectId: p.id, since: new Date('2026-12-22T13:30:00Z'), level: 1 })));
    const text = await summary(w.owner);
    expect(text.length).toBeLessThanOrEqual(1000);
    expect(text.endsWith('…and more in the app')).toBe(true);
    expect(text.startsWith('Daily reports missing: 201 (')).toBe(true);
  });
});
