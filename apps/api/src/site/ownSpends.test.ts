import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { setSetting } from '../masters/settings.js';
import { createTestDb } from '../test/helpers.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { cashHeld } from './siteCash.js';

/**
 * Pass 13, 1.2 (research R2): a site spend paid from the supervisor's own UPI. It is a spend like any
 * other (a head, a photo, maker-checker), but it credits 2175 "Site spends to repay to staff", not the
 * site's cash (1160). The office repays it with a payment voucher; the rows clear when it posts.
 */
let w: BillWorld;
const A: Record<string, string> = {};
const today = todayIst();
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const photo = (u: Signed, id: string) => upload(w.app, u, { docType: 'site_cash', docId: id }, { filename: 'upi.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
async function approve(id: string, maker: Signed = w.supervisor) {
  ok(await photo(maker, id), 201);
  ok(await go(maker, 'POST', `/api/site-cash/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/site-cash/${id}/verify`, {}));
  return ok(await go(w.accountant, 'POST', `/api/site-cash/${id}/approve`, {}));
}
const spend = (body: Record<string, unknown>, u: Signed = w.supervisor) =>
  go(u, 'POST', '/api/site-cash', { projectId: w.projectId, date: today, kind: 'spend', accountId: A['5100'], ...body });
let sandId: string;
let repayment: string;

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1110', '1160', '2175', '5100', '5600']) A[code] = (await systemAccount(w.db, code)).id;
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-12-01', prefix: 'CV', sourceType: 'imprest_fixture', sourceId: randomUUID(), narration: 'Imprest to site (fictional)',
      lines: [{ accountId: A['1160']!, projectId: w.projectId, debitPaise: 500_000 }, { accountId: A['1110']!, creditPaise: 500_000 }],
    }, w.owner),
  );
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a spend from the supervisor\'s own UPI', () => {
  it('an own-UPI spend leaves site cash unchanged and shows ₹1,200 owed', async () => {
    const e = ok(await spend({ amountPaise: 120_000, paidFrom: 'own_upi', upiRef: '412345678901', note: 'Sand, one trolley (fictional)' }), 201);
    expect(e).toMatchObject({ paidFrom: 'own_upi', upiRef: '412345678901' });
    sandId = e.id;
    // Waiting for approval it is not owed yet, and it does not make the site's cash short.
    const site = ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`));
    expect(site).toMatchObject({ cashHeldPaise: 500_000, cashShortPaise: 0, ownUpiAllowed: true });
    expect(ok(await go(w.supervisor, 'GET', '/api/own-spends'))).toMatchObject({ owedPaise: 0, waitingPaise: 120_000 });
    const posted = await approve(e.id);
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '2175', credit: 120_000, projectId: w.projectId }),
      expect.objectContaining({ code: '5100', debit: 120_000, projectId: w.projectId }),
    ]);
    expect(await cashHeld(w.db, w.projectId)).toBe(500_000);
    const mine = ok(await go(w.supervisor, 'GET', '/api/own-spends'));
    expect(mine).toMatchObject({ owedPaise: 120_000, waitingPaise: 0 });
    expect(mine.rows).toEqual([expect.objectContaining({ id: e.id, amountPaise: 120_000, upiRef: '412345678901', repayment: null })]);
  });

  it('own UPI without a reference is refused', async () => {
    const res = ok(await spend({ amountPaise: 5_000, paidFrom: 'own_upi' }), 422);
    expect(res).toEqual({ code: 'UPI_REF_REQUIRED', message: ERROR_MESSAGES.UPI_REF_REQUIRED });
    // Kharchi is cash in hand, never own UPI.
    const [lab] = (await w.db.execute<{ id: string }>(sql`insert into parties (type, name) values ('labour', 'Bhola (fictional)') returning id`)).rows;
    const k = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: today, kind: 'kharchi', labourPartyId: lab!.id, amountPaise: 5_000, paidFrom: 'own_upi', upiRef: '412345678902' }), 422);
    expect(k.code).toBe('OWN_UPI_SPEND_ONLY');
    // A spend from own UPI needs its screenshot to be submitted, as any spend needs its bill.
    const e = ok(await spend({ amountPaise: 5_000, paidFrom: 'own_upi', upiRef: '412345678903' }), 201);
    expect(ok(await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}), 422).code).toBe('PHOTO_REQUIRED');
  });

  it('with the setting off the choice is refused', async () => {
    await setSetting(w.db, 'site.own_upi_allowed', false);
    try {
      const res = ok(await spend({ amountPaise: 5_000, paidFrom: 'own_upi', upiRef: '412345678904' }), 422);
      expect(res).toEqual({ code: 'OWN_UPI_OFF', message: ERROR_MESSAGES.OWN_UPI_OFF });
      expect(ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`)).ownUpiAllowed).toBe(false);
      // Site cash is unaffected.
      ok(await spend({ amountPaise: 5_000 }), 201);
    } finally {
      await setSetting(w.db, 'site.own_upi_allowed', true);
    }
  });

  it('a supervisor sees only his own owed spends', async () => {
    const other = await w.newUser('9800000031', 'supervisor', [w.projectId]);
    const theirs = ok(await spend({ amountPaise: 30_000, paidFrom: 'own_upi', upiRef: '512345678905' }, other), 201);
    await approve(theirs.id, other);
    const mine = ok(await go(w.supervisor, 'GET', `/api/own-spends?userId=${other.id}`));
    expect(mine.owedPaise).toBe(120_000);
    expect(mine.rows.map((r: { id: string }) => r.id)).toEqual([sandId]);
    // The office reads each person's, and everyone's.
    expect(ok(await go(w.accountant, 'GET', `/api/own-spends?userId=${other.id}`)).owedPaise).toBe(30_000);
    const all = ok(await go(w.accountant, 'GET', '/api/own-spends'));
    expect(all.people).toEqual(expect.arrayContaining([expect.objectContaining({ userId: w.supervisor.id, owedPaise: 120_000 }), expect.objectContaining({ userId: other.id, owedPaise: 30_000 })]));
    // A supervisor's answer names no money but his own.
    const body = (await go(w.supervisor, 'GET', '/api/own-spends')).body;
    expect(body).not.toContain('30000');
  });

  it('repaying posts Dr 2175 and clears the rows', async () => {
    const requestId = randomUUID();
    const repay = { userId: w.supervisor.id, entryIds: [sandId], fromAccountId: A['1110'], date: today, requestId };
    // The supervisor cannot repay himself.
    expect((await go(w.supervisor, 'POST', '/api/own-spends/repay', repay)).statusCode).toBe(403);
    const v = ok(await go(w.accountant, 'POST', '/api/own-spends/repay', repay), 201);
    expect(v).toMatchObject({ type: 'payment', status: 'draft', docNo: null });
    expect(ok(await go(w.accountant, 'POST', '/api/own-spends/repay', repay)).id).toBe(v.id);
    expect(ok(await go(w.accountant, 'POST', '/api/own-spends/repay', { ...repay, date: '2026-12-02' }), 409).code).toBe('OWN_SPEND_REPAY_REQUEST_CHANGED');
    // The rows are taken: a second repayment for them is refused.
    expect(ok(await go(w.accountant, 'POST', '/api/own-spends/repay', { ...repay, requestId: randomUUID() }), 422).code).toBe('OWN_SPEND_NOT_OWED');
    // Drafted, still owed until it posts.
    const drafted = ok(await go(w.supervisor, 'GET', '/api/own-spends'));
    expect(drafted.owedPaise).toBe(120_000);
    expect(drafted.rows[0].repayment).toMatchObject({ voucherId: v.id, status: 'draft' });
    await attachReceipt(w, v.id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    const posted = ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {}));
    expect(posted.status).toBe('posted');
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      expect.objectContaining({ code: '1110', credit: 120_000 }),
      expect.objectContaining({ code: '2175', debit: 120_000 }),
    ]);
    expect(ok(await go(w.supervisor, 'GET', '/api/own-spends'))).toMatchObject({ owedPaise: 0, rows: [] });
    repayment = v.id;
  });

  it('cancelling the repayment makes them owed again', async () => {
    ok(await go(w.owner, 'POST', `/api/vouchers/${repayment}/cancel`, { comment: 'Paid to the wrong person (fictional)' }));
    const again = ok(await go(w.supervisor, 'GET', '/api/own-spends'));
    expect(again.owedPaise).toBe(120_000);
    expect(again.rows).toEqual([expect.objectContaining({ id: sandId, repayment: null })]);
  });
});

