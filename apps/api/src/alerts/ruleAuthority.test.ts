import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { call, SAMPLE, multipart, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const rule = {
  name: 'Fictional controlled expiry escalation',
  source: 'document_expiry',
  condition: null,
  level1Hours: 1,
  level2Hours: 2,
  level3Hours: 3,
  level1Role: 'manager',
  level2Role: 'owner',
  level3Role: 'owner',
  active: true,
};
const read = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
async function openCase() {
  const part = multipart(
    { meta: JSON.stringify({ title: 'Fictional expired statutory licence', category: 'company', expiryDate: '2026-01-01' }) },
    { filename: 'fictional-licence.pdf', content: SAMPLE.pdf },
  );
  const document = read(
    await w.app.inject({
      method: 'POST',
      url: '/api/dms/documents',
      payload: part.payload,
      headers: { authorization: 'Bearer ' + w.owner.token, ...part.headers },
    }),
    201,
  );
  const created = read(await call(w.app, w.owner, 'POST', '/api/escalations/rules', rule), 201);
  const [ticket] = await w.db
    .insert(escalationTickets)
    .values({
      ruleId: created.id,
      source: rule.source,
      entityType: 'dms_document',
      entityId: document.id,
      title: document.title,
      link: '/documents',
      since: new Date('2026-01-02T00:00:00Z'),
      level: 3,
    })
    .returning();
  return { rule: created, ticket: ticket! };
}
async function state() {
  return {
    rules: await w.db.select().from(escalationRules).orderBy(escalationRules.id),
    tickets: await w.db.select().from(escalationTickets).orderBy(escalationTickets.id),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entity, 'escalation_rules')).orderBy(auditLog.id),
  };
}
async function waitForQueuedRule() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity
      where datname=current_database() and wait_event_type='Lock'
      and (query ilike '%users%for share%' or query ilike '%insert into "audit_log"%' or query ilike '%insert into "escalation_rules"%')) as waiting`);
    if (result.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The fictional escalation rule request did not reach the held user');
}
for (const operation of ['create', 'disable'] as const)
  it.each(['role', 'inactive'] as const)(
    `refuses queued ${operation} after owner %s loss without changing a rule or resolving its document case`,
    async (change) => {
      const existing = await openCase(),
        before = await state();
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
          enter = resolve;
        }),
        hold = new Promise<void>((resolve) => {
          release = resolve;
        });
      const updating = w.db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, w.owner.id)).for('update');
        enter();
        await hold;
        await tx
          .update(users)
          .set(change === 'inactive' ? { active: false } : { role: 'manager' })
          .where(eq(users.id, w.owner.id));
      });
      await entered;
      const pending = call(
        w.app,
        w.owner,
        operation === 'create' ? 'POST' : 'PUT',
        '/api/escalations/rules' + (operation === 'disable' ? '/' + existing.rule.id : ''),
        { ...rule, name: 'Fictional unauthorized replacement', active: operation === 'create' },
      );
      try {
        await waitForQueuedRule();
        release();
        await updating;
        const reply = await pending;
        expect(reply.statusCode, reply.body).toBe(change === 'inactive' ? 401 : 403);
        expect(reply.json().code).toBe(change === 'inactive' ? 'UNAUTHENTICATED' : 'FORBIDDEN');
        expect(await state()).toEqual(before);
      } finally {
        release();
        await updating;
        await Promise.allSettled([pending]);
        await w.db.update(users).set({ role: 'owner', active: true }).where(eq(users.id, w.owner.id));
      }
    },
  );
it('keeps deliberate owner disablement, case resolution and audit while ordinary staff cannot change the matrix', async () => {
  const existing = await openCase(),
    before = await state();
  for (const actor of [w.manager, w.accountant, w.supervisor]) {
    expect((await call(w.app, actor, 'POST', '/api/escalations/rules', rule)).statusCode).toBe(403);
    expect((await call(w.app, actor, 'PUT', '/api/escalations/rules/' + existing.rule.id, { ...rule, active: false })).statusCode).toBe(
      403,
    );
  }
  expect(await state()).toEqual(before);
  const saved = read(await call(w.app, w.owner, 'PUT', '/api/escalations/rules/' + existing.rule.id, { ...rule, active: false }));
  expect(saved.active).toBe(false);
  const after = await state();
  expect(after.tickets.find((t) => t.id === existing.ticket.id)).toMatchObject({ status: 'resolved', resolution: 'Rule turned off' });
  expect(after.audit.find((a) => a.entityId === existing.rule.id && a.action === 'update')).toMatchObject({
    actorId: w.owner.id,
    role: 'owner',
  });
});
