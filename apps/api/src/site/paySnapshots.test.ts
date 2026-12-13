import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld | undefined;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w!.app, actor, method, path, body);
const day = (ago: number) => { const d = new Date(todayIst() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ago); return d.toISOString().slice(0, 10); };
async function worker(rate = 80_000, name = 'Fictional snapshot worker') {
  return (await w!.db.insert(parties).values({ type: 'labour', name, trade: 'Mason', dailyRatePaise: rate }).returning({ id: parties.id }))[0]!.id;
}
const task = (name: string) => go(w!.manager, 'POST', `/api/projects/${w!.projectId}/tasks`, { name }).then(r => ok(r, 201));
const mark = (partyId: string, ago: number, taskId: string | null, status = 'P', otHours = '0', projectId = w!.projectId) =>
  go(w!.manager, 'PUT', `/api/projects/${projectId}/attendance/${day(ago)}`, { entries: [{ partyId, taskId, status, otHours }] }).then(r => ok(r));
const setting = (key: string, value: number) => go(w!.owner, 'PUT', '/api/settings/' + key, { value }).then(r => ok(r));
const costs = (from: number, to: number, projectId = w!.projectId) => go(w!.accountant, 'GET', `/api/projects/${projectId}/task-costs?from=${day(from)}&to=${day(to)}`).then(r => ok(r));
const sheet = (from: number, to: number) => go(w!.accountant, 'POST', '/api/wage-sheets', { projectId: w!.projectId, from: day(from), to: day(to) }).then(r => ok(r, 201));
async function post(id: string) {
  for (const [actor, step] of [[w!.accountant, 'submit'], [w!.manager, 'verify'], [w!.owner, 'approve']] as const) ok(await go(actor, 'POST', `/api/wage-sheets/${id}/${step}`, {}));
  return ok(await go(w!.accountant, 'GET', '/api/wage-sheets/' + id));
}
beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });

describe('Task costs retain wage-sheet calculation snapshots', () => {
  it('separates equal-rate sheets with different settings and leaves only unheld days at current estimates', async () => {
    const labour = await worker(), a = await task('Fictional wall'), b = await task('Fictional plaster');
    await mark(labour, 4, a.id, 'P', '2');
    await mark(labour, 3, b.id, 'H', '1');
    const first = await post((await sheet(4, 3)).id);
    expect(first.totalPaise).toBe(150_000);
    await setting('labour.hours_per_day', 10);
    await setting('labour.ot_multiplier', 2);
    await mark(labour, 2, a.id, 'P', '1');
    const second = await post((await sheet(2, 2)).id);
    expect(second.totalPaise).toBe(96_000);
    await setting('labour.hours_per_day', 4);
    await setting('labour.ot_multiplier', 3);
    await w!.db.update(parties).set({ dailyRatePaise: 100_000 }).where(eq(parties.id, labour));
    await mark(labour, 1, b.id, 'H', '1');
    // Neither a different day nor a different site contributes to this report.
    await mark(labour, 7, a.id, 'P', '12');
    await mark(await worker(900_000, 'Fictional other-site worker'), 1, null, 'P', '12', w!.otherProjectId);
    const reported = await costs(4, 1);
    expect(reported.totalPaise).toBe(first.totalPaise + second.totalPaise + 125_000);
    expect(reported.tasks.find((t: { taskId: string }) => t.taskId === a.id)).toMatchObject({ costPaise: 196_000, days: '2.0', otHours: '3.0', labourers: 1 });
    expect(reported.tasks.find((t: { taskId: string }) => t.taskId === b.id)).toMatchObject({ costPaise: 175_000, days: '1.0', otHours: '2.0', labourers: 1 });
    expect((await costs(4, 3)).totalPaise).toBe(first.totalPaise);
    expect((await costs(2, 2)).totalPaise).toBe(second.totalPaise);
    expect(ok(await go(w!.owner, 'GET', '/api/wage-sheets/' + first.id))).toMatchObject({ totalPaise: first.totalPaise, hoursPerDay: '8', otMultiplier: '1', journalEntryId: first.journalEntryId });
  });

  it('carries fractional paise chronologically across tasks and range boundaries without changing the sheet total', async () => {
    const labour = await worker(101), a = await task('Fictional first activity'), b = await task('Fictional second activity');
    await mark(labour, 3, a.id, 'H');
    await mark(labour, 2, b.id, 'H');
    await mark(labour, 1, a.id, 'P', '0.1');
    const held = await post((await sheet(3, 1)).id);
    expect(held.totalPaise).toBe(203);
    const all = await costs(3, 1);
    expect(all.totalPaise).toBe(held.totalPaise);
    expect(all.tasks.find((t: { taskId: string }) => t.taskId === a.id).costPaise).toBe(153);
    expect(all.tasks.find((t: { taskId: string }) => t.taskId === b.id).costPaise).toBe(50);
    const daily = await Promise.all([costs(3, 3), costs(2, 2), costs(1, 1)]);
    expect(daily.map(r => r.totalPaise)).toEqual([51, 50, 102]);
    expect(daily.reduce((sum, r) => sum + r.totalPaise, 0)).toBe(held.totalPaise);
    expect((await costs(2, 1)).totalPaise).toBe(152);
  });

  it.each(['draft', 'posted'])('uses current estimates only after a %s sheet releases attendance', async status => {
    const labour = await worker(), a = await task('Fictional cancellation activity');
    await mark(labour, 1, a.id, 'P', '2');
    let held = await sheet(1, 1);
    if (status === 'posted') held = await post(held.id);
    expect(held.totalPaise).toBe(100_000);
    await setting('labour.hours_per_day', 4);
    await setting('labour.ot_multiplier', 2);
    expect((await costs(1, 1)).totalPaise).toBe(100_000);
    ok(await go(status === 'posted' ? w!.owner : w!.accountant, 'POST', `/api/wage-sheets/${held.id}/${status === 'posted' ? 'cancel' : 'discard'}`, { comment: 'Fictional correction' }));
    expect((await costs(1, 1)).totalPaise).toBe(160_000);
    expect(ok(await go(w!.accountant, 'GET', '/api/wage-sheets/' + held.id))).toMatchObject({ status: 'cancelled', totalPaise: 100_000, hoursPerDay: '8', otMultiplier: '1' });
  });
});
