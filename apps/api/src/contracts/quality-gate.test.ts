import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { journalEntries } from '../db/schema/accounting.js';
import { measurementBooks } from '../db/schema/contracts.js';
import { qaInspections } from '../db/schema/quality.js';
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
async function photo(user: Signed, docType: string, docId: string) {
  ok(await upload(w.app, user, { docType, docId }, { filename: 'work.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
}
beforeAll(async () => {
  w = await billWorld();
  contractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', {
    name: 'Quality test contractor', pan: 'ABCPS1234K', profile: { model: 'labour_only' },
  }), 201).id;
  card = ok(await call(w.app, w.owner, 'POST', '/api/rate-cards', {
    contractorId, title: 'Quality test rate', validFrom: date,
    items: [{ description: 'Measured wall labour', uom: 'sqm', measureType: 'area', ratePaise: 10_000, gstBps: 0 }],
  }), 201);
  templateId = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')).find((t: { code: string }) => t.code === 'BRICK').id;
  otherContractorId = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', {
    name: 'Second quality contractor', pan: 'ABCPT1234K', profile: { model: 'labour_only' },
  }), 201).id;
  otherCard = ok(await call(w.app, w.owner, 'POST', '/api/rate-cards', {
    contractorId: otherContractorId, title: 'Second contractor rate', validFrom: date,
    items: [{ description: 'Plumbing sleeve labour', uom: 'sqm', measureType: 'area', ratePaise: 10_000, gstBps: 0 }],
  }), 201);
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

async function order(names: string[], options: { done?: string[]; other?: boolean } = {}) {
  const [who, rates] = options.other ? [otherContractorId, otherCard] : [contractorId, card];
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: who, projectId: w.projectId, rateCardId: rates.id, contractModel: 'labour_only', title: 'Quality order ' + ++sequence,
    woDate: date, retentionBps: 0, items: [{ rateItemId: rates.items[0]!.id, qty: '50' }], milestones: names.map((name) => ({ name })),
  }), 201);
  ok(await act(w.accountant, 'work-orders', wo.id, 'submit'));
  ok(await act(w.manager, 'work-orders', wo.id, 'verify'));
  const issued = ok(await act(w.owner, 'work-orders', wo.id, 'approve'));
  for (const name of options.done ?? []) await achieve(issued, name);
  return ok(await call(w.app, w.manager, 'GET', '/api/work-orders/' + wo.id));
}
function achieve(wo: { id: string; milestones: { id: string; name: string }[] }, name: string) {
  const stage = wo.milestones.find((m) => m.name === name)!;
  return act(w.manager, 'work-orders', wo.id + '/milestones/' + stage.id, 'achieve', { achievedOn: date }).then((r) => ok(r));
}
async function inspection(milestone: string, options: { projectId?: string; reinspectionOf?: string; pass?: boolean; submit?: boolean; workOrderId?: string; projectWide?: boolean } = {}) {
  const projectId = options.projectId ?? w.projectId;
  const author = projectId === w.projectId ? w.supervisor : w.owner;
  const q = ok(await call(w.app, author, 'POST', '/api/qa-inspections', {
    projectId, templateId, inspectionDate: date, location: 'Fictional wall', milestone, reinspectionOf: options.reinspectionOf,
    ...(options.workOrderId ? { workOrderId: options.workOrderId } : {}), ...(options.projectWide ? { projectWide: true } : {}),
  }), 201);
  ok(await call(w.app, author, 'PATCH', `/api/qa-inspections/${q.id}`, {
    items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: !options.pass && i.lineNo === 1 ? 'fail' : 'pass', remark: 'Fictional inspection evidence' })),
  }));
  await photo(author, 'qa_inspection', q.id);
  if (options.submit !== false) ok(await act(author, 'qa-inspections', q.id, 'submit'));
  return q.id as string;
}
const approve = (bill: { id: string }) => act(w.owner, 'ra-bills', bill.id, 'approve');
async function verifiedBill(wo: { id: string; items: { id: string }[] }) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
    workOrderId: wo.id, mbDate: date, lines: [{ woItemId: wo.items[0]!.id, location: 'Ground wall', length: '2', height: '3' }],
  }), 201);
  await photo(w.supervisor, 'measurement', mb.id);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await act(w.manager, 'measurements', mb.id, 'approve'));
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: date }), 201);
  ok(await act(w.accountant, 'ra-bills', bill.id, 'submit'));
  ok(await act(w.manager, 'ra-bills', bill.id, 'verify'));
  return bill;
}

