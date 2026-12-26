import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type Actor } from '../accounting/posting.js';
import { transition } from '../approvals/workflow.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { backendPid, waitForBlocked } from '../test/locks.js';
import { projects } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import type { Tx } from '../db/client.js';

/**
 * Pass 10 review I-4: the 31 March work-in-progress journal and its 1 April reversal stand or fall
 * together. The reversal posts only after its journal; discarding or cancelling the journal takes
 * the reversal with it; the reversal of a posted journal cannot go on its own; and a new pair can
 * be made once the old one is cancelled. Worked for 25-26, so both dates are in the past.
 */
let w: BillWorld;
let A: Record<string, string>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const step = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) => go(user, 'POST', `/api/vouchers/${id}/${action}`, body);
const status = async (id: string) => ok(await go(w.accountant, 'GET', `/api/vouchers/${id}`)).status as string;
const toApproval = async (id: string) => {
  ok(await step(w.accountant, id, 'submit'));
  ok(await step(w.manager, id, 'verify'));
};

/** A booked turnkey booking with ₹18,00,000 of cost to 31 March 2026, so 25-26 has work in progress. */
async function booking() {
  const code = 'WIPP-' + randomUUID().slice(0, 6);
  const [p] = await w.db.insert(projects).values({ code, name: 'Fictional villa', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning();
  const [b] = await w.db
    .insert(bookings)
    .values({
      bookingNo: 'BK/WIPP/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: p!.id, clientPartyId: w.gstClientId,
      bookingDate: '2025-12-01', agreementDate: '2025-12-01', agreementValuePaise: 400_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
    })
    .returning();
  await w.db.insert(bookingStages).values([
    { bookingId: b!.id, lineNo: 1, name: 'Slab', bps: 5000, amountPaise: 200_000_000 },
    { bookingId: b!.id, lineNo: 2, name: 'Handover', bps: 5000, amountPaise: 200_000_000 },
  ]);
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      { date: '2026-03-15', narration: 'Materials (fictional)', sourceType: 'journal_voucher', sourceId: randomUUID(), prefix: 'JV', lines: [{ accountId: A['5100']!, projectId: p!.id, debitPaise: 180_000_000 }, { accountId: A['2110']!, partyId: w.contractorId, creditPaise: 180_000_000 }] },
      { id: w.owner.id, role: 'owner' },
    ),
  );
  return b!.id;
}
async function pair(bookingId: string) {
  const made = ok(await go(w.accountant, 'POST', `/api/wip/25-26/${bookingId}/journal`, { toFinishPaise: 140_000_000 }), 201);
  expect(made.journal).toMatchObject({ status: 'draft', reversalStatus: 'draft' });
  return { main: made.journal.voucherId as string, rev: made.journal.reversalVoucherId as string };
}

