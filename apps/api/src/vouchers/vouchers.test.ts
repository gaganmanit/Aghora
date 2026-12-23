import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;

beforeAll(async () => {
  w = await voucherWorld();
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  call(w.app, user, method, url, payload);

/** Cash paid to the vendor. */
const payment = (amount = 50_000, over: Record<string, unknown> = {}) => ({
  type: 'payment',
  date: '2026-12-11',
  narration: 'Cement advance',
  lines: [
    { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount },
    { accountId: w.A['1110'], creditPaise: amount },
  ],
  ...over,
});

async function create(body: Record<string, unknown>, user: Signed = w.accountant): Promise<string> {
  const res = await go(user, 'POST', '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

async function act(user: Signed, id: string, action: string, body: Record<string, unknown> = {}) {
  return go(user, 'POST', `/api/vouchers/${id}/${action}`, body);
}

async function expectOk(res: { statusCode: number; body: string }) {
  expect(res.statusCode, res.body).toBe(200);
}

/** A payment voucher taken all the way to posted. */
async function postedPayment(amount = 10_000): Promise<string> {
  const id = await create(payment(amount));
  await attachReceipt(w, id);
  await expectOk(await act(w.accountant, id, 'submit'));
  await expectOk(await act(w.manager, id, 'verify'));
  await expectOk(await act(w.owner, id, 'approve'));
  return id;
}

describe('voucher happy path', () => {
  it('accountant -> manager -> owner posts PV/26-27/00001 and the cash ledger shows it', async () => {
    const id = await create(payment(50_000));
    const draft = (await go(w.accountant, 'GET', `/api/vouchers/${id}`)).json();
    expect(draft).toMatchObject({ type: 'payment', status: 'draft', docNo: null, journalEntryId: null, amountPaise: 50_000 });
    expect(draft.lines).toHaveLength(2);

    await attachReceipt(w, id);
    expect((await act(w.accountant, id, 'submit')).json()).toMatchObject({ status: 'submitted' });
    expect((await act(w.manager, id, 'verify')).json()).toMatchObject({ status: 'verified' });
    const approved = await act(w.owner, id, 'approve', { comment: 'ok' });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ status: 'posted', docNo: 'PV/26-27/00001' });

    const entryId = approved.json().journalEntryId;
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, entryId));
    expect(entry).toMatchObject({ entryNo: 'PV/26-27/00001', date: '2026-12-11', sourceType: 'payment_voucher', sourceId: id });

    const cashLedger = await w.db
      .select({ entryNo: journalEntries.entryNo, credit: journalLines.creditPaise })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(eq(journalLines.accountId, w.A['1110']!));
    expect(cashLedger).toContainEqual({ entryNo: 'PV/26-27/00001', credit: 50_000 });

    const history = (await go(w.owner, 'GET', `/api/vouchers/${id}`)).json().history;
    expect(history.map((h: { action: string; toStatus: string }) => [h.action, h.toStatus])).toEqual([
      ['submit', 'submitted'],
      ['verify', 'verified'],
      ['approve', 'posted'],
    ]);
    const audits = await w.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'vouchers'), eq(auditLog.entityId, id)))
      .orderBy(auditLog.id);
    expect(audits.map((a) => a.action)).toEqual(['create', 'submit', 'verify', 'approve']);
  });

  it('prefixes follow the voucher type (RV receipt, CV contra, JV journal)', async () => {
    await setSetting(w.db, 'approval.owner_self_approve', true);
    const take = async (body: Record<string, unknown>, attach: boolean) => {
      const id = await create(body, w.owner);
      if (attach) await attachReceipt(w, id, w.owner);
      await expectOk(await act(w.owner, id, 'submit'));
      await expectOk(await act(w.manager, id, 'verify'));
      const res = await act(w.owner, id, 'approve');
      expect(res.statusCode, res.body).toBe(200);
      return res.json().docNo as string;
    };
    const receipt = await take(
      {
        type: 'receipt',
        date: '2026-12-12',
        narration: 'Running bill 1',
        lines: [
          { accountId: w.A['1110'], debitPaise: 70_000 },
          { accountId: w.A['1130'], partyId: w.clientId, creditPaise: 70_000 },
        ],
      },
      true,
    );
    const contra = await take(
      {
        type: 'contra',
        date: '2026-12-12',
        narration: 'Imprest to site',
        lines: [
          { accountId: w.A['1160'], projectId: w.projectId, debitPaise: 5_000 },
          { accountId: w.A['1110'], creditPaise: 5_000 },
        ],
      },
      false,
    );
    const journal = await take(
      {
        type: 'journal',
        date: '2026-12-12',
        narration: 'Reclass',
        lines: [
          { accountId: w.A['5850'], debitPaise: 100 },
          { accountId: w.A['5800'], creditPaise: 100 },
        ],
      },
      false,
    );
    expect([receipt, contra, journal]).toEqual(['RV/26-27/00001', 'CV/26-27/00001', 'JV/26-27/00001']);
  });
});