describe('Named work remains held by its failed inspection', () => {
  it('blocks achievement from submission through failed sign-off until a passing reinspection is signed off', async () => {
    const wo = await order(['Ground Floor Walls']);
    const q = await inspection('  ground   FLOOR walls  ');
    const achieve = () => act(w.manager, 'work-orders', wo.id + '/milestones/' + wo.milestones[0].id, 'achieve', { achievedOn: date });
    const before = await w.db.select().from(auditLog).where(eq(auditLog.entityId, wo.id));
    expect((await achieve()).json()).toMatchObject({ code: 'QA_GATE_BLOCKED' });
    expect(ok(await call(w.app, w.manager, 'GET', '/api/work-orders/' + wo.id)).milestones[0].status).toBe('pending');
    expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId, wo.id))).toHaveLength(before.length);
    ok(await act(w.manager, 'qa-inspections', q, 'approve'));
    const repaired = await inspection('Ground floor walls', { pass: true, reinspectionOf: q });
    expect((await achieve()).statusCode).toBe(409);
    ok(await act(w.manager, 'qa-inspections', repaired, 'approve'));
    ok(await achieve());
    expect(ok(await call(w.app, w.manager, 'GET', '/api/work-orders/' + wo.id)).milestones[0].status).toBe('achieved');
  });

  it('rechecks the stages the bill pays for (marked done) at final RA approval', async () => {
    const wo = await order(['RA north wall', 'RA roof', 'RA south wall'], { done: ['RA roof'] });
    const bill = await verifiedBill(wo);
    const q = await inspection('ra  ROOF');
    const refused = await act(w.owner, 'ra-bills', bill.id, 'approve');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'QA_GATE_BLOCKED', message: expect.stringContaining('RA roof') });
    expect(refused.json().message).toContain('1 check needs rework');
    const held = ok(await call(w.app, w.accountant, 'GET', '/api/ra-bills/' + bill.id));
    expect(held).toMatchObject({ status: 'verified', journalEntryId: null });
    expect(await w.db.select().from(journalEntries).where(eq(journalEntries.sourceId, bill.id))).toHaveLength(0);
    expect(await w.db.select().from(measurementBooks).where(eq(measurementBooks.raBillId, bill.id))).toHaveLength(1);
    ok(await act(w.manager, 'qa-inspections', q, 'approve'));
    const repaired = await inspection('RA roof', { pass: true, reinspectionOf: q });
    expect((await act(w.owner, 'ra-bills', bill.id, 'approve')).statusCode).toBe(409);
    ok(await act(w.manager, 'qa-inspections', repaired, 'approve'));
    expect(ok(await act(w.owner, 'ra-bills', bill.id, 'approve')).status).toBe('posted');
  });

  it('does not hold unnamed orders or unrelated names and projects, and keeps posted bills reversible', async () => {
    await inspection('Unrelated landscaping');
    await inspection('Boundary wall', { projectId: w.otherProjectId });
    const wo = await order(['Boundary wall']);
    ok(await act(w.manager, 'work-orders', wo.id + '/milestones/' + wo.milestones[0].id, 'achieve', { achievedOn: date }));
    const draftInspection = await inspection('Boundary wall', { submit: false });
    const bill = await verifiedBill(wo);
    expect(ok(await act(w.owner, 'ra-bills', bill.id, 'approve')).status).toBe('posted');
    ok(await act(w.supervisor, 'qa-inspections', draftInspection, 'submit'));
    expect(ok(await act(w.owner, 'ra-bills', bill.id, 'cancel', { comment: 'Withdraw posted test bill' })).status).toBe('cancelled');
    const unnamedBill = await verifiedBill(await order([]));
    expect(ok(await act(w.owner, 'ra-bills', unnamedBill.id, 'approve')).status).toBe('posted');
  });

  it('lists only matching work order holds for authorised office staff', async () => {
    const wo = await order(['Office check']);
    const q = await inspection('OFFICE  check');
    const url = '/api/work-orders/' + wo.id + '/quality-holds';
    expect(ok(await call(w.app, w.accountant, 'GET', url))).toMatchObject({ failures: [
      { inspectionId: q, milestone: 'OFFICE  check', location: 'Fictional wall', inspectionDate: date },
    ] });
    expect((await call(w.app, w.supervisor, 'GET', url)).statusCode).toBe(403);
    expect((await w.app.inject({ url })).statusCode).toBe(401);
    expect((await call(w.app, w.accountant, 'GET', '/api/work-orders/00000000-0000-4000-8000-000000000001/quality-holds')).statusCode).toBe(404);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/work-orders/' + (await order(['Other office check'])).id + '/quality-holds'))).toEqual({ failures: [] });
  });

  it('rejects a reinspection that tries to clear a different milestone and keeps its identity fixed on edit', async () => {
    const original = await inspection('Identity scope');
    ok(await act(w.manager, 'qa-inspections', original, 'approve'));
    const mismatch = await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId, templateId, inspectionDate: date, location: 'Elsewhere', milestone: 'Other work', reinspectionOf: original,
    });
    expect(mismatch.statusCode).toBe(422);
    expect(mismatch.json().code).toBe('BAD_REINSPECTION');
    const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId, templateId, inspectionDate: date, location: 'Same wall', reinspectionOf: original,
    }), 201);
    expect(q.milestone).toBe('Identity scope');
    for (const milestone of ['Other work', null]) {
      expect((await call(w.app, w.supervisor, 'PATCH', '/api/qa-inspections/' + q.id, { milestone })).json().code).toBe('BAD_REINSPECTION');
    }
    expect(ok(await call(w.app, w.supervisor, 'PATCH', '/api/qa-inspections/' + q.id, { milestone: 'IDENTITY   scope', location: 'Repair retest' })).milestone).toBe('IDENTITY   scope');
  });

  it('revalidates legacy reinspection drafts and submitted identities before resolving the original', async () => {
    const original = await inspection('Legacy identity');
    ok(await act(w.manager, 'qa-inspections', original, 'approve'));
    const child = await inspection('Legacy identity', { pass: true, reinspectionOf: original, submit: false });
    await w.db.update(qaInspections).set({ milestone: 'Legacy mismatch', milestoneKey: 'legacy mismatch' }).where(eq(qaInspections.id, child));
    expect((await act(w.supervisor, 'qa-inspections', child, 'submit')).json().code).toBe('BAD_REINSPECTION');
    ok(await call(w.app, w.supervisor, 'PATCH', '/api/qa-inspections/' + child, { milestone: 'Legacy identity', items: [{ lineNo: 1, result: 'pass', remark: 'Retained retest note' }] }));
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/qa-inspections/' + child)).items[0].remark).toBe('Retained retest note');
    ok(await act(w.supervisor, 'qa-inspections', child, 'submit'));
    const otherTemplate = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')).find((t: { id: string }) => t.id !== templateId).id;
    for (const patch of [{ milestone: 'Other work', milestoneKey: 'other work' }, { projectId: w.otherProjectId }, { templateId: otherTemplate }]) {
      await w.db.update(qaInspections).set(patch).where(eq(qaInspections.id, child));
      expect((await act(w.manager, 'qa-inspections', child, 'approve')).json().code).toBe('BAD_REINSPECTION');
      expect(ok(await call(w.app, w.manager, 'GET', '/api/qa-inspections/' + original)).resolvedBy).toBeNull();
      await w.db.update(qaInspections).set({ milestone: 'Legacy identity', milestoneKey: 'legacy identity', projectId: w.projectId, templateId }).where(eq(qaInspections.id, child));
    }
    ok(await act(w.manager, 'qa-inspections', child, 'approve'));
    expect(ok(await call(w.app, w.manager, 'GET', '/api/qa-inspections/' + original)).resolvedBy).toBe(child);
  });

  it('a signed passing reinspection clears only its own failure when two checks hold the same stage', async () => {
    const stage = 'Shared plaster stage';
    const wo = await order([stage], { done: [stage] });
    const left = await inspection(stage);
    const right = await inspection(stage);
    ok(await act(w.manager, 'qa-inspections', left, 'approve'));
    ok(await act(w.manager, 'qa-inspections', right, 'approve'));
    const recheck = await inspection(stage, { reinspectionOf: left, pass: true });
    ok(await act(w.manager, 'qa-inspections', recheck, 'approve'));
    const url = `/api/work-orders/${wo.id}/quality-holds`;
    expect(ok(await call(w.app, w.manager, 'GET', url)).failures).toMatchObject([{ inspectionId: right }]);
    const bill = await verifiedBill(wo);
    expect((await act(w.owner, 'ra-bills', bill.id, 'approve')).json().code).toBe('QA_GATE_BLOCKED');
    ok(await act(w.owner, 'qa-inspections', recheck, 'cancel', { comment: 'Withdraw test sign-off' }));
    expect(ok(await call(w.app, w.manager, 'GET', url)).failures).toHaveLength(2);
  });

  it('waits for an in-flight failed inspection before final RA approval rereads the gate', async () => {
    const wo = await order(['Race wall'], { done: ['Race wall'] });
    const bill = await verifiedBill(wo);
    const q = await inspection('Race wall', { submit: false });
    let unlock!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const release = new Promise<void>((resolve) => { unlock = resolve; });
    const holding = w.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quality_gate'), hashtext(${w.projectId}))`);
      locked();
      await release;
    });
    await ready;
    const waiters = async (wanted: number) => {
      const until = Date.now() + 4_000;
      while (Date.now() < until) {
        const result = await w.db.execute<{ count: number }>(sql`select count(*)::int as count from pg_locks where locktype='advisory' and classid=hashtext('quality_gate')::oid
          and objid=hashtext(${w.projectId})::oid and database=(select oid from pg_database where datname=current_database()) and not granted`);
        if (result.rows[0]!.count >= wanted) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Expected pending project quality lock');
    };
    let submitted: ReturnType<typeof act> | undefined;
    let approving: ReturnType<typeof act> | undefined;
    try {
      submitted = act(w.supervisor, 'qa-inspections', q, 'submit');
      await waiters(1);
      approving = act(w.owner, 'ra-bills', bill.id, 'approve');
      await waiters(2);
    } finally {
      unlock();
      await holding;
    }
    ok(await submitted!);
    expect((await approving!).json().code).toBe('QA_GATE_BLOCKED');
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/ra-bills/' + bill.id)).status).toBe('verified');
  });
});

