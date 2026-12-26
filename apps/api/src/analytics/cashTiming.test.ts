import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry, type PostLine } from '../accounting/posting.js';
import { accounts } from '../db/schema/accounting.js';
import { bankStatementLines, bankStatements } from '../db/schema/bank.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { cashFlowByMonth, cashForecast } from './analytics.js';
import { addCash, cashPaise } from './cashLedger.js';

const AS_OF = '2026-12-15';
const day = (offset: number) => new Date(Date.parse(AS_OF + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
let w: BillWorld, bankId: string, labourId: string;
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
beforeEach(async () => {
  w = await billWorld();
  for (const code of ['1120', '2120', '5200']) w.A[code] = (await systemAccount(w.db, code)).id;
  const [bank] = await w.db.insert(accounts).values({ code: '1128', name: 'Fictional timing bank', kind: 'asset', parentId: w.A['1120']!, isCashBank: true }).returning();
  bankId = bank!.id;
  const [person] = await w.db.insert(parties).values({ type: 'labour', name: 'Fictional timing worker' }).returning();
  labourId = person!.id;
});
afterEach(async () => { await w?.ctx.close(); });

/** Balanced synthetic postings use the real immutable journal and period guards. */
const journal = (lines: PostLine[], offset: number, sourceType = 'cash_timing_fixture') => w.db.transaction((tx) => postEntry(tx, {
  date: day(offset), sourceType, sourceId: randomUUID(), prefix: sourceType === 'contra_voucher' ? 'CV' : 'JV',
  narration: 'Fictional cash timing', lines,
}, w.owner));
function cash(amount: number, offset: number, cashProject?: string, counterProject?: string) {
  return journal([
    { accountId: bankId, ...(cashProject ? { projectId: cashProject } : {}), ...(amount > 0 ? { debitPaise: amount } : { creditPaise: -amount }) },
    { accountId: w.A['4200']!, ...(counterProject ? { projectId: counterProject } : {}), ...(amount > 0 ? { creditPaise: amount } : { debitPaise: -amount }) },
  ], offset);
}
const forecast = (projectId?: string, today = AS_OF) => cashForecast(w.db, { today, projectId });
const sum = (f: Awaited<ReturnType<typeof forecast>>, kind: 'receiptsPaise' | 'paymentsPaise') => f.weeks.reduce((n, week) => n + week[kind], 0) + f.later[kind];
async function approve(path: string, photo = false) {
  if (photo) {
    const type = path.startsWith('/api/purchase-bills/') ? 'purchase_bill' : 'voucher';
    ok(await upload(w.app, w.accountant, { docType: type, docId: path.split('/').at(-1)! }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  }
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, actor, 'POST', path + '/' + action, {}));
  return ok(await call(w.app, w.accountant, 'GET', path));
}
async function invoice(offset = 0, amount = 10000, creditDays = 14) {
  await w.db.update(parties).set({ creditDays }).where(eq(parties.id, w.gstClientId));
  const draft = ok(await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
    partyId: w.gstClientId, projectId: w.projectId, invoiceDate: day(offset), placeOfSupply: '23',
    lines: [{ description: 'Fictional timing invoice', taxablePaise: amount, gstBps: 0 }],
  }), 201);
  return approve('/api/sales-invoices/' + draft.id);
}
async function bill(offset = 0, amount = 10000, creditDays = 14) {
  await w.db.update(parties).set({ creditDays }).where(eq(parties.id, w.contractorId));
  const draft = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.contractorId, projectId: w.projectId, billDate: day(offset), billNo: 'FICTIONAL-' + randomUUID(), placeOfSupply: '23', tdsSection: null,
    lines: [{ description: 'Fictional timing bill', accountId: w.A['5100'], qty: '1', unit: 'lot', ratePaise: amount, gstBps: 0 }],
  }), 201);
  return approve('/api/purchase-bills/' + draft.id, true);
}

it('uses dated opening cash and places future journals at day14, day83 and day84 exactly once', async () => {
  await cash(100000, -14); await cash(250, 0);
  await cash(1000, 14); await cash(2000, 83); await cash(3000, 84);
  const f = await forecast();
  expect(f.openingPaise).toBe(100250);
  expect(f.weeks[0]!.receiptsPaise).toBe(0);
  expect(f.weeks[2]!).toMatchObject({ weekStart: day(14), receiptsPaise: 1000 });
  expect(f.weeks[11]!).toMatchObject({ weekStart: day(77), receiptsPaise: 2000, closingPaise: 103250 });
  expect(f.later).toMatchObject({ receiptsPaise: 3000, paymentsPaise: 0 });
  expect(sum(f, 'receiptsPaise')).toBe(6000);
  const after = await forecast(undefined, day(84));
  expect(after.openingPaise).toBe(106250);
  expect(sum(after, 'receiptsPaise')).toBe(0);
});

