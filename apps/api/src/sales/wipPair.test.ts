import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { projects } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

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