// Code check 14 Dec, I-1: an RA bill was held by any failed inspection with a matching stage
// name, on any contractor's work and on stages not yet done.
describe('A failed inspection holds only the work it concerns', () => {
  it("holds the linked contractor's bill and stage, not another contractor's bill for a stage with the same name", async () => {
    const stage = 'First floor slab ' + ++sequence;
    const plumbing = await order([stage], { done: [stage], other: true });
    const civil = await order([stage], { done: [stage] });
    const plumbingBill = await verifiedBill(plumbing);
    const civilBill = await verifiedBill(civil);
    await inspection(stage, { workOrderId: plumbing.id });
    expect(ok(await approve(civilBill)).status).toBe('posted');
    const held = await approve(plumbingBill);
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ code: 'QA_GATE_BLOCKED', message: expect.stringContaining(stage) });
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/work-orders/' + civil.id + '/quality-holds')).failures).toEqual([]);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/work-orders/' + plumbing.id + '/quality-holds')).failures).toHaveLength(1);
  });

  it("does not hold a contractor's stage completion for another contractor's failure", async () => {
    const stage = 'Shared sleeve stage ' + ++sequence;
    const plumbing = await order([stage], { other: true });
    const civil = await order([stage]);
    await inspection(stage, { workOrderId: plumbing.id });
    await achieve(civil, stage);
    expect((await act(w.manager, 'work-orders', plumbing.id + '/milestones/' + plumbing.milestones[0].id, 'achieve', { achievedOn: date })).json().code).toBe('QA_GATE_BLOCKED');
  });

  it('does not hold the bill for a stage that is not done yet, but still holds marking that stage done', async () => {
    const n = ++sequence;
    const wo = await order(['Foundation ' + n, 'Future roof ' + n], { done: ['Foundation ' + n] });
    const bill = await verifiedBill(wo);
    await inspection('Future roof ' + n, { workOrderId: wo.id });
    expect(ok(await approve(bill)).status).toBe('posted');
    const refused = await act(w.manager, 'work-orders', wo.id + '/milestones/' + wo.milestones[1].id, 'achieve', { achievedOn: date });
    expect(refused.json()).toMatchObject({ code: 'QA_GATE_BLOCKED' });
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/work-orders/' + wo.id + '/quality-holds')).failures).toMatchObject([
      { milestone: 'Future roof ' + n, stageDone: false },
    ]);
  });

  it('a project-wide failure holds every work order that bills the stage', async () => {
    const stage = 'Project slab ' + ++sequence;
    const first = await order([stage], { done: [stage], other: true });
    const second = await order([stage], { done: [stage] });
    const bills = [await verifiedBill(first), await verifiedBill(second)];
    const q = await inspection(stage, { projectWide: true });
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/qa-inspections/' + q))).toMatchObject({ projectWide: true, workOrderId: null });
    for (const bill of bills) expect((await approve(bill)).json().code).toBe('QA_GATE_BLOCKED');
  });

  it('an older inspection with no link holds only the one contractor whose stage it names', async () => {
    const own = 'Legacy own stage ' + ++sequence;
    const shared = 'Legacy shared stage ' + sequence;
    const civil = await order([own, shared], { done: [own, shared] });
    const plumbing = await order([shared], { done: [shared], other: true });
    const civilBill = await verifiedBill(civil);
    const plumbingBill = await verifiedBill(plumbing);
    await inspection(shared);
    expect(ok(await approve(plumbingBill)).status).toBe('posted');
    await inspection(own);
    const held = await approve(civilBill);
    expect(held.json()).toMatchObject({ code: 'QA_GATE_BLOCKED', message: expect.stringContaining(own) });
    expect(held.json().message).not.toContain(shared);
  });

  it('keeps the link on a re-inspection and refuses links to other sites, unissued orders and unknown stages', async () => {
    const stage = 'Linked wall ' + ++sequence;
    const wo = await order([stage]);
    const original = await inspection(stage, { workOrderId: wo.id });
    ok(await act(w.manager, 'qa-inspections', original, 'approve'));
    const recheck = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId, templateId, inspectionDate: date, location: 'Same wall', reinspectionOf: original,
    }), 201);
    expect(recheck).toMatchObject({ workOrderId: wo.id, projectWide: false, milestone: stage });
    const base = { projectId: w.projectId, templateId, inspectionDate: date, location: 'Elsewhere' };
    const refusal = async (body: object, status = 422) => {
      const res = await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', { ...base, ...body });
      expect(res.statusCode, res.body).toBe(status);
      return res.json().code;
    };
    expect(await refusal({ milestone: 'Not a stage of this order', workOrderId: wo.id })).toBe('BAD_WORK_ORDER');
    expect(await refusal({ milestone: stage, workOrderId: '00000000-0000-4000-8000-000000000001' })).toBe('BAD_WORK_ORDER');
    expect(await refusal({ milestone: stage, workOrderId: wo.id, projectWide: true }, 400)).toBe('VALIDATION');
    expect(await refusal({ projectWide: true, reinspectionOf: original })).toBe('BAD_REINSPECTION');
    expect(await refusal({ workOrderId: (await order([stage], { other: true })).id, reinspectionOf: original })).toBe('BAD_REINSPECTION');
    const draft = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Unissued order', woDate: date,
      retentionBps: 0, items: [{ rateItemId: card.items[0]!.id, qty: '5' }], milestones: [{ name: stage }],
    }), 201);
    expect(await refusal({ milestone: stage, workOrderId: draft.id })).toBe('BAD_WORK_ORDER');
  });
});
