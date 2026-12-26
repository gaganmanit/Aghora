import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 10, 3.5 (research R2): count the cash at a site against the books.
let w: BillWorld;
const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const count = (body: Record<string, unknown>, actor = w.supervisor) =>
  call(w.app, actor, 'POST', '/api/site-cash/counts', { projectId: w.projectId, countedOn: today, ...body });
const entries = async () => Number((await w.db.execute<{ n: string }>(sql`select count(*)::text as n from journal_entries`)).rows[0]!.n);

beforeAll(async () => {
  w = await billWorld();
  // ₹8,450 sent to the site's cash (1160), as an imprest top-up posts it.
  const imprest = (await systemAccount(w.db, '1160')).id;
  await w.db.transaction((tx) => postEntry(tx, {
    date: '2026-12-01', prefix: 'JV', sourceType: 'test', sourceId: randomUUID(), narration: 'Fictional imprest to site',
    lines: [{ accountId: imprest, projectId: w.projectId, debitPaise: 845_000 }, { accountId: w.A['1110']!, creditPaise: 845_000 }],
  }, w.owner));
  // A spend recorded on site and not yet approved.
  const heads = ok(await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`)).heads as Array<{ id: string }>;
  ok(await call(w.app, w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: today, kind: 'spend', accountId: heads[0]!.id, amountPaise: 15_000, note: 'Fictional tea for the pour' }), 201);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('count site cash', () => {
  const requestId = randomUUID();
  let before: number;

  it('short count is stored with its reason', async () => {
    before = await entries();
    const refused = ok(await count({ countedPaise: 820_000, requestId: randomUUID() }), 422);
    expect(refused).toMatchObject({ code: 'CASH_COUNT_REASON', message: ERROR_MESSAGES.CASH_COUNT_REASON });
    const saved = ok(await count({ countedPaise: 820_000, reason: 'Tea bill not yet entered (fictional)', requestId }), 201);
    expect(saved).toMatchObject({ bookPaise: 845_000, countedPaise: 820_000, differencePaise: -25_000, reason: 'Tea bill not yet entered (fictional)', spendsWaitingPaise: 15_000 });
    expect(saved.spendsWaitingText).toBe('Spends waiting for approval: ₹150');
    const [row] = (await w.db.execute<{ difference_paise: string }>(sql`select difference_paise::text from site_cash_counts where id = ${saved.id}`)).rows;
    expect(Number(row!.difference_paise)).toBe(-25_000);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, saved.id));
    expect(audits).toHaveLength(1);
  });

  it('no journal posts by itself', async () => {
    expect(await entries()).toBe(before);
  });

  it('retry returns the first count', async () => {
    const again = ok(await count({ countedPaise: 820_000, reason: 'Tea bill not yet entered (fictional)', requestId }), 200);
    expect(again).toMatchObject({ countedPaise: 820_000, differencePaise: -25_000 });
    const changed = ok(await count({ countedPaise: 830_000, reason: 'Tea bill not yet entered (fictional)', requestId }), 409);
    expect(changed.code).toBe('REQUEST_CHANGED');
    const n = (await w.db.execute<{ n: string }>(sql`select count(*)::text as n from site_cash_counts`)).rows[0]!.n;
    expect(n).toBe('1');
  });

  it('an exact count needs no reason', async () => {
    ok(await count({ countedPaise: 845_000, requestId: randomUUID() }, w.manager), 201);
  });

  it('supervisor counts only their own site', async () => {
    expect((await count({ projectId: w.otherProjectId, countedPaise: 0, requestId: randomUUID() })).statusCode).toBe(403);
    const mine = ok(await call(w.app, w.supervisor, 'GET', `/api/site-cash/counts?projectId=${w.projectId}`));
    expect(mine.rows).toHaveLength(2);
    expect((await call(w.app, w.supervisor, 'GET', `/api/site-cash/counts?projectId=${w.otherProjectId}`)).statusCode).toBe(403);
    const all = ok(await call(w.app, w.supervisor, 'GET', '/api/site-cash/counts'));
    expect(all.rows.every((r: { projectId: string }) => r.projectId === w.projectId)).toBe(true);
    // The accountant reads every site's counts, and does not count cash.
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/site-cash/counts')).rows).toHaveLength(2);
    expect((await count({ countedPaise: 1, requestId: randomUUID() }, w.accountant)).statusCode).toBe(403);
  });
});

describe('review M-1: a count dated in the past', () => {
  it('is checked against the books on its own date', async () => {
    // ₹2,000 more sent to the site later; a count dated before it compares with ₹8,450.
    const imprest = (await systemAccount(w.db, '1160')).id;
    await w.db.transaction((tx) => postEntry(tx, {
      date: '2026-12-10', prefix: 'JV', sourceType: 'test', sourceId: randomUUID(), narration: 'Fictional imprest to site',
      lines: [{ accountId: imprest, projectId: w.projectId, debitPaise: 200_000 }, { accountId: w.A['1110']!, creditPaise: 200_000 }],
    }, w.owner));
    const saved = ok(await count({ countedOn: '2026-12-05', countedPaise: 845_000, requestId: randomUUID() }, w.manager), 201);
    expect(saved).toMatchObject({ countedOn: '2026-12-05', bookPaise: 845_000, differencePaise: 0 });
    const now = ok(await count({ countedPaise: 1_045_000, requestId: randomUUID() }, w.manager), 201);
    expect(now).toMatchObject({ bookPaise: 1_045_000, differencePaise: 0 });
  });
});
