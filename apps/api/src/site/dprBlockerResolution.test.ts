import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { dailyReports, dprHindrances } from '../db/schema/site.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld,
  sequence = 0;
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const blocker = (category = 'drawing') => ({ category, description: 'Fictional drawing awaited', hoursLost: 1 });
async function report(rows = [blocker(), blocker()]) {
  const project = read(
    await call(w.app, w.owner, 'POST', '/api/projects', {
      code: 'DPR-BLOCK-' + ++sequence,
      name: 'Fictional blocker site ' + sequence,
      type: 'turnkey',
      siteAddress: 'Fictional site',
      stateCode: '23',
    }),
    201,
  );
  return read(
    await call(w.app, w.manager, 'POST', '/api/dpr', {
      projectId: project.id,
      reportDate: todayIst(),
      weather: 'clear',
      work: [{ activity: 'Fictional site preparation' }],
      hindrances: rows,
    }),
    201,
  );
}
const resolve = (id: string, note: string, actor: Signed = w.owner) =>
  call(w.app, actor, 'POST', '/api/dpr-hindrances/' + id + '/resolve', { note }).then((r) => read(r));
const patch = (d: any, changes: unknown = {}) =>
  call(w.app, w.manager, 'PATCH', '/api/dpr/' + d.id, {
    expectedUpdatedAt: d.updatedAt,
    notes: 'Fictional revised site note',
    ...(changes as object),
  }).then((r) => read(r));
const resolution = (h: any) => ({ status: h.status, resolvedAt: h.resolvedAt, resolutionNote: h.resolutionNote });
it.each([0, 1])('does not clone a resolution to another identical blocker when occurrence %i alone is resolved', async (index) => {
  const d = await report(),
    checked = await resolve(d.hindrances[index].id, 'Fictional permission received for one occurrence');
  const before = checked.hindrances.map(resolution),
    resolveCount = (await w.db.select().from(auditLog).where(eq(auditLog.entity, 'dpr_hindrances'))).length;
  const saved = await patch(checked);
  expect(saved.hindrances.map(resolution)).toEqual(before);
  expect(saved.hindrances.filter((h: any) => h.status === 'open')).toHaveLength(1);
  expect((await w.db.select().from(auditLog).where(eq(auditLog.entity, 'dpr_hindrances'))).length).toBe(resolveCount);
});
it('retains each separate resolution note on two text-identical resolved blockers', async () => {
  const d = await report();
  await resolve(d.hindrances[0].id, 'Fictional first drawing received');
  const checked = await resolve(d.hindrances[1].id, 'Fictional second drawing received', w.manager);
  const metadata = () =>
    w.db
      .select({
        status: dprHindrances.status,
        resolvedAt: dprHindrances.resolvedAt,
        resolvedBy: dprHindrances.resolvedBy,
        note: dprHindrances.resolutionNote,
      })
      .from(dprHindrances)
      .where(eq(dprHindrances.dprId, d.id))
      .orderBy(dprHindrances.lineNo);
  const before = await metadata();
  const saved = await patch(checked);
  expect(saved.hindrances.map(resolution)).toEqual(checked.hindrances.map(resolution));
  expect(await metadata()).toEqual(before);
});
it('leaves an additional duplicate blocker open instead of borrowing an earlier resolution', async () => {
  const d = await report([blocker()]),
    checked = await resolve(d.hindrances[0].id, 'Fictional original drawing received');
  const saved = await patch(checked, { hindrances: [{ ...blocker(), id: checked.hindrances[0].id }, blocker()] });
  expect(saved.hindrances[0]).toMatchObject({ status: 'resolved', resolutionNote: 'Fictional original drawing received' });
  expect(saved.hindrances[1]).toMatchObject({ status: 'open', resolutionNote: null, resolvedAt: null });
});
it('keeps distinct categories separate and does not infer a resolution for a renamed blocker', async () => {
  const d = await report([blocker('drawing'), blocker('client')]);
  const checked = await resolve(d.hindrances[0].id, 'Fictional drawing approval');
  const unchanged = await patch(checked);
  expect(unchanged.hindrances.map(resolution)).toEqual(checked.hindrances.map(resolution));
  const renamed = await patch(unchanged, {
    hindrances: [
      { ...blocker(), id: unchanged.hindrances[0].id },
      { ...blocker('client'), id: unchanged.hindrances[1].id, description: 'Fictional new client decision awaited' },
    ],
  });
  expect(renamed.hindrances.map((h: any) => h.status)).toEqual(['resolved', 'open']);
});

