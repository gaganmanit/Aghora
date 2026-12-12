import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, attachReceipt, entryLines, upload, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld; let itemId: string; let recoveriesAccountId: string;
const date = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld(); recoveriesAccountId = (await systemAccount(w.db, '5310')).id;
  itemId = ok(await go(w.accountant, 'POST', '/api/items', { code: 'RECOVERY-RACE', name: 'Synthetic recoverable material', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  for (const projectId of [w.projectId, w.otherProjectId]) await w.db.insert(stockMovements).values({ projectId, itemId, date, type: 'GRN_IN', qty: '1000', unitCostPaise: 10000, valuePaise: 10000000, sourceType: 'opening', createdBy: w.owner.id });
});
afterAll(async () => { await w?.ctx.close(); });
async function recovery(projectId = w.projectId, qty = '6') {
  const d = ok(await go(w.manager, 'POST', '/api/wastage', { projectId, wastageDate: date, itemId, qty, reason: 'handling', note: 'Synthetic recovery race', contractorId: w.contractorId }), 201);
  ok(await upload(w.app, w.manager, { docType: 'wastage', docId: d.id }, { filename: 'synthetic.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await go(w.manager, 'POST', '/api/wastage/' + d.id + '/submit', {}));
  const posted = ok(await go(w.owner, 'POST', '/api/wastage/' + d.id + '/approve', {})); return posted.recovery;
}
async function receipt(amount: number | Array<{ projectId?: string | null; amountPaise: number }>, projectId = w.projectId, headerProjectId?: string) {
  const credits = typeof amount === 'number' ? [{ projectId, amountPaise: amount }] : amount;
  const amountPaise = credits.reduce((sum, c) => sum + c.amountPaise, 0);
  const v = ok(await go(w.accountant, 'POST', '/api/vouchers', { type: 'receipt', date, projectId: headerProjectId, narration: 'Synthetic contractor recovery receipt', lines: [{ accountId: w.A['1110'], debitPaise: amountPaise }, ...credits.map(c => ({ accountId: recoveriesAccountId, projectId: c.projectId, creditPaise: c.amountPaise }))] }), 201);
  await attachReceipt(w, v.id);
  let posted: any;
  for (const [actor, step] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) posted = ok(await go(actor, 'POST', '/api/vouchers/' + v.id + '/' + step, {}));
  return posted;
}
const settle = (r: { id: string }, v: { docNo: string }) => go(w.accountant, 'POST', '/api/wastage/recoveries/' + r.id + '/recover', { voucherNo: v.docNo });
const cancel = (v: { id: string }) => go(w.owner, 'POST', '/api/vouchers/' + v.id + '/cancel', { comment: 'Synthetic bounced receipt' });
async function states(ids: string[]) {
  const all = ok(await go(w.accountant, 'GET', '/api/wastage/recoveries'));
  return all.filter((r: any) => ids.includes(r.id));
}
async function allocation(v: { id: string }) {
  const q = await w.db.execute<{ recovered: number; amount: number }>(sql`select count(*)::int as recovered,coalesce(sum(amount_paise),0)::int as amount from contractor_recoveries where voucher_id=${v.id} and status='recovered'`); return q.rows[0]!;
}
async function auditGate() {
  let ready!: () => void; let unlock!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; }); const release = new Promise<void>(resolve => { unlock = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await acquired; return async () => { unlock(); await holding; };
}
async function waits(count: number, auditOnly = false) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const q = auditOnly
      ? await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where relation='audit_log'::regclass and database=(select oid from pg_database where datname=current_database()) and mode='RowExclusiveLock' and not granted`)
      : await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (q.rows[0]!.n >= count) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Competing requests did not reach their fixture lock gate');
}

describe('Contractor recovery voucher serialization', () => {
  it('does not spend the same remaining voucher credit twice', async () => {
    const a = await recovery(); const b = await recovery(); const v = await receipt(100000);
    const release = await auditGate(); const first = settle(a, v); let second: ReturnType<typeof go> | undefined;
    try { await waits(1, true); second = settle(b, v); await waits(2); } finally { await release(); }
    const results = await Promise.all([first, second!]); expect(results.map(r => r.statusCode).sort()).toEqual([200, 422]);
    expect(ok(results.find(r => r.statusCode === 422)!, 422).code).toBe('VOUCHER_SHORT');
    expect(await allocation(v)).toEqual({ recovered: 1, amount: 60000 });
    expect((await states([a.id, b.id])).map((r: any) => r.status).sort()).toEqual(['open', 'recovered']);
    expect(ok(await go(w.accountant, 'GET', '/api/vouchers/' + v.id)).status).toBe('posted');
  });
  it('refuses a recovery when voucher cancellation commits first', async () => {
    const r = await recovery(); const v = await receipt(60000);
    const release = await auditGate(); const cancelling = cancel(v); let settling: ReturnType<typeof go> | undefined;
    try { await waits(1, true); settling = settle(r, v); await waits(2); } finally { await release(); }
    ok(await cancelling); expect(ok(await settling!, 422).code).toBe('VOUCHER_NOT_POSTED');
    expect(await allocation(v)).toEqual({ recovered: 0, amount: 0 }); expect(await states([r.id])).toEqual([expect.objectContaining({ id: r.id, status: 'open', raBillRef: null })]);
    expect(ok(await go(w.accountant, 'GET', '/api/vouchers/' + v.id)).status).toBe('cancelled');
    const reversals = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries r join journal_entries e on r.reversal_of=e.id where e.source_type='receipt_voucher' and e.source_id=${v.id}`);
    expect(reversals.rows[0]!.n).toBe(1);
  });
  it('reopens the recovery when settlement commits before cancellation', async () => {
    const r = await recovery(); const v = await receipt(60000);
    const release = await auditGate(); const settling = settle(r, v); let cancelling: ReturnType<typeof go> | undefined;
    try { await waits(1, true); cancelling = cancel(v); await waits(2); } finally { await release(); }
    ok(await settling); ok(await cancelling!);
    expect(await states([r.id])).toEqual([expect.objectContaining({ status: 'open', raBillRef: null, recoveredOn: null })]);
    expect(await allocation(v)).toEqual({ recovered: 0, amount: 0 });
    const reversals = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries r join journal_entries e on r.reversal_of=e.id where e.source_type='receipt_voucher' and e.source_id=${v.id}`);
    expect(reversals.rows[0]!.n).toBe(1);
  });
  it('allows both concurrent recoveries when the same voucher has sufficient credit', async () => {
    const a = await recovery(); const b = await recovery(); const v = await receipt(120000);
    const release = await auditGate(); const first = settle(a, v); let second: ReturnType<typeof go> | undefined;
    try { await waits(1, true); second = settle(b, v); await waits(2); } finally { await release(); }
    ok(await first); ok(await second!); expect(await allocation(v)).toEqual({ recovered: 2, amount: 120000 });
    ok(await cancel(v)); expect((await states([a.id, b.id])).every((r: any) => r.status === 'open')).toBe(true);
  });
  it('does not serialize independent voucher settlements', async () => {
    const a = await recovery(); const b = await recovery(); const av = await receipt(60000); const bv = await receipt(60000);
    const release = await auditGate(); const first = settle(a, av); const second = settle(b, bv);
    try { await waits(2, true); } finally { await release(); }
    ok(await first); ok(await second); expect(await allocation(av)).toEqual({ recovered: 1, amount: 60000 }); expect(await allocation(bv)).toEqual({ recovered: 1, amount: 60000 });
  });
  it('keeps repeat settlement of one recovery idempotently refused', async () => {
    const r = await recovery(); const v = await receipt(120000);
    const release = await auditGate(); const first = settle(r, v); let second: ReturnType<typeof go> | undefined;
    try { await waits(1, true); second = settle(r, v); await waits(2); } finally { await release(); }
    const results = await Promise.all([first, second!]); expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(ok(results.find(r => r.statusCode === 409)!, 409).code).toBe('RECOVERY_NOT_OPEN'); expect(await allocation(v)).toEqual({ recovered: 1, amount: 60000 });
  });
  it('preserves separate project credit budgets on the same voucher', async () => {
    const here = await recovery(); const there = await recovery(w.otherProjectId);
    const v = await receipt([{ projectId: w.projectId, amountPaise: 60000 }, { projectId: w.otherProjectId, amountPaise: 60000 }]);
    const release = await auditGate(); const first = settle(here, v); let second: ReturnType<typeof go> | undefined;
    try { await waits(1, true); second = settle(there, v); await waits(2); } finally { await release(); }
    ok(await first); ok(await second!); expect(await allocation(v)).toEqual({ recovered: 2, amount: 120000 });
    const wrongSite = await recovery(w.otherProjectId); const onlyHere = await receipt(120000);
    expect(ok(await settle(wrongSite, onlyHere), 422).code).toBe('VOUCHER_SHORT');
    expect((await states([wrongSite.id]))[0]).toMatchObject({ status: 'open' });
  });

  it('matches inherited header project credit with the posted journal and remaining budget', async () => {
    const a = await recovery(); const b = await recovery(); const c = await recovery();
    const v = await receipt([{ amountPaise: 120000 }], undefined, w.projectId);
    expect((await entryLines(w.db, v.journalEntryId)).find(l => l.code === '5310')).toMatchObject({ projectId: w.projectId, credit: 120000 });
    ok(await settle(a, v)); ok(await settle(b, v));
    expect(ok(await settle(c, v), 422).code).toBe('VOUCHER_SHORT');
    expect(await allocation(v)).toEqual({ recovered: 2, amount: 120000 });
    ok(await cancel(v)); expect((await states([a.id, b.id, c.id])).every((r: any) => r.status === 'open')).toBe(true);
  });
  it('gives an explicit line project precedence over the voucher header', async () => {
    const here = await recovery(); const there = await recovery(w.otherProjectId);
    const v = await receipt([{ projectId: w.otherProjectId, amountPaise: 60000 }], undefined, w.projectId);
    expect((await entryLines(w.db, v.journalEntryId)).find(l => l.code === '5310')).toMatchObject({ projectId: w.otherProjectId, credit: 60000 });
    expect(ok(await settle(here, v), 422).code).toBe('VOUCHER_SHORT');
    ok(await settle(there, v)); expect(await allocation(v)).toEqual({ recovered: 1, amount: 60000 });
  });
  it('separates inherited and explicit project credits within one voucher', async () => {
    const here = await recovery(); const there = await recovery(w.otherProjectId);
    const v = await receipt([{ projectId: null, amountPaise: 60000 }, { projectId: w.otherProjectId, amountPaise: 60000 }], undefined, w.projectId);
    ok(await settle(here, v)); ok(await settle(there, v));
    expect(await allocation(v)).toEqual({ recovered: 2, amount: 120000 });
  });

});
