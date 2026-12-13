import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { attendance, wageSheetLines, wageSheets } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld,
  sequence = 0;
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

async function markedDay() {
  const date = new Date(`${todayIst()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ++sequence);
  const day = date.toISOString().slice(0, 10);
  const [worker] = await w.db
    .insert(parties)
    .values({ type: 'labour', name: 'Fictional payroll authority ' + randomUUID(), dailyRatePaise: 80000 })
    .returning();
  await w.db
    .insert(attendance)
    .values({ projectId: w.projectId, partyId: worker!.id, date: day, status: 'P', otHours: '0.0', markedBy: w.manager.id });
  return day;
}
async function state() {
  return {
    sheets: await w.db.select().from(wageSheets).orderBy(wageSheets.id),
    lines: await w.db.select().from(wageSheetLines).orderBy(wageSheetLines.id),
    marks: await w.db.select().from(attendance).orderBy(attendance.id),
    audit: await w.db.select().from(auditLog).where(eq(auditLog.entity, 'wage_sheets')).orderBy(auditLog.id),
  };
}
async function waitForQueuedCreation() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await w.db.execute<{ waiting: boolean }>(sql`select exists(
      select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock'
      and (query ilike '%users%for share%' or query ilike '%insert into "wage_sheets"%')
    ) as waiting`);
    if (result.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The fictional payroll creation did not reach the held operator row');
}
it.each(['role', 'inactive', 'eligible'] as const)('rechecks a queued payroll creator after a current %s change', async (change) => {
  const date = await markedDay(),
    before = await state();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const updating = w.db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, w.manager.id)).for('update');
    enter();
    await hold;
    await tx
      .update(users)
      .set(change === 'inactive' ? { active: false } : { role: change === 'role' ? 'supervisor' : 'accountant' })
      .where(eq(users.id, w.manager.id));
  });
  await entered;
  const pending = call(w.app, w.manager, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: date, to: date });
  try {
    await waitForQueuedCreation();
    release();
    await updating;
    const reply = await pending;
    expect(reply.statusCode, reply.body).toBe(change === 'eligible' ? 201 : change === 'inactive' ? 401 : 403);
    if (change === 'eligible') {
      expect(reply.json()).toMatchObject({ status: 'draft', totalPaise: 80000, createdBy: w.manager.id });
      expect((await state()).audit.find((a) => a.entityId === reply.json().id)).toMatchObject({ action: 'create', role: 'accountant' });
    } else {
      expect(reply.json().code).toBe(change === 'inactive' ? 'UNAUTHENTICATED' : 'FORBIDDEN');
      expect(await state()).toEqual(before);
    }
  } finally {
    release();
    await updating;
    await Promise.allSettled([pending]);
    await w.db.update(users).set({ role: 'manager', active: true }).where(eq(users.id, w.manager.id));
  }
});
it('keeps ordinary permitted creation and its attendance hold while rejecting a site-only creator', async () => {
  const date = await markedDay(),
    body = { projectId: w.projectId, from: date, to: date },
    before = await state();
  expect((await call(w.app, w.supervisor, 'POST', '/api/wage-sheets', body)).statusCode).toBe(403);
  expect(await state()).toEqual(before);
  const reply = await call(w.app, w.accountant, 'POST', '/api/wage-sheets', body);
  expect(reply.statusCode, reply.body).toBe(201);
  expect(reply.json()).toMatchObject({ status: 'draft', totalPaise: 80000, createdBy: w.accountant.id });
  const marks = (await state()).marks.filter((row) => row.date === date);
  expect(marks).toHaveLength(1);
  expect(marks[0]!.wageSheetId).toBe(reply.json().id);
});