const payloadRows = (d: any) =>
  d.hindrances.map((h: any) => ({
    id: h.id,
    category: h.category,
    description: h.description,
    hoursLost: h.hoursLost == null ? null : Number(h.hoursLost),
  }));
async function persisted(id: string) {
  return {
    report: await w.db.select().from(dailyReports).where(eq(dailyReports.id, id)),
    rows: await w.db.select().from(dprHindrances).where(eq(dprHindrances.dprId, id)).orderBy(dprHindrances.lineNo),
    audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
  };
}
it('keeps the exact resolved second duplicate when the open first one is deliberately removed', async () => {
  const d = await report(),
    checked = await resolve(d.hindrances[1].id, 'Fictional second occurrence resolved');
  const saved = await patch(checked, { hindrances: [payloadRows(checked)[1]] });
  expect(saved.hindrances.map(resolution)).toEqual([resolution(checked.hindrances[1])]);
  const again = await patch(saved, { hindrances: payloadRows(saved) });
  expect(again.hindrances.map(resolution)).toEqual(saved.hindrances.map(resolution));
});
it('rejects genuinely ambiguous legacy duplicate payloads without modifying the original report', async () => {
  const d = await report(),
    checked = await resolve(d.hindrances[1].id, 'Fictional exact occurrence resolved'),
    before = await persisted(d.id);
  const result = await call(w.app, w.manager, 'PATCH', '/api/dpr/' + d.id, {
    expectedUpdatedAt: checked.updatedAt,
    notes: 'Keep these local notes',
    hindrances: [blocker(), blocker()],
  });
  expect(read(result, 409).code).toBe('DPR_HINDRANCE_ID_REQUIRED');
  expect(await persisted(d.id)).toEqual(before);
});
it('keeps installed legacy clients working for a single unambiguous resolved blocker', async () => {
  const d = await report([blocker()]),
    checked = await resolve(d.hindrances[0].id, 'Fictional unique approval');
  const saved = await patch(checked, { hindrances: [blocker()] });
  expect(saved.hindrances.map(resolution)).toEqual(checked.hindrances.map(resolution));
});
it.each(['foreign', 'missing', 'repeated'] as const)('refuses a %s blocker identity without changing any report or audit', async (mode) => {
  const d = await report(),
    other = await report([blocker()]),
    before = await persisted(d.id);
  const rows = payloadRows(d);
  rows[0].id = mode === 'foreign' ? other.hindrances[0].id : mode === 'missing' ? randomUUID() : rows[1].id;
  const result = await call(w.app, w.manager, 'PATCH', '/api/dpr/' + d.id, { expectedUpdatedAt: d.updatedAt, hindrances: rows });
  expect(read(result, 409).code).toBe('DPR_HINDRANCE_CHANGED');
  expect(await persisted(d.id)).toEqual(before);
});
it.each(['drop', 'rewrite'] as const)('does not %s server-resolved blocker evidence through an ordinary draft patch', async (change) => {
  const d = await report(),
    checked = await resolve(d.hindrances[0].id, 'Fictional preserved resolution'),
    before = await persisted(d.id);
  const rows = payloadRows(checked);
  if (change === 'drop') rows.shift();
  else rows[0].description = 'Different unresolved situation';
  const result = await call(w.app, w.manager, 'PATCH', '/api/dpr/' + d.id, { expectedUpdatedAt: checked.updatedAt, hindrances: rows });
  expect(read(result, 409).code).toBe('DPR_HINDRANCE_LOCKED');
  expect(await persisted(d.id)).toEqual(before);
});