describe('voucher shape', () => {
  const shapeError = async (body: Record<string, unknown>) => {
    const res = await go(w.accountant, 'POST', '/api/vouchers', body);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('VOUCHER_SHAPE');
  };

  it('payment with two cash/bank credits is VOUCHER_SHAPE', async () => {
    await shapeError({
      ...payment(),
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 3_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
        { accountId: w.A['1160'], creditPaise: 2_000 },
      ],
    });
  });

  it('payment without a cash/bank credit, receipt without a cash/bank debit', async () => {
    await shapeError({
      ...payment(),
      lines: [
        { accountId: w.A['5800'], debitPaise: 1_000 },
        { accountId: w.A['2110'], partyId: w.vendorId, creditPaise: 1_000 },
      ],
    });
    await shapeError({
      type: 'receipt',
      date: '2026-12-11',
      narration: 'x',
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
      ],
    });
  });

  it('contra must be all cash/bank; journal must have none', async () => {
    await shapeError({
      type: 'contra',
      date: '2026-12-11',
      narration: 'x',
      lines: [
        { accountId: w.A['5800'], debitPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
      ],
    });
    await shapeError({
      type: 'journal',
      date: '2026-12-11',
      narration: 'x',
      lines: [
        { accountId: w.A['5800'], debitPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
      ],
    });
  });

  it('unbalanced or one-line vouchers are 400 VALIDATION; unknown accounts 422 UNKNOWN_REFERENCE', async () => {
    const unbalanced = await go(w.accountant, 'POST', '/api/vouchers', {
      ...payment(),
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 999 },
      ],
    });
    expect(unbalanced.statusCode).toBe(400);
    expect(unbalanced.json().code).toBe('VALIDATION');
    const both = await go(w.accountant, 'POST', '/api/vouchers', {
      ...payment(),
      lines: [
        { accountId: w.A['2110'], debitPaise: 1_000, creditPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
      ],
    });
    expect(both.statusCode).toBe(400);
    const unknown = await go(w.accountant, 'POST', '/api/vouchers', {
      ...payment(),
      lines: [
        { accountId: '00000000-0000-4000-8000-000000000000', debitPaise: 1_000 },
        { accountId: w.A['1110'], creditPaise: 1_000 },
      ],
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().code).toBe('UNKNOWN_REFERENCE');
  });

  it('PATCH re-checks the shape of the merged voucher', async () => {
    const id = await create(payment());
    const res = await go(w.accountant, 'PATCH', `/api/vouchers/${id}`, { type: 'journal' });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('VOUCHER_SHAPE');
  });
});

describe('submit rules', () => {
  it('payment and receipt need an attachment before submit (ATTACHMENT_REQUIRED)', async () => {
    const id = await create(payment());
    const res = await act(w.accountant, id, 'submit');
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('ATTACHMENT_REQUIRED');
    expect((await go(w.accountant, 'GET', `/api/vouchers/${id}`)).json().status).toBe('draft');
    await attachReceipt(w, id);
    await expectOk(await act(w.accountant, id, 'submit'));
  });

  it('only the creator may submit', async () => {
    const id = await create(payment());
    await attachReceipt(w, id);
    const res = await act(w.owner, id, 'submit');
    expect(res.statusCode).toBe(403);
  });
});

