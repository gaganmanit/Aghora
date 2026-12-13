import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
let spareOwnerId: string;
beforeAll(async () => {
  w = await billWorld();
  spareOwnerId = (await w.newUser('9800000061', 'owner')).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

it.each(['role', 'inactive', 'unchanged'] as const)('checks queued user PATCH authority after %s owner state', async (change) => {
  const [before] = await w.db.select().from(users).where(eq(users.id, w.accountant.id));
  const auditBefore = await w.db.select().from(auditLog).where(eq(auditLog.entityId, w.accountant.id)).orderBy(auditLog.id);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holding = w.db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, w.owner.id)).for('update');
    enter();
    await hold;
    if (change !== 'unchanged') {
      await tx
        .update(users)
        .set(change === 'role' ? { role: 'manager' } : { active: false })
        .where(eq(users.id, w.owner.id));
    }
  });
  await entered;
  const pending = call(w.app, w.owner, 'PATCH', '/api/users/' + w.accountant.id, { name: 'Fictional queued replacement' });
  try {
    const deadline = Date.now() + 5000;
    let waited = false;
    while (Date.now() < deadline) {
      const result = await w.db.execute<{ waiting: boolean }>(
        sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike '%from "users"%for no key update%') as waiting`,
      );
      if (result.rows[0]?.waiting) {
        waited = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(waited).toBe(true);
    release();
    await holding;
    const response = await pending;
    expect(response.statusCode, response.body).toBe(change === 'unchanged' ? 200 : 403);
    if (change === 'unchanged') {
      expect(response.json().name).toBe('Fictional queued replacement');
    } else {
      expect(response.json().code).toBe('FORBIDDEN');
      expect(await w.db.select().from(users).where(eq(users.id, w.accountant.id))).toEqual([before]);
      expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId, w.accountant.id)).orderBy(auditLog.id)).toEqual(auditBefore);
    }
  } finally {
    release();
    await holding;
    await Promise.allSettled([pending]);
    await w.db.update(users).set({ role: 'owner', active: true }).where(eq(users.id, w.owner.id));
    await w.db.update(users).set({ name: before!.name }).where(eq(users.id, w.accountant.id));
  }
});

it('retains LAST_OWNER for a still-authorized owner attempting to remove the final active owner', async () => {
  await w.db.update(users).set({ role: 'manager' }).where(eq(users.id, spareOwnerId));
  const auditBefore = await w.db.select().from(auditLog).where(eq(auditLog.entityId, w.owner.id)).orderBy(auditLog.id);
  try {
    for (const patch of [{ role: 'manager' }, { active: false }]) {
      const response = await call(w.app, w.owner, 'PATCH', '/api/users/' + w.owner.id, patch);
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().code).toBe('LAST_OWNER');
    }
    const [current] = await w.db.select().from(users).where(eq(users.id, w.owner.id));
    expect(current).toMatchObject({ active: true, role: 'owner' });
    expect(await w.db.select().from(auditLog).where(eq(auditLog.entityId, w.owner.id)).orderBy(auditLog.id)).toEqual(auditBefore);
  } finally {
    await w.db.update(users).set({ role: 'owner' }).where(eq(users.id, spareOwnerId));
  }
});
