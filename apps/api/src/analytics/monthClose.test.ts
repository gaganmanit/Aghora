import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postEntry } from '../accounting/posting.js';
import { call, voucherWorld, type Signed } from '../test/fixtures.js';
import { GSTR3B_ESTIMATE_NOTE, monthClose } from './monthClose.js';

// Pass 8, 4.8 (dashboard research, design 8 "Month close"): one read of the month's close checks.
let w: Awaited<ReturnType<typeof voucherWorld>>;
let emptyBefore: Awaited<ReturnType<typeof monthClose>>;
let draftId: string;
const TODAY = '2026-12-23';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const auth = (u: Signed) => ({ id: u.id, role: u.role, projectIds: [] as string[] });
async function journal(date: string, paise = 1_000_000) {
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      { date, narration: 'Fictional site expense', sourceType: 'month_close_fixture', sourceId: randomUUID(), prefix: 'JV', lines: [{ accountId: w.A['5100']!, projectId: w.projectId, debitPaise: paise }, { accountId: w.A['1110']!, creditPaise: paise }] },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}
const check = (r: Awaited<ReturnType<typeof monthClose>>, id: string) => r.checks.find((c) => c.id === id)!;
const tax = (r: Awaited<ReturnType<typeof monthClose>>, kind: string) => r.taxDates.find((t) => t.kind === kind)!;

beforeAll(async () => {
  w = await voucherWorld();
  emptyBefore = await monthClose(w.db, auth(w.owner), { today: TODAY });
  await journal('2026-10-15');
  await journal('2026-11-10');
  draftId = ok(
    await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: '2026-11-12', narration: 'Fictional cement advance',
      lines: [{ accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 84_000_00 }, { accountId: w.A['1110'], creditPaise: 84_000_00 }],
    }),
    201,
  ).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('month close', () => {
  it('nothing to close before the first posting', () => {
    expect(emptyBefore.hasPostings).toBe(false);
  });

  it('shows the oldest unlocked month with postings, and lists the other unlocked months', async () => {
    const r = await monthClose(w.db, auth(w.owner), { today: TODAY });
    expect(r.month).toBe('2026-10');
    expect(r.locked).toBeNull();
    expect(r.otherUnlocked.map((m) => m.month)).toEqual(['2026-11']);
    expect(r.otherUnlocked[0]!.openDocuments).toBe(1);
  });

  it('a draft dated in the month is an open check and is listed', async () => {
    const r = await monthClose(w.db, auth(w.accountant), { month: '2026-11', today: TODAY });
    expect(check(r, 'open_documents')).toMatchObject({ state: 'open', count: 1 });
    expect(r.openDocuments.count).toBe(1);
    expect(r.openDocuments.rows[0]).toMatchObject({ docType: 'voucher', id: draftId, date: '2026-11-12', status: 'draft', amountPaise: 84_000_00, link: `/vouchers/${draftId}` });
    const oct = await monthClose(w.db, auth(w.accountant), { month: '2026-10', today: TODAY });
    expect(check(oct, 'open_documents')).toMatchObject({ state: 'clear', count: 0 });
  });

  it('no GSTR-2B says not imported, never zero issues; no bank ledger is not reconciled', async () => {
    const r = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: TODAY });
    expect(check(r, 'gstr2b')).toMatchObject({ state: 'open', detail: 'GSTR-2B not imported' });
    expect(check(r, 'bank_lines').detail).toBe('No bank accounts set up');
    expect(check(r, 'bank_lines').state).not.toBe('clear');
  });

  it('GSTR-3B is never filed without a filing record', async () => {
    const before = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: TODAY });
    expect(tax(before, 'gstr3b')).toMatchObject({ dueOn: '2026-12-20', state: 'date_passed', filed: null });
    expect(tax(before, 'gstr3b').text).toBe('Date passed, check the portal');
    // Review M-4: the amount leaves out Rule 37 reversals, and says so.
    expect(tax(before, 'gstr3b').note).toBe(GSTR3B_ESTIMATE_NOTE);
    expect(GSTR3B_ESTIMATE_NOTE).toBe('Estimate before Rule 37 reversals. CA to confirm.');
    expect(JSON.stringify(before.taxDates)).not.toMatch(/Filed/);
    const early = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: '2026-12-15' });
    expect(tax(early, 'gstr3b')).toMatchObject({ state: 'due', text: 'Due 20 Dec 2026' });
    ok(await call(w.app, w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-19', reference: 'AA2311260012345' }), 201);
    const after = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: TODAY });
    expect(tax(after, 'gstr3b')).toMatchObject({ state: 'filed', text: 'Filed 19 Dec 2026, ARN AA2311260012345' });
  });

  it('TDS dates carry the CA note, and no deduction says so', async () => {
    const r = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: TODAY });
    expect(tax(r, 'tds_deposit')).toMatchObject({ dueOn: '2026-12-07', text: 'No TDS recorded for this month' });
    expect(tax(r, 'tds_deposit').note).toBe('CA to confirm: Income-tax Act 2025 section 393 mapping');
  });

  it('owner and accountant may lock, manager reads only, supervisor is refused', async () => {
    expect(ok(await call(w.app, w.owner, 'GET', '/api/dashboard/month-close?month=2026-11')).canLock).toBe(true);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/dashboard/month-close?month=2026-11')).canLock).toBe(true);
    const manager = ok(await call(w.app, w.manager, 'GET', '/api/dashboard/month-close?month=2026-11'));
    expect(manager.canLock).toBe(false);
    expect(manager.month).toBe('2026-11');
    const sup = await call(w.app, w.supervisor, 'GET', '/api/dashboard/month-close?month=2026-11');
    expect(sup.statusCode).toBe(403);
    expect(sup.body).not.toMatch(/2026-11|voucher/);
  });

  it('with open documents only the owner locks the month', async () => {
    const refused = await call(w.app, w.accountant, 'POST', '/api/periods/2026-11/lock');
    expect(refused.statusCode).toBe(409);
    expect(JSON.parse(refused.body).code).toBe('OPEN_DOCUMENTS_OWNER_LOCKS');
    ok(await call(w.app, w.accountant, 'POST', '/api/periods/2026-10/lock'));
    ok(await call(w.app, w.owner, 'POST', '/api/periods/2026-11/lock'));
    const r = await monthClose(w.db, auth(w.owner), { month: '2026-11', today: TODAY });
    expect(r.locked).toMatchObject({ lockedAt: expect.anything(), lockedByName: expect.any(String) });
    // Everything before this month is locked, so the previous month is shown as closed.
    expect((await monthClose(w.db, auth(w.owner), { today: TODAY })).month).toBe('2026-11');
  });
});