describe('editing', () => {
  it('a draft can be edited by its creator; lines are replaced', async () => {
    const id = await create(payment(1_000));
    const res = await go(w.accountant, 'PATCH', `/api/vouchers/${id}`, {
      narration: 'Corrected',
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 1_200, narration: 'Bill 44' },
        { accountId: w.A['1110'], creditPaise: 1_200 },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ narration: 'Corrected', amountPaise: 1_200 });
    expect(res.json().lines).toHaveLength(2);
    expect(res.json().lines[0]).toMatchObject({ debitPaise: 1_200, narration: 'Bill 44' });
    const other = await go(w.owner, 'PATCH', `/api/vouchers/${id}`, { narration: 'Mine now' });
    expect(other.statusCode).toBe(403);
  });

  it('PATCH after approval is 409 NOT_EDITABLE (and while submitted)', async () => {
    const id = await postedPayment();
    const res = await go(w.accountant, 'PATCH', `/api/vouchers/${id}`, { narration: 'changed' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('NOT_EDITABLE');

    const pending = await create(payment());
    await attachReceipt(w, pending);
    await expectOk(await act(w.accountant, pending, 'submit'));
    expect((await go(w.accountant, 'PATCH', `/api/vouchers/${pending}`, { narration: 'x' })).statusCode).toBe(409);
  });
});

describe('maker-checker over HTTP', () => {
  it('accountant verifying own voucher is 403 SELF_VERIFY', async () => {
    const id = await create(payment());
    await attachReceipt(w, id);
    await expectOk(await act(w.accountant, id, 'submit'));
    const res = await act(w.accountant, id, 'verify');
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('SELF_VERIFY');
  });

  it('manager approving is 403', async () => {
    const id = await create(payment());
    await attachReceipt(w, id);
    await expectOk(await act(w.accountant, id, 'submit'));
    await expectOk(await act(w.manager, id, 'verify'));
    const res = await act(w.manager, id, 'approve');
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it('reject returns to draft with the comment in approval_actions', async () => {
    const id = await create(payment());
    await attachReceipt(w, id);
    await expectOk(await act(w.accountant, id, 'submit'));
    const noComment = await act(w.manager, id, 'reject');
    expect(noComment.statusCode).toBe(422);
    expect(noComment.json().code).toBe('COMMENT_REQUIRED');
    const res = await act(w.manager, id, 'reject', { comment: 'Wrong vendor' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('draft');
    const [row] = await w.db
      .select()
      .from(approvalActions)
      .where(and(eq(approvalActions.docId, id), eq(approvalActions.action, 'reject')));
    expect(row).toMatchObject({ docType: 'voucher', fromStatus: 'submitted', toStatus: 'draft', comment: 'Wrong vendor', actorId: w.manager.id });
    // Back in draft, the creator can fix it again.
    await expectOk(await go(w.accountant, 'PATCH', `/api/vouchers/${id}`, { narration: 'Right vendor' }));
  });

  it('unknown voucher is 404; unknown action is 400', async () => {
    expect((await act(w.owner, '00000000-0000-4000-8000-000000000000', 'submit')).statusCode).toBe(404);
    const id = await create(payment());
    expect((await act(w.owner, id, 'explode')).statusCode).toBe(400);
  });
});

describe('cancel', () => {
  it('owner cancels a posted voucher: reversal entry, status cancelled, reason required', async () => {
    const id = await postedPayment(7_000);
    const posted = (await go(w.owner, 'GET', `/api/vouchers/${id}`)).json();

    expect((await act(w.manager, id, 'cancel', { comment: 'dup' })).statusCode).toBe(403);
    const noReason = await act(w.owner, id, 'cancel');
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().code).toBe('REASON_REQUIRED');
    const early = await act(w.owner, id, 'cancel', { comment: 'dup', date: '2026-12-10' });
    expect(early.statusCode).toBe(422);
    expect(early.json().code).toBe('BAD_DATE');

    const res = await act(w.owner, id, 'cancel', { comment: 'Paid twice', date: '2026-12-15' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'cancelled', docNo: posted.docNo, journalEntryId: posted.journalEntryId });

    const [reversal] = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, posted.journalEntryId));
    expect(reversal).toMatchObject({ date: '2026-12-15', narration: `Reversal of ${posted.docNo}: Paid twice` });
    expect(reversal!.entryNo).toMatch(/^REV\/26-27\/\d{5}$/);
    const net = await w.db
      .select({ n: sql<number>`sum(${journalLines.debitPaise} - ${journalLines.creditPaise})::int` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalEntries.sourceId, id), eq(journalLines.accountId, w.A['1110']!)));
    expect(net[0]!.n).toBe(0);

    const again = await act(w.owner, id, 'cancel', { comment: 'again' });
    expect(again.statusCode).toBe(409);
  });
});

describe('listing and access', () => {
  it('GET /api/vouchers filters by status and type', async () => {
    const res = await go(w.manager, 'GET', '/api/vouchers?status=posted&type=payment');
    expect(res.statusCode).toBe(200);
    const rows = res.json() as Array<{ status: string; type: string; amountPaise: number }>;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toMatchObject({ status: 'posted', type: 'payment' });
    expect(rows.every((r) => r.amountPaise > 0)).toBe(true);
    expect((await go(w.manager, 'GET', '/api/vouchers?status=bogus')).statusCode).toBe(400);
  });

  it('supervisors cannot read or act on vouchers', async () => {
    const id = await create(payment());
    expect((await go(w.supervisor, 'GET', '/api/vouchers')).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', `/api/vouchers/${id}`)).statusCode).toBe(403);
    expect((await act(w.supervisor, id, 'verify')).statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', '/api/vouchers', payment())).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', '/api/approvals/inbox')).statusCode).toBe(403);
  });

  it('managers cannot create vouchers (no vouchers.create)', async () => {
    expect((await go(w.manager, 'POST', '/api/vouchers', payment())).statusCode).toBe(403);
  });
});

