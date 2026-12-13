import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { numberSeries } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { leadActivities, leadFollowUps, leads } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
let w: BillWorld;
const today = todayIst();
const input = () => ({ name: 'Fictional authority prospect ' + randomUUID(), phone: '9899000061', source: 'walk_in', path: 'turnkey' });
beforeAll(async () => {
  w = await billWorld();
}, 60000);
afterAll(async () => {
  await w?.ctx.close();
});
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
async function fixture() {
  const lead = read(await call(w.app, w.accountant, 'POST', '/api/leads', input()), 201);
  const detail = read(
    await call(w.app, w.accountant, 'POST', `/api/leads/${lead.id}/follow-ups`, { dueDate: today, purpose: 'Fictional open call' }),
    201,
  );
  return { lead: detail, taskId: detail.followUps[0].id as string };
}
async function state(id: string) {
  return {
    lead: await w.db.select().from(leads).where(eq(leads.id, id)),
    tasks: await w.db.select().from(leadFollowUps).where(eq(leadFollowUps.leadId, id)).orderBy(leadFollowUps.id),
    activities: await w.db.select().from(leadActivities).where(eq(leadActivities.leadId, id)).orderBy(leadActivities.id),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
  };
}
async function waiting(fragment: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ waiting: boolean }>(
      sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike ${'%' + fragment + '%'}) as waiting`,
    );
    if (r.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('Synthetic request did not wait at ' + fragment);
}
type Command = 'edit' | 'stage' | 'add' | 'done' | 'successor' | 'cancel' | 'activity';
const commands: Command[] = ['edit', 'stage', 'add', 'done', 'successor', 'cancel', 'activity'];
async function command(kind: Command, f: Awaited<ReturnType<typeof fixture>>, guarded = true) {
  const base = '/api/leads/' + f.lead.id;
  const headers = guarded ? { 'if-match': JSON.stringify(f.lead.updatedAt), 'x-expected-operator-id': w.accountant.id } : {};
  const url =
    kind === 'edit'
      ? base
      : kind === 'stage'
        ? base + '/stage'
        : kind === 'add'
          ? base + '/follow-ups'
          : kind === 'activity'
            ? base + '/activities'
            : '/api/follow-ups/' + f.taskId + (kind === 'cancel' ? '/cancel' : '/done');
  const payload =
    kind === 'edit'
      ? { name: 'Fictional unauthorized replacement', notes: 'Must not be saved' }
      : kind === 'stage'
        ? { stage: 'lost', reason: 'Fictional unauthorized close' }
        : kind === 'add'
          ? { dueDate: today, purpose: 'Fictional additional call' }
          : kind === 'activity'
            ? { kind: 'site_visit', body: 'Fictional site visit' }
            : kind === 'successor'
              ? { outcome: 'Fictional concluded call', next: { dueDate: today, purpose: 'Fictional successor', assignedTo: w.manager.id } }
              : kind === 'done'
                ? { outcome: 'Fictional completed call' }
                : {};
  return w.app.inject({
    method: kind === 'edit' ? 'PATCH' : 'POST',
    url,
    payload,
    headers: { authorization: 'Bearer ' + w.accountant.token, ...(kind === 'edit' || kind === 'stage' ? headers : {}) },
  });
}
for (const change of ['role', 'inactive'] as const)
  it.each(commands)(`refuses queued %s after current CRM ${change} loss without data or audit effects`, async (kind) => {
    const f = await fixture(),
      before = await state(f.lead.id);
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => {
        enter = r;
      }),
      hold = new Promise<void>((r) => {
        release = r;
      });
    const holding = w.db.transaction(async (tx) => {
      await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, f.lead.id)).for('update');
      enter();
      await hold;
    });
    await entered;
    const pending = command(kind, f);
    try {
      await waiting('"leads"');
      await w.db
        .update(users)
        .set(change === 'role' ? { role: 'supervisor' } : { active: false })
        .where(eq(users.id, w.accountant.id));
    } finally {
      release();
      await holding;
    }
    try {
      const response = await pending;
      expect(response.statusCode, response.body).toBe(change === 'role' ? 403 : 401);
      expect(await state(f.lead.id)).toEqual(before);
    } finally {
      await w.db.update(users).set({ role: 'accountant', active: true }).where(eq(users.id, w.accountant.id));
    }
  });
it.each(['role', 'inactive'] as const)(
  'refuses new lead creation after waiting for current user %s loss without allocating an enquiry or number',
  async (change) => {
    const before = {
      leads: await w.db.select().from(leads).orderBy(leads.id),
      series: await w.db.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy),
      audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
    };
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => {
        enter = r;
      }),
      hold = new Promise<void>((r) => {
        release = r;
      });
    const holding = w.db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, w.accountant.id)).for('update');
      enter();
      await hold;
      await tx
        .update(users)
        .set(change === 'role' ? { role: 'supervisor' } : { active: false })
        .where(eq(users.id, w.accountant.id));
    });
    await entered;
    const pending = w.app.inject({
      method: 'POST',
      url: '/api/leads',
      payload: input(),
      headers: { authorization: 'Bearer ' + w.accountant.token, 'x-expected-operator-id': w.accountant.id },
    });
    try {
      let matched = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const r = await w.db.execute<{ waiting: boolean }>(
          sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and (query ilike '%users%for share%' or query ilike '%insert into "leads"%')) as waiting`,
        );
        if (r.rows[0]?.waiting) {
          matched = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(matched).toBe(true);
    } finally {
      release();
      await holding;
    }
    try {
      const response = await pending;
      expect(response.statusCode, response.body).toBe(change === 'role' ? 403 : 401);
      expect({
        leads: await w.db.select().from(leads).orderBy(leads.id),
        series: await w.db.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy),
        audit: await w.db.select().from(auditLog).orderBy(auditLog.id),
      }).toEqual(before);
    } finally {
      await w.db.update(users).set({ role: 'accountant', active: true }).where(eq(users.id, w.accountant.id));
    }
  },
);
it('preserves legacy writes and uses the current permitted role when a queued operator remains eligible', async () => {
  for (const kind of commands) {
    const f = await fixture();
    read(await command(kind, f, false), kind === 'add' || kind === 'activity' ? 201 : 200);
  }
  const f = await fixture();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
      enter = r;
    }),
    hold = new Promise<void>((r) => {
      release = r;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.select().from(leads).where(eq(leads.id, f.lead.id)).for('update');
    enter();
    await hold;
  });
  await entered;
  const pending = command('edit', f);
  try {
    await waiting('"leads"');
    await w.db.update(users).set({ role: 'manager' }).where(eq(users.id, w.accountant.id));
  } finally {
    release();
    await holding;
  }
  try {
    read(await pending);
    const [event] = await w.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, f.lead.id))
      .orderBy(sql`${auditLog.at} desc`);
    expect(event?.role).toBe('manager');
  } finally {
    await w.db.update(users).set({ role: 'accountant' }).where(eq(users.id, w.accountant.id));
  }
});

