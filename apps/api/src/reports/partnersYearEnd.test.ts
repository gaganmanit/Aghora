import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { accounts } from '../db/schema/accounting.js';
import { setSetting } from '../masters/settings.js';
import { call, upload, SAMPLE, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { balanceSheet } from './financialStatements.js';
import { partnersYearEnd } from './partnersYearEnd.js';

let w: VoucherWorld;
const partner: Record<'a' | 'b', { id: string; capitalId: string; currentId: string }> = {} as never;

async function post(date: string, narration: string, lines: PostLine[]) {
  const id = crypto.randomUUID();
  await w.db.transaction((tx) =>
    postEntry(tx, { date, narration, sourceType: 'test', sourceId: id, prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }),
  );
}

async function newPartner(name: string) {
  const res = await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name, profitShareBps: 5000 });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  const ledgers = await w.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.partyId, id));
  return { id, capitalId: ledgers.find((l) => l.name.endsWith('Capital'))!.id, currentId: ledgers.find((l) => l.name.endsWith('Current'))!.id };
}

const deed = () => [
  { partyId: partner.a.id, deedPaise: 45_000_000 },
  { partyId: partner.b.id, deedPaise: 45_000_000 },
];

/**
 * The plan's fixture: two partners, ₹5,00,000 capital each from 1 April 2026, half shares,
 * 12% interest, and income less expenses of ₹11,20,000 in FY 2026-27.
 */
beforeAll(async () => {
  w = await voucherWorld();
  partner.a = await newPartner('Anil Sharma');
  partner.b = await newPartner('Sunil Verma');
  for (const p of [partner.a, partner.b]) {
    await post('2026-04-01', 'Capital brought in', [
      { accountId: w.A['1110']!, debitPaise: 50_000_000 },
      { accountId: p.capitalId, creditPaise: 50_000_000 },
    ]);
  }
  await post('2026-06-15', 'Running bill', [
    { accountId: w.A['1130']!, partyId: w.clientId, debitPaise: 150_000_000 },
    { accountId: w.A['4100']!, projectId: w.projectId, creditPaise: 150_000_000 },
  ]);
  await post('2026-07-10', 'Office costs', [
    { accountId: w.A['5800']!, debitPaise: 38_000_000 },
    { accountId: w.A['1110']!, creditPaise: 38_000_000 },
  ]);
  await setSetting(w.db, 'partners.interest_bps', 1200);
});
afterAll(async () => {
  await w.ctx.close();
});

