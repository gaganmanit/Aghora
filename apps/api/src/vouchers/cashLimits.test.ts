import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 9, 1.2: cash limits (section 40A(3) and 269ST of the 1961 Act; CA to confirm the 2025 Act sections). */
let w: VoucherWorld;
let bank: string;
let tractor: string;

beforeAll(async () => {
  w = await voucherWorld();
  const accounts = (await call(w.app, w.owner, 'GET', '/api/accounts')).json();
  const parent = accounts.find((a: { code: string }) => a.code === '1120').id;
  const res = await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional bank current', parentId: parent, isCashBank: true });
  expect(res.statusCode, res.body).toBe(201);
  bank = res.json().id;
  const [p] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Tractor Supplier' }).returning({ id: parties.id });
  tractor = p!.id;
});
afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);

const payment = (partyId: string, amount: number, from: string, date = '2027-01-12') => ({
  type: 'payment',
  date,
  narration: 'Sand',
  lines: [
    { accountId: w.A['2110'], partyId, debitPaise: amount },
    { accountId: from, creditPaise: amount },
  ],
});
const receipt = (amount: number, date = '2027-01-15') => ({
  type: 'receipt',
  date,
  narration: 'Stage payment in cash',
  lines: [
    { accountId: w.A['1110'], debitPaise: amount },
    { accountId: w.A['1130'], partyId: w.clientId, creditPaise: amount },
  ],
});

async function create(body: unknown): Promise<string> {
  const res = await go(w.accountant, 'POST', '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}
async function toVerified(body: unknown): Promise<string> {
  const id = await create(body);
  await attachReceipt(w, id);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify']] as const) {
    const r = await go(u, 'POST', `/api/vouchers/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
  return id;
}
async function posted(body: unknown): Promise<string> {
  const id = await toVerified(body);
  const r = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {});
  expect(r.statusCode, r.body).toBe(200);
  return id;
}

describe('cash paid to one person in a day (warning only)', () => {
  it('two cash payments to one supplier in a day warn', async () => {
    await posted(payment(w.vendorId, 600_000, w.A['1110']!));
    const draft = await create(payment(w.vendorId, 500_000, w.A['1110']!));
    const res = (await go(w.accountant, 'GET', `/api/vouchers/${draft}`)).json();
    expect(res.cashWarnings).toHaveLength(1);
    expect(res.cashWarnings[0]).toMatchObject({ kind: 'payment', partyId: w.vendorId, partyName: 'Shree Cement', date: '2027-01-12', totalPaise: 1_100_000 });

    // Submitting says so too, and is not refused.
    await attachReceipt(w, draft);
    const sub = await go(w.accountant, 'POST', `/api/vouchers/${draft}/submit`, {});
    expect(sub.statusCode, sub.body).toBe(200);
    expect(sub.json().cashWarnings[0].totalPaise).toBe(1_100_000);
  });

  it('₹6,000 and ₹4,000 give none', async () => {
    await posted(payment(tractor, 600_000, w.A['1110']!, '2027-01-13'));
    const draft = await create(payment(tractor, 400_000, w.A['1110']!, '2027-01-13'));
    expect((await go(w.accountant, 'GET', `/api/vouchers/${draft}`)).json().cashWarnings).toEqual([]);
  });

  it('bank payments do not count', async () => {
    const draft = await create(payment(tractor, 5_000_000, bank, '2027-01-14'));
    expect((await go(w.accountant, 'GET', `/api/vouchers/${draft}`)).json().cashWarnings).toEqual([]);
  });
});

describe('cash received from one person in a day (refused without the owner)', () => {
  it('cash receipt of two lakh is refused for the accountant', async () => {
    const id = await toVerified(receipt(20_000_000));
    // The accountant's receipt warns early, when it is made.
    expect((await go(w.accountant, 'GET', `/api/vouchers/${id}`)).json().cashWarnings[0]).toMatchObject({ kind: 'receipt', totalPaise: 20_000_000 });
    // The accountant cannot approve it at all; approval without the owner's reason is refused.
    expect((await go(w.accountant, 'POST', `/api/vouchers/${id}/approve`, { cashLimitReason: 'Client paid at site' })).statusCode).toBe(403);
    const res = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {});
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('CASH_RECEIPT_LIMIT');
    expect((await go(w.owner, 'GET', `/api/vouchers/${id}`)).json().status).toBe('verified');
  });

  it('owner may approve it with a reason', async () => {
    const id = await toVerified(receipt(20_000_000, '2027-01-16'));
    const short = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, { cashLimitReason: 'ok' });
    expect(short.statusCode, short.body).toBe(400);
    const res = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, { cashLimitReason: 'Client paid at site; CA informed' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('posted');
    const audits = await w.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'vouchers'), eq(auditLog.entityId, id), eq(auditLog.action, 'cash_limit_override')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ reason: 'Client paid at site; CA informed', totalPaise: 20_000_000 });
  });

  it('one rupee under passes', async () => {
    const id = await toVerified(receipt(19_999_900, '2027-01-17'));
    const res = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('posted');
  });

  it('receipts of one day from one person add up', async () => {
    await posted(receipt(15_000_000, '2027-01-18'));
    const id = await toVerified(receipt(5_000_000, '2027-01-18'));
    const res = await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {});
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('CASH_RECEIPT_LIMIT');
  });
});
