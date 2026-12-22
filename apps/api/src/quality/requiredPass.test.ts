import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let contractorId: string;
let card: { id: string; items: { id: string }[] };
let otherContractorId: string;
let otherCard: { id: string; items: { id: string }[] };
let templateId: string;
let sequence = 0;
const date = '2026-12-10';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const act = (user: Signed, resource: string, id: string, action: string, body: object = {}) =>
  call(w.app, user, 'POST', `/api/${resource}/${id}/${action}`, body);
const stagesUrl = () => `/api/projects/${w.projectId}/quality-billing-stages`;

beforeAll(async () => {
  w = await billWorld();
  contractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', {
    name: 'Fictional slab contractor', pan: 'ABCPS1234K', profile: { model: 'labour_only' },
  }), 201).id;
  card = ok(await call(w.app, w.owner, 'POST', '/api/rate-cards', {
    contractorId, title: 'Fictional slab rate', validFrom: date,
    items: [{ description: 'Slab labour', uom: 'sqm', measureType: 'area', ratePaise: 10_000, gstBps: 0 }],
  }), 201);
  otherContractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', {
    name: 'Fictional second contractor', pan: 'ABCPT1234K', profile: { model: 'labour_only' },
  }), 201).id;
  otherCard = ok(await call(w.app, w.owner, 'POST', '/api/rate-cards', {
    contractorId: otherContractorId, title: 'Fictional second rate', validFrom: date,
    items: [{ description: 'Second slab labour', uom: 'sqm', measureType: 'area', ratePaise: 10_000, gstBps: 0 }],
  }), 201);
  templateId = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')).find((t: { code: string }) => t.code === 'BRICK').id;
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

async function order(names: string[], options: { other?: boolean } = {}) {
  const [who, rates] = options.other ? [otherContractorId, otherCard] : [contractorId, card];
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: who, projectId: w.projectId, rateCardId: rates.id, contractModel: 'labour_only', title: 'Pass order ' + ++sequence,
    woDate: date, retentionBps: 0, items: [{ rateItemId: rates.items[0]!.id, qty: '50' }], milestones: names.map((name) => ({ name })),
  }), 201);
  ok(await act(w.accountant, 'work-orders', wo.id, 'submit'));
  ok(await act(w.manager, 'work-orders', wo.id, 'verify'));
  ok(await act(w.owner, 'work-orders', wo.id, 'approve'));
  return ok(await call(w.app, w.manager, 'GET', '/api/work-orders/' + wo.id));
}
type Wo = { id: string; items: { id: string }[]; milestones: { id: string; name: string }[] };
const achieve = (wo: Wo, name: string) =>
  act(w.manager, 'work-orders', wo.id + '/milestones/' + wo.milestones.find((m) => m.name === name)!.id, 'achieve', { achievedOn: date });

/** A signed-off passing inspection of a stage. */
async function passed(milestone: string, workOrderId?: string) {
  const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
    projectId: w.projectId, templateId, inspectionDate: date, location: 'Fictional slab', milestone, ...(workOrderId ? { workOrderId } : {}),
  }), 201);
  ok(await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, {
    items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: 'pass', remark: 'Fictional check' })),
  }));
  ok(await upload(w.app, w.supervisor, { docType: 'qa_inspection', docId: q.id }, { filename: 'slab.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await act(w.supervisor, 'qa-inspections', q.id, 'submit'));
  ok(await act(w.manager, 'qa-inspections', q.id, 'approve'));
  return q.id as string;
}

async function verifiedBill(wo: Wo) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
    workOrderId: wo.id, mbDate: date, lines: [{ woItemId: wo.items[0]!.id, location: 'Ground slab', length: '2', height: '3' }],
  }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'mb.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await act(w.manager, 'measurements', mb.id, 'approve'));
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: date }), 201);
  ok(await act(w.accountant, 'ra-bills', bill.id, 'submit'));
  ok(await act(w.manager, 'ra-bills', bill.id, 'verify'));
  return bill as { id: string };
}

describe('Stages that need a passed inspection before billing', () => {
  it('lists nothing until someone ticks a stage', async () => {
    expect(ok(await call(w.app, w.manager, 'GET', stagesUrl()))).toEqual({ stages: [] });
  });

  it('required stage without a pass cannot be marked done', async () => {
    const saved = ok(await call(w.app, w.owner, 'PUT', stagesUrl(), { names: ['First floor slab'] }));
    expect(saved).toEqual({ stages: [{ key: 'first floor slab', name: 'First floor slab' }] });
    const wo = await order(['First Floor Slab']);
    const refused = await achieve(wo, 'First Floor Slab');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ code: 'QA_PASS_REQUIRED', message: 'Inspect and pass First floor slab before marking it done or billing it.' });
  });

  it('a pass on the same work order allows it', async () => {
    const wo = await order(['First Floor Slab']);
    await passed('First Floor Slab', wo.id);
    ok(await achieve(wo, 'First Floor Slab'));
  });

  it("a pass on another contractor's order does not count", async () => {
    const a = await order(['First Floor Slab']);
    const b = await order(['First Floor Slab'], { other: true });
    await passed('First Floor Slab', b.id);
    const refused = await achieve(a, 'First Floor Slab');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('QA_PASS_REQUIRED');
  });

  it('stage not in the list bills as before', async () => {
    const wo = await order(['Plinth']);
    ok(await achieve(wo, 'Plinth'));
    const bill = await verifiedBill(wo);
    expect(ok(await act(w.owner, 'ra-bills', bill.id, 'approve')).status).toBe('posted');
  });

  it('a stage ticked after it was marked done holds the running bill until it passes', async () => {
    const wo = await order(['Roof slab']);
    ok(await achieve(wo, 'Roof slab'));
    ok(await call(w.app, w.owner, 'PUT', stagesUrl(), { names: ['First floor slab', 'Roof slab'] }));
    const bill = await verifiedBill(wo);
    const refused = await act(w.owner, 'ra-bills', bill.id, 'approve');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'QA_PASS_REQUIRED', message: 'Inspect and pass Roof slab before marking it done or billing it.' });
    await passed('Roof slab', wo.id);
    expect(ok(await act(w.owner, 'ra-bills', bill.id, 'approve')).status).toBe('posted');
    ok(await call(w.app, w.owner, 'PUT', stagesUrl(), { names: ['First floor slab'] }));
  });

  it('only owner or manager can change the list', async () => {
    for (const user of [w.supervisor, w.accountant]) {
      expect((await call(w.app, user, 'PUT', stagesUrl(), { names: ['Plinth'] })).statusCode).toBe(403);
    }
    const before = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'qa_billing_stages'), eq(auditLog.entityId, w.projectId)));
    ok(await call(w.app, w.manager, 'PUT', stagesUrl(), { names: ['First floor slab', '  plinth  BEAM ', 'Plinth beam'] }));
    expect(ok(await call(w.app, w.supervisor, 'GET', stagesUrl())).stages).toEqual([
      { key: 'first floor slab', name: 'First floor slab' },
      { key: 'plinth beam', name: 'plinth  BEAM' },
    ]);
    const after = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'qa_billing_stages'), eq(auditLog.entityId, w.projectId)));
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ action: 'update', before: { names: ['First floor slab'] }, after: { names: ['First floor slab', 'plinth  BEAM'] } });
    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/quality-billing-stages`)).statusCode).toBe(403);
  });
});
