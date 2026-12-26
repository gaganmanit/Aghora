import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld, bankParent: string, sequence = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST', url: string, body?: object) => call(w.app, actor, method, url, body);
beforeAll(async () => {
  w = await voucherWorld();
  bankParent = read(await go(w.owner, 'GET', '/api/accounts')).find((a: { systemKey: string }) => a.systemKey === '1120').id;
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });
afterEach(() => vi.restoreAllMocks());
async function statement() {
  const n = ++sequence;
  const bank = read(await go(w.owner, 'POST', '/api/accounts', { code: String(112100 + n), name: 'Fictional bank race ' + n,
    parentId: bankParent, isCashBank: true }), 201).id as string;
  const imported = read(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank,
    content: `Date,Narration,Deposit\n${date},Fictional receipt ${randomUUID()},100.00\n`, fileName: 'fictional-concurrency.csv',
    mapping: { date: 'Date', description: 'Narration', deposit: 'Deposit', dateFormat: 'YYYY-MM-DD' } }), 201);
  expect(imported).toBeTruthy();
  const line = read(await go(w.accountant, 'GET', '/api/bank/lines?accountId=' + bank))[0];
  return { bank, line: { ...line, accountId: bank } };
}
const lineNow = async (bank: string, id: string) => read(await go(w.accountant, 'GET', '/api/bank/lines?accountId=' + bank)).find((r: { id: string }) => r.id === id);
async function posted(bank: string, offset = 0) {
  const vDate = new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  const v = read(await go(w.accountant, 'POST', '/api/vouchers', { type: 'receipt', date: vDate, narration: 'Fictional independent receipt ' + randomUUID(),
    lines: [{ accountId: bank, debitPaise: 10000 }, { accountId: w.A['4200'], creditPaise: 10000 }] }), 201);
  await attachReceipt(w, v.id);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    read(await go(actor, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
  const book = read(await go(w.accountant, 'GET', '/api/bank/book-lines?accountId=' + bank)).find((r: { sourceId: string }) => r.sourceId === v.id);
  return { voucherId: v.id as string, journalLineId: book.journalLineId as string };
}
const match = (lineId: string, journalLineId: string, extra: object = {}) => go(w.accountant, 'POST', `/api/bank/lines/${lineId}/match`, { journalLineId, ...extra });
const auto = (bank: string) => go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank });
const raise = (lineId: string, extra: object = {}) => go(w.accountant, 'POST', `/api/bank/lines/${lineId}/voucher`, { accountId: w.A['4200'], narration: 'Fictional statement receipt', ...extra });
const cancel = (id: string) => go(w.owner, 'POST', `/api/vouchers/${id}/cancel`, { comment: 'Fictional receipt reversed' });
const expected = (line: any) => ({ operatorId: w.accountant.id, accountId: line.accountId, status: line.status, voucherId: line.voucherId, journalLineId: line.journalLineId });

// Pause before the selected book query; the first statement snapshot is already read.
function pauseBooks() {
  const original = pg.Client.prototype.query;
  let ready!: () => void, release!: () => void, armed = true;
  const reached = new Promise<void>(r => { ready = r; }), gate = new Promise<void>(r => { release = r; });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const c = args[0] as string | { text?: string }; const text = typeof c === 'string' ? c : c.text ?? '';
    if (armed && text.startsWith('select') && text.includes('from "journal_lines"') && text.includes('select b.id from bank_statement_lines')) {
      armed = false; ready(); return gate.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return { reached, release: () => { release(); spy.mockRestore(); } };
}
async function waitUntil(check: () => Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(r => setTimeout(r, 10)); }
  throw Error('Fictional bank contender did not reach its commit or lock boundary');
}
async function waitContender(lineId: string) {
  await waitUntil(async () => (await w.db.execute<{ ready: boolean }>(sql`select
    exists(select 1 from bank_statement_lines where id=${lineId} and status<>'unmatched') or
    exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as ready`)).rows[0]!.ready);
}
async function auditGate() {
  let ready!: () => void, release!: () => void;
  const reached = new Promise<void>(r => { ready = r; }), gate = new Promise<void>(r => { release = r; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await gate; });
  await reached;
  return async () => { release(); await holding; };
}
async function lockCount(n: number) {
  await waitUntil(async () => (await w.db.execute<{ n: number }>(sql`select count(*)::int n from pg_stat_activity
    where datname=current_database() and wait_event_type='Lock'`)).rows[0]!.n >= n);
}