describe('partners year-end', () => {
  it('interest, limit and shares', async () => {
    const r = await partnersYearEnd(w.db, '2026-27', deed());
    expect(r.profitBeforePartnersPaise).toBe(112_000_000);
    expect(r.interestBps).toBe(1200);
    const a = r.partners.find((p) => p.partyId === partner.a.id)!;
    const b = r.partners.find((p) => p.partyId === partner.b.id)!;
    expect(a.interestPaise).toBe(6_000_000);
    expect(b.interestPaise).toBe(6_000_000);
    expect(r.bookProfitPaise).toBe(100_000_000);
    expect(r.remunerationLimitPaise).toBe(78_000_000);
    expect(r.remunerationBookedPaise).toBe(78_000_000);
    expect(a).toMatchObject({ deedRemunerationPaise: 45_000_000, remunerationPaise: 39_000_000, sharePaise: 11_000_000, shareBps: 5000 });
    expect(b).toMatchObject({ remunerationPaise: 39_000_000, sharePaise: 11_000_000 });
    expect(r.remainderPaise).toBe(22_000_000);
    expect(r.notes).toContain('40(b) limits, 12% interest and TDS under 194T on partner payments: CA to confirm under the Income-tax Act 2025.');
  });

  it('preview over the API needs reports.view', async () => {
    const ok = await call(w.app, w.accountant, 'POST', '/api/reports/partners-year-end/preview', { fy: '2026-27', remuneration: deed() });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().remunerationBookedPaise).toBe(78_000_000);
    const no = await call(w.app, w.supervisor, 'POST', '/api/reports/partners-year-end/preview', { fy: '2026-27', remuneration: deed() });
    expect(no.statusCode).toBe(403);
  });

  it('only the owner makes the journal', async () => {
    const res = await call(w.app, w.accountant, 'POST', '/api/reports/partners-year-end/journal', { fy: '2026-27', remuneration: deed() });
    expect(res.statusCode).toBe(403);
  });

  it('a year-end journal edited after it was made is refused (M-5)', async () => {
    const v = (await call(w.app, w.owner, 'POST', '/api/reports/partners-year-end/journal', { fy: '2026-27', remuneration: deed() })).json();
    await upload(w.app, w.owner, { docType: 'voucher', docId: v.id }, { filename: 'working.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' });
    // Move ₹1,000 of partner A's credit to partner B.
    const lines = v.lines.map((l: Record<string, unknown>) => ({
      accountId: l.accountId, ...(l.partyId ? { partyId: l.partyId } : {}), ...(l.narration ? { narration: l.narration } : {}),
      ...(Number(l.debitPaise) > 0 ? { debitPaise: l.debitPaise } : {}),
      ...(Number(l.creditPaise) > 0 ? { creditPaise: Number(l.creditPaise) + (l.accountId === partner.a.currentId ? -100_000 : l.accountId === partner.b.currentId ? 100_000 : 0) } : {}),
    }));
    const edited = await call(w.app, w.owner, 'PATCH', `/api/vouchers/${v.id}`, { lines });
    expect(edited.statusCode, edited.body).toBe(200);
    const refused = await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/submit`, {});
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'PARTNERS_JOURNAL_CHANGED', message: ERROR_MESSAGES.PARTNERS_JOURNAL_CHANGED });
    expect((await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/discard`, {})).statusCode).toBe(200);
  });

  it("a year-end journal moved to another date or given a project is refused too (re-review N-3)", async () => {
    for (const change of [{ date: '2027-04-01' }, { projectId: w.projectId }]) {
      const v = (await call(w.app, w.owner, 'POST', '/api/reports/partners-year-end/journal', { fy: '2026-27', remuneration: deed() })).json();
      await upload(w.app, w.owner, { docType: 'voucher', docId: v.id }, { filename: 'working.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' });
      const edited = await call(w.app, w.owner, 'PATCH', `/api/vouchers/${v.id}`, change);
      expect(edited.statusCode, edited.body).toBe(200);
      const refused = await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/submit`, {});
      expect(refused.statusCode, `${JSON.stringify(change)}: ${refused.body}`).toBe(422);
      expect(refused.json()).toMatchObject({ code: 'PARTNERS_JOURNAL_CHANGED', message: ERROR_MESSAGES.PARTNERS_JOURNAL_CHANGED });
      expect((await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/discard`, {})).statusCode).toBe(200);
    }
  });

  it('journal balances and posts once', async () => {
    const res = await call(w.app, w.owner, 'POST', '/api/reports/partners-year-end/journal', { fy: '2026-27', remuneration: deed() });
    expect(res.statusCode, res.body).toBe(201);
    const v = res.json();
    expect(v).toMatchObject({ type: 'journal', date: '2027-03-31', status: 'draft' });
    const debit = v.lines.reduce((s: number, l: { debitPaise: number }) => s + l.debitPaise, 0);
    const credit = v.lines.reduce((s: number, l: { creditPaise: number }) => s + l.creditPaise, 0);
    expect(debit).toBe(credit);
    expect(debit).toBe(112_000_000);
    const currentA = v.lines.find((l: { accountId: string }) => l.accountId === partner.a.currentId);
    expect(currentA).toMatchObject({ creditPaise: 56_000_000, partyId: partner.a.id });

    const again = await call(w.app, w.owner, 'POST', '/api/reports/partners-year-end/journal', { fy: '2026-27', remuneration: deed() });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'YEAR_END_EXISTS', message: ERROR_MESSAGES.YEAR_END_EXISTS });

    // The CA's working is attached before it goes for approval.
    const bare = await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/submit`, {});
    expect(bare.statusCode).toBe(422);
    expect(bare.json().code).toBe('PARTNERS_WORKING_REQUIRED');
    const file = await upload(w.app, w.owner, { docType: 'voucher', docId: v.id }, { filename: 'working.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' });
    expect(file.statusCode, file.body).toBe(201);
    for (const [step, who] of [['submit', w.owner], ['verify', w.manager], ['approve', w.owner]] as const) {
      const r = await call(w.app, who, 'POST', `/api/vouchers/${v.id}/${step}`, {});
      expect(r.statusCode, r.body).toBe(200);
    }
    const posted = await call(w.app, w.owner, 'GET', `/api/vouchers/${v.id}`);
    expect(posted.json().status).toBe('posted');

    // The working still reads the same profit before partners once the entries are posted.
    const after = await partnersYearEnd(w.db, '2026-27', deed());
    expect(after.profitBeforePartnersPaise).toBe(112_000_000);
  });

  it('balance sheet shows nothing left to share', async () => {
    const bs = await balanceSheet(w.db, '2027-03-31');
    expect(bs.funds.find((g) => g.name === 'Profit this year (not yet shared)')).toMatchObject({ amountPaise: 0 });
    expect(bs.funds.some((g) => g.code === '3300' || g.children?.some((c) => c.code === '3300'))).toBe(false);
    expect(bs.totalAssetsPaise).toBe(bs.totalLiabilitiesAndFundsPaise);
    const current = bs.funds.find((g) => g.code === '3200')!;
    expect(current.amountPaise).toBe(112_000_000);
    const next = await balanceSheet(w.db, '2027-04-10');
    expect(next.funds.find((g) => g.name === 'Profit of earlier years')).toBeUndefined();
    expect(next.totalAssetsPaise).toBe(next.totalLiabilitiesAndFundsPaise);
  });

  it('no interest when the deed has none', async () => {
    await setSetting(w.db, 'partners.interest_bps', null);
    try {
      const r = await partnersYearEnd(w.db, '2026-27', deed());
      expect(r.interestBps).toBeNull();
      expect(r.partners.every((p) => p.interestPaise === 0)).toBe(true);
      expect(r.notes).toContain('The deed allows no interest');
      expect(r.bookProfitPaise).toBe(112_000_000);
    } finally {
      await setSetting(w.db, 'partners.interest_bps', 1200);
    }
  });

  it('interest above 12% is refused', async () => {
    await setSetting(w.db, 'partners.interest_bps', 1500);
    try {
      await expect(partnersYearEnd(w.db, '2026-27', deed())).rejects.toMatchObject({ code: 'INTEREST_ABOVE_12', status: 422 });
    } finally {
      await setSetting(w.db, 'partners.interest_bps', 1200);
    }
    const res = await call(w.app, w.owner, 'PUT', '/api/reports/partners-year-end/interest', { interestBps: 1300 });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('INTEREST_ABOVE_12');
    const ok = await call(w.app, w.owner, 'PUT', '/api/reports/partners-year-end/interest', { interestBps: 1000 });
    expect(ok.statusCode, ok.body).toBe(200);
    const notOwner = await call(w.app, w.accountant, 'PUT', '/api/reports/partners-year-end/interest', { interestBps: 1000 });
    expect(notOwner.statusCode).toBe(403);
    await setSetting(w.db, 'partners.interest_bps', 1200);
  });

  it('a loss is charged to the partners current accounts', async () => {
    // FY 2027-28: no income, ₹1,00,000 of costs; no deed remuneration and no interest.
    await setSetting(w.db, 'partners.interest_bps', null);
    await post('2027-05-01', 'Office costs', [
      { accountId: w.A['5800']!, debitPaise: 10_000_000 },
      { accountId: w.A['1110']!, creditPaise: 10_000_000 },
    ]);
    const r = await partnersYearEnd(w.db, '2027-28', []);
    expect(r.remunerationLimitPaise).toBe(30_000_000);
    expect(r.remainderPaise).toBe(-10_000_000);
    expect(r.partners.map((p) => p.sharePaise)).toEqual([-5_000_000, -5_000_000]);
    const res = await call(w.app, w.owner, 'POST', '/api/reports/partners-year-end/journal', { fy: '27-28', remuneration: [] });
    expect(res.statusCode, res.body).toBe(201);
    const lines = res.json().lines as Array<{ accountId: string; debitPaise: number; creditPaise: number }>;
    const [p3300] = await w.db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.systemKey, '3300')));
    expect(lines.find((l) => l.accountId === p3300!.id)).toMatchObject({ creditPaise: 10_000_000 });
    expect(lines.find((l) => l.accountId === partner.a.currentId)).toMatchObject({ debitPaise: 5_000_000 });
    await setSetting(w.db, 'partners.interest_bps', 1200);
  });
});
