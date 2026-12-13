import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { numberSeries } from '../db/schema/accounting.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { jvAgreements, jvApprovals } from '../db/schema/jv.js';
import { call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
let w: VoucherWorld;
beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
async function fresh() {
  const a = read(
    await call(w.app, w.manager, 'POST', '/api/jv', {
      name: 'Fictional reviewed parcel',
      village: 'Fictional village',
      district: 'Bhopal',
      khasraNos: 'TEST',
      areaSqft: '1000',
      shareModel: 'area',
      ownerShareBps: 4000,
      status: 'active',
      landowners: [{ name: 'Fictional landowner', shareBps: 10000 }],
      tranches: [{ name: 'Gated title deposit', kind: 'deposit', amountPaise: 100000, requires: ['title_search'] }],
    }),
    201,
  );
  return {
    agreement: a,
    approval: read(await call(w.app, w.manager, 'GET', '/api/jv/approvals/' + a.approvals.find((x: any) => x.kind === 'title_search').id)),
  };
}
const get = (id: string) => call(w.app, w.manager, 'GET', '/api/jv/approvals/' + id).then((r) => read(r));
const act = (actor: Signed, id: string, action: string) =>
  call(w.app, actor, 'POST', `/api/jv/approvals/${id}/${action}`, { comment: 'Fictional reviewed decision' }).then((r) => read(r));
function guarded(actor: Signed, a: any, method: 'PATCH' | 'POST', body: unknown, action = '', operator = actor.id) {
  return w.app.inject({
    method,
    url: '/api/jv/approvals/' + a.id + action,
    payload: body as any,
    headers: { authorization: 'Bearer ' + actor.token, 'if-match': JSON.stringify(a.updatedAt), 'x-expected-operator-id': operator },
  });
}
async function snapshot(id: string) {
  return {
    row: await w.db.select().from(jvApprovals).where(eq(jvApprovals.id, id)),
    history: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)).orderBy(approvalActions.id),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
    series: await w.db.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy),
  };
}
async function verified(id: string) {
  await call(w.app, w.manager, 'PATCH', '/api/jv/approvals/' + id, { authorityStatus: 'not_required', refNo: 'FICTIONAL-A' }).then((r) =>
    read(r),
  );
  await act(w.manager, id, 'submit');
  await act(w.manager2, id, 'verify');
  return get(id);
}
it('refuses an old full draft after another operator updates its authority evidence', async () => {
  const { approval: old } = await fresh();
  const saved = read(await guarded(w.manager, old, 'PATCH', { refNo: 'FICTIONAL-B' }));
  const before = await snapshot(old.id);
  expect(read(await guarded(w.manager, old, 'PATCH', { refNo: 'FICTIONAL-A', notes: 'Local draft retained' }), 409).code).toBe(
    'JV_APPROVAL_CHANGED',
  );
  expect(await snapshot(old.id)).toEqual(before);
  expect((await get(old.id)).refNo).toBe(saved.refNo);
});
it('does not sign a replacement verified round using the earlier reviewed revision or consume a JVC number', async () => {
  const { agreement, approval } = await fresh(),
    old = await verified(approval.id);
  await act(w.owner, old.id, 'reject');
  read(await call(w.app, w.manager, 'PATCH', '/api/jv/approvals/' + old.id, { refNo: 'FICTIONAL-B' }));
  await act(w.manager, old.id, 'submit');
  await act(w.manager2, old.id, 'verify');
  const before = await snapshot(old.id);
  expect(read(await guarded(w.owner, old, 'POST', {}, '/approve'), 409).code).toBe('JV_APPROVAL_CHANGED');
  expect(await snapshot(old.id)).toEqual(before);
  expect(read(await call(w.app, w.manager, 'GET', '/api/jv/' + agreement.id)).tranches[0].blockedBy).toContain('title_search');
  expect(read(await guarded(w.owner, await get(old.id), 'POST', {}, '/approve')).status).toBe('posted');
});
it('new evidence advances only its approval revision while exact upload replay leaves it unchanged', async () => {
  const { agreement, approval } = await fresh();
  const fields = { docType: 'jv_approval', docId: approval.id, requestId: randomUUID() };
  const photo = { filename: 'fictional.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' };
  const [agreementBefore] = await w.db.select().from(jvAgreements).where(eq(jvAgreements.id, agreement.id));
  const first = read(await upload(w.app, w.manager, fields, photo), 201),
    after = await get(approval.id);
  expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(approval.updatedAt));
  expect(read(await guarded(w.manager, approval, 'PATCH', { notes: 'Old evidence basis' }), 409).code).toBe('JV_APPROVAL_CHANGED');
  expect(read(await upload(w.app, w.manager, fields, photo), 200).id).toBe(first.id);
  expect((await get(approval.id)).updatedAt).toBe(after.updatedAt);
  expect(await w.db.select().from(jvAgreements).where(eq(jvAgreements.id, agreement.id))).toEqual([agreementBefore]);
});
it('keeps patch, workflow and revocation revisions monotonic even ahead of the database clock', async () => {
  const { approval } = await fresh();
  const future = new Date(Date.now() + 60000);
  await w.db.update(jvApprovals).set({ updatedAt: future }).where(eq(jvApprovals.id, approval.id));
  let current = await get(approval.id);
  for (const [actor, method, action, body] of [
    [w.manager, 'PATCH', '', { authorityStatus: 'not_required' }],
    [w.manager, 'POST', '/submit', {}],
    [w.manager2, 'POST', '/verify', {}],
    [w.owner, 'POST', '/approve', {}],
    [w.owner, 'POST', '/cancel', { comment: 'Fictional approval withdrawn' }],
  ] as const) {
    const next = read(await guarded(actor, current, method, body, action));
    expect(Date.parse(next.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
    current = next;
  }
  expect(current.status).toBe('draft');
  expect(current.docNo).toBeTruthy();
});
it('rejects changed operators and incomplete paired headers without changing a draft', async () => {
  const { approval } = await fresh(),
    before = await snapshot(approval.id);
  expect(read(await guarded(w.owner, approval, 'PATCH', { notes: 'No write' }, '', w.manager.id), 409).code).toBe('JV_OPERATOR_CHANGED');
  for (const headers of [
    { 'if-match': JSON.stringify(approval.updatedAt) },
    { 'x-expected-operator-id': w.manager.id },
    { 'if-match': 'invalid', 'x-expected-operator-id': w.manager.id },
  ]) {
    expect(
      (
        await w.app.inject({
          method: 'PATCH',
          url: '/api/jv/approvals/' + approval.id,
          headers: { authorization: 'Bearer ' + w.manager.token, ...headers },
          payload: { notes: 'No write' },
        })
      ).statusCode,
    ).toBe(400);
  }
  expect(await snapshot(approval.id)).toEqual(before);
});
it.each([
  ['patch', 'role'],
  ['patch', 'inactive'],
  ['decision', 'role'],
  ['decision', 'inactive'],
] as const)('rechecks queued %s actor after %s loss', async (kind, change) => {
  const { agreement, approval } = await fresh();
  const original = kind === 'decision' ? await verified(approval.id) : approval;
  const actor = kind === 'decision' ? w.owner : w.manager;
  const before = await snapshot(approval.id);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
      enter = r;
    }),
    held = new Promise<void>((r) => {
      release = r;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.select().from(jvAgreements).where(eq(jvAgreements.id, agreement.id)).for('update');
    enter();
    await held;
  });
  await entered;
  const pending = guarded(
    actor,
    original,
    kind === 'patch' ? 'PATCH' : 'POST',
    kind === 'patch' ? { notes: 'No write' } : {},
    kind === 'patch' ? '' : '/approve',
  );
  try {
    const until = Date.now() + 4000;
    let waiting = false;
    while (Date.now() < until) {
      const r = await w.db.execute<{ waiting: boolean }>(
        sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%jv_agreements%') as waiting`,
      );
      if (r.rows[0]?.waiting) {
        waiting = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(waiting).toBe(true);
    await w.db
      .update(users)
      .set(change === 'role' ? { role: 'supervisor' } : { active: false })
      .where(eq(users.id, actor.id));
    release();
    await holding;
    expect(read(await pending, change === 'inactive' ? 401 : 403).code).toBe(change === 'inactive' ? 'UNAUTHENTICATED' : 'FORBIDDEN');
    expect(await snapshot(approval.id)).toEqual(before);
  } finally {
    release();
    await holding;
    await Promise.allSettled([pending]);
    await w.db.update(users).set({ active: true, role: actor.role }).where(eq(users.id, actor.id));
  }
});