it('never matches a pending statement voucher to another equal receipt', async () => {
  const { bank, line } = await statement(), other = await posted(bank);
  const pending = read(await raise(line.id), 201);
  const before = await lineNow(bank, line.id);
  expect(read(await match(line.id, other.journalLineId), 409).code).toBe('BANK_VOUCHER_LINKED');
  expect(await lineNow(bank, line.id)).toEqual(before);
  expect(before).toMatchObject({ status: 'voucher_pending', voucherId: pending.voucherId });
});

it.each(['voucher', 'manual'] as const)('serializes auto-match before a competing %s operation instead of overwriting its snapshot', async kind => {
  const { bank, line } = await statement(), first = await posted(bank), other = kind === 'manual' ? await posted(bank, -1) : null;
  const gate = pauseBooks(); const matching = auto(bank); let contender: ReturnType<typeof raise> | undefined;
  try {
    await gate.reached;
    contender = kind === 'voucher' ? raise(line.id) : match(line.id, other!.journalLineId);
    await waitContender(line.id);
  } finally { gate.release(); }
  expect(read(await matching)).toMatchObject({ matched: 1 });
  expect(read(await contender!, 409).code).toBe(kind === 'voucher' ? 'NOT_UNMATCHED' : 'ALREADY_MATCHED');
  expect(await lineNow(bank, line.id)).toMatchObject({ status: 'matched', voucherId: null, journalLineId: first.journalLineId });
});

it.each(['voucher', 'manual', 'ignore'] as const)('respects a %s operation that commits before auto-match', async kind => {
  const { bank, line } = await statement();
  await posted(bank);
  const selected = kind === 'manual' ? await posted(bank, -1) : null;
  const release = await auditGate();
  const first = kind === 'voucher' ? raise(line.id) : kind === 'manual' ? match(line.id, selected!.journalLineId)
    : go(w.accountant, 'POST', `/api/bank/lines/${line.id}/ignore`, { reason: 'Fictional opening row' });
  let matching: ReturnType<typeof auto> | undefined;
  try { await lockCount(1); matching = auto(bank); await lockCount(2); } finally { await release(); }
  const saved = read(await first, kind === 'voucher' ? 201 : 200);
  expect(read(await matching!)).toMatchObject({ matched: 0 });
  expect(await lineNow(bank, line.id)).toMatchObject(kind === 'voucher' ? { status: 'voucher_pending', voucherId: saved.voucherId, journalLineId: null }
    : kind === 'manual' ? { status: 'matched', journalLineId: selected!.journalLineId }
      : { status: 'ignored', journalLineId: null, ignoreReason: 'Fictional opening row' });
});

it('returns a domain conflict when two statement lines compete for the same journal', async () => {
  const { bank, line } = await statement(), book = await posted(bank);
  // A second legitimate statement row on the same bank account.
  read(await go(w.accountant, 'POST', '/api/bank/statements', { accountId: bank,
    content: `Date,Narration,Deposit\n${date},Fictional second receipt ${randomUUID()},100.00\n`,
    mapping: { date: 'Date', description: 'Narration', deposit: 'Deposit', dateFormat: 'YYYY-MM-DD' } }), 201);
  const other = read(await go(w.accountant, 'GET', '/api/bank/lines?accountId=' + bank)).find((r: { id: string }) => r.id !== line.id);
  const release = await auditGate(); const first = match(line.id, book.journalLineId); let second: ReturnType<typeof match> | undefined;
  try { await lockCount(1); second = match(other.id, book.journalLineId); await lockCount(2); } finally { await release(); }
  read(await first); expect(read(await second!, 409).code).toBe('BOOK_LINE_MATCHED');
  expect(await lineNow(bank, other.id)).toMatchObject({ status: 'unmatched', journalLineId: null });
});

it.each(['manual', 'auto'] as const)('does not %s-match a candidate after its cancellation commits first', async kind => {
  const { bank, line } = await statement(), book = await posted(bank);
  const release = await auditGate(); const cancelling = cancel(book.voucherId); let matching: ReturnType<typeof match> | undefined;
  try { await lockCount(1); matching = kind === 'manual' ? match(line.id, book.journalLineId) : auto(bank); await lockCount(2); } finally { await release(); }
  read(await cancelling);
  if (kind === 'manual') expect(read(await matching!, 409).code).toBe('BOOK_LINE_CHANGED');
  else expect(read(await matching!)).toMatchObject({ matched: 0, remaining: 1 });
  expect(await lineNow(bank, line.id)).toMatchObject({ status: 'unmatched', journalLineId: null });
});

