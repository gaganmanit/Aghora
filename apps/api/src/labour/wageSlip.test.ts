import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 8, 4.1 (research L1): a wage slip per labourer, with only that labourer's figures.
let w: BillWorld;
let a: string, b: string, c: string;
let sheetId: string;
let instrumentRef: string | null;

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

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1150', '2120']) w.A[code] = (await systemAccount(w.db, code)).id;
  const labourer = async (name: string, dailyRatePaise: number, phone: string | null = null) =>
    (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise, phone }).returning({ id: parties.id }))[0]!.id;
  a = await labourer('Fictional Ajay', 70_000);
  b = await labourer('Fictional Bablu', 50_000, '9876500011');
  c = await labourer('Fictional Chhotu', 40_000);
  for (const [p, n] of [[a, 3], [b, 4], [c, 2]] as const) {
    for (let i = 1; i <= n; i++) await w.db.insert(attendance).values({ projectId: w.projectId, partyId: p, date: day(i), status: 'P', otHours: p === b && i === 1 ? '2.0' : '0', markedBy: w.supervisor.id });
  }
  // Bablu's open advance of ₹500.
  await w.db.transaction((tx) => postEntry(tx, {
    date: day(2), narration: 'Advance to Bablu', sourceType: 'test', sourceId: randomUUID(), prefix: 'PV',
    lines: [{ accountId: w.A['1150']!, partyId: b, debitPaise: 50_000 }, { accountId: w.A['1110']!, creditPaise: 50_000 }],
  }, { id: w.owner.id, role: 'owner' }));
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day(4), to: day(1) }), 201);
  sheetId = sheet.id;
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheetId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheetId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheetId}/approve`, {}));
  const v = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheetId}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: true, instrumentRef: 'CASH-REG-7' }), 201);
  instrumentRef = v.instrumentRef;
  await attachReceipt(w, v.id);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {}));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('wage slip', () => {
  it('slip has only that labourer', async () => {
    const sheet = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}`));
    const line = sheet.lines.find((l: { partyId: string }) => l.partyId === b);
    // 4 days at ₹500 and 2 h OT; ₹500 advance set off.
    expect(line.setOffPaise).toBe(50_000);
    expect(line.netPaidPaise).toBe(line.amountPaise - 50_000);
    const slip = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}`));
    expect(slip.phone).toBe('9876500011');
    expect(slip.text).toContain('4 days');
    expect(slip.text).toContain('OT 2.0 h');
    expect(slip.text).toContain('advance set off ₹500');
    expect(slip.text).toContain(`paid ₹${(line.netPaidPaise / 100).toLocaleString('en-IN')}`);
    expect(slip.text).toContain('Verma House');
    expect(slip.text).not.toContain('Ajay');
    expect(slip.text).not.toContain('Chhotu');
    expect(slip.text.includes('₹700')).toBe(false);
  });

  it('a labourer not on the sheet has no slip', async () => {
    const [other] = await w.db.insert(parties).values({ type: 'labour', name: 'Fictional Dinesh', dailyRatePaise: 45_000 }).returning({ id: parties.id });
    const res = await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${other!.id}`);
    expect(res.statusCode).toBe(404);
    await w.db.delete(parties).where(eq(parties.id, other!.id));
  });

  it("the pay dialog's reference reaches the voucher", () => {
    expect(instrumentRef).toBe('CASH-REG-7');
  });

  it('supervisor 403', async () => {
    const res = await go(w.supervisor, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}`);
    expect(res.statusCode).toBe(403);
  });

  // Pass 13, 1.7 (research D1).
  it('a labourer set to Hindi gets the Hindi slip; ?lang=en overrides', async () => {
    const en = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}`));
    expect(en.lang).toBe('en');
    await w.db.update(parties).set({ language: 'hi' }).where(eq(parties.id, b));
    try {
      const hi = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}`));
      expect(hi.lang).toBe('hi');
      expect(hi.text).toContain('मज़दूरी');
      expect(hi.text).toContain('4 दिन');
      expect(hi.text).toContain('Verma House');
      // The same rupee figures as the English slip.
      expect(hi.text.match(/₹[\d,]+/g)).toEqual(en.text.match(/₹[\d,]+/g));
      const back = ok(await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}?lang=en`));
      expect(back.lang).toBe('en');
      expect(back.text).toBe(en.text);
      expect((await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}/slip-text/${b}?lang=fr`)).statusCode).toBe(400);
    } finally {
      await w.db.update(parties).set({ language: 'en' }).where(eq(parties.id, b));
    }
  });
});
