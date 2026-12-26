import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/**
 * Pass 13, 1.1 (research R1): a daily report sent from the phone's outbox carries a request id, so a
 * resend after a lost answer makes one report. Without an id it saves as before.
 */
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const reports = async () => Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from daily_reports`)).rows[0]!.n);
const send = (body: Record<string, unknown>) => call(w.app, w.supervisor, 'POST', '/api/dpr', { projectId: w.projectId, weather: 'clear', ...body });

beforeAll(async () => {
  w = await billWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('daily report request ids', () => {
  it('the same request id twice makes one report', async () => {
    const requestId = randomUUID();
    const before = await reports();
    const first = ok(await send({ reportDate: day(1), notes: 'Fictional slab shuttering, first floor', requestId }), 201);
    expect(first.replayed).toBe(false);
    const again = ok(await send({ reportDate: day(1), notes: 'Fictional slab shuttering, first floor', requestId }), 200);
    expect(again).toMatchObject({ id: first.id, replayed: true, notes: 'Fictional slab shuttering, first floor' });
    expect(await reports()).toBe(before + 1);
    const [row] = (await w.db.execute<{ request_id: string; request_fingerprint: string }>(sql`select request_id::text, request_fingerprint from daily_reports where id = ${first.id}`)).rows;
    expect(row!.request_id).toBe(requestId);
    expect(row!.request_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a changed body with the same id is refused', async () => {
    const requestId = randomUUID();
    ok(await send({ reportDate: day(2), notes: 'Fictional brickwork', requestId }), 201);
    const changed = ok(await send({ reportDate: day(2), notes: 'Fictional brickwork, ground floor', requestId }), 409);
    expect(changed).toEqual({ code: 'DPR_REQUEST_CHANGED', message: CONFLICT_MESSAGES.DPR_REQUEST_CHANGED });
    // Another person's id is their own: the same uuid from the manager is a new report.
    ok(await call(w.app, w.manager, 'POST', '/api/dpr', { projectId: w.projectId, weather: 'clear', reportDate: day(3), requestId }), 201);
  });

  it('no request id works as before', async () => {
    const saved = ok(await send({ reportDate: day(4) }), 201);
    expect(saved.replayed).toBeUndefined();
    expect(ok(await send({ reportDate: day(4) }), 409).code).toBe('DPR_EXISTS');
    const [row] = (await w.db.execute<{ request_id: string | null }>(sql`select request_id::text from daily_reports where id = ${saved.id}`)).rows;
    expect(row!.request_id).toBeNull();
  });
});