it.each(['match', 'unmatch', 'ignore', 'voucher'] as const)('rejects an old %s snapshot after another operator changes the statement link', async action => {
  const { bank, line } = await statement(), book = await posted(bank);
  const old = expected(line);
  read(await match(line.id, book.journalLineId));
  const before = await lineNow(bank, line.id);
  const response = action === 'match' ? await match(line.id, book.journalLineId, { expected: old })
    : action === 'voucher' ? await raise(line.id, { expected: old })
    : await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/${action}`, { ...(action === 'ignore' ? { reason: 'Fictional old reason' } : {}), expected: old });
  expect(read(response, 409).code).toBe('BANK_LINK_CHANGED');
  expect(await lineNow(bank, line.id)).toEqual(before);
});

it('rejects a different operator before any single-line or bulk write', async () => {
  const { bank, line } = await statement(), book = await posted(bank);
  for (const action of ['match', 'unmatch', 'ignore', 'voucher'] as const) {
    const body = { expected: { ...expected(line), operatorId: w.owner.id } };
    const response = action === 'match' ? await match(line.id, book.journalLineId, body)
      : action === 'voucher' ? await raise(line.id, body)
      : await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/${action}`, { ...(action === 'ignore' ? { reason: 'Fictional old reason' } : {}), ...body });
    expect(read(response, 409).code).toBe('BANK_OPERATOR_CHANGED');
  }
  expect(read(await go(w.accountant, 'POST', '/api/bank/auto-match', { accountId: bank, expectedOperatorId: w.owner.id }), 409).code).toBe('BANK_OPERATOR_CHANGED');
  expect(await lineNow(bank, line.id)).toMatchObject({ status: 'unmatched', journalLineId: null });
});

it('does not undo a newer journal match even when its status is still matched', async () => {
  const { bank, line } = await statement(), first = await posted(bank), second = await posted(bank, -1);
  read(await match(line.id, first.journalLineId));
  const old = expected({ ...await lineNow(bank, line.id), accountId: bank });
  read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/unmatch`, {}));
  read(await match(line.id, second.journalLineId));
  expect(read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/unmatch`, { expected: old }), 409).code).toBe('BANK_LINK_CHANGED');
  expect(await lineNow(bank, line.id)).toMatchObject({ status: 'matched', journalLineId: second.journalLineId });
});

it.each(['accountId', 'status', 'voucherId', 'journalLineId'] as const)('checks pinned %s independently before an otherwise allowed write', async field => {
  const { bank, line } = await statement(), before = await lineNow(bank, line.id);
  const old = { ...expected(line), [field]: field === 'status' ? 'ignored' : randomUUID() };
  expect(read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/ignore`, { reason: 'Fictional stale opening row', expected: old }), 409).code).toBe('BANK_LINK_CHANGED');
  expect(await lineNow(bank, line.id)).toEqual(before);
});

it('preserves the ordinary guarded voucher, match, undo, release and ignore workflow', async () => {
  const { bank, line } = await statement();
  const raised = read(await raise(line.id, { expected: expected(line) }), 201);
  await attachReceipt(w, raised.voucherId);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    read(await go(actor, 'POST', `/api/vouchers/${raised.voucherId}/${action}`, {}));
  const book = read(await go(w.accountant, 'GET', '/api/bank/book-lines?accountId=' + bank))[0];
  let current = await lineNow(bank, line.id);
  read(await match(line.id, book.journalLineId, { expected: expected({ ...current, accountId: bank }) }));
  current = await lineNow(bank, line.id);
  read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/unmatch`, { expected: expected({ ...current, accountId: bank }) }));
  read(await cancel(raised.voucherId));
  read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/release-voucher`, { voucherId: raised.voucherId, expectedOperatorId: w.accountant.id }));
  current = await lineNow(bank, line.id);
  read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/ignore`, { reason: 'Fictional deliberate exclusion', expected: expected({ ...current, accountId: bank }) }));
  current = await lineNow(bank, line.id);
  read(await go(w.accountant, 'POST', `/api/bank/lines/${line.id}/unmatch`, { expected: expected({ ...current, accountId: bank }) }));
  expect(await lineNow(bank, line.id)).toMatchObject({ status: 'unmatched', voucherId: null, journalLineId: null, ignoreReason: null });
});
