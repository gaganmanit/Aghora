import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, fyOf } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { attendance, wageSheets } from '../db/schema/labour.js';
import { setSetting } from '../masters/settings.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { waitForBlocked } from '../test/locks.js';

/**
 * Pass 7 review I-5 and I-6: "Pay" pays only what is still owed on the sheet, and an advance is
 * set off once however many wage vouchers are waiting.
 */
let w: BillWorld;
let window = 0;

function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const labourer = async (name: string, dailyRatePaise = 50_000) =>
  (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise }).returning({ id: parties.id }))[0]!.id;

/** A posted sheet of one day's work (₹500 each) for `people`, on a day no other test uses. */
async function postedSheet(people: string[]) {
  const d = day(2 + window++);
  for (const partyId of people) await w.db.insert(attendance).values({ projectId: w.projectId, partyId, date: d, status: 'P', markedBy: w.supervisor.id });
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: d, to: d }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}

/** An ordinary voucher (draft, or taken to posted): Dr 2120 for the labourer, Cr bank; a receipt repays an advance. */
async function handVoucher(partyId: string, amount: number, opts: { post?: boolean; repayAdvance?: boolean } = {}) {
  const type = opts.repayAdvance ? 'receipt' : 'payment';
  const lines = opts.repayAdvance
    ? [{ accountId: w.A['1110'], debitPaise: amount }, { accountId: w.A['1150'], partyId, creditPaise: amount }]
    : [{ accountId: w.A['2120'], partyId, debitPaise: amount }, { accountId: w.A['1110'], creditPaise: amount }];
  const v = ok(await go(w.accountant, 'POST', '/api/vouchers', { type, date: todayIst(), narration: 'Paid by hand', projectId: w.projectId, lines }), 201);
  if (opts.post !== false) await postVoucher(v.id);
  return v.id as string;
}
async function postVoucher(id: string, attach = true) {
  if (attach) await attachReceipt(w, id);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {}));
}
async function advance(partyId: string, amount: number) {
  await w.db.transaction(async (tx) =>
    postEntry(
      tx,
      {
        date: day(1), narration: 'Advance', sourceType: 'test', sourceId: randomUUID(), prefix: 'PV',
        lines: [{ accountId: w.A['1150']!, partyId, debitPaise: amount }, { accountId: w.A['1110']!, creditPaise: amount }],
      },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}
const pay = (sheetId: string, extra: Record<string, unknown> = {}, user: Signed = w.accountant) =>
  go(user, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true, ...extra });
const linesFor = (v: { lines: Array<{ accountId: string; partyId: string | null; debitPaise: number; creditPaise: number }> }, code: string) =>
  v.lines.filter((l) => l.accountId === w.A[code]).map((l) => ({ partyId: l.partyId, debit: l.debitPaise, credit: l.creditPaise }));
async function ledger(partyId: string, code: string) {
  const r = await w.db.execute(sql`select coalesce(sum(debit_paise - credit_paise), 0)::bigint as n from journal_lines where party_id = ${partyId} and account_id = ${w.A[code]}`);
  return Number(r.rows[0]!.n);
}

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1150', '2120', '5200']) w.A[code] = (await systemAccount(w.db, code)).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('pay only what is still owed on a wage sheet (I-5)', () => {
  it('a sheet already paid by an ordinary voucher is refused', async () => {
    const a = await labourer('Fictional Ramesh');
    const sheet = await postedSheet([a]);
    await handVoucher(a, 50_000);
    const res = ok(await pay(sheet.id), 409);
    expect(res).toEqual({ code: 'WAGES_ALREADY_PAID', message: ERROR_MESSAGES.WAGES_ALREADY_PAID });
    const payable = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}/payable`));
    expect(payable).toMatchObject({ payPaise: 0, paidEarlier: true });
    expect(ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}`)).paidEarlier).toBe(true);
    expect(await ledger(a, '2120')).toBe(0);
  });

  it('pays only the balance after an on-account payment, and leaves out what another voucher is paying', async () => {
    const a = await labourer('Fictional Suresh');
    const b = await labourer('Fictional Mahesh');
    const sheet = await postedSheet([a, b]);
    await handVoucher(a, 20_000); // ₹200 paid on account
    await handVoucher(b, 50_000, { post: false }); // a draft paying Mahesh in full
    const payable = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}/payable`));
    expect(payable.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ partyId: a, wagePaise: 50_000, paidPaise: 20_000, waitingPaise: 0, payPaise: 30_000 }),
        // Shown apart in the Pay dialog: paid already (posted) and waiting for approval.
        expect.objectContaining({ partyId: b, wagePaise: 50_000, paidPaise: 0, waitingPaise: 50_000, payPaise: 0 }),
      ]),
    );
    const v = ok(await pay(sheet.id), 201);
    expect(linesFor(v, '2120')).toEqual([{ partyId: a, debit: 30_000, credit: 0 }]);
    expect(linesFor(v, '1110')).toEqual([{ partyId: null, debit: 0, credit: 30_000 }]);
    expect(ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}`)).paidEarlier).toBe(false);
  });

  it('a wage voucher is refused when the wage was paid another way meanwhile', async () => {
    const a = await labourer('Fictional Dinesh');
    const sheet = await postedSheet([a]);
    const v = ok(await pay(sheet.id), 201);
    await handVoucher(a, 50_000);
    await attachReceipt(w, v.id);
    expect(ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}), 409).code).toBe('WAGES_ALREADY_PAID');
    expect(await ledger(a, '2120')).toBe(0);
  });

  it('a sheet approved before Pass 7 is paid only after the owner confirms the earlier payments were checked', async () => {
    const a = await labourer('Fictional Naresh');
    const b = await labourer('Fictional Paresh');
    const sheet = await postedSheet([a, b]);
    // Approved before wage sheets were paid from the sheet: what migration 0055 marks.
    await w.db.update(wageSheets).set({ legacyPayment: true }).where(eq(wageSheets.id, sheet.id));
    const earlier = await handVoucher(a, 50_000);
    const payable = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}/payable`));
    expect(payable).toMatchObject({ legacy: true, payPaise: 50_000, paidEarlier: false, confirmedAt: null, confirmedBy: null });
    expect(payable.earlierPayments).toEqual([expect.objectContaining({ voucherId: earlier, partyId: a, amountPaise: 50_000, status: 'posted' })]);
    expect(ok(await pay(sheet.id), 409)).toEqual({ code: 'WAGES_OWNER_CONFIRM', message: ERROR_MESSAGES.WAGES_OWNER_CONFIRM });
    expect(ok(await pay(sheet.id, {}, w.owner), 409).code).toBe('WAGES_OWNER_CONFIRM');
  });

  it('with owner self-approval off, the owner confirms, the accountant pays and the owner approves as checker (re-review N-2)', async () => {
    await setSetting(w.db, 'approval.owner_self_approve', false);
    try {
      const a = await labourer('Fictional Umesh');
      const b = await labourer('Fictional Ganesh');
      const sheet = await postedSheet([a, b]);
      await w.db.update(wageSheets).set({ legacyPayment: true }).where(eq(wageSheets.id, sheet.id));
      const earlier = await handVoucher(a, 50_000);
      const confirm = (user: Signed) => go(user, 'POST', `/api/wage-sheets/${sheet.id}/confirm-earlier-payments`, {});
      for (const user of [w.accountant, w.manager]) expect(ok(await confirm(user), 403).code).toBe('FORBIDDEN');

      const confirmed = ok(await confirm(w.owner));
      expect(confirmed).toMatchObject({ earlierPaymentsConfirmedBy: w.owner.id, earlierPaymentsConfirmedByName: expect.any(String) });
      expect(confirmed.earlierPaymentsConfirmedAt).toEqual(expect.any(String));
      const [row] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'wage_sheets'), eq(auditLog.entityId, sheet.id), eq(auditLog.action, 'confirm_earlier_payments')));
      expect(row).toMatchObject({ actorId: w.owner.id });
      expect((row!.after as { earlierPayments: unknown[] }).earlierPayments).toEqual([expect.objectContaining({ voucherId: earlier, partyId: a, amountPaise: 50_000 })]);
      // A second press changes nothing and writes no second audit row.
      expect(ok(await confirm(w.owner)).earlierPaymentsConfirmedAt).toBe(confirmed.earlierPaymentsConfirmedAt);
      expect(ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}/payable`))).toMatchObject({ confirmedBy: w.owner.id, confirmedAt: confirmed.earlierPaymentsConfirmedAt });

      // The accountant is the maker; the owner approves as checker.
      const v = ok(await pay(sheet.id), 201);
      expect(v.createdBy).toBe(w.accountant.id);
      expect(linesFor(v, '2120')).toEqual([{ partyId: b, debit: 50_000, credit: 0 }]);
      expect((await postVoucher(v.id)).status).toBe('posted');
      expect(await ledger(b, '2120')).toBe(0);
    } finally {
      await setSetting(w.db, 'approval.owner_self_approve', true);
    }
  });

  it('with owner self-approval on, the owner may confirm, pay and approve the voucher alone', async () => {
    await setSetting(w.db, 'approval.owner_self_approve', true);
    const a = await labourer('Fictional Mukesh');
    const sheet = await postedSheet([a]);
    await w.db.update(wageSheets).set({ legacyPayment: true }).where(eq(wageSheets.id, sheet.id));
    ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/confirm-earlier-payments`, {}));
    const v = ok(await pay(sheet.id, {}, w.owner), 201);
    await attachReceipt(w, v.id, w.owner);
    ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    expect(ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {})).status).toBe('posted');
    expect(await ledger(a, '2120')).toBe(0);
  });

  it('confirming is for a posted sheet from before Pass 7 only', async () => {
    const a = await labourer('Fictional Lokesh');
    const sheet = await postedSheet([a]);
    expect(ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/confirm-earlier-payments`, {}), 409).code).toBe('NOT_LEGACY_WAGE_SHEET');
  });

  it('a pre-Pass 7 sheet settled by ordinary vouchers shows as paid and cannot be paid again', async () => {
    const a = await labourer('Fictional Hitesh');
    const sheet = await postedSheet([a]);
    await w.db.update(wageSheets).set({ legacyPayment: true }).where(eq(wageSheets.id, sheet.id));
    await handVoucher(a, 50_000);
    expect(ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheet.id}`)).paidEarlier).toBe(true);
    expect(ok(await pay(sheet.id, {}, w.owner), 409).code).toBe('WAGES_ALREADY_PAID');
  });
});

describe('an advance is set off once (I-6)', () => {
  it('two wage vouchers waiting at once do not both take the same advance', async () => {
    const a = await labourer('Fictional Bablu', 150_000);
    await advance(a, 100_000);
    const first = await postedSheet([a]);
    const second = await postedSheet([a]);
    const v1 = ok(await pay(first.id), 201);
    const v2 = ok(await pay(second.id), 201);
    expect(linesFor(v1, '1150')).toEqual([{ partyId: a, debit: 0, credit: 100_000 }]);
    expect(linesFor(v2, '1150')).toEqual([]);
    for (const v of [v1, v2]) await postVoucher(v.id, v.type === 'payment');
    expect(await ledger(a, '1150')).toBe(0);
    expect(await ledger(a, '2120')).toBe(0);
  });

  it('two Pay presses at the same moment set the advance off once', async () => {
    const a = await labourer('Fictional Pappu', 150_000);
    await advance(a, 100_000);
    const first = await postedSheet([a]);
    const second = await postedSheet([a]);
    const [r1, r2] = await Promise.all([pay(first.id), pay(second.id)]);
    const setOff = [ok(r1, 201), ok(r2, 201)].flatMap((v) => linesFor(v, '1150')).reduce((s, l) => s + l.credit, 0);
    expect(setOff).toBe(100_000);
  });

  it('a wage voucher whose advance was repaid another way is refused, at submit or at approval', async () => {
    const a = await labourer('Fictional Tinku', 150_000);
    await advance(a, 100_000);
    const sheet = await postedSheet([a]);
    const v = ok(await pay(sheet.id), 201);
    expect(linesFor(v, '1150')).toEqual([{ partyId: a, debit: 0, credit: 100_000 }]);
    await attachReceipt(w, v.id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    // The labourer repays the advance in cash before the wage voucher is approved.
    await handVoucher(a, 100_000, { repayAdvance: true });
    const refused = ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {}), 409);
    expect(refused).toEqual({ code: 'ADVANCE_ALREADY_SET_OFF', message: ERROR_MESSAGES.ADVANCE_ALREADY_SET_OFF('Fictional Tinku') });
    expect(await ledger(a, '1150')).toBe(0);
  });
});

describe('a wage voucher and an ordinary payment approved at once (re-review N-1)', () => {
  it('do not deadlock on the labourer row', async () => {
    const a = await labourer('Fictional Golu');
    const first = await postedSheet([a]);
    await postedSheet([a]); // a second week, still owed: the ordinary payment pays it
    const wage = ok(await pay(first.id), 201);
    const hand = await handVoucher(a, 50_000, { post: false });
    for (const id of [wage.id, hand]) {
      await attachReceipt(w, id);
      ok(await go(w.accountant, 'POST', `/api/vouchers/${id}/submit`, {}));
      ok(await go(w.manager, 'POST', `/api/vouchers/${id}/verify`, {}));
    }
    // Hold the PV series. The ordinary approval queues on it first; the wage approval then
    // locks the labourer (its guard) and queues behind. Once the series is let go, the
    // ordinary approval writes its journal line for the labourer while the wage approval
    // holds the labourer's row and waits for the series. FOR UPDATE on the labourer
    // blocked that line's foreign-key check, and Postgres killed one of the two.
    let ordinary!: ReturnType<typeof go>;
    let wageApproval!: ReturnType<typeof go>;
    await w.db.transaction(async (tx) => {
      await tx.execute(sql`insert into number_series (prefix, fy, next) values ('PV', ${fyOf(todayIst())}, 1) on conflict do nothing`);
      await tx.execute(sql`select next from number_series where prefix = 'PV' and fy = ${fyOf(todayIst())} for update`);
      ordinary = go(w.owner, 'POST', `/api/vouchers/${hand}/approve`, {});
      await waitForBlocked(w.db, { count: 1, what: 'the ordinary approval' });
      wageApproval = go(w.owner, 'POST', `/api/vouchers/${wage.id}/approve`, {});
      await waitForBlocked(w.db, { count: 2, what: 'the wage approval' });
    });
    const [r1, r2] = await Promise.all([ordinary, wageApproval]);
    expect(ok(r1).status).toBe('posted');
    expect(ok(r2).status).toBe('posted');
    expect(await ledger(a, '2120')).toBe(0);
  });
});
