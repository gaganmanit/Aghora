import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import type { Action } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import type { Db, Tx } from '../db/client.js';
import { journalEntries, numberSeries } from '../db/schema/accounting.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { withTx } from '../test/helpers.js';
import { createVoucher } from '../vouchers/service.js';
import {
  assertCanRead,
  getDocType,
  inboxFor,
  registerDocType,
  todayIst,
  transition,
  type DocTypeDef,
} from './workflow.js';

let w: VoucherWorld;
let db: Db;

beforeAll(async () => {
  w = await voucherWorld();
  db = w.db;
});

afterAll(async () => {
  await w.ctx.close();
});

const actor = (u: Signed): Actor => ({ id: u.id, role: u.role });

/** A journal voucher (no attachment needed) created by `by`, Office & Admin -> Bank Charges. */
async function journal(by: Signed, over: { date?: string; lines?: unknown[] } = {}): Promise<string> {
  const v = await withTx(db, (tx) =>
    createVoucher(
      tx,
      {
        type: 'journal',
        date: over.date ?? '2026-12-11',
        narration: 'Reclass',
        lines: (over.lines as never) ?? [
          { accountId: w.A['5850']!, debitPaise: 500 },
          { accountId: w.A['5800']!, creditPaise: 500 },
        ],
      },
      actor(by),
    ),
  );
  return v.id;
}

const run = (u: Signed, id: string, action: Action, comment?: string) =>
  withTx(db, (tx) => transition(tx, 'voucher', id, action, actor(u), comment));

const fail = (u: Signed, id: string, action: Action, comment?: string) =>
  run(u, id, action, comment).then(
    () => undefined,
    (e: unknown) => e,
  );

async function statusOf(id: string) {
  const [row] = await db.select({ status: vouchers.status, docNo: vouchers.docNo }).from(vouchers).where(eq(vouchers.id, id));
  return row!;
}

async function counts(tx: Tx | Db) {
  const n = async (t: typeof journalEntries | typeof approvalActions | typeof auditLog) =>
    (await tx.select({ n: sql<number>`count(*)::int` }).from(t))[0]!.n;
  return {
    entries: await n(journalEntries),
    actions: await n(approvalActions),
    audit: await n(auditLog),
    series: JSON.stringify(await tx.select().from(numberSeries).orderBy(numberSeries.prefix, numberSeries.fy)),
  };
}

describe('registry', () => {
  it('vouchers are registered; unknown doc types are a programming error', () => {
    expect(getDocType('voucher')).toBeDefined();
    expect(() => getDocType('nope' as never)).toThrow(/not registered/);
  });
});

describe('assertCanRead', () => {
  const def = { canRead: () => true } as unknown as DocTypeDef;
  const doc = { id: 'd', status: 'draft' as const, date: '2026-12-11', createdBy: 'u', journalEntryId: null };
  const sup = { id: 's', role: 'supervisor' as const, projectIds: ['p1'] };

  it("supervisors read only documents on their projects; the type's rule applies to everyone", () => {
    expect(() => assertCanRead(def, sup, { ...doc, projectId: 'p1' })).not.toThrow();
    expect(() => assertCanRead(def, sup, { ...doc, projectId: 'p2' })).toThrow(DomainError);
    expect(() => assertCanRead(def, sup, { ...doc, projectId: null })).toThrow(DomainError);
    const closed = { canRead: () => false } as unknown as DocTypeDef;
    expect(() => assertCanRead(closed, { id: 'o', role: 'owner', projectIds: [] }, { ...doc, projectId: null })).toThrow(DomainError);
  });

  it('todayIst rolls over at midnight India time', () => {
    expect(todayIst(new Date('2026-12-11T18:29:59Z'))).toBe('2026-12-11');
    expect(todayIst(new Date('2026-12-11T18:30:00Z'))).toBe('2026-12-12');
  });
});

