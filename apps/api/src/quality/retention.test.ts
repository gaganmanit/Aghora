import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { accounts, journalEntries } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let retention: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const day = '2026-12-10';
const action = (user: Signed, id: string, step: string, data: object = {}) =>
  call(w.app, user, 'POST', `/api/vouchers/${id}/${step}`, data);

beforeAll(async () => {
  w = await billWorld();
  retention = (await systemAccount(w.db, '2150')).id;
  const h = ok(await call(w.app, w.manager, 'POST', '/api/handovers', {
    projectId: w.projectId, unit: 'Completed unit', handoverDate: '2025-12-09', receivedBy: 'Test recipient',
    dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }],
  }), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

async function contractor() {
  const [row] = await w.db.insert(parties).values({ type: 'contractor', name: 'Fixture ' + randomUUID() }).returning();
  return row!.id;
}
function hold(partyId: string | undefined, amount: number, date = day, projectId = w.projectId) {
  return w.db.transaction((tx) => postEntry(tx, {
    date, prefix: 'JV', sourceType: 'retention_fixture', sourceId: randomUUID(), narration: 'Retention withheld',
    lines: [
      { accountId: w.A['5100']!, projectId, debitPaise: amount },
      { accountId: retention, projectId, ...(partyId && { partyId }), creditPaise: amount },
    ],
  }, w.owner));
}
async function draft(partyId: string | undefined, amounts: number[], date = day) {
  const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date, projectId: w.projectId, narration: 'Retention release',
    lines: [
      ...amounts.map((amount, i) => ({ accountId: retention, partyId, debitPaise: amount, ...(i && { projectId: w.projectId }) })),
      { accountId: w.A['1110'], creditPaise: amounts.reduce((a, b) => a + b) },
    ],
  }), 201);
  await attachReceipt(w, v.id);
  return v.id as string;
}
async function verified(partyId: string, amount: number, date = day) {
  const id = await draft(partyId, [amount], date);
  ok(await action(w.accountant, id, 'submit'));
  ok(await action(w.manager, id, 'verify'));
  return id;
}
const preview = (partyId: string, date = day, user = w.accountant) =>
  call(w.app, user, 'GET', `/api/dlp/retention-gate?projectId=${w.projectId}&contractorId=${partyId}&asOf=${date}`);

describe('Project and contractor retention after handover', () => {
  it('rejects the combined debit, even across header and line projects, without borrowing another balance', async () => {
    const id = await contractor();
    await hold(id, 10_000);
    await hold(id, 75_000, day, w.otherProjectId);
    await hold(w.contractorId, 40_000);
    const payment = await draft(id, [5_000, 5_001]);
    const res = await action(w.accountant, payment, 'submit');
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'RETENTION_EXCEEDED', message: expect.stringContaining('₹100.00') });
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/vouchers/' + payment)).status).toBe('draft');
    expect(ok(await preview(id))).toMatchObject({ blocked: false, heldPaise: 10_000, availablePaise: 10_000 });
    expect((await preview(id, day, w.supervisor)).statusCode).toBe(403);
  });

  it('keeps unassigned retention separate and never borrows a contractor balance', async () => {
    await hold(await contractor(), 50_000);
    const id = await draft(undefined, [1_000]);
    expect((await action(w.accountant, id, 'submit')).json().code).toBe('RETENTION_EXCEEDED');
    await hold(undefined, 1_000);
    ok(await action(w.accountant, id, 'submit'));
  });

  it('distinguishes a quality hold from money held and excludes future credits from a backdated release', async () => {
    const id = await contractor();
    await hold(id, 8_000, '2026-12-01');
    await hold(id, 1_000, '2026-12-11');
    expect(ok(await preview(id, '2026-12-08'))).toMatchObject({ blocked: true, heldPaise: 8_000, availablePaise: 0 });
    expect(ok(await preview(id))).toMatchObject({ blocked: false, heldPaise: 8_000, availablePaise: 8_000 });
    expect((await action(w.accountant, await draft(id, [8_001]), 'submit')).json().code).toBe('RETENTION_EXCEEDED');
  });

  it('protects later paid balances even when a subsequent credit restores the current balance', async () => {
    const id = await contractor();
    await hold(id, 10_000);
    ok(await action(w.owner, await verified(id, 9_000, '2026-12-11'), 'approve'));
    await hold(id, 10_000, '2026-12-12');
    expect(ok(await preview(id))).toMatchObject({ heldPaise: 10_000, availablePaise: 1_000 });
    expect((await action(w.accountant, await draft(id, [1_001]), 'submit')).json().code).toBe('RETENTION_EXCEEDED');
    ok(await action(w.owner, await verified(id, 1_000), 'approve'));
    expect(ok(await preview(id, '2026-12-11')).heldPaise).toBe(0);
  });

  it('serialises competing approvals and leaves the losing voucher verified with no journal entry', async () => {
    const id = await contractor();
    await hold(id, 12_000);
    const payments = [await verified(id, 8_000), await verified(id, 8_000)];
    const responses = await Promise.all(payments.map((p) => action(w.owner, p, 'approve')));
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 422]);
    const loser = responses.findIndex((r) => r.statusCode === 422);
    expect(responses[loser]!.json().code).toBe('RETENTION_EXCEEDED');
    expect(ok(await call(w.app, w.owner, 'GET', '/api/vouchers/' + payments[loser])).status).toBe('verified');
    expect(await w.db.select().from(journalEntries).where(eq(journalEntries.sourceId, payments[loser]!))).toHaveLength(0);
    const posted = responses.find((r) => r.statusCode === 200)!.json();
    expect(await entryLines(w.db, posted.journalEntryId)).toContainEqual(expect.objectContaining({
      code: '2150', debit: 8_000, partyId: id, projectId: w.projectId,
    }));
    expect(ok(await preview(id))).toMatchObject({ heldPaise: 4_000, availablePaise: 4_000 });
    ok(await action(w.owner, posted.id, 'cancel', { date: day, comment: 'Wrong payment' }));
    ok(await action(w.owner, payments[loser]!, 'approve'));
    expect(ok(await preview(id))).toMatchObject({ heldPaise: 4_000 });
  });

  it('requires the release to be reversed before undoing its source credit', async () => {
    const id = await contractor();
    const original = await hold(id, 3_000);
    const payment = await verified(id, 3_000);
    ok(await action(w.owner, payment, 'approve'));
    const undo = () => w.db.transaction((tx) => reverseEntry(tx, original.entryId, { date: day, reason: 'Duplicate entry' }, w.owner));
    await expect(undo()).rejects.toMatchObject({ code: 'RETENTION_EXCEEDED' });
    expect(await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, original.entryId))).toHaveLength(0);
    ok(await action(w.owner, payment, 'cancel', { date: day, comment: 'Reverse release' }));
    await undo();
    expect(ok(await preview(id))).toMatchObject({ heldPaise: 0, availablePaise: 0 });
  });

  it('follows the system key after a display-code change and keeps inactive-account reversals possible', async () => {
    const id = await contractor();
    await w.db.update(accounts).set({ code: '2998' }).where(eq(accounts.id, retention));
    try {
      const source = await hold(id, 4_000);
      expect((await action(w.accountant, await draft(id, [4_001]), 'submit')).json().code).toBe('RETENTION_EXCEEDED');
      const payment = await verified(id, 4_000);
      ok(await action(w.owner, payment, 'approve'));
      await w.db.update(accounts).set({ active: false }).where(eq(accounts.id, retention));
      const undo = () => w.db.transaction((tx) => reverseEntry(tx, source.entryId, { date: day, reason: 'Correct credit' }, w.owner));
      await expect(undo()).rejects.toMatchObject({ code: 'RETENTION_EXCEEDED' });
      ok(await action(w.owner, payment, 'cancel', { date: day, comment: 'Undo payment' }));
      await undo();
      expect(ok(await preview(id))).toMatchObject({ heldPaise: 0 });
    } finally {
      await w.db.update(accounts).set({ code: '2150', active: true }).where(eq(accounts.id, retention));
    }
  });
});

