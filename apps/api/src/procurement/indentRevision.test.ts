import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { indents, indentLines } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let itemId: string;
type Revision = { id: string; updatedAt: string };
const ok = (r: Awaited<ReturnType<typeof call>>, expected = 200) => {
  expect(r.statusCode, r.body).toBe(expected);
  return r.json();
};
beforeAll(async () => {
  w = await billWorld();
  itemId = ok(await call(w.app, w.accountant, 'POST', '/api/items', {
    code: 'IND-REV', name: 'Example cement', category: 'material', uom: 'bag', gstBps: 1800,
  }), 201).id;
});
afterAll(async () => { await w?.ctx.close(); });

const lines = (qty: string) => [{ itemId, qty }];
const draft = async (): Promise<Revision> => ok(await call(w.app, w.supervisor, 'POST', '/api/indents', {
  projectId: w.projectId, requiredBy: todayIst(), lines: lines('5'),
}), 201);
const read = async (d: Revision) => ok(await call(w.app, w.supervisor, 'GET', '/api/indents/' + d.id));
const write = (d: Revision, patch?: Record<string, unknown>, header: string | null = JSON.stringify(d.updatedAt), user = w.supervisor) =>
  w.app.inject({
    method: patch ? 'PATCH' : 'POST', url: '/api/indents/' + d.id + (patch ? '' : '/submit'),
    headers: { authorization: 'Bearer ' + user.token, ...(header == null ? {} : { 'if-match': header }) }, payload: patch ?? {},
  });
const snapshot = async ({ id }: Revision) => ({
  header: await w.db.select().from(indents).where(eq(indents.id, id)),
  lines: await w.db.select().from(indentLines).where(eq(indentLines.indentId, id)),
  audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)),
  decisions: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)),
});

it('does not replace 12 bags with the 5 in an older tab when its note changes', async () => {
  const original = await draft();
  const edited = ok(await write(original, { lines: lines('12') }));
  const before = await snapshot(edited);
  const stale = await write(original, { lines: lines('5'), note: 'Other tab' });
  expect((await read(original)).lines[0].qty).toBe('12.000');
  expect(ok(stale, 409).code).toBe('INDENT_CHANGED');
  expect(await snapshot(edited)).toEqual(before);
  const current = ok(await write(edited, { note: 'Reviewed' }));
  expect(current.lines[0].qty).toBe('12.000');
  expect(ok(await write(current)).status).toBe('submitted');
});

it('blocks submit when a second browser edits between save and submit, without numbering a draft', async () => {
  const original = await draft();
  const edited = ok(await write(original, { lines: lines('12') }));
  const before = await snapshot(edited);
  expect(ok(await write(original), 409).code).toBe('INDENT_CHANGED');
  expect(await snapshot(edited)).toEqual(before);
  expect((await read(original)).docNo).toBeNull();
  expect(ok(await write(edited)).status).toBe('submitted');
});

it.each(['patch', 'submit'])('requires a revision on %s and rejects malformed dates', async (action) => {
  const original = await draft();
  const patch = action === 'patch' ? { note: 'Legacy' } : undefined;
  const before = await snapshot(original);
  // An older page sends no revision: tell the person to reload rather than that someone else edited.
  expect(ok(await write(original, patch, null), 409)).toEqual({ code: 'INDENT_CHANGED', message: CONFLICT_MESSAGES.INDENT_OUTDATED });
  for (const header of ['*', original.updatedAt, '"no-date"']) ok(await write(original, patch, header), 400);
  expect(await snapshot(original)).toEqual(before);
});

it('allows exactly one of two concurrent edits of the same revision', async () => {
  const original = await draft();
  const results = await Promise.all(['7', '12'].map(qty => write(original, { lines: lines(qty) })));
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await read(original)).lines).toEqual(results.find((r) => r.statusCode === 200)!.json().lines);
  expect((await snapshot(original)).audit).toHaveLength(2);
});

it('moves the revision forward across edit, submit and return even if the database clock is behind', async () => {
  const original = await draft();
  await w.db.update(indents).set({ updatedAt: sql`clock_timestamp() + interval '15 minutes'` }).where(eq(indents.id, original.id));
  const current = await read(original);
  const edited = ok(await write(current, { note: 'For review' }));
  const submitted = ok(await write(edited));
  const returned = ok(await call(w.app, w.manager, 'POST', '/api/indents/' + edited.id + '/reject', { comment: 'Please confirm' }));
  expect(Date.parse(edited.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
  expect(Date.parse(submitted.updatedAt)).toBeGreaterThan(Date.parse(edited.updatedAt));
  expect(Date.parse(returned.updatedAt)).toBeGreaterThan(Date.parse(submitted.updatedAt));
  ok(await write(edited, { note: 'Before return' }), 409);
  expect(ok(await write(returned)).docNo).toBe(submitted.docNo);
});

it('checks the original project before a reassigned creator can move a saved request to another site', async () => {
  const original = await draft();
  const before = await snapshot(original);
  const [site] = await w.db.insert(projects).values({
    code: 'IND-REV-B', name: 'Fictional replacement site', type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  }).returning({ id: projects.id });
  const assign = async (projectIds: string[]) => ok(await call(w.app, w.owner, 'PUT', '/api/users/' + w.supervisor.id + '/projects', { projectIds }));
  try {
    await assign([site!.id]);
    ok(await call(w.app, w.supervisor, 'GET', '/api/indents/' + original.id), 403);
    ok(await write(original, { projectId: site!.id }), 403);
    ok(await write(original, { projectId: site!.id }, null), 403);
    ok(await write(original), 403);
    expect(await snapshot(original)).toEqual(before);
  } finally {
    await assign([w.projectId]);
  }
});

it('retains the creator check before disclosing a revision conflict', async () => {
  const original = await draft();
  ok(await write(original, { note: 'Other person' }, null, w.manager), 403);
  ok(await write(original, undefined, null, w.manager), 403);
});
