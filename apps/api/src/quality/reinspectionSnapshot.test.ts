import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { qaInspectionItems, qaInspections } from '../db/schema/quality.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld | undefined;
const today = todayIst(), milestone = 'Fictional slab milestone';
const sourceChecks = [
  { text: 'Fictional reinforcement cover verified', critical: true, hint: 'Measure the original cover requirement' },
  { text: 'Fictional formwork support verified', critical: false, hint: 'Inspect each support' },
];
const revisedChecks = [{ text: 'Fictional replacement paint check', critical: false, hint: 'Check the new finish' }];
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w!.app, actor, method, path, body);
const action = (id: string, step: string) => go(step === 'submit' || step === 'discard' ? w!.supervisor : w!.manager, 'POST', `/api/qa-inspections/${id}/${step}`, step === 'reject' ? { comment: 'Fictional legacy checklist correction' } : {});
const detail = (id: string) => go(w!.manager, 'GET', '/api/qa-inspections/' + id).then(r => ok(r));
const gate = () => go(w!.accountant, 'GET', `/api/quality/gate?projectId=${w!.projectId}&milestone=${encodeURIComponent(milestone)}`).then(r => ok(r));
const checksOf = (q: { items: { lineNo: number; text: string; critical: boolean; hint: string | null }[] }) => q.items.map(({ lineNo, text, critical, hint }) => ({ lineNo, text, critical, hint }));
async function photo(id: string) {
  ok(await upload(w!.app, w!.supervisor, { docType: 'qa_inspection', docId: id }, { filename: 'fictional-reinspection.jpg', content: SAMPLE.jpeg }), 201);
}
async function start(templateId: string, originalId?: string) {
  return go(w!.supervisor, 'POST', '/api/qa-inspections', {
    projectId: w!.projectId, templateId, inspectionDate: today, location: originalId ? 'Fictional repaired slab' : 'Fictional original slab',
    milestone, ...(originalId ? { reinspectionOf: originalId } : {}),
  });
}
async function mark(q: { id: string; items: { lineNo: number }[] }, fail = false) {
  return ok(await go(w!.supervisor, 'PATCH', '/api/qa-inspections/' + q.id, {
    items: q.items.map(({ lineNo }) => ({ lineNo, result: fail && lineNo === 1 ? 'fail' : 'pass', remark: fail && lineNo === 1 ? 'Fictional cover requires rework' : 'Fictional check completed' })),
  }));
}
async function failed() {
  const template = ok(await go(w!.manager, 'POST', '/api/qa-templates', { code: 'FICTIONAL-RECHECK', name: 'Fictional original structural checklist', stage: 'rcc_slab', items: sourceChecks }), 201);
  const original = ok(await start(template.id), 201);
  await mark(original, true); await photo(original.id);
  ok(await action(original.id, 'submit')); ok(await action(original.id, 'approve'));
  expect((await gate()).blocked).toBe(true);
  return { template, original: await detail(original.id) };
}
async function revise(templateId: string) {
  return ok(await go(w!.manager, 'PATCH', '/api/qa-templates/' + templateId, { name: 'Fictional new finishing checklist', stage: 'finishing', items: revisedChecks }));
}
async function pass(q: { id: string; items: { lineNo: number }[] }) {
  await mark(q); await photo(q.id); ok(await action(q.id, 'submit'));
  expect((await gate()).blocked).toBe(true);
  return ok(await action(q.id, 'approve'));
}
beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });

