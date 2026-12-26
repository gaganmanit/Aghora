import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

/**
 * Pass 13, 1.1 (research R1): a site cash entry sent from the phone's outbox carries a request id,
 * so a resend after a lost answer makes one entry. Without an id it saves as before.
 */
let w: BillWorld;
let head: string;
const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const entries = async () => Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from site_cash_entries`)).rows[0]!.n);
const send = (body: Record<string, unknown>) =>
  call(w.app, w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: today, kind: 'spend', accountId: head, ...body });

beforeAll(async () => {
  w = await billWorld();
  head = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`)).heads[0].id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('site cash request ids', () => {
  it('the same request id twice makes one entry', async () => {
    const requestId = randomUUID();
    const before = await entries();
    const first = ok(await send({ amountPaise: 45_000, note: 'Fictional diesel for the mixer', requestId }), 201);
    expect(first.replayed).toBe(false);
    const again = ok(await send({ amountPaise: 45_000, note: 'Fictional diesel for the mixer', requestId }), 200);
    expect(again).toMatchObject({ id: first.id, replayed: true, amountPaise: 45_000 });
    expect(await entries()).toBe(before + 1);
  });

  it('a changed body with the same id is refused', async () => {
    const requestId = randomUUID();
    ok(await send({ amountPaise: 12_000, requestId }), 201);
    const changed = ok(await send({ amountPaise: 13_000, requestId }), 409);
    expect(changed).toEqual({ code: 'SITE_CASH_REQUEST_CHANGED', message: CONFLICT_MESSAGES.SITE_CASH_REQUEST_CHANGED });
  });

  it('no request id works as before', async () => {
    const before = await entries();
    const a = ok(await send({ amountPaise: 5_000 }), 201);
    const b = ok(await send({ amountPaise: 5_000 }), 201);
    expect(a.id).not.toBe(b.id);
    expect(a.replayed).toBeUndefined();
    expect(await entries()).toBe(before + 2);
  });
});
