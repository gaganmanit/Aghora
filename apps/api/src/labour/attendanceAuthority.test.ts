import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { users, userProjects } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
let w: BillWorld;
const date = todayIst();
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
const path = () => `/api/projects/${w.projectId}/attendance/${date}`;
async function worker() {
  const [row] = await w.db.insert(parties).values({ type: 'labour', name: 'Fictional authority worker ' + randomUUID(), dailyRatePaise: 80000 }).returning({ id: parties.id });
  return row!.id;
}
async function records(id: string) { return w.db.select().from(attendance).where(and(eq(attendance.partyId, id), eq(attendance.date, date))); }
async function audits() { return w.db.select().from(auditLog).where(eq(auditLog.entity, 'attendance')); }
async function waitOnUserOrLegacyInsert() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ waiting: boolean }>(sql`select exists (select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and (query ilike '%users%for share%' or query ilike '%insert into "attendance"%')) as waiting`);
    if (r.rows[0]?.waiting) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('The fictional marking did not reach the held user row.');
}
for (const keyed of [false, true]) it.each(['site', 'role', 'inactive'] as const)(`refuses revoked %s after waiting on the user for ${keyed ? 'current' : 'legacy'} attendance without writes`, async change => {
  const id = await worker(), before = await audits();
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), hold = new Promise<void>(resolve => { release = resolve; });
  const updating = w.db.transaction(async tx => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, w.supervisor.id)).for('update');
    entered(); await hold;
    if (change === 'site') await tx.delete(userProjects).where(and(eq(userProjects.userId, w.supervisor.id), eq(userProjects.projectId, w.projectId)));
    else await tx.update(users).set(change === 'inactive' ? { active: false } : { role: 'accountant' }).where(eq(users.id, w.supervisor.id));
  });
  await ready;
  const pending = call(w.app, w.supervisor, 'PUT', path(), {
    ...(keyed ? { expectedOperatorId: w.supervisor.id } : {}), entries: [{ partyId: id, status: 'P', expected: null }],
  });
  try { await waitOnUserOrLegacyInsert(); }
  finally { release(); await updating; }
  try {
    const reply = await pending;
    expect(reply.statusCode, reply.body).toBe(change === 'site' ? 403 : change === 'inactive' ? 401 : 409);
    expect(reply.json().code).toBe(change === 'site' ? 'PROJECT_FORBIDDEN' : change === 'inactive' ? 'UNAUTHENTICATED' : 'SESSION_CHANGED');
    expect(await records(id)).toEqual([]); expect(await audits()).toEqual(before);
  } finally {
    await w.db.update(users).set({ active: true, role: 'supervisor' }).where(eq(users.id, w.supervisor.id));
    if (change === 'site') await w.db.insert(userProjects).values({ userId: w.supervisor.id, projectId: w.projectId });
  }
});
it('preserves legacy marking, exact current observations and normalized operator identity', async () => {
  const id = await worker();
  const first = await call(w.app, w.supervisor, 'PUT', path(), { entries: [{ partyId: id, status: 'P' }] });
  expect(first.statusCode, first.body).toBe(200);
  const next = await call(w.app, w.supervisor, 'PUT', path(), { expectedOperatorId: w.supervisor.id.toUpperCase(), entries: [{ partyId: id, status: 'H', expected: { status: 'P', otHours: '0.0', taskId: null } }] });
  expect(next.statusCode, next.body).toBe(200); expect((await records(id))[0]).toMatchObject({ status: 'H', markedBy: w.supervisor.id });
  const before = await records(id), previousAudit = await audits();
  const wrong = await call(w.app, w.manager, 'PUT', path(), { expectedOperatorId: w.supervisor.id, entries: [{ partyId: id, status: 'A' }] });
  expect(wrong.statusCode, wrong.body).toBe(409); expect(wrong.json().code).toBe('SESSION_CHANGED');
  expect(await records(id)).toEqual(before); expect(await audits()).toEqual(previousAudit);
});
it('keeps permission and current project checks for ordinary requests ahead of attendance writes', async () => {
  const id = await worker(); const before = await audits();
  expect((await call(w.app, w.accountant, 'PUT', path(), { entries: [{ partyId: id, status: 'P' }] })).statusCode).toBe(403);
  expect((await call(w.app, w.supervisor, 'PUT', path().replace(w.projectId, w.otherProjectId), { entries: [{ partyId: id, status: 'P' }] })).statusCode).toBe(403);
  await w.db.update(users).set({ active: false }).where(eq(users.id, w.supervisor.id));
  try { expect((await call(w.app, w.supervisor, 'PUT', path(), { entries: [{ partyId: id, status: 'P' }] })).statusCode).toBe(401); }
  finally { await w.db.update(users).set({ active: true }).where(eq(users.id, w.supervisor.id)); }
  expect(await records(id)).toEqual([]); expect(await audits()).toEqual(before);
});
it('keeps user-first marking compatible with a wage-sheet row lock and a queued role writer', async () => {
  const { createWageSheet } = await import('./wages.js');
  const id = await worker();
  const initial = await call(w.app, w.manager, 'PUT', path(), { entries: [{ partyId: id, status: 'P' }] });
  expect(initial.statusCode, initial.body).toBe(200);
  let entered!: () => void, proceed!: () => void;
  const enteredRow = new Promise<void>(r => { entered = r; }), hold = new Promise<void>(r => { proceed = r; });
  const payroll = w.db.transaction(async tx => {
    await tx.select().from(attendance).where(and(eq(attendance.partyId, id), eq(attendance.date, date))).for('update');
    entered(); await hold;
    return createWageSheet(tx, { projectId: w.projectId, from: date, to: date }, { id: w.manager.id, role: w.manager.role });
  });
  const payrollResult = payroll.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
  await enteredRow;
  const marking = call(w.app, w.manager, 'PUT', path(), { expectedOperatorId: w.manager.id, entries: [{ partyId: id, status: 'H' }] });
  const wait = async (table: 'attendance' | 'users', lock: 'update' | 'no key update') => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const r = await w.db.execute<{ waiting: boolean }>(sql`
        select exists(
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike ${'%from "' + table + '"%for ' + lock + '%'}
        ) as waiting`);
      if (r.rows[0]?.waiting) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error(`No waiting FOR ${lock.toUpperCase()} found on ${table}`);
  };
  let changing: ReturnType<typeof call> | undefined;
  try {
    await wait('attendance', 'update');
    changing = call(w.app, w.owner, 'PATCH', '/api/users/' + w.manager.id, { role: 'accountant' });
    // User PATCH still conflicts with the marker's SHARE lock but permits foreign key checks.
    await wait('users', 'no key update');
  } finally { proceed(); }
  try {
    const [wage, marked, changed] = await Promise.all([payrollResult, marking, changing]);
    expect(wage.ok).toBe(true);
    expect(marked.statusCode, marked.body).toBe(409); expect(marked.json().code).toBe('ATTENDANCE_LOCKED');
    expect(changed?.statusCode, changed?.body).toBe(200);
    expect((await records(id))[0]?.wageSheetId).toBeTruthy();
  } finally { await w.db.update(users).set({ role: 'manager' }).where(eq(users.id, w.manager.id)); }
});