it('uses the same explicit and unambiguous project attribution in historical cashflow', async () => {
  await cash(1000, -1, w.projectId); await cash(2000, -1, undefined, w.projectId);
  await cash(4000, -1); await cash(8000, -1, w.otherProjectId);
  await journal([
    { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 600 },
    { accountId: w.A['5100']!, projectId: w.otherProjectId, debitPaise: 400 },
    { accountId: bankId, creditPaise: 1000 },
  ], -1);
  await journal([
    { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 600 },
    { accountId: w.A['5100']!, projectId: w.otherProjectId, debitPaise: 400 },
    { accountId: bankId, projectId: w.otherProjectId, creditPaise: 1000 },
  ], -1);
  // Legacy cash-only journals need not have been raised as a contra voucher.
  await journal([{ accountId: w.A['1160']!, projectId: w.projectId, debitPaise: 500 }, { accountId: bankId, projectId: w.otherProjectId, creditPaise: 500 }], -1);
  const history = (projectId?: string) => cashFlowByMonth(w.db, { from: day(-14), to: AS_OF, projectId });
  expect(await history(w.projectId)).toMatchObject({ inflowPaise: 3000, outflowPaise: 0 });
  expect(await history(w.otherProjectId)).toMatchObject({ inflowPaise: 8000, outflowPaise: 1000 });
  expect(await history()).toMatchObject({ inflowPaise: 15000, outflowPaise: 2000 });
});

it('distinguishes posted future cash from residual estimates without changing legacy totals', async () => {
  await cash(100000, -1, w.projectId); await invoice();
  await journal([{ accountId: bankId, projectId: w.projectId, debitPaise: 6000 }, { accountId: w.A['1130']!, partyId: w.gstClientId, creditPaise: 6000 }], 14);
  const f = await forecast(w.projectId);
  expect(f).toMatchObject({ asOf: AS_OF, scope: { kind: 'project', projectId: w.projectId } });
  expect(f.weeks[2]!).toMatchObject({ receiptsPaise: 10000, postedReceiptsPaise: 6000, estimatedReceiptsPaise: 4000, postedPaymentsPaise: 0, estimatedPaymentsPaise: 0 });
  expect(f.upcoming).toEqual(expect.arrayContaining([expect.objectContaining({ basis: 'posted', paise: 6000 }), expect.objectContaining({ basis: 'estimate', paise: 4000 })]));
  expect(await forecast()).toMatchObject({ scope: { kind: 'company', projectId: null } });
});

