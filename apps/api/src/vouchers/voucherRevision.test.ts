import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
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
const payment = (amount = 1000) => ({
  type: 'payment',
  date: todayIst(),
  narration: 'Fictional supplier payment',
  lines: [
    { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount },
    { accountId: w.A['1110'], creditPaise: amount },
  ],
});
const create = () => call(w.app, w.accountant, 'POST', '/api/vouchers', payment()).then((r) => read(r, 201));
const get = (id: string) => call(w.app, w.accountant, 'GET', '/api/vouchers/' + id).then((r) => read(r));
function patch(v: any, body: unknown, actor: Signed = w.accountant, operatorId = actor.id) {
  return w.app.inject({
    method: 'PATCH',
    url: '/api/vouchers/' + v.id,
    payload: body as any,
    headers: { authorization: 'Bearer ' + actor.token, 'if-match': JSON.stringify(v.updatedAt), 'x-expected-operator-id': operatorId },
  });
}
const edit = (amount: number, narration: string) => ({ narration, lines: payment(amount).lines });
async function state(id: string) {
  return {
    header: await w.db.select().from(vouchers).where(eq(vouchers.id, id)),
    lines: await w.db.select().from(voucherLines).where(eq(voucherLines.voucherId, id)).orderBy(voucherLines.lineNo),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
    history: await w.db.select().from(approvalActions).where(eq(approvalActions.docId, id)).orderBy(approvalActions.id),
  };
}
async function lock(v: any) {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
      enter = r;
    }),
    hold = new Promise<void>((r) => {
      release = r;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.select().from(vouchers).where(eq(vouchers.id, v.id)).for('update');
    enter();
    await hold;
  });
  await entered;
  return async () => {
    release();
    await holding;
  };
}
async function waitForPatches(count = 1) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ count: number }>(
      sql`select count(*)::int as count from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%from "vouchers"%for update%'`,
    );
    if ((r.rows[0]?.count ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('Fictional voucher edit did not wait on its draft');
}
it('retains a corrected amount and lines when an older same-creator tab tries to replace them', async () => {
  const old = await create(),
    saved = read(await patch(old, edit(1200, 'Fictional checked allocation'))),
    before = await state(old.id);
  expect(read(await patch(old, edit(1000, 'Old tab notes')), 409).code).toBe('VOUCHER_CHANGED');
  expect(await state(old.id)).toEqual(before);
  expect(saved.amountPaise).toBe(1200);
  expect(read(await patch(saved, { narration: 'Fresh checked note' })).amountPaise).toBe(1200);
});
it('refuses an opening-operator mismatch before a different account can overwrite a draft', async () => {
  const v = await create(),
    before = await state(v.id);
  expect(read(await patch(v, edit(2000, 'No write'), w.owner, w.accountant.id), 409).code).toBe('VOUCHER_OPERATOR_CHANGED');
  expect(await state(v.id)).toEqual(before);
});
it('requires paired valid review headers while leaving legacy creator-only rules intact', async () => {
  const v = await create(),
    before = await state(v.id);
  for (const headers of [
    { 'if-match': JSON.stringify(v.updatedAt) },
    { 'x-expected-operator-id': w.accountant.id },
    { 'if-match': 'invalid', 'x-expected-operator-id': w.accountant.id },
  ]) {
    expect(
      (
        await w.app.inject({
          method: 'PATCH',
          url: '/api/vouchers/' + v.id,
          payload: { narration: 'No write' },
          headers: { authorization: 'Bearer ' + w.accountant.token, ...headers },
        })
      ).statusCode,
    ).toBe(400);
  }
  expect(await state(v.id)).toEqual(before);
  expect((await call(w.app, w.owner, 'PATCH', '/api/vouchers/' + v.id, { narration: 'Not creator' })).statusCode).toBe(403);
  expect(read(await call(w.app, w.accountant, 'PATCH', '/api/vouchers/' + v.id, { narration: 'Legacy permitted edit' })).narration).toBe(
    'Legacy permitted edit',
  );
});
it('advances the confirmed revision on saves and each workflow step even ahead of the database clock', async () => {
  const v = await create();
  await attachReceipt(w, v.id);
  await w.db
    .update(vouchers)
    .set({ updatedAt: new Date(Date.now() + 60000) })
    .where(eq(vouchers.id, v.id));
  let current = await get(v.id);
  const saved = read(await patch(current, { narration: 'Fictional future-clock correction' }));
  expect(Date.parse(saved.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
  current = saved;
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
    [w.owner, 'cancel'],
  ] as const) {
    const next = read(
      await call(
        w.app,
        actor,
        'POST',
        `/api/vouchers/${v.id}/${action}`,
        action === 'cancel' ? { comment: 'Fictional reversal control', date: todayIst() } : {},
      ),
    );
    expect(Date.parse(next.updatedAt)).toBeGreaterThan(Date.parse(current.updatedAt));
    current = next;
  }
  expect(current.status).toBe('cancelled');
});
it('allows just one simultaneous replacement for the same reviewed version with one update audit', async () => {
  const v = await create(),
    before = await state(v.id),
    release = await lock(v);
  const pending = [patch(v, edit(1200, 'Fictional tab A')), patch(v, edit(1300, 'Fictional tab B'))];
  try {
    await waitForPatches(2);
    await release();
    const replies = await Promise.all(pending);
    expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(replies.find((r) => r.statusCode === 409)!.json().code).toBe('VOUCHER_CHANGED');
    const winner = replies.find((r) => r.statusCode === 200)!.json(),
      after = await state(v.id);
    expect((await get(v.id)).amountPaise).toBe(winner.amountPaise);
    expect(after.audit.length).toBe(before.audit.length + 1);
    expect(after.lines.map((l) => [l.debitPaise, l.creditPaise])).toEqual(winner.lines.map((l: any) => [l.debitPaise, l.creditPaise]));
  } finally {
    await release();
    await Promise.allSettled(pending);
  }
});
it.each(['role', 'inactive'] as const)(
  'refuses a queued edit after current creator %s loss with no header, line or audit change',
  async (change) => {
    const v = await create(),
      before = await state(v.id),
      release = await lock(v),
      pending = patch(v, edit(9000, 'No authority'));
    try {
      await waitForPatches();
      await w.db
        .update(users)
        .set(change === 'role' ? { role: 'manager' } : { active: false })
        .where(eq(users.id, w.accountant.id));
      await release();
      expect(read(await pending, change === 'role' ? 403 : 401).code).toBe(change === 'role' ? 'FORBIDDEN' : 'UNAUTHENTICATED');
      expect(await state(v.id)).toEqual(before);
    } finally {
      await release();
      await Promise.allSettled([pending]);
      await w.db.update(users).set({ role: 'accountant', active: true }).where(eq(users.id, w.accountant.id));
    }
  },
);
it('permits a queued creator who remains eligible and audits their current role', async () => {
  const v = await create(),
    release = await lock(v),
    pending = patch(v, { narration: 'Fictional still-authorized correction' });
  try {
    await waitForPatches();
    await w.db.update(users).set({ role: 'owner' }).where(eq(users.id, w.accountant.id));
    await release();
    read(await pending);
    expect((await state(v.id)).audit.find((a) => a.action === 'update')?.role).toBe('owner');
  } finally {
    await release();
    await Promise.allSettled([pending]);
    await w.db.update(users).set({ role: 'accountant' }).where(eq(users.id, w.accountant.id));
  }
});
