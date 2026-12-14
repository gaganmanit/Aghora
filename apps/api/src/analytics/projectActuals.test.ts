import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { postEntry, reverseEntry, type PostLine } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { budgetVsActual } from './analytics.js';
let w: BillWorld;
let itemId: string;
let serial = 0;
const today = todayIst();
const day = (n: number) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const action = (actor: Signed, type: string, id: string, step: string) =>
  go(actor, 'POST', `/api/${type}/${id}/${step}`, step === 'cancel' ? { comment: 'Fictional actuals reversal' } : {});
beforeAll(async () => {
  w = await billWorld();
  itemId = ok(
    await go(w.accountant, 'POST', '/api/items', { code: 'ACT-SYNTHETIC', name: 'Fictional project material', category: 'material', uom: 'bag', gstBps: 0 }),
    201,
  ).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
async function project() {
  return ok(
    await go(w.owner, 'POST', '/api/projects', {
      code: 'ACT-' + ++serial,
      name: 'Fictional actuals site ' + serial,
      type: 'turnkey',
      siteAddress: 'Fictional site',
      stateCode: '23',
    }),
    201,
  ).id as string;
}
const account = async (code: string) => (await systemAccount(w.db, code)).id;
async function journal(lines: PostLine[], date = day(-2)) {
  return w.db.transaction((tx) =>
    postEntry(
      tx,
      { date, narration: 'Fictional project actuals', sourceType: 'project_actuals_fixture', sourceId: randomUUID(), prefix: 'JV', lines },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}
async function opening(projectId: string) {
  const sourceId = randomUUID();
  const booked = await journal(
    [
      { accountId: await account('1195'), projectId, debitPaise: 1000000 },
      { accountId: w.A['1110']!, creditPaise: 1000000 },
    ],
    day(-3),
  );
  await w.db
    .insert(stockMovements)
    .values({
      projectId,
      itemId,
      date: day(-3),
      type: 'GRN_IN',
      qty: '100',
      unitCostPaise: 10000,
      valuePaise: 1000000,
      sourceType: 'opening',
      sourceId,
      journalEntryId: booked.entryId,
      createdBy: w.owner.id,
    });
}
async function loss(projectId: string, date = day(-1), post = true) {
  const d = ok(
    await go(w.manager, 'POST', '/api/wastage', {
      projectId,
      wastageDate: date,
      itemId,
      qty: '2',
      reason: 'handling',
      note: 'Fictional site damage',
      contractorId: w.contractorId,
    }),
    201,
  );
  ok(await upload(w.app, w.manager, { docType: 'wastage', docId: d.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  if (!post) return d;
  ok(await action(w.manager, 'wastage', d.id, 'submit'));
  return ok(await action(w.owner, 'wastage', d.id, 'approve'));
}
async function actual(projectId: string, to = today) {
  const [row] = await budgetVsActual(w.db, { projectId, to });
  expect(row).toBeTruthy();
  return row!;
}
const head = (row: Awaited<ReturnType<typeof actual>>, name: string) => row.heads.find((h) => h.head === name)!.actualPaise;
async function ledgerActual(projectId: string, to = today) {
  return (
    await w.db.execute<{ actual: number }>(
      sql`select coalesce(sum(l.debit_paise-l.credit_paise),0)::bigint::text as actual from journal_lines l join journal_entries e on e.id=l.entry_id join accounts a on a.id=l.account_id where l.project_id=${projectId} and e.date<=${to}::date and (a.code like '5%' or a.code like '12%')`,
    )
  ).rows[0]!.actual;
}
const reconciles = async (projectId: string, to = today) => expect((await actual(projectId, to)).actualPaise).toBe(Number(await ledgerActual(projectId, to)));

it('counts opening-stock wastage once and keeps actuals when a budget is absent or cleared', async () => {
  const id = await project();
  await opening(id);
  expect((await actual(id)).actualPaise).toBe(0);
  const d = await loss(id);
  expect((await entryLines(w.db, d.journalEntryId)).filter((l) => l.code === '5610')).toEqual([
    expect.objectContaining({ projectId: id, debit: 20000, credit: 0 }),
  ]);
  const row = await actual(id);
  expect(row).toMatchObject({ hasBudget: false, budgetPaise: 0, budgetUpdatedAt: null, actualPaise: 20000 });
  expect(head(row, 'wastage')).toBe(20000);
  expect(head(row, 'other')).toBe(0);
  expect(head(row, 'material')).toBe(0);
  await reconciles(id);
  ok(await go(w.owner, 'PUT', '/api/projects/' + id + '/budget', { lines: [{ head: 'wastage', amountPaise: 30000 }] }));
  expect(await actual(id)).toMatchObject({ hasBudget: true, budgetPaise: 30000, actualPaise: 20000 });
  ok(await go(w.owner, 'PUT', '/api/projects/' + id + '/budget', { lines: [] }));
  expect(await actual(id)).toMatchObject({ hasBudget: false, budgetPaise: 0, actualPaise: 20000 });
});
it('preserves net material credits instead of clamping an expense reduction to zero', async () => {
  const id = await project();
  await journal([
    { accountId: w.A['5100']!, projectId: id, debitPaise: 10000 },
    { accountId: w.A['1110']!, creditPaise: 10000 },
  ]);
  await journal([
    { accountId: w.A['5100']!, projectId: id, creditPaise: 30000 },
    { accountId: await account('2110'), partyId: w.vendorId, debitPaise: 30000 },
  ]);
  const row = await actual(id);
  expect(head(row, 'material')).toBe(-20000);
  expect(row.actualPaise).toBe(-20000);
  expect(row.hasBudget).toBe(false);
  await reconciles(id);
});
it('keeps consumed material separate from wastage without subtracting the loss again', async () => {
  const id = await project();
  await opening(id);
  await journal([
    { accountId: w.A['5100']!, projectId: id, debitPaise: 50000 },
    { accountId: w.A['1110']!, creditPaise: 50000 },
  ]);
  await loss(id);
  const row = await actual(id);
  expect(head(row, 'material')).toBe(50000);
  expect(head(row, 'wastage')).toBe(20000);
  expect(head(row, 'other')).toBe(0);
  expect(row.actualPaise).toBe(70000);
  await reconciles(id);
});
it('keeps a contractor recovery credit on the loss site and restores its cost on voucher cancellation', async () => {
  const id = await project(),
    other = await project();
  await opening(id);
  const d = await loss(id);
  const receipt = ok(
    await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'receipt',
      date: today,
      projectId: other,
      narration: 'Fictional loss recovery',
      lines: [
        { accountId: w.A['1110']!, debitPaise: 20000 },
        { accountId: await account('5310'), projectId: id, partyId: w.contractorId, creditPaise: 20000 },
      ],
    }),
    201,
  );
  await attachReceipt(w, receipt.id);
  for (const [actor, step] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    ok(await action(actor, 'vouchers', receipt.id, step));
  const posted = ok(await go(w.accountant, 'GET', '/api/vouchers/' + receipt.id));
  ok(await go(w.accountant, 'POST', '/api/wastage/recoveries/' + d.recovery.id + '/recover', { voucherNo: posted.docNo }));
  let row = await actual(id);
  expect(head(row, 'wastage')).toBe(20000);
  expect(head(row, 'other')).toBe(-20000);
  expect(row.actualPaise).toBe(0);
  expect((await actual(other)).actualPaise).toBe(0);
  await reconciles(id);
  await reconciles(other);
  ok(await action(w.owner, 'vouchers', receipt.id, 'cancel'));
  row = await actual(id);
  expect(head(row, 'wastage')).toBe(20000);
  expect(head(row, 'other')).toBe(0);
  expect(row.actualPaise).toBe(20000);
  await reconciles(id);
});
it('keeps historical wastage before its reversal cutoff and excludes draft and future postings', async () => {
  const id = await project();
  await opening(id);
  const draft = await loss(id, day(-1), false);
  expect((await actual(id)).actualPaise).toBe(0);
  ok(await action(w.manager, 'wastage', draft.id, 'submit'));
  expect((await actual(id)).actualPaise).toBe(0);
  ok(await action(w.owner, 'wastage', draft.id, 'approve'));
  expect((await actual(id, day(-2))).actualPaise).toBe(0);
  expect((await actual(id, day(-1))).actualPaise).toBe(20000);
  ok(await action(w.owner, 'wastage', draft.id, 'cancel'));
  expect((await actual(id, day(-1))).actualPaise).toBe(20000);
  expect((await actual(id, today)).actualPaise).toBe(0);
  await reconciles(id, day(-1));
  await reconciles(id);
});
it('classifies a posted wastage expense without needing a matching stock movement', async () => {
  const id = await project();
  await journal([
    { accountId: await account('5610'), projectId: id, debitPaise: 7000 },
    { accountId: await account('1195'), projectId: id, creditPaise: 7000 },
  ]);
  const row = await actual(id);
  expect(head(row, 'wastage')).toBe(7000);
  expect(head(row, 'other')).toBe(0);
  expect(row.actualPaise).toBe(7000);
  await reconciles(id);
});
it('retains existing labour, subcontract, asset and other heads, with reversals and revenue kept separate', async () => {
  const id = await project();
  const posting = await journal(
    [
      { accountId: await account('5200'), projectId: id, debitPaise: 10000 },
      { accountId: await account('5300'), projectId: id, debitPaise: 20000 },
      { accountId: await account('1210'), projectId: id, debitPaise: 30000 },
      { accountId: await account('5800'), projectId: id, debitPaise: 40000 },
      { accountId: w.A['1110']!, creditPaise: 100000 },
    ],
    day(-1),
  );
  await journal(
    [
      { accountId: w.A['1130']!, projectId: id, partyId: w.clientId, debitPaise: 200000 },
      { accountId: w.A['4100']!, projectId: id, creditPaise: 200000 },
    ],
    day(-1),
  );
  let row = await actual(id);
  expect(row.actualPaise).toBe(100000);
  expect(row.revenuePaise).toBe(200000);
  expect(['labour', 'subcontract', 'assets', 'other'].map((h) => head(row, h))).toEqual([10000, 20000, 30000, 40000]);
  await reconciles(id);
  await w.db.transaction((tx) => reverseEntry(tx, posting.entryId, { date: today, reason: 'Fictional cost reversal' }, { id: w.owner.id, role: 'owner' }));
  expect((await actual(id, day(-1))).actualPaise).toBe(100000);
  row = await actual(id);
  expect(row.actualPaise).toBe(0);
  expect(row.revenuePaise).toBe(200000);
  await reconciles(id);
});
it('does not net a credit on one site against another site and respects project scope', async () => {
  const a = await project(),
    b = await project();
  await journal([
    { accountId: w.A['5100']!, projectId: a, debitPaise: 10000 },
    { accountId: w.A['1110']!, creditPaise: 10000 },
  ]);
  await journal([
    { accountId: w.A['5100']!, projectId: b, creditPaise: 5000 },
    { accountId: w.A['1110']!, debitPaise: 5000 },
  ]);
  expect((await actual(a)).actualPaise).toBe(10000);
  expect((await actual(b)).actualPaise).toBe(-5000);
  const scoped = await budgetVsActual(w.db, { to: today, projectIds: [a] });
  expect(scoped.map((p) => p.projectId)).toEqual([a]);
  expect(scoped[0]!.actualPaise).toBe(10000);
  expect(await budgetVsActual(w.db, { to: today, projectIds: [] })).toEqual([]);
  await reconciles(a);
  await reconciles(b);
});
