import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { users } from '../db/schema/identity.js';
import { leadActivities, leadFollowUps, leads } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { backendPid, blockedCount } from '../test/locks.js';

let w: BillWorld,
  sequence = 0;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
async function task() {
  const lead = ok(
    await call(w.app, w.accountant, 'POST', '/api/leads', {
      name: 'Fictional lifecycle prospect ' + ++sequence,
      phone: '9899000022',
      source: 'walk_in',
      path: 'turnkey',
    }),
    201,
  );
  const detail = ok(
    await call(w.app, w.accountant, 'POST', '/api/leads/' + lead.id + '/follow-ups', {
      dueDate: today,
      purpose: 'Fictional current call',
      assignedTo: w.accountant.id,
    }),
    201,
  );
  return { leadId: lead.id as string, id: detail.followUps[0].id as string };
}
const done = (id: string, body: object = {}) => call(w.app, w.accountant, 'POST', '/api/follow-ups/' + id + '/done', body);
const cancel = (id: string) => call(w.app, w.accountant, 'POST', '/api/follow-ups/' + id + '/cancel', {});
const state = async (leadId: string) => ({
  lead: await w.db.select().from(leads).where(eq(leads.id, leadId)),
  tasks: await w.db.select().from(leadFollowUps).where(eq(leadFollowUps.leadId, leadId)).orderBy(leadFollowUps.id),
  activities: await w.db.select().from(leadActivities).where(eq(leadActivities.leadId, leadId)).orderBy(leadActivities.id),
});
let holder = 0;
// True once `count` backends wait on a lock (held by `by` when given); see test/locks.ts.
// Matches no SQL text, so a change in Drizzle's generated SQL cannot break it.
async function waitForLock(opts: { by?: number; count?: number }, finished = () => false) {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    if ((await blockedCount(w.db, opts.by)) >= (opts.count ?? 1)) return true;
    if (finished()) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

describe('follow-up lifecycle', () => {
  it('completes an open task and creates exactly one next task for a valid office assignee', async () => {
    const f = await task();
    const result = ok(
      await done(f.id, {
        outcome: 'Fictional customer contacted',
        next: { dueDate: today, purpose: 'Fictional agreed callback', assignedTo: w.manager.id },
      }),
    );
    expect(result.followUps.find((r: { id: string }) => r.id === f.id)).toMatchObject({
      status: 'done',
      outcome: 'Fictional customer contacted',
    });
    expect(result.followUps.filter((r: { id: string }) => r.id !== f.id)).toEqual([
      expect.objectContaining({ status: 'open', purpose: 'Fictional agreed callback', assignedTo: w.manager.id }),
    ]);
    expect(ok(await done(f.id), 409).code).toBe('FOLLOW_UP_CLOSED');
  });
  it('does not create a successor on a won lead or partially complete the existing task', async () => {
    const f = await task(); // Booking conversion has the same stage effect and deliberately leaves this task open.
    await w.db.update(leads).set({ stage: 'won' }).where(eq(leads.id, f.leadId));
    const before = await state(f.leadId);
    expect(
      ok(
        await done(f.id, {
          outcome: 'Fictional final contact',
          next: { dueDate: today, purpose: 'Fictional inappropriate new sales call' },
        }),
        409,
      ).code,
    ).toBe('LEAD_CLOSED');
    expect(await state(f.leadId)).toEqual(before);
  });
  it.each(['done', 'cancel'] as const)(
    'preserves deliberate %s of an existing task on a won lead without affecting another task',
    async (action) => {
      const f = await task();
      ok(
        await call(w.app, w.accountant, 'POST', '/api/leads/' + f.leadId + '/follow-ups', {
          dueDate: today,
          purpose: 'Fictional separate outstanding contact',
        }),
        201,
      );
      await w.db.update(leads).set({ stage: 'won' }).where(eq(leads.id, f.leadId));
      const result = ok(await (action === 'done' ? done(f.id, { outcome: 'Fictional deliberate completion' }) : cancel(f.id)));
      expect(result.stage).toBe('won');
      expect(result.followUps.find((r: { id: string }) => r.id === f.id).status).toBe(action === 'done' ? 'done' : 'cancelled');
      expect(result.followUps.filter((r: { status: string }) => r.status === 'open')).toHaveLength(1);
    },
  );
  it.each(['site user', 'inactive office', 'unknown'] as const)('rejects a next task assigned to %s atomically', async (kind) => {
    const f = await task(),
      before = await state(f.leadId);
    if (kind === 'inactive office') await w.db.update(users).set({ active: false }).where(eq(users.id, w.manager.id));
    const assignedTo = kind === 'site user' ? w.supervisor.id : kind === 'inactive office' ? w.manager.id : randomUUID();
    try {
      expect(
        ok(
          await done(f.id, {
            outcome: 'Fictional attempted reassignment',
            next: { dueDate: today, purpose: 'Fictional next call', assignedTo },
          }),
          422,
        ).code,
      ).toBe('UNKNOWN_REFERENCE');
      expect(await state(f.leadId)).toEqual(before);
    } finally {
      if (kind === 'inactive office') await w.db.update(users).set({ active: true }).where(eq(users.id, w.manager.id));
    }
  });
  it('serializes completion before losing the lead without a deadlock or leaving a new task open', async () => {
    const f = await task(),
      gate = randomInt(1, 2147483647);
    await w.db.execute(
      sql.raw(
        `create function test_followup_lifecycle_gate() returns trigger language plpgsql as $$ begin if NEW.status = 'done' and OLD.status = 'open' then perform pg_advisory_xact_lock(${gate}); end if; return NEW; end $$`,
      ),
    );
    await w.db.execute(
      sql`create trigger test_followup_lifecycle_gate before update on lead_follow_ups for each row execute function test_followup_lifecycle_gate()`,
    );
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((r) => {
        entered = r;
      }),
      hold = new Promise<void>((r) => {
        release = r;
      });
    const holding = w.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${gate})`);
      holder = await backendPid(tx);
      entered();
      await hold;
    });
    await ready;
    const completing = Promise.resolve(
      done(f.id, { outcome: 'Fictional call concluded', next: { dueDate: today, purpose: 'Fictional proposed next call' } }),
    );
    let losing: ReturnType<typeof call> | undefined;
    let paused = false,
      otherWaited = false;
    try {
      // The completion pauses on the test's advisory gate.
      paused = await waitForLock({ by: holder });
      if (paused) {
        losing = call(w.app, w.manager, 'POST', '/api/leads/' + f.leadId + '/stage', {
          stage: 'lost',
          reasonCode: 'other',
          reason: 'Fictional client declined',
        });
        // Closing the lead then queues behind the paused completion: two waiters.
        otherWaited = await waitForLock({ count: 2 });
      }
    } finally {
      release();
      await holding;
    }
    try {
      const responses = await Promise.all([completing, losing]);
      expect(paused).toBe(true);
      expect(otherWaited).toBe(true);
      for (const response of responses) {
        expect(response).toBeDefined();
        ok(response!);
      }
      const saved = await state(f.leadId);
      expect(saved.lead[0]!.stage).toBe('lost');
      expect(saved.tasks.every((r) => r.status !== 'open')).toBe(true);
      expect(saved.tasks.find((r) => r.id === f.id)!.status).toBe('done');
    } finally {
      await w.db.execute(sql`drop trigger test_followup_lifecycle_gate on lead_follow_ups`);
      await w.db.execute(sql`drop function test_followup_lifecycle_gate()`);
    }
  }, 15_000);
  it('waits for the lead transaction before cancelling a task and returns the committed lead state', async () => {
    const f = await task();
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((r) => {
        entered = r;
      }),
      hold = new Promise<void>((r) => {
        release = r;
      });
    const holding = w.db.transaction(async (tx) => {
      await tx.update(leads).set({ stage: 'won' }).where(eq(leads.id, f.leadId));
      holder = await backendPid(tx);
      entered();
      await hold;
    });
    await ready;
    let finished = false;
    const cancelling = Promise.resolve(cancel(f.id)).then((r) => {
      finished = true;
      return r;
    });
    let waited = false;
    try {
      waited = await waitForLock({ by: holder }, () => finished);
    } finally {
      release();
      await holding;
    }
    const result = ok(await cancelling);
    expect(waited).toBe(true);
    expect(result.stage).toBe('won');
    expect(result.followUps.find((r: { id: string }) => r.id === f.id).status).toBe('cancelled');
  }, 15_000);
  it('allows only one concurrent completion and only one successor', async () => {
    const f = await task(),
      body = { next: { dueDate: today, purpose: 'Fictional single successor' } };
    const responses = await Promise.all([done(f.id, body), done(f.id, body)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.statusCode === 409)!.json().code).toBe('FOLLOW_UP_CLOSED');
    const saved = await state(f.leadId);
    expect(saved.tasks).toHaveLength(2);
    expect(saved.tasks.filter((r) => r.status === 'open')).toHaveLength(1);
  });
  it('gives concurrent done and cancel a single winner with one terminal activity', async () => {
    const f = await task(),
      before = await state(f.leadId);
    const responses = await Promise.all([done(f.id), cancel(f.id)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const saved = await state(f.leadId);
    expect(saved.tasks).toHaveLength(1);
    expect(saved.tasks[0]!.status).not.toBe('open');
    expect(saved.activities).toHaveLength(before.activities.length + 1);
  });
  it('keeps missing-task and ordinary role guards', async () => {
    expect(ok(await done(randomUUID()), 404).code).toBe('NOT_FOUND');
    const f = await task();
    expect((await call(w.app, w.supervisor, 'POST', '/api/follow-ups/' + f.id + '/done', {})).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', '/api/follow-ups/' + f.id + '/cancel', {})).statusCode).toBe(403);
  });
});