describe('inbox', () => {
  it('manager sees submitted vouchers only; owner sees verified ones', async () => {
    const submitted = await create(payment(1_111));
    await attachReceipt(w, submitted);
    await expectOk(await act(w.accountant, submitted, 'submit'));
    const verified = await create(payment(2_222));
    await attachReceipt(w, verified);
    await expectOk(await act(w.accountant, verified, 'submit'));
    await expectOk(await act(w.manager, verified, 'verify'));
    const draft = await create(payment(3_333));

    const mgr = (await go(w.manager, 'GET', '/api/approvals/inbox')).json() as Array<Record<string, unknown>>;
    expect(mgr.every((d) => d.status === 'submitted')).toBe(true);
    const mgrIds = mgr.map((d) => d.id);
    expect(mgrIds).toContain(submitted);
    expect(mgrIds).not.toContain(verified);
    expect(mgrIds).not.toContain(draft);
    expect(mgr.find((d) => d.id === submitted)).toMatchObject({
      docType: 'voucher',
      status: 'submitted',
      date: '2026-12-11',
      amountPaise: 1_111,
      narration: 'Cement advance',
      projectId: null,
      createdBy: w.accountant.id,
    });

    const own = (await go(w.owner, 'GET', '/api/approvals/inbox')).json() as Array<Record<string, unknown>>;
    const ownIds = own.map((d) => d.id);
    expect(ownIds).toContain(verified);
    expect(ownIds).not.toContain(submitted);

    expect((await go(w.accountant, 'GET', '/api/approvals/inbox')).json()).toEqual([]);
  });

  it('with no active manager, the owner sees every submitted voucher they may verify', async () => {
    const byAccountant = await create(payment(4_444));
    await attachReceipt(w, byAccountant);
    await expectOk(await act(w.accountant, byAccountant, 'submit'));
    const byOwner = await create(payment(5_555), w.owner);
    await attachReceipt(w, byOwner, w.owner);
    await expectOk(await act(w.owner, byOwner, 'submit'));

    const managerIds = [w.manager.id, w.manager2.id];
    const inboxIds = async () =>
      ((await go(w.owner, 'GET', '/api/approvals/inbox')).json() as Array<{ id: string }>).map((d) => d.id);

    // With a manager, both wait for the manager's verification first.
    expect(await inboxIds()).not.toContain(byAccountant);
    expect(await inboxIds()).not.toContain(byOwner);

    await w.db.update(users).set({ active: false }).where(inArray(users.id, managerIds));
    try {
      const ids = await inboxIds();
      expect(ids).toContain(byAccountant);
      expect(ids).toContain(byOwner);

      // The owner can take one straight from the inbox to posted.
      await expectOk(await act(w.owner, byAccountant, 'verify'));
      expect(await inboxIds()).toContain(byAccountant); // now verified, waiting for approval
      expect((await act(w.owner, byAccountant, 'approve')).json()).toMatchObject({ status: 'posted' });
      expect(await inboxIds()).not.toContain(byAccountant);

      // Without owner self-approval, the owner's own submission is not theirs to verify.
      await setSetting(w.db, 'approval.owner_self_approve', false);
      try {
        expect(await inboxIds()).not.toContain(byOwner);
      } finally {
        await setSetting(w.db, 'approval.owner_self_approve', true);
      }
    } finally {
      await w.db.update(users).set({ active: true }).where(inArray(users.id, managerIds));
    }
    expect(await inboxIds()).not.toContain(byOwner);
  });
});

describe('line projects', () => {
  it('a line without its own project takes the voucher project when posted', async () => {
    const id = await create(
      {
        type: 'journal',
        date: '2026-12-13',
        narration: 'Cement moved to site',
        projectId: w.projectId,
        lines: [
          { accountId: w.A['5100'], debitPaise: 2_500 },
          { accountId: w.A['5800'], creditPaise: 2_500 },
        ],
      },
      w.accountant,
    );
    await expectOk(await act(w.accountant, id, 'submit'));
    await expectOk(await act(w.manager, id, 'verify'));
    const res = await act(w.owner, id, 'approve');
    expect(res.statusCode, res.body).toBe(200);
    const lines = await w.db
      .select({ accountId: journalLines.accountId, projectId: journalLines.projectId })
      .from(journalLines)
      .where(eq(journalLines.entryId, res.json().journalEntryId));
    expect(lines).toContainEqual({ accountId: w.A['5100'], projectId: w.projectId });
    expect(lines).toContainEqual({ accountId: w.A['5800'], projectId: w.projectId });
  });
});