beforeAll(async () => {
  w = await billWorld();
  A = { ...w.A } as Record<string, string>;
  for (const code of ['5100', '2110']) A[code] = (await systemAccount(w.db, code)).id;
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('review I-4: the work-in-progress pair', () => {
  it("the reviewer's case: the 31 March journal discarded, the reversal goes with it and cannot be approved; a new pair can be made", async () => {
    const b = await booking();
    const { main, rev } = await pair(b);
    await toApproval(rev);
    ok(await step(w.owner, main, 'discard'));
    expect(await status(main)).toBe('cancelled');
    expect(await status(rev)).toBe('cancelled');
    fails(await step(w.owner, rev, 'approve'), 409, 'INVALID_TRANSITION');
    const again = await pair(b);
    expect(again.main).not.toBe(main);
  });

  it('the reversal waits for its 31 March journal to post', async () => {
    const b = await booking();
    const { main, rev } = await pair(b);
    await toApproval(rev);
    fails(await step(w.owner, rev, 'approve'), 422, 'WIP_MAIN_FIRST');
    await toApproval(main);
    ok(await step(w.owner, main, 'approve'));
    ok(await step(w.owner, rev, 'approve'));
    expect([await status(main), await status(rev)]).toEqual(['posted', 'posted']);
    // While the pair stands, a new one is refused.
    fails(await go(w.accountant, 'POST', `/api/wip/25-26/${b}/journal`, { toFinishPaise: 100_000_000 }), 409, 'WIP_JOURNAL_EXISTS');

    // The reversal of a posted journal cannot be cancelled on its own; cancelling the journal reverses both.
    fails(await step(w.owner, rev, 'cancel', { comment: 'CA asked to drop it' }), 409, 'WIP_PAIR_POSTED');
    ok(await step(w.owner, main, 'cancel', { comment: 'CA asked to drop it' }));
    expect([await status(main), await status(rev)]).toEqual(['cancelled', 'cancelled']);
    // Re-making the pair after both are cancelled works.
    await pair(b);
  });

  it('a waiting reversal of a posted journal cannot be discarded', async () => {
    const b = await booking();
    const { main, rev } = await pair(b);
    await toApproval(main);
    ok(await step(w.owner, main, 'approve'));
    fails(await step(w.accountant, rev, 'discard'), 409, 'WIP_PAIR_POSTED');
    expect(await status(rev)).toBe('draft');
  });

  it('discarding the reversal while its journal waits discards the journal too', async () => {
    const b = await booking();
    const { main, rev } = await pair(b);
    await toApproval(main);
    ok(await step(w.accountant, rev, 'discard'));
    expect([await status(main), await status(rev)]).toEqual(['cancelled', 'cancelled']);
    fails(await step(w.owner, main, 'approve'), 409, 'INVALID_TRANSITION');
    await pair(b);
  });
});

/**
 * Review N-1: the owner approves the 1 April reversal in one transaction while the 31 March journal
 * is cancelled in another. The pair is always locked journal first, then reversal, so the two
 * queue instead of splitting the pair, and they cannot deadlock.
 */
describe('review N-1: approve and cancel of the pair at the same time', () => {
  const owner = (): Actor => ({ id: w.owner.id, role: 'owner' });
  /** Runs `work` in its own transaction and holds it open until `release()`; `ready` resolves once `work` is done. */
  function held(work: (tx: Tx) => Promise<unknown>) {
    let entered!: (pid: number) => void, release!: () => void;
    const ready = new Promise<number>((r) => { entered = r; });
    const hold = new Promise<void>((r) => { release = r; });
    const done = w.db.transaction(async (tx) => {
      const pid = await backendPid(tx);
      await work(tx);
      entered(pid);
      await hold;
    });
    return { ready, release, done };
  }
  const run = (id: string, action: 'approve' | 'cancel', comment?: string) =>
    w.db.transaction((tx) => transition(tx, 'voucher', id, action, owner(), comment)).then(
      () => 'ok',
      (e: unknown) => (e instanceof DomainError ? e.code : `error: ${(e as { code?: string }).code ?? String(e)}`),
    );
  /** A pair with the 31 March journal posted and the reversal verified, waiting for the owner. */
  async function waitingReversal() {
    const { main, rev } = await pair(await booking());
    await toApproval(main);
    ok(await step(w.owner, main, 'approve'));
    await toApproval(rev);
    return { main, rev };
  }

  it("the reviewer's case: the reversal is approved while the journal is cancelled; both end cancelled", async () => {
    const { main, rev } = await waitingReversal();
    const approving = held((tx) => transition(tx, 'voucher', rev, 'approve', owner()));
    const holder = await approving.ready;
    const cancelling = run(main, 'cancel', 'CA asked to drop it');
    try {
      await waitForBlocked(w.db, { by: holder, what: 'the cancel of the 31 March journal' });
    } finally {
      approving.release();
      await approving.done;
    }
    expect(await cancelling).toBe('ok');
    // Never the split pair (journal cancelled, reversal posted): the reversal was reversed too.
    expect([await status(main), await status(rev)]).toEqual(['cancelled', 'cancelled']);
    const [r] = await w.db.select({ entry: vouchers.journalEntryId }).from(vouchers).where(eq(vouchers.id, rev));
    expect(r!.entry).not.toBeNull();
  });

  it('the cancel first: the approve waits for it, then finds the reversal cancelled', async () => {
    const { main, rev } = await waitingReversal();
    const cancelling = held((tx) => transition(tx, 'voucher', main, 'cancel', owner(), 'CA asked to drop it'));
    const holder = await cancelling.ready;
    const approving = run(rev, 'approve');
    try {
      await waitForBlocked(w.db, { by: holder, what: 'the approve of the 1 April reversal' });
    } finally {
      cancelling.release();
      await cancelling.done;
    }
    expect(await approving).toBe('INVALID_TRANSITION');
    expect([await status(main), await status(rev)]).toEqual(['cancelled', 'cancelled']);
  });

  it('no deadlock: an approve of the reversal queued behind a cancel of the journal', async () => {
    const { main, rev } = await waitingReversal();
    // A third session holds the 31 March journal so both requests queue on it: the cancel first.
    const blocker = held((tx) => tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.id, main)).for('update'));
    const holder = await blocker.ready;
    let cancelling: Promise<string> | undefined, approving: Promise<string> | undefined;
    try {
      cancelling = run(main, 'cancel', 'CA asked to drop it');
      await waitForBlocked(w.db, { by: holder, what: 'the cancel' });
      // Locking the reversal before its journal would hold the reversal here while the cancel needs it.
      approving = run(rev, 'approve');
      await waitForBlocked(w.db, { count: 2, what: 'the approve' });
    } finally {
      blocker.release();
      await blocker.done;
    }
    expect([await cancelling, await approving]).toEqual(['ok', 'INVALID_TRANSITION']);
    expect([await status(main), await status(rev)]).toEqual(['cancelled', 'cancelled']);
  });
});
