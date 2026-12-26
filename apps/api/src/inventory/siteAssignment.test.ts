import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { attachments } from '../db/schema/files.js';
import { stockAuditLines, stockAudits, wastageLogs } from '../db/schema/inventory.js';
import { projects } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
let itemId: string,
  a: string,
  b: string,
  sequence = 0;
const today = todayIst();
type Kind = 'wastage' | 'count';
const path = (kind: Kind, id?: string) => (kind === 'wastage' ? '/api/wastage' : '/api/stock-audits') + (id ? '/' + id : '');
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
async function assign(ids: string[]) {
  ok(
    await w.app.inject({
      method: 'PUT',
      url: `/api/users/${w.supervisor.id}/projects`,
      headers: { authorization: `Bearer ${w.owner.token}` },
      payload: { projectIds: ids },
    }),
  );
}
beforeAll(async () => {
  w = await voucherWorld();
  itemId = ok(
    await call(w.app, w.accountant, 'POST', '/api/items', {
      code: 'SITE-ASSIGN-MATERIAL',
      name: 'Fictional site assignment cement',
      category: 'material',
      uom: 'bag',
      gstBps: 0,
    }),
    201,
  ).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
beforeEach(async () => {
  const number = ++sequence;
  const rows = await w.db
    .insert(projects)
    .values(
      ['A', 'B'].map(
        (letter) =>
          ({
            code: `ASSIGN-${number}-${letter}`,
            name: `Fictional site ${number} ${letter}`,
            type: 'turnkey',
            siteAddress: 'Fictional site',
            stateCode: '23',
          }) as const,
      ),
    )
    .returning({ id: projects.id });
  [a, b] = rows.map((row) => row.id) as [string, string];
  await assign([a]);
  await w.db.insert(stockMovements).values(
    [a, b].map(
      (projectId) =>
        ({
          projectId,
          itemId,
          date: today,
          type: 'GRN_IN',
          qty: '100',
          unitCostPaise: 10000,
          valuePaise: 1000000,
          sourceType: 'opening',
          createdBy: w.owner.id,
        }) as const,
    ),
  );
});
async function draft(kind: Kind, site = a, actor = w.supervisor) {
  const d = ok(
    await call(
      w.app,
      actor,
      'POST',
      path(kind),
      kind === 'wastage'
        ? { projectId: site, wastageDate: today, itemId, qty: '2', reason: 'handling', note: 'Observed at original site' }
        : { projectId: site, auditDate: today, note: 'Count at original site' },
    ),
    201,
  );
  if (kind === 'wastage')
    ok(
      await upload(
        w.app,
        actor,
        { docType: 'wastage', docId: d.id },
        {
          filename: 'fictional-site.jpg',
          content: SAMPLE.jpeg,
          contentType: 'image/jpeg',
        },
      ),
      201,
    );
  return d;
}
const editBody = (kind: Kind) =>
  kind === 'wastage'
    ? { qty: '3', note: 'Reviewed at original site' }
    : { lines: [{ itemId, countedQty: '98', remark: 'Two bags damaged' }], note: 'Reviewed count at original site' };
const patch = (kind: Kind, d: { id: string; updatedAt?: string }, body: unknown, actor = w.supervisor) =>
  w.app.inject({
    method: 'PATCH',
    url: path(kind, d.id),
    headers: { authorization: `Bearer ${actor.token}`, ...(d.updatedAt ? { 'if-match': JSON.stringify(d.updatedAt) } : {}) },
    payload: body as Record<string, unknown>,
  });
async function snap(kind: Kind, id: string) {
  const table = kind === 'wastage' ? wastageLogs : stockAudits;
  return {
    header: await w.db.select().from(table).where(eq(table.id, id)),
    lines: kind === 'count' ? await w.db.select().from(stockAuditLines).where(eq(stockAuditLines.auditId, id)) : [],
    photos: await w.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.docType, kind === 'wastage' ? 'wastage' : 'stock_audit'), eq(attachments.docId, id))),
    history: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)),
    movements: await w.db.select().from(stockMovements).where(eq(stockMovements.sourceId, id)),
  };
}
async function editAndSubmit(kind: Kind, d: { id: string; updatedAt?: string }, actor: Signed = w.supervisor) {
  const saved = ok(await patch(kind, d, editBody(kind), actor));
  const submitted = ok(
    await w.app.inject({
      method: 'POST',
      url: path(kind, d.id) + '/submit',
      headers: {
        authorization: `Bearer ${actor.token}`,
        ...(kind === 'wastage' && saved.updatedAt ? { 'if-match': JSON.stringify(saved.updatedAt) } : {}),
      },
      payload: {},
    }),
  );
  expect(submitted).toMatchObject({ id: d.id, projectId: a, status: 'submitted', createdBy: actor.id });
  expect(submitted.docNo).toBeTruthy();
  if (kind === 'wastage') expect(submitted).toMatchObject({ qty: '3.000', note: 'Reviewed at original site' });
  else expect(submitted.lines).toMatchObject([{ itemId, countedQty: '98.000', remark: 'Two bags damaged' }]);
}