it('0161 runs twice and adds 2175 once', async () => {
  const { db, drop } = await createTestDb();
  try {
    const file = readFileSync(join(MIGRATIONS_DIR, '0161_site_cash_paid_by.sql'), 'utf8');
    await db.execute(sql.raw(`insert into accounts(code, system_key, name, kind, is_group) values ('2100', '2100', 'Current Liabilities', 'liability', true)`));
    for (let i = 0; i < 2; i++) for (const s of file.split('--> statement-breakpoint')) if (s.trim()) await db.execute(sql.raw(s));
    const rows = (await db.execute<{ name: string; kind: string; parent: string }>(sql`select a.name, a.kind, p.code as parent from accounts a join accounts p on p.id = a.parent_id where a.code = '2175' or a.system_key = '2175'`)).rows;
    expect(rows).toEqual([{ name: 'Site spends to repay to staff', kind: 'liability', parent: '2100' }]);
    const setting = (await db.execute<{ value: unknown }>(sql`select value from settings where key = 'site.own_upi_allowed'`)).rows;
    expect(setting).toEqual([{ value: true }]);
    // An existing entry reads as paid from site cash.
    const cols = (await db.execute<{ c: string; d: string | null }>(sql`select column_name as c, column_default as d from information_schema.columns where table_name = 'site_cash_entries' and column_name in ('paid_from', 'upi_ref', 'repaid_by_voucher_id') order by column_name`)).rows;
    expect(cols.map((c) => c.c)).toEqual(['paid_from', 'repaid_by_voucher_id', 'upi_ref']);
  } finally {
    await drop();
  }
});