it('keeps posted cash and residual estimates in one snapshot across a concurrent settlement', async () => {
  await cash(100000, -1, w.projectId); await invoice();
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void, armed = true;
  const ready = new Promise<void>((resolve) => { reached = resolve; });
  const free = new Promise<void>((resolve) => { resume = resolve; });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const config = args[0] as string | { text?: string };
    const text = typeof config === 'string' ? config : config?.text ?? '';
    if (armed && text.startsWith('select') && text.includes('"accounts"."system_key"')) {
      armed = false; reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  const reading = forecast(w.projectId);
  try {
    await ready;
    await journal([{ accountId: bankId, projectId: w.projectId, debitPaise: 6000 }, { accountId: w.A['1130']!, partyId: w.gstClientId, creditPaise: 6000 }], 14);
  } finally { resume(); spy.mockRestore(); }
  const before = await reading;
  expect(before.weeks[2]!).toMatchObject({ receiptsPaise: 10000, postedReceiptsPaise: 0, estimatedReceiptsPaise: 10000 });
  const after = await forecast(w.projectId);
  expect(after.weeks[2]!).toMatchObject({ receiptsPaise: 10000, postedReceiptsPaise: 6000, estimatedReceiptsPaise: 4000 });
});

it('keeps paise exact at the supported boundary and rejects larger monetary results', () => {
  expect(cashPaise('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  expect(addCash(Number.MAX_SAFE_INTEGER - 1, 1)).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => cashPaise('9007199254740992')).toThrow(expect.objectContaining({ code: 'ANALYTICS_AMOUNT_RANGE', status: 422 }));
  expect(() => addCash(Number.MAX_SAFE_INTEGER, 1)).toThrow(expect.objectContaining({ code: 'ANALYTICS_AMOUNT_RANGE' }));
});

it('keeps a paid movement before its future reversal and changes opening only on the reversal date', async () => {
  await cash(100000, -14, w.projectId);
  const paid = await cash(-10000, -1, w.projectId);
  await w.db.transaction((tx) => reverseEntry(tx, paid.entryId, { date: day(14), reason: 'Fictional returned transfer' }, w.owner));
  const before = await forecast(w.projectId, day(-14));
  expect(before.openingPaise).toBe(100000);
  expect(before.weeks[1]!.paymentsPaise).toBe(10000);
  expect(before.weeks[4]!.receiptsPaise).toBe(10000);
  const current = await forecast(w.projectId);
  expect(current.openingPaise).toBe(90000);
  expect(current.weeks[2]!.receiptsPaise).toBe(10000);
  const after = await forecast(w.projectId, day(14));
  expect(after.openingPaise).toBe(100000);
  expect(sum(after, 'receiptsPaise') + sum(after, 'paymentsPaise')).toBe(0);
});

it('uses explicit project cash attribution and a single-project fallback without including another site or unassigned entries', async () => {
  await cash(10000, -1, w.projectId); await cash(2000, -1, undefined, w.projectId);
  await cash(30000, -1, w.otherProjectId); await cash(50000, -1);
  await cash(1000, 14, w.projectId); await cash(2000, 14, undefined, w.projectId);
  await cash(3000, 14, w.otherProjectId); await cash(5000, 14);
  const selected = await forecast(w.projectId);
  expect(selected.openingPaise).toBe(12000);
  expect(selected.weeks[2]!.receiptsPaise).toBe(3000);
  const other = await forecast(w.otherProjectId);
  expect(other.openingPaise).toBe(30000);
  expect(other.weeks[2]!.receiptsPaise).toBe(3000);
  const company = await forecast();
  expect(company.openingPaise).toBe(92000);
  expect(company.weeks[2]!.receiptsPaise).toBe(11000);
});

it('does not invent a project allocation for unassigned cash in a mixed-project journal', async () => {
  await journal([
    { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 6000 },
    { accountId: w.A['5100']!, projectId: w.otherProjectId, debitPaise: 4000 },
    { accountId: bankId, creditPaise: 10000 },
  ], 14);
  const a = await forecast(w.projectId), b = await forecast(w.otherProjectId), company = await forecast();
  expect(a.openingPaise).toBe(0); expect(b.openingPaise).toBe(0);
  expect(sum(a, 'paymentsPaise')).toBe(0); expect(sum(b, 'paymentsPaise')).toBe(0);
  expect(company.openingPaise).toBe(0); expect(company.weeks[2]!.paymentsPaise).toBe(10000);
});

it('gives an explicit cash-line project priority over mixed counterlines', async () => {
  await journal([
    { accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 6000 },
    { accountId: w.A['5100']!, projectId: w.otherProjectId, debitPaise: 4000 },
    { accountId: bankId, projectId: w.otherProjectId, creditPaise: 10000 },
  ], 14);
  expect(sum(await forecast(w.projectId), 'paymentsPaise')).toBe(0);
  const other = await forecast(w.otherProjectId);
  expect(other.openingPaise).toBe(0); expect(other.weeks[2]!.paymentsPaise).toBe(10000);
});

it('excludes internal cash/bank transfers from project history and future cash flows', async () => {
  for (const offset of [-14, 14]) await journal([
    { accountId: w.A['1160']!, projectId: w.projectId, debitPaise: 10000 },
    { accountId: bankId, projectId: w.otherProjectId, creditPaise: 10000 },
  ], offset, 'contra_voucher');
  for (const projectId of [undefined, w.projectId, w.otherProjectId]) {
    const f = await forecast(projectId);
    expect(f.openingPaise).toBe(0);
    expect(sum(f, 'receiptsPaise') + sum(f, 'paymentsPaise')).toBe(0);
  }
});

it('counts a bank-derived settlement only after posting, on its future date, without adding its statement row again', async () => {
  await cash(100000, -1, w.projectId);
  const [statement] = await w.db.insert(bankStatements).values({ accountId: bankId, mapping: {}, fromDate: day(14), toDate: day(14), lineCount: 1, importedBy: w.accountant.id }).returning();
  const [line] = await w.db.insert(bankStatementLines).values({ statementId: statement!.id, accountId: bankId, rowNo: 1, date: day(14),
    description: 'Fictional future bank interest', amountPaise: 3000, fingerprint: randomUUID() }).returning();
  const raised = ok(await call(w.app, w.accountant, 'POST', '/api/bank/lines/' + line!.id + '/voucher', { accountId: w.A['4200'], projectId: w.projectId, narration: 'Fictional future bank interest' }), 201);
  const pending = await forecast(w.projectId);
  expect(pending.openingPaise).toBe(100000); expect(sum(pending, 'receiptsPaise')).toBe(0);
  await attachReceipt(w, raised.voucherId);
  await approve('/api/vouchers/' + raised.voucherId);
  const journalCount = async () => (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries`)).rows[0]!.n;
  const beforeMatch = await journalCount();
  expect(ok(await call(w.app, w.accountant, 'POST', '/api/bank/auto-match', { accountId: bankId, dateWindowDays: 7 })).matched).toBe(1);
  expect(await journalCount()).toBe(beforeMatch);
  const f = await forecast(w.projectId);
  expect(f.openingPaise).toBe(100000); expect(f.weeks[2]!.receiptsPaise).toBe(3000);
  expect(sum(f, 'receiptsPaise')).toBe(3000);
});

it.each([14, 84])('does not forecast a future client collection twice when it is dated day%s', async (offset) => {
  await cash(100000, -1, w.projectId); await invoice();
  await journal([{ accountId: bankId, projectId: w.projectId, debitPaise: 6000 }, { accountId: w.A['1130']!, partyId: w.gstClientId, creditPaise: 6000 }], offset);
  const f = await forecast(w.projectId);
  expect(f.openingPaise).toBe(100000);
  expect(f.weeks[2]!.receiptsPaise).toBe(offset === 14 ? 10000 : 4000);
  expect(f.later.receiptsPaise).toBe(offset === 84 ? 6000 : 0);
  expect(sum(f, 'receiptsPaise')).toBe(10000);
});

it.each([14, 84])('does not forecast a future supplier settlement twice when it is dated day%s', async (offset) => {
  await cash(100000, -1, w.projectId); await bill();
  await journal([{ accountId: w.A['2110']!, partyId: w.contractorId, debitPaise: 6000 }, { accountId: bankId, projectId: w.projectId, creditPaise: 6000 }], offset);
  const f = await forecast(w.projectId);
  expect(f.openingPaise).toBe(100000);
  expect(f.weeks[2]!.paymentsPaise).toBe(offset === 14 ? 10000 : 4000);
  expect(f.later.paymentsPaise).toBe(offset === 84 ? 6000 : 0);
  expect(sum(f, 'paymentsPaise')).toBe(10000);
});

it('uses a future noncash write-off to reduce residual collection without inventing a cash receipt', async () => {
  await cash(100000, -1, w.projectId); await invoice();
  await journal([{ accountId: bankId, projectId: w.projectId, debitPaise: 6000 }, { accountId: w.A['1130']!, partyId: w.gstClientId, creditPaise: 6000 }], 14);
  await journal([{ accountId: w.A['5800']!, projectId: w.projectId, debitPaise: 2000 }, { accountId: w.A['1130']!, partyId: w.gstClientId, creditPaise: 2000 }], 14);
  const f = await forecast(w.projectId);
  expect(f.openingPaise).toBe(100000); expect(f.weeks[2]!.receiptsPaise).toBe(8000);
  expect(sum(f, 'receiptsPaise')).toBe(8000); expect(sum(f, 'paymentsPaise')).toBe(0);
});

it('retains known future invoice and bill obligations without treating their noncash postings as opening cash', async () => {
  await cash(100000, -1, w.projectId); await invoice(14, 10000, 0); await bill(14, 5000, 0);
  const f = await forecast(w.projectId);
  expect(f.openingPaise).toBe(100000);
  expect(f.weeks[2]!).toMatchObject({ receiptsPaise: 10000, paymentsPaise: 5000 });
  expect(sum(f, 'receiptsPaise')).toBe(10000); expect(sum(f, 'paymentsPaise')).toBe(5000);
});

it('attributes ordinary untagged wage payables through their single-project expense and counts future payment once', async () => {
  await cash(100000, -1, w.projectId);
  await journal([{ accountId: w.A['5200']!, projectId: w.projectId, debitPaise: 10000 }, { accountId: w.A['2120']!, partyId: labourId, creditPaise: 10000 }], -1, 'wage_sheet');
  await journal([{ accountId: w.A['2120']!, partyId: labourId, debitPaise: 6000 }, { accountId: bankId, projectId: w.projectId, creditPaise: 6000 }], 14);
  for (const projectId of [undefined, w.projectId]) {
    const f = await forecast(projectId);
    expect(f.openingPaise).toBe(100000);
    expect(f.weeks[0]!.paymentsPaise).toBe(4000); expect(f.weeks[2]!.paymentsPaise).toBe(6000);
    expect(sum(f, 'paymentsPaise')).toBe(10000);
  }
});

it.each([14, 84])('does not pull a known future unpaid wage accrual dated day%s into today', async (offset) => {
  await cash(100000, -1, w.projectId);
  await journal([{ accountId: w.A['5200']!, projectId: w.projectId, debitPaise: 5000 }, { accountId: w.A['2120']!, partyId: labourId, creditPaise: 5000 }], offset, 'wage_sheet');
  for (const projectId of [undefined, w.projectId]) {
    const f = await forecast(projectId);
    expect(f.openingPaise).toBe(100000); expect(f.weeks[0]!.paymentsPaise).toBe(0);
    expect(offset === 14 ? f.weeks[2]!.paymentsPaise : f.later.paymentsPaise).toBe(5000);
    expect(sum(f, 'paymentsPaise')).toBe(5000);
  }
});
