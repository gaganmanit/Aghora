import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { postEntry } from './posting.js';
import { systemAccount } from './accounts.js';
import { accounts } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { ledger } from '../reports/ledger.js';
import { attachReceipt, call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 1.2: rename or retire a ledger, and add the bank account. Names are fictional. */

let w: VoucherWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

let nextCode = 1300;
async function ledgerUnder(code: string, name: string, extra: Partial<typeof accounts.$inferInsert> = {}) {
  const group = await systemAccount(w.db, code);
  const [row] = await w.db
    .insert(accounts)
    .values({ code: String(nextCode++), name, kind: group.kind, parentId: group.id, ...extra })
    .returning();
  return row!;
}

describe('rename or retire a ledger', () => {
  it('renaming keeps the history', async () => {
    const bank = await ledgerUnder('1120', 'HDFC Bnak (fictional)', { isCashBank: true });
    await w.db.transaction((tx) =>
      postEntry(tx, { date: '2026-12-10', narration: 'Office rent (fictional)', sourceType: 'test', sourceId: randomUUID(), prefix: 'JV', lines: [{ accountId: w.A['5800']!, debitPaise: 50_000 }, { accountId: bank.id, creditPaise: 50_000 }] }, { id: w.owner.id, role: 'owner' }),
    );
    const before = await ledger(w.db, { accountId: bank.id, from: '2026-12-01', to: '2026-12-31' });
    const renamed = ok(await call(w.app, w.accountant, 'PATCH', `/api/accounts/${bank.id}`, { name: 'HDFC Bank (fictional)' }));
    expect(renamed).toMatchObject({ id: bank.id, name: 'HDFC Bank (fictional)', code: bank.code });
    const after = await ledger(w.db, { accountId: bank.id, from: '2026-12-01', to: '2026-12-31' });
    expect(after.rows).toEqual(before.rows);
    expect(after.closingPaise).toBe(-50_000);
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'accounts'), eq(auditLog.entityId, bank.id), eq(auditLog.action, 'update')));
    expect(audit!.before).toMatchObject({ name: 'HDFC Bnak (fictional)' });
    expect(audit!.after).toMatchObject({ name: 'HDFC Bank (fictional)' });
  });

  it('a system ledger is refused', async () => {
    const res = await call(w.app, w.accountant, 'PATCH', `/api/accounts/${w.A['1110']}`, { name: 'Cash box' });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('SYSTEM_LEDGER_LOCKED');
  });

  it("a partner's own ledger and a group are refused", async () => {
    const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mrs A. Sharma (fictional)', profitShareBps: 10_000 }), 201);
    const [capital] = await w.db.select().from(accounts).where(eq(accounts.partyId, partner.id));
    expect((await call(w.app, w.accountant, 'PATCH', `/api/accounts/${capital!.id}`, { name: 'Other' })).json().code).toBe('SYSTEM_LEDGER_LOCKED');
    const group = await ledgerUnder('1100', 'Deposits (fictional)', { isGroup: true });
    const res = await call(w.app, w.accountant, 'PATCH', `/api/accounts/${group.id}`, { name: 'Deposits' });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('GROUP_ACCOUNT');
  });

  it('inactive with a balance is refused', async () => {
    const deposit = await ledgerUnder('1100', 'Electricity deposit (fictional)');
    await w.db.transaction((tx) =>
      postEntry(tx, { date: '2026-12-11', narration: 'Deposit (fictional)', sourceType: 'test', sourceId: randomUUID(), prefix: 'JV', lines: [{ accountId: deposit.id, debitPaise: 25_000 }, { accountId: w.A['1110']!, creditPaise: 25_000 }] }, { id: w.owner.id, role: 'owner' }),
    );
    const res = await call(w.app, w.accountant, 'PATCH', `/api/accounts/${deposit.id}`, { active: false });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('LEDGER_HAS_BALANCE');
    expect(res.json().message).toContain('₹250');
    const spare = await ledgerUnder('1100', 'Spare ledger (fictional)');
    expect(ok(await call(w.app, w.accountant, 'PATCH', `/api/accounts/${spare.id}`, { active: false })).active).toBe(false);
  });

  it('supervisor gets 403', async () => {
    const spare = await ledgerUnder('1100', 'Another ledger (fictional)');
    expect((await call(w.app, w.supervisor, 'PATCH', `/api/accounts/${spare.id}`, { name: 'X' })).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', '/api/accounts/bank', { bankName: 'HDFC Bank', lastDigits: '9999' })).statusCode).toBe(403);
  });
});

describe('add the bank account', () => {
  it('a new bank account works in a payment straight away', async () => {
    const bank = ok(await call(w.app, w.accountant, 'POST', '/api/accounts/bank', { bankName: 'HDFC Bank', lastDigits: '4321' }), 201);
    const group = await systemAccount(w.db, '1120');
    expect(bank).toMatchObject({ code: '1121', name: 'HDFC Bank ••4321', isCashBank: true, parentId: group.id, bankLastDigits: '4321' });
    const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: '2026-12-12', narration: 'Office tea (fictional)',
      lines: [{ accountId: w.A['5800'], debitPaise: 10_000 }, { accountId: bank.id, creditPaise: 10_000 }],
    }), 201);
    await attachReceipt(w, v.id);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      ok(await call(w.app, user, 'POST', `/api/vouchers/${v.id}/${action}`));
    }
  });

  it('the same account twice is refused, and the next takes the next code', async () => {
    const twice = await call(w.app, w.accountant, 'POST', '/api/accounts/bank', { bankName: 'HDFC Bank', lastDigits: '4321' });
    expect(twice.statusCode, twice.body).toBe(409);
    expect(twice.json().code).toBe('BANK_ACCOUNT_EXISTS');
    const sbi = ok(await call(w.app, w.accountant, 'POST', '/api/accounts/bank', { bankName: 'SBI', lastDigits: '778899', ifsc: 'sbin0001234' }), 201);
    expect(sbi).toMatchObject({ code: '1122', name: 'SBI ••778899', bankIfsc: 'SBIN0001234' });
    const bad = await call(w.app, w.accountant, 'POST', '/api/accounts/bank', { bankName: 'SBI', lastDigits: '12', ifsc: 'SBIN0001234' });
    expect(bad.statusCode).toBe(400);
  });
});
