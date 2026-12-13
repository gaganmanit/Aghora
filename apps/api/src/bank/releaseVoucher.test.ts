import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld, bank: string, serial = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, actor, method, url, payload);
const mapping = { date: 'Date', description: 'Narration', withdrawal: 'Withdrawal', deposit: 'Deposit', balance: 'Balance', dateFormat: 'YYYY-MM-DD' };
beforeAll(async () => {
  w = await voucherWorld();
  const accounts = read(await go(w.owner, 'GET', '/api/accounts'));
  bank = read(await go(w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional recovery bank', parentId: accounts.find((a: { code: string }) => a.code === '1120').id, isCashBank: true }), 201).id;
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });
async function raise() {
  const description = 'Fictional bank-only charge ' + ++serial;
  read(await go(w.accountant, 'POST', '/api/bank/statements', {
    accountId: bank, content: `Date,Narration,Withdrawal,Deposit,Balance\n${date},${description},17.70,,982.30\n`, mapping, fileName: 'fictional-recovery.csv',
  }), 201);
  const line = (read(await go(w.accountant, 'GET', '/api/bank/lines?accountId=' + bank)) as Array<{ id: string; description: string }>).find(row => row.description === description)!;
  const created = read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/voucher`, { accountId: w.A['5850'], narration: description }), 201);
  return { line, voucherId: created.voucherId as string };
}
async function statementLine(id: string) {
  return (read(await go(w.accountant, 'GET', '/api/bank/lines?accountId=' + bank)) as Array<{ id: string }>).find(row => row.id === id)!;
}
const release = (lineId: string, voucherId: string) => go(w.accountant, 'POST', `/api/bank/lines/${lineId}/release-voucher`, { voucherId, expectedOperatorId: w.accountant.id });

it('recovers a statement stranded after its draft voucher is discarded, retaining the cancelled source and allowing a replacement draft', async () => {
  const { line, voucherId } = await raise();
  read(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/discard`, {}));
  expect(read(await go(w.accountant, 'GET', '/api/vouchers/' + voucherId))).toMatchObject({ status: 'cancelled', journalEntryId: null });
  expect(await statementLine(line.id)).toMatchObject({ status: 'voucher_pending', voucherId, voucherStatus: 'cancelled', journalLineId: null });
  expect(read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/unmatch`, {}), 409).code).toBe('NOT_MATCHED');
  expect(read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/voucher`, { accountId: w.A['5850'], narration: 'Fictional corrected classification' }), 409).code).toBe('NOT_UNMATCHED');
  expect(read(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank }))).toMatchObject({ matched: 0, remaining: 1 });

  expect(read(await release(line.id, voucherId))).toMatchObject({ id: line.id, status: 'unmatched', voucherId: null, journalLineId: null });
  expect(await statementLine(line.id)).toMatchObject({ status: 'unmatched', voucherId: null });
  expect(read(await go(w.accountant, 'GET', '/api/vouchers/' + voucherId))).toMatchObject({ status: 'cancelled', journalEntryId: null });
  const replacement = read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/voucher`, { accountId: w.A['5850'], narration: 'Fictional corrected classification' }), 201);
  expect(replacement.voucherId).not.toBe(voucherId);
  expect(replacement.line).toMatchObject({ status: 'voucher_pending', voucherId: replacement.voucherId });
});

it('refuses to release an active draft voucher without changing its link or audit history', async () => {
  const { line, voucherId } = await raise(), before = await statementLine(line.id);
  expect(before).toMatchObject({ status: 'voucher_pending', voucherId, voucherStatus: 'draft' });
  const audits = () => w.db.select().from(auditLog).where(eq(auditLog.entityId, line.id));
  const history = await audits();
  read(await release(line.id, voucherId), 409);
  expect(await statementLine(line.id)).toEqual(before);
  expect(read(await go(w.accountant, 'GET', '/api/vouchers/' + voucherId))).toMatchObject({ status: 'draft', journalEntryId: null });
  expect(await audits()).toEqual(history);
});

it('keeps the original account and link pinned, audits once and cannot release a replacement', async () => {
  const { line, voucherId } = await raise();
  const url = '/api/bank/lines/' + line.id + '/release-voucher';
  read(await go(w.accountant, 'POST', '/api/vouchers/' + voucherId + '/discard', {}));
  const body = { voucherId, expectedOperatorId: w.accountant.id };
  read(await go(w.manager, 'POST', url, body), 403);
  read(await go(w.owner, 'POST', url, body), 409);
  read(await go(w.accountant, 'POST', url, { voucherId }), 400);
  read(await release(line.id, w.owner.id), 409);
  const answers = await Promise.all([release(line.id, voucherId), release(line.id, voucherId)]);
  for (const result of answers) expect(read(result)).toMatchObject({ id: line.id, status: 'unmatched', voucherId: null });
  const logs = (await w.db.select().from(auditLog).where(eq(auditLog.entityId, line.id))).filter(row => row.action === 'release_cancelled_voucher');
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ actorId: w.accountant.id, before: { voucherId, status: 'voucher_pending' }, after: { status: 'unmatched', voucherId: null } });
  const replacement = read(await go(w.accountant, 'POST', '/api/bank/lines/' + line.id + '/voucher', { accountId: w.A['5850'], narration: 'Fictional replacement' }), 201);
  read(await release(line.id, voucherId), 409);
  expect(await statementLine(line.id)).toMatchObject({ status: 'voucher_pending', voucherId: replacement.voucherId });
});

it('protects approval, posting and existing matches, then permits release after cancellation and unmatch', async () => {
  const { line, voucherId } = await raise();
  await attachReceipt(w, voucherId);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    read(await go(actor, 'POST', '/api/vouchers/' + voucherId + '/' + action, {}));
    read(await release(line.id, voucherId), 409);
  }
  read(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank }));
  expect(await statementLine(line.id)).toMatchObject({ status: 'matched', voucherId });
  read(await go(w.owner, 'POST', '/api/vouchers/' + voucherId + '/cancel', { comment: 'Fictional mistaken bank charge' }));
  read(await release(line.id, voucherId), 409);
  const cancelled = read(await go(w.owner, 'GET', '/api/vouchers/' + voucherId));
  expect(cancelled).toMatchObject({ status: 'cancelled', journalEntryId: expect.any(String) });
  read(await go(w.accountant, 'POST', '/api/bank/lines/' + line.id + '/unmatch', {}));
  expect(read(await release(line.id, voucherId))).toMatchObject({ status: 'unmatched', voucherId: null });
  expect(read(await go(w.owner, 'GET', '/api/vouchers/' + voucherId))).toEqual(cancelled);
});