describe.each(['wastage', 'count'] as const)('saved %s site continuity', (kind) => {
  it('rejects the former site creator after A to B reassignment without changing the saved draft', async () => {
    const d = await draft(kind),
      before = await snap(kind, d.id);
    await assign([b]);
    // Keep the same login token: each request must use current assignments.
    ok(await call(w.app, w.supervisor, 'GET', path(kind, d.id)), 403);
    ok(await patch(kind, d, editBody(kind)), 403);
    for (const conditional of [false, true])
      ok(
        await w.app.inject({
          method: 'POST',
          url: path(kind, d.id) + '/submit',
          headers: {
            authorization: `Bearer ${w.supervisor.token}`,
            ...(conditional && d.updatedAt ? { 'if-match': JSON.stringify(d.updatedAt) } : {}),
          },
          payload: {},
        }),
        403,
      );
    expect(ok(await call(w.app, w.supervisor, 'GET', path(kind))).some((row: { id: string }) => row.id === d.id)).toBe(false);
    expect(await snap(kind, d.id)).toEqual(before);
    expect(ok(await call(w.app, w.manager, 'GET', path(kind, d.id)))).toMatchObject({ id: d.id, projectId: a, createdBy: w.supervisor.id, status: 'draft' });
  });
  it('resumes the exact original draft after access to A is restored, while keeping B assigned', async () => {
    const d = await draft(kind);
    await assign([b]);
    ok(await call(w.app, w.supervisor, 'GET', path(kind, d.id)), 403);
    await assign([a, b]);
    expect(ok(await call(w.app, w.supervisor, 'GET', path(kind, d.id)))).toMatchObject({ id: d.id, projectId: a, createdBy: w.supervisor.id, status: 'draft' });
    await editAndSubmit(kind, d);
  });
  it('keeps an A draft editable when B is added without removing A', async () => {
    const d = await draft(kind);
    await assign([a, b]);
    await editAndSubmit(kind, d);
  });
  it('creates new work at B without relabelling the saved A draft', async () => {
    const original = await draft(kind),
      before = await snap(kind, original.id);
    await assign([b]);
    const next = await draft(kind, b);
    expect(next.id).not.toBe(original.id);
    expect(next.projectId).toBe(b);
    expect(await snap(kind, original.id)).toEqual(before);
    await assign([a, b]);
    expect(ok(await call(w.app, w.supervisor, 'GET', path(kind, original.id)))).toMatchObject({ id: original.id, projectId: a, status: 'draft' });
  });
  it('preserves ordinary office creator editing without supervisor site assignments', async () => {
    const d = await draft(kind, a, w.manager);
    await assign([b]);
    await editAndSubmit(kind, d, w.manager);
  });
});
it('does not let a reassigned creator move a saved wastage record into their new site to bypass original-site access', async () => {
  const d = await draft('wastage'),
    before = await snap('wastage', d.id);
  await assign([b]);
  ok(await patch('wastage', d, { projectId: b, qty: '9', note: 'Relabelled from a site no longer assigned' }), 403);
  expect(await snap('wastage', d.id)).toEqual(before);
});