describe('transition', () => {
  it('records each step in approval_actions and audit_log; approve posts with doc_no = entry number', async () => {
    const id = await journal(w.accountant);
    expect(await run(w.accountant, id, 'submit')).toMatchObject({ from: 'draft', to: 'submitted' });
    expect(await run(w.manager, id, 'verify', 'checked')).toMatchObject({ from: 'submitted', to: 'verified' });
    const res = await run(w.owner, id, 'approve');
    expect(res).toMatchObject({ from: 'verified', to: 'posted', docNo: 'JV/26-27/00001' });

    const [v] = await db.select().from(vouchers).where(eq(vouchers.id, id));
    const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, v!.journalEntryId!));
    expect(v!.docNo).toBe(entry!.entryNo);

    const steps = await db
      .select()
      .from(approvalActions)
      .where(and(eq(approvalActions.docType, 'voucher'), eq(approvalActions.docId, id)))
      .orderBy(approvalActions.at);
    expect(steps.map((s) => [s.action, s.fromStatus, s.toStatus, s.actorId, s.comment])).toEqual([
      ['submit', 'draft', 'submitted', w.accountant.id, null],
      ['verify', 'submitted', 'verified', w.manager.id, 'checked'],
      ['approve', 'verified', 'posted', w.owner.id, null],
    ]);
  });

  it("a manager's document is verified by the owner, not another manager", async () => {
    const id = await journal(w.manager);
    await run(w.manager, id, 'submit');
    expect(await fail(w.manager, id, 'verify')).toMatchObject({ code: 'SELF_VERIFY', status: 403 });
    expect(await fail(w.manager2, id, 'verify')).toMatchObject({ code: 'FORBIDDEN', status: 403 });

    const inbox = await inboxFor(db, { id: w.owner.id, role: 'owner', projectIds: [] });
    expect(inbox.map((d) => d.id)).toContain(id);
    const m2 = await inboxFor(db, { id: w.manager2.id, role: 'manager', projectIds: [] });
    expect(m2.map((d) => d.id)).not.toContain(id);

    await run(w.owner, id, 'verify');
    await run(w.owner, id, 'approve');
    expect((await statusOf(id)).status).toBe('posted');
  });

  it("the inbox leaves out documents the type's read rule hides from the user", async () => {
    const id = await journal(w.accountant);
    await run(w.accountant, id, 'submit');
    const manager = { id: w.manager.id, role: 'manager' as const, projectIds: [] };
    expect((await inboxFor(db, manager)).map((d) => d.id)).toContain(id);

    const def = getDocType('voucher');
    registerDocType('voucher', { ...def, canRead: (user, doc) => !(user.id === w.manager.id && doc.id === id) });
    try {
      expect((await inboxFor(db, manager)).map((d) => d.id)).not.toContain(id);
    } finally {
      registerDocType('voucher', def);
    }
    await run(w.manager, id, 'reject', 'clean up');
  });

  it('owner self-approval is controlled by approval.owner_self_approve', async () => {
    await setSetting(db, 'approval.owner_self_approve', false);
    try {
      const id = await journal(w.owner);
      await run(w.owner, id, 'submit');
      expect(await fail(w.owner, id, 'verify')).toMatchObject({ code: 'SELF_VERIFY' });
      // Not in the owner's own inbox while they cannot act on it.
      expect((await inboxFor(db, { id: w.owner.id, role: 'owner', projectIds: [] })).map((d) => d.id)).not.toContain(id);
      await run(w.manager, id, 'verify');
      expect(await fail(w.owner, id, 'approve')).toMatchObject({ code: 'SELF_APPROVE', status: 403 });
      expect((await inboxFor(db, { id: w.owner.id, role: 'owner', projectIds: [] })).map((d) => d.id)).not.toContain(id);

      await setSetting(db, 'approval.owner_self_approve', true);
      await run(w.owner, id, 'approve');
      expect((await statusOf(id)).status).toBe('posted');
    } finally {
      await setSetting(db, 'approval.owner_self_approve', true);
    }
  });

  it('a posting error at approve rolls back the approval (nothing written, still verified)', async () => {
    // 5100 Materials needs a project: the shape is fine, postEntry refuses it.
    const id = await journal(w.accountant, {
      lines: [
        { accountId: w.A['5100']!, debitPaise: 900 },
        { accountId: w.A['5800']!, creditPaise: 900 },
      ],
    });
    await run(w.accountant, id, 'submit');
    await run(w.manager, id, 'verify');
    await withTx(db, async (tx) => {
      const before = await counts(tx);
      const err = await transition(tx, 'voucher', id, 'approve', actor(w.owner)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DomainError);
      expect(err).toMatchObject({ code: 'PROJECT_REQUIRED', status: 422 });
      expect(await counts(tx)).toEqual(before);
    });
    // And over HTTP the request fails as a whole.
    const res = await call(w.app, w.owner, 'POST', `/api/vouchers/${id}/approve`, {});
    expect(res.statusCode).toBe(422);
    expect(await statusOf(id)).toEqual({ status: 'verified', docNo: null });
  });

  it('a locked period at approve is PERIOD_LOCKED and the voucher stays verified', async () => {
    const id = await journal(w.accountant, { date: '2027-01-15' });
    await run(w.accountant, id, 'submit');
    await run(w.manager, id, 'verify');
    expect((await call(w.app, w.owner, 'POST', '/api/periods/2027-01/lock')).statusCode).toBe(200);
    expect(await fail(w.owner, id, 'approve')).toMatchObject({ code: 'PERIOD_LOCKED' });
    expect((await statusOf(id)).status).toBe('verified');
    expect((await call(w.app, w.owner, 'POST', '/api/periods/2027-01/unlock')).statusCode).toBe(200);
  });

  it('two concurrent approvals of one voucher: one posts, the other is INVALID_TRANSITION', async () => {
    const id = await journal(w.accountant);
    await run(w.accountant, id, 'submit');
    await run(w.manager, id, 'verify');
    const attempt = () =>
      run(w.owner, id, 'approve').then(
        (r) => r.to as string,
        (e: DomainError) => e.code,
      );
    const outcomes = (await Promise.all([attempt(), attempt()])).sort();
    expect(outcomes).toEqual(['INVALID_TRANSITION', 'posted']);
    const entries = await db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.sourceId, id), sql`${journalEntries.reversalOf} is null`));
    expect(entries).toHaveLength(1);
  });

  it('wrong status is 409 INVALID_TRANSITION; reject needs a comment', async () => {
    const id = await journal(w.accountant);
    expect(await fail(w.owner, id, 'approve')).toMatchObject({ code: 'INVALID_TRANSITION', status: 409 });
    expect(await fail(w.owner, id, 'cancel', 'x')).toMatchObject({ code: 'INVALID_TRANSITION', status: 409 });
    await run(w.accountant, id, 'submit');
    expect(await fail(w.manager, id, 'reject', '  ')).toMatchObject({ code: 'COMMENT_REQUIRED', status: 422 });
    await run(w.manager, id, 'verify');
    expect(await fail(w.manager, id, 'reject', 'no')).toMatchObject({ code: 'FORBIDDEN' });
    expect(await run(w.owner, id, 'reject', 'Wrong month')).toMatchObject({ from: 'verified', to: 'draft' });
  });

  it('discard: the creator or the owner drops a draft (cancelled, nothing posted, history kept)', async () => {
    const id = await journal(w.accountant);
    const before = await counts(db);
    expect(await fail(w.manager, id, 'discard')).toMatchObject({ code: 'FORBIDDEN', status: 403 });
    expect(await run(w.accountant, id, 'discard', 'typed twice')).toMatchObject({ from: 'draft', to: 'cancelled' });
    expect(await statusOf(id)).toEqual({ status: 'cancelled', docNo: null });
    const after = await counts(db);
    expect(after.entries).toBe(before.entries);
    expect(after.series).toBe(before.series);
    const [step] = await db
      .select()
      .from(approvalActions)
      .where(and(eq(approvalActions.docId, id), eq(approvalActions.action, 'discard')));
    expect(step).toMatchObject({ fromStatus: 'draft', toStatus: 'cancelled', actorId: w.accountant.id, comment: 'typed twice' });
    // Only drafts: a discarded, submitted or posted document cannot be discarded.
    expect(await fail(w.accountant, id, 'discard')).toMatchObject({ code: 'INVALID_TRANSITION', status: 409 });
    const submitted = await journal(w.accountant);
    await run(w.accountant, submitted, 'submit');
    expect(await fail(w.accountant, submitted, 'discard')).toMatchObject({ code: 'INVALID_TRANSITION' });
    // The owner may discard someone else's draft.
    const other = await journal(w.accountant);
    expect(await run(w.owner, other, 'discard')).toMatchObject({ to: 'cancelled' });
  });

  it('discard runs the type hook onCancelled, as cancel does', async () => {
    const def = getDocType('voucher');
    const seen: string[] = [];
    registerDocType('voucher', { ...def, onCancelled: async (_tx, doc) => void seen.push(doc.id) });
    try {
      const id = await journal(w.accountant);
      await run(w.accountant, id, 'discard');
      const posted = await journal(w.accountant);
      await run(w.accountant, posted, 'submit');
      await run(w.manager, posted, 'verify');
      await run(w.owner, posted, 'approve');
      await run(w.owner, posted, 'cancel', 'wrong ledger');
      expect(seen).toEqual([id, posted]);
    } finally {
      registerDocType('voucher', def);
    }
  });

  it('unknown document is 404 DOC_NOT_FOUND', async () => {
    expect(await fail(w.owner, '00000000-0000-4000-8000-000000000000', 'submit')).toMatchObject({
      code: 'DOC_NOT_FOUND',
      status: 404,
    });
  });
});