// Code check 14 Dec, M-5: retention held without a project or contractor (opening balances,
// legacy entries) can never be released against a named contractor. The office needs to see
// it and move it with an ordinary, approved journal; nothing is changed silently.
describe('Retention recorded without a project or contractor', () => {
  it('is listed, explained on a refused release, and moved by an approved journal before the release', async () => {
    const id = await contractor();
    // An opening balance with no project and no contractor.
    await w.db.transaction((tx) => postEntry(tx, {
      date: '2026-12-01', prefix: 'JV', sourceType: 'retention_fixture', sourceId: randomUUID(), narration: 'Opening retention',
      lines: [{ accountId: w.A['5100']!, projectId: w.projectId, debitPaise: 30_000 }, { accountId: retention, creditPaise: 30_000 }],
    }, w.owner));
    const list = ok(await call(w.app, w.accountant, 'GET', '/api/reports/retention-untagged'));
    expect(list.rows).toEqual(expect.arrayContaining([expect.objectContaining({ projectId: null, partyId: null, heldPaise: 30_000 })]));
    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/retention-untagged')).statusCode).toBe(403);

    const release = await draft(id, [20_000]);
    const refused = (await action(w.accountant, release, 'submit')).json();
    expect(refused.code).toBe('RETENTION_EXCEEDED');
    // ₹300 here, plus any project-only balance left by earlier cases in this file.
    expect(refused.message).toMatch(/₹3\d\d\.00 of retention is recorded without a project or contractor/);
    expect(refused.message).toContain('Reports › Retention to tag');

    // The correction is an ordinary journal voucher through submit, verify and approve.
    const move = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      // No voucher-level project: a line without its own project would take it.
      type: 'journal', date: day, narration: 'Tag opening retention to its contractor',
      lines: [
        { accountId: retention, debitPaise: 20_000 },
        { accountId: retention, projectId: w.projectId, partyId: id, creditPaise: 20_000 },
      ],
    }), 201);
    ok(await action(w.accountant, move.id, 'submit'));
    ok(await action(w.manager, move.id, 'verify'));
    expect(ok(await action(w.owner, move.id, 'approve')).status).toBe('posted');
    const after = ok(await call(w.app, w.accountant, 'GET', '/api/reports/retention-untagged'));
    expect(after.rows.find((r: { projectId: string | null; partyId: string | null }) => !r.projectId && !r.partyId).heldPaise).toBe(10_000);
    ok(await action(w.accountant, release, 'submit'));
  });
});
