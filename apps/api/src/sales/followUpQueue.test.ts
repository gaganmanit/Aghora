import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { leads, leadFollowUps } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

let w: BillWorld;
const today = todayIst();
const url = '/api/sales/follow-up-queue';
const get = (params = '', user = w.owner) => call(w.app, user, 'GET', url + params);
async function read(params = '', user = w.owner) {
  const r = await get(params, user);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

it('guards the queue and rejects unsupported filters', async () => {
  expect((await get('', w.supervisor)).statusCode).toBe(403);
  expect((await w.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  for (const query of ['?due=soon', '?scope=other', '?page=-1', '?page=1.1', '?page=0', '?page=2147483648', '?userId=other']) {
    expect((await get(query)).statusCode, query).toBe(400);
  }
  for (const user of [w.owner, w.manager, w.accountant]) {
    expect(await read('', user)).toMatchObject({ asOf: today, page: 1, total: 0, leadCount: 0, overdue: 0, dueToday: 0, rows: [] });
  }
});

it('counts work by task assignee, keeps distinct leads and dates, and never includes completed or future work', async () => {
  const [a, b] = await w.db
    .insert(leads)
    .values(
      ['A', 'B'].map((suffix) => ({
        leadNo: 'F-' + suffix,
        name: 'Fictional ' + suffix,
        phone: '9899000022',
        source: 'walk_in' as const,
        assignedTo: w.manager.id,
        createdBy: w.manager.id,
      })),
    )
    .returning();
  const task = { createdBy: w.manager.id, assignedTo: w.owner.id, leadId: a!.id, dueDate: today, purpose: 'Set visit' };
  await w.db
    .insert(leadFollowUps)
    .values([
      { ...task, dueDate: addDays(today, -2), purpose: 'Confirm site' },
      task,
      { ...task, leadId: b!.id, assignedTo: w.manager.id, purpose: 'Ask for plan' },
      { ...task, dueDate: addDays(today, 1) },
      { ...task, status: 'done', doneAt: new Date() },
      { ...task, status: 'cancelled', doneAt: new Date() },
    ]);
  const team = await read();
  expect(team).toMatchObject({ asOf: today, total: 3, leadCount: 2, overdue: 1, dueToday: 2 });
  expect(team.rows).toHaveLength(3);
  expect(team.rows[0]).toMatchObject({
    leadId: a!.id,
    leadName: 'Fictional A',
    purpose: 'Confirm site',
    stage: 'new',
    dueDate: addDays(today, -2),
  });
  expect(team.rows[0]).not.toHaveProperty('phone');
  expect(await read('?scope=mine')).toMatchObject({ total: 2, leadCount: 1, overdue: 1, dueToday: 1 });
  expect(await read('?scope=mine&due=today', w.manager)).toMatchObject({
    total: 1,
    leadCount: 1,
    overdue: 0,
    dueToday: 1,
    rows: [{ leadId: b!.id }],
  });
  expect(await read('?scope=mine&due=overdue', w.accountant)).toMatchObject({ total: 0, leadCount: 0, rows: [] });
  expect(await read('?due=overdue')).toMatchObject({ total: 1, leadCount: 1, overdue: 1, dueToday: 2 });
});

it('counts beyond the old 1,000-row cap, breaks ties consistently and clamps a page after work disappears', async () => {
  const [lead] = await w.db
    .insert(leads)
    .values({
      leadNo: 'F-LARGE',
      name: 'Fictional large queue',
      phone: '9899000023',
      source: 'walk_in',
      createdBy: w.owner.id,
    })
    .returning();
  const batch = Array.from({ length: 1003 }, (_, n) => ({
    createdBy: w.accountant.id,
    assignedTo: w.accountant.id,
    leadId: lead!.id,
    dueDate: today,
    purpose: 'Activity ' + n,
  }));
  const ids = (await w.db.insert(leadFollowUps).values(batch).returning({ id: leadFollowUps.id })).map((r) => r.id).sort();
  const page = (n: number) => read('?scope=mine&due=today&page=' + n, w.accountant);
  const first = await page(1);
  expect(first).toMatchObject({ total: 1003, leadCount: 1, dueToday: 1003, overdue: 0, page: 1, pageSize: 6 });
  expect(first.rows.map((r: { id: string }) => r.id)).toEqual(ids.slice(0, 6));
  expect((await page(2)).rows.map((r: { id: string }) => r.id)).toEqual(ids.slice(6, 12));
  expect(await page(500)).toMatchObject({ page: 168, rows: [{ id: ids[1002] }] });
});