it('serializes owner assignment with a queued role revocation without a reverse user lock dependency', async () => {
  const f = await fixture();
  const gate = Number.parseInt(randomUUID().slice(0, 7), 16);
  await w.db.execute(
    sql.raw(
      `create function test_crm_authority_gate() returns trigger language plpgsql as $$ begin if NEW.id='${f.lead.id}'::uuid then perform pg_advisory_xact_lock(${gate}); end if; return NEW; end $$`,
    ),
  );
  await w.db.execute(
    sql`create trigger test_crm_authority_gate before update on leads for each row execute function test_crm_authority_gate()`,
  );
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
      enter = r;
    }),
    hold = new Promise<void>((r) => {
      release = r;
    });
  const holding = w.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${gate})`);
    enter();
    await hold;
  });
  await entered;
  const updating = w.app.inject({
    method: 'PATCH',
    url: '/api/leads/' + f.lead.id,
    payload: { assignedTo: w.owner.id },
    headers: {
      authorization: 'Bearer ' + w.accountant.token,
      'if-match': JSON.stringify(f.lead.updatedAt),
      'x-expected-operator-id': w.accountant.id,
    },
  });
  let revoking: ReturnType<typeof call> | undefined;
  try {
    try {
      await waiting('update "leads"');
      revoking = call(w.app, w.owner, 'PATCH', '/api/users/' + w.accountant.id, { role: 'supervisor' });
      await waiting('"users"');
    } finally {
      release();
      await holding;
    }
    const replies = await Promise.all([updating, revoking]);
    expect(replies[0]?.statusCode, replies[0]?.body).toBe(200);
    expect(replies[1]?.statusCode, replies[1]?.body).toBe(200);
  } finally {
    release();
    await holding;
    await Promise.allSettled([updating, ...(revoking ? [revoking] : [])]);
    await w.db.update(users).set({ role: 'accountant', active: true }).where(eq(users.id, w.accountant.id));
    await w.db.execute(sql`drop trigger test_crm_authority_gate on leads`);
    await w.db.execute(sql`drop function test_crm_authority_gate()`);
  }
}, 15_000);

it('keeps one active owner when two already-authorized reductions queue together', async () => {
  await w.db.update(users).set({ role: 'owner', active: true }).where(eq(users.id, w.manager.id));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => {
    enter = r;
  });
  const hold = new Promise<void>((r) => {
    release = r;
  });
  const holding = w.db.transaction(async (tx) => {
    await tx.execute(sql`select id from users where id in (${w.owner.id}, ${w.manager.id}) order by id for update`);
    enter();
    await hold;
  });
  await entered;
  const pending = [
    call(w.app, w.owner, 'PATCH', '/api/users/' + w.owner.id, { role: 'manager' }),
    call(w.app, w.owner, 'PATCH', '/api/users/' + w.manager.id, { active: false }),
  ];
  try {
    const deadline = Date.now() + 5000;
    let bothWaiting = false;
    while (Date.now() < deadline) {
      const r = await w.db.execute<{ count: number }>(
        sql`select count(*)::int as count from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%from "users"%for%update%'`,
      );
      if (r.rows[0]?.count === 2) {
        bothWaiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(bothWaiting).toBe(true);
    release();
    await holding;
    const replies = await Promise.all(pending);
    expect(replies.filter((r) => r.statusCode === 200)).toHaveLength(1);
    const refused = replies.find((r) => r.statusCode !== 200)!;
    expect([403, 409]).toContain(refused.statusCode);
    expect(refused.json().code).toBe(refused.statusCode === 403 ? 'FORBIDDEN' : 'LAST_OWNER');
    const remaining = await w.db.execute<{ count: number }>(
      sql`select count(*)::int as count from users where active=true and role='owner'`,
    );
    expect(remaining.rows[0]?.count).toBe(1);
  } finally {
    release();
    await holding;
    await Promise.allSettled(pending);
    await w.db.update(users).set({ role: 'owner', active: true }).where(eq(users.id, w.owner.id));
    await w.db.update(users).set({ role: 'manager', active: true }).where(eq(users.id, w.manager.id));
  }
}, 15_000);
