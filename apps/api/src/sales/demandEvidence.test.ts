import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { salesInvoices } from '../db/schema/bills.js';
import { bookings, bookingStages, leadActivities, leads } from '../db/schema/sales.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 7, 2.5 (research B2): a stage demand asks why when the site has not recorded the stage.
let w: BillWorld;
let bookingId: string;
let leadId: string;
const stageIds = new Map<string, string>();
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const act = (user: Signed, resource: string, id: string, action: string, body: object = {}) => call(w.app, user, 'POST', `/api/${resource}/${id}/${action}`, body);
const demand = (stage: string, body: object = {}) =>
  call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageIds.get(stage)}/demand`, { invoiceDate: '2026-12-20', ...body });
const detail = async () => ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`));
const stageOf = async (name: string) => (await detail()).stages.find((s: { name: string }) => s.name === name);

beforeAll(async () => {
  w = await billWorld();
  const [lead] = await w.db.insert(leads).values({ leadNo: 'LD/FIX/' + randomUUID(), name: 'Fictional demand client', phone: '9800012399', source: 'referral', stage: 'won', createdBy: w.accountant.id }).returning();
  leadId = lead!.id;
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID(), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId, leadId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 10_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  const names = ['Roof slab', 'First floor slab', 'Plinth', 'Handover'];
  const rows = await w.db.insert(bookingStages).values(names.map((name, i) => ({ bookingId, lineNo: i + 1, name, bps: 2500, amountPaise: 2_500_000 }))).returning();
  for (const r of rows) stageIds.set(r.name, r.id);
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

it('no site evidence and no reason is refused', async () => {
  const invoices = async () => (await w.db.select({ n: sql<number>`count(*)::int` }).from(salesInvoices))[0]!.n;
  const before = await invoices();
  expect((await stageOf('Roof slab')).siteDone).toBeNull();
  for (const body of [{}, { earlyReason: '  ok  ' }]) {
    const res = await demand('Roof slab', body);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toEqual({ code: 'STAGE_NOT_DONE_ON_SITE', message: 'The site has not recorded this stage as done. Say why you are raising it now.' });
  }
  expect(await invoices()).toBe(before);
  expect((await stageOf('Roof slab')).invoiceId).toBeNull();
});

it('a reason lets it through and is recorded', async () => {
  const { invoiceId } = ok(await demand('Roof slab', { earlyReason: 'client asked for advance' }), 201);
  const [invoice] = await w.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
  expect(invoice!.notes).toContain('Raised before site completion: client asked for advance');
  const history = await w.db.select().from(leadActivities).where(eq(leadActivities.leadId, leadId)).orderBy(asc(leadActivities.at));
  expect(history.at(-1)!.body).toContain('Raised before site completion: client asked for advance');
});

it('achieved work-order stage needs no reason', async () => {
  const contractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Fictional slab contractor', pan: 'ABCPS1234K', profile: { model: 'labour_only' } }), 201).id;
  const card = ok(await call(w.app, w.owner, 'POST', '/api/rate-cards', {
    contractorId, title: 'Fictional slab rate', validFrom: '2026-12-01',
    items: [{ description: 'Slab labour', uom: 'sqm', measureType: 'area', ratePaise: 10_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Fictional slab order',
    woDate: '2026-12-01', retentionBps: 0, items: [{ rateItemId: card.items[0]!.id, qty: '50' }], milestones: [{ name: 'First Floor Slab' }],
  }), 201);
  ok(await act(w.accountant, 'work-orders', wo.id, 'submit'));
  ok(await act(w.manager, 'work-orders', wo.id, 'verify'));
  ok(await act(w.owner, 'work-orders', wo.id, 'approve'));
  const issued = ok(await call(w.app, w.manager, 'GET', '/api/work-orders/' + wo.id));
  ok(await act(w.manager, 'work-orders', `${wo.id}/milestones/${issued.milestones[0].id}`, 'achieve', { achievedOn: '2026-12-14' }));
  expect((await stageOf('First floor slab')).siteDone).toEqual({ source: 'milestone', date: '2026-12-14' });
  ok(await demand('First floor slab'), 201);
});

it('passed inspection counts', async () => {
  const templateId = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')).find((t: { code: string }) => t.code === 'BRICK').id;
  const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
    projectId: w.projectId, templateId, inspectionDate: '2026-12-16', location: 'Fictional plinth', milestone: 'Plinth',
  }), 201);
  ok(await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, {
    items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: 'pass', remark: 'Fictional check' })),
  }));
  ok(await upload(w.app, w.supervisor, { docType: 'qa_inspection', docId: q.id }, { filename: 'plinth.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  expect((await stageOf('Plinth')).siteDone).toBeNull(); // a draft inspection is not evidence
  ok(await act(w.supervisor, 'qa-inspections', q.id, 'submit'));
  ok(await act(w.manager, 'qa-inspections', q.id, 'approve'));
  expect((await stageOf('Plinth')).siteDone).toEqual({ source: 'inspection', date: '2026-12-16' });
  ok(await demand('Plinth'), 201);
});