describe('Reinspection checks are tied to the failed inspection snapshot', () => {
  it('control preserves normal reinspection sign-off and reopening on cancellation', async () => {
    const { template, original } = await failed();
    const child = ok(await start(template.id, original.id), 201);
    expect(checksOf(child)).toEqual(checksOf(original));
    expect(child.items.every((item: { result: unknown; remark: unknown }) => item.result === null && item.remark === null)).toBe(true);
    await pass(child);
    expect((await detail(original.id)).resolvedBy).toBe(child.id);
    expect((await gate()).blocked).toBe(false);
    ok(await go(w!.owner, 'POST', `/api/qa-inspections/${child.id}/cancel`, { comment: 'Fictional recheck withdrawn' }));
    expect((await detail(original.id)).resolvedBy).toBeNull();
    expect((await gate()).blocked).toBe(true);
  });

  it('control uses the latest active template for an ordinary new inspection without resolving an earlier failure', async () => {
    const { template, original } = await failed();
    await revise(template.id);
    const unrelated = ok(await start(template.id), 201);
    expect(unrelated).toMatchObject({ templateName: 'Fictional new finishing checklist', stage: 'finishing', reinspectionOf: null });
    expect(checksOf(unrelated)).toEqual(revisedChecks.map((c, i) => ({ lineNo: i + 1, ...c })));
    await pass(unrelated);
    expect((await detail(original.id)).resolvedBy).toBeNull();
    expect((await gate()).blocked).toBe(true);
  });

  it('retains original wording, critical checks, hints and stage after the live checklist is replaced', async () => {
    const { template, original } = await failed();
    await revise(template.id);
    const child = ok(await start(template.id, original.id), 201);
    expect(child).toMatchObject({ templateId: original.templateId, templateName: original.templateName, stage: original.stage, milestone: original.milestone });
    expect(checksOf(child)).toEqual(checksOf(original));
    expect(child.items.every((item: { result: unknown; remark: unknown }) => item.result === null && item.remark === null)).toBe(true);
    await pass(child);
    expect((await detail(original.id)).resolvedBy).toBe(child.id);
    expect((await gate()).blocked).toBe(false);
  });

  it('allows recovery from a retired original checklist while refusing ordinary new inspections from it', async () => {
    const { template, original } = await failed();
    ok(await go(w!.manager, 'PATCH', '/api/qa-templates/' + template.id, { active: false }));
    expect(ok(await start(template.id), 422).code).toBe('TEMPLATE_INACTIVE');
    const child = ok(await start(template.id, original.id), 201);
    expect(checksOf(child)).toEqual(checksOf(original));
    await pass(child);
    expect((await detail(original.id)).resolvedBy).toBe(child.id);
    expect((await gate()).blocked).toBe(false);
  });

  for (const stage of ['draft', 'submitted'] as const) for (const changed of ['missing failed check', 'critical flag'] as const) {
    it(`holds a legacy ${stage} with ${changed} drift and permits an explicit discard and correct replacement`, async () => {
      const { template, original } = await failed();
      const child = ok(await start(template.id, original.id), 201);
      await photo(child.id);
      // A historical incompatible draft is fixture data in this random disposable database only.
      if (changed === 'missing failed check') {
        await w!.db.delete(qaInspectionItems).where(eq(qaInspectionItems.inspectionId, child.id));
        await w!.db.insert(qaInspectionItems).values({ inspectionId: child.id, lineNo: 1, ...revisedChecks[0]!, result: 'pass', remark: 'Fictional legacy result' });
      } else {
        await w!.db.update(qaInspectionItems).set({ critical: false, result: 'pass', remark: 'Fictional legacy result' }).where(eq(qaInspectionItems.inspectionId, child.id));
      }
      if (stage === 'submitted') await w!.db.update(qaInspections).set({ status: 'submitted', result: 'pass', docNo: 'QI/LEGACY/FICTIONAL-1' }).where(eq(qaInspections.id, child.id));
      const before = await detail(child.id);
      expect(ok(await action(child.id, stage === 'draft' ? 'submit' : 'approve'), 422).code).toBe('BAD_REINSPECTION');
      const after = await detail(child.id);
      expect(after).toMatchObject({ status: stage, result: before.result });
      expect(after.items).toEqual(before.items);
      expect((await detail(original.id)).resolvedBy).toBeNull();
      expect((await gate()).blocked).toBe(true);
      if (stage === 'submitted') ok(await action(child.id, 'reject'));
      ok(await action(child.id, 'discard'));
      await revise(template.id);
      const replacement = ok(await start(template.id, original.id), 201);
      expect(checksOf(replacement)).toEqual(checksOf(original));
      await pass(replacement);
      expect((await detail(original.id)).resolvedBy).toBe(replacement.id);
      expect((await gate()).blocked).toBe(false);
    });
  }
});
