import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let a: string, b: string, c: string;
let sheetId: string;
let voucherId: string;

/** Today (IST) minus `n` days, as YYYY-MM-DD. */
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

/** Present on days 1..n before today. */
async function present(partyId: string, days: number, from = 1) {
  for (let n = from; n < from + days; n++) {
    await w.db.insert(attendance).values({ projectId: w.projectId, partyId, date: day(n), status: 'P', markedBy: w.supervisor.id });
  }
}

async function postedSheet(from: string, to: string) {
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from, to }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}

/** Voucher lines as {code, party, debit, credit}, sorted. */
function linesOf(v: { lines: Array<{ accountId: string; partyId: string | null; debitPaise: number; creditPaise: number }> }) {
  const code = (id: string) => Object.entries(w.A).find(([, v]) => v === id)?.[0];
  return v.lines.map((l) => ({ code: code(l.accountId), partyId: l.partyId, debit: l.debitPaise, credit: l.creditPaise }));
}
const total = (rows: ReturnType<typeof linesOf>, code: string, side: 'debit' | 'credit') => rows.filter((r) => r.code === code).reduce((s, r) => s + r[side], 0);

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1150', '2120', '5200']) w.A[code] = (await systemAccount(w.db, code)).id;
  const labourer = async (name: string, dailyRatePaise: number) =>
    (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise }).returning({ id: parties.id }))[0]!.id;
  a = await labourer('Ajay', 70_000);
  b = await labourer('Bablu', 50_000);
  c = await labourer('Chhotu', 40_000);
  await present(a, 6);
  await present(b, 7);
  await present(c, 7);
  // Bablu has an open advance of ₹1,000: Dr 1150 / Cr bank.
  await w.db.transaction(async (tx) =>
    postEntry(
      tx,
      {
        date: day(3),
        narration: 'Advance to Bablu',
        sourceType: 'test',
        sourceId: randomUUID(),
        prefix: 'PV',
        lines: [
          { accountId: w.A['1150']!, partyId: b, debitPaise: 100_000 },
          { accountId: w.A['1110']!, creditPaise: 100_000 },
        ],
      },
      { id: w.owner.id, role: 'owner' },
    ),
  );
  sheetId = (await postedSheet(day(7), day(1))).id;
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('pay a wage sheet in one voucher', () => {
  it('one voucher for the whole sheet with advance set-off', async () => {
    const v = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true }), 201);
    voucherId = v.id;
    expect(v).toMatchObject({ type: 'payment', status: 'draft', docNo: null, projectId: w.projectId });
    const rows = linesOf(v);
    expect(total(rows, '2120', 'debit')).toBe(1_050_000);
    expect(rows.filter((r) => r.code === '2120')).toEqual(
      expect.arrayContaining([
        { code: '2120', partyId: a, debit: 420_000, credit: 0 },
        { code: '2120', partyId: b, debit: 350_000, credit: 0 },
        { code: '2120', partyId: c, debit: 280_000, credit: 0 },
      ]),
    );
    expect(rows.filter((r) => r.code === '1150')).toEqual([{ code: '1150', partyId: b, debit: 0, credit: 100_000 }]);
    expect(total(rows, '1110', 'credit')).toBe(950_000);
    const sheet = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}`));
    expect(sheet.paymentVoucher).toMatchObject({ id: voucherId, status: 'draft', docNo: null });
  });

  it('pressing pay twice returns the same voucher', async () => {
    const again = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true }), 200);
    expect(again.id).toBe(voucherId);
  });

  it('unposted sheet cannot be paid', async () => {
    await present(a, 1, 8);
    const draft = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(8), to: day(8) }), 201);
    const res = await go(w.accountant, 'POST', `/api/wage-sheets/${draft.id}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('NOT_POSTED');
    // Supervisors and managers do not make payment vouchers.
    expect((await go(w.manager, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true })).statusCode).toBe(403);
  });

  it('without set-off the bank pays the full wage', async () => {
    // The first voucher is discarded: paying again makes a new one.
    ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/discard`, {}));
    const v = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: false }), 201);
    expect(v.id).not.toBe(voucherId);
    const rows = linesOf(v);
    expect(rows.some((r) => r.code === '1150')).toBe(false);
    expect(total(rows, '1110', 'credit')).toBe(1_050_000);
  });

  it('a sheet being paid cannot be cancelled', async () => {
    const res = await go(w.owner, 'POST', `/api/wage-sheets/${sheetId}/cancel`, { comment: 'wrong period' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('WAGE_SHEET_PAID');
  });
});
