import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Review I-1: site cash (1160) is kept per site. Every voucher line on 1160 names a site, so the
 * supervisor's "Cash at site" is the sum of the 1160 lines of that site. Cash that reached 1160
 * before this rule, with no site, is shown to the office as "not assigned to a site" and moved
 * onto a site by a correcting journal.
 */
let w: BillWorld;
const A: Record<string, string> = {};
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

async function voucher(body: Record<string, unknown>) {
  return go(w.accountant, 'POST', '/api/vouchers', { date: '2026-12-02', narration: 'Site cash', ...body });
}
async function approveVoucher(id: string, withReceipt = false) {
  if (withReceipt) await attachReceipt(w, id);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {}));
}
const siteCash = async (u: Signed) => ok(await go(u, 'GET', `/api/projects/${w.projectId}/site-cash`));

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1160', '5500']) A[code] = (await systemAccount(w.db, code)).id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('site cash is kept per site (I-1)', () => {
  it('a contra into site cash with no site is refused in plain words', async () => {
    const res = await voucher({
      type: 'contra',
      lines: [
        { accountId: A['1160'], debitPaise: 500_000 },
        { accountId: w.A['1110'], creditPaise: 500_000 },
      ],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: 'SITE_CASH_NEEDS_SITE', message: ERROR_MESSAGES.SITE_CASH_NEEDS_SITE });
  });

  it('a payment from or a receipt into site cash with no site is refused', async () => {
    const pay = await voucher({
      type: 'payment',
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 10_000 },
        { accountId: A['1160'], creditPaise: 10_000 },
      ],
    });
    expect(pay.json()).toMatchObject({ code: 'SITE_CASH_NEEDS_SITE' });
    const rec = await voucher({
      type: 'receipt',
      lines: [
        { accountId: A['1160'], debitPaise: 10_000 },
        { accountId: w.A['4200'], creditPaise: 10_000 },
      ],
    });
    expect(rec.json()).toMatchObject({ code: 'SITE_CASH_NEEDS_SITE' });
  });

  it('the posting engine refuses an untagged 1160 line too', async () => {
    await expect(
      w.db.transaction((tx) =>
        postEntry(tx, {
          date: '2026-12-02', prefix: 'CV', sourceType: 'probe', sourceId: randomUUID(), narration: 'probe',
          lines: [
            { accountId: A['1160']!, debitPaise: 1_000 },
            { accountId: w.A['1110']!, creditPaise: 1_000 },
          ],
        }, w.owner),
      ),
    ).rejects.toMatchObject({ code: 'SITE_CASH_NEEDS_SITE' });
  });

  it('a top-up tagged by the voucher header reaches the supervisor, and a spend takes it down', async () => {
    const created = ok(
      await voucher({
        type: 'contra',
        projectId: w.projectId,
        lines: [
          { accountId: A['1160'], debitPaise: 500_000 },
          { accountId: w.A['1110'], creditPaise: 500_000 },
        ],
      }),
      201,
    );
    await approveVoucher(created.id);
    expect((await siteCash(w.supervisor)).cashHeldPaise).toBe(500_000);

    const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-05', kind: 'spend', accountId: A['5500'], amountPaise: 120_000, note: 'Diesel' }), 201);
    ok(await upload(w.app, w.supervisor, { docType: 'site_cash', docId: e.id }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await go(w.supervisor, 'POST', `/api/site-cash/${e.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/site-cash/${e.id}/verify`, {}));
    ok(await go(w.accountant, 'POST', `/api/site-cash/${e.id}/approve`, {}));
    expect((await siteCash(w.supervisor)).cashHeldPaise).toBe(380_000);
  });

  it('a top-up tagged on the 1160 line itself counts for that site only', async () => {
    const created = ok(
      await voucher({
        type: 'contra',
        lines: [
          { accountId: A['1160'], projectId: w.otherProjectId, debitPaise: 70_000 },
          { accountId: w.A['1110'], creditPaise: 70_000 },
        ],
      }),
      201,
    );
    await approveVoucher(created.id);
    expect((await siteCash(w.supervisor)).cashHeldPaise).toBe(380_000);
    expect(ok(await go(w.owner, 'GET', `/api/projects/${w.otherProjectId}/site-cash`)).cashHeldPaise).toBe(70_000);
  });

  it('cash on 1160 from before the rule shows to the office only, and a correcting journal assigns it to a site', async () => {
    // A contra posted before Pass 8 with no site, written as it sits on live.
    await w.db.transaction(async (tx) => {
      const [entry] = await tx
        .insert(journalEntries)
        .values({ entryNo: 'CV/25-26/09999', fy: '25-26', date: '2026-03-10', narration: 'Imprest (old)', sourceType: 'contra_voucher', createdBy: w.owner.id })
        .returning({ id: journalEntries.id });
      await tx.insert(journalLines).values([
        { entryId: entry!.id, accountId: A['1160']!, debitPaise: 30_000 },
        { entryId: entry!.id, accountId: w.A['1110']!, creditPaise: 30_000 },
      ]);
    });

    expect(await siteCash(w.owner)).toMatchObject({ cashHeldPaise: 380_000, unassignedPaise: 30_000 });
    expect(await siteCash(w.accountant)).toMatchObject({ unassignedPaise: 30_000 });
    const sup = await siteCash(w.supervisor);
    expect(sup.cashHeldPaise).toBe(380_000);
    expect(sup).not.toHaveProperty('unassignedPaise');

    // An untagged debit is never allowed, even in a journal of 1160 lines only.
    const wrongWay = await voucher({
      type: 'journal',
      lines: [
        { accountId: A['1160'], debitPaise: 30_000 },
        { accountId: A['1160'], projectId: w.projectId, creditPaise: 30_000 },
      ],
    });
    expect(wrongWay.json()).toMatchObject({ code: 'SITE_CASH_NEEDS_SITE' });
    // An untagged credit is allowed only against other site cash lines that name a site.
    const mixed = await voucher({
      type: 'journal',
      lines: [
        { accountId: w.A['5800'], projectId: w.projectId, debitPaise: 30_000 },
        { accountId: A['1160'], creditPaise: 30_000 },
      ],
    });
    expect(mixed.statusCode).toBe(422);
    // No more than what is unassigned.
    const tooMuch = await voucher({
      type: 'journal',
      lines: [
        { accountId: A['1160'], projectId: w.projectId, debitPaise: 30_001 },
        { accountId: A['1160'], creditPaise: 30_001 },
      ],
    });
    expect(tooMuch.json()).toMatchObject({ code: 'SITE_CASH_ASSIGN_MORE' });

    const fix = ok(
      await voucher({
        type: 'journal',
        narration: 'Site cash not assigned to a site, moved to P-1',
        lines: [
          { accountId: A['1160'], projectId: w.projectId, debitPaise: 30_000 },
          { accountId: A['1160'], creditPaise: 30_000 },
        ],
      }),
      201,
    );
    const posted = await approveVoucher(fix.id);
    expect(posted.status).toBe('posted');
    expect(await siteCash(w.owner)).toMatchObject({ cashHeldPaise: 410_000, unassignedPaise: 0 });
    expect((await siteCash(w.supervisor)).cashHeldPaise).toBe(410_000);
  });
});

describe('assigning unassigned site cash, two at once (re-review N-1)', () => {
  it('two ₹7,000 moves from ₹7,000 unassigned: the second waits for the first, then is refused', async () => {
    // Clear what the earlier tests left unassigned, then leave exactly ₹7,000 with no site.
    await w.db.transaction(async (tx) => {
      const [entry] = await tx
        .insert(journalEntries)
        .values({ entryNo: 'CV/25-26/09998', fy: '25-26', date: '2026-03-11', narration: 'Imprest (old)', sourceType: 'contra_voucher', createdBy: w.owner.id })
        .returning({ id: journalEntries.id });
      await tx.insert(journalLines).values([
        { entryId: entry!.id, accountId: A['1160']!, debitPaise: 700_000 },
        { entryId: entry!.id, accountId: w.A['1110']!, creditPaise: 700_000 },
      ]);
    });
    expect(await siteCash(w.owner)).toMatchObject({ unassignedPaise: 700_000 });

    const move = () => ({
      date: '2026-12-06', prefix: 'JV', sourceType: 'probe', sourceId: randomUUID(), narration: 'Site cash not assigned to a site, moved to P-2',
      lines: [
        { accountId: A['1160']!, projectId: w.otherProjectId, debitPaise: 700_000 },
        { accountId: A['1160']!, creditPaise: 700_000 },
      ],
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let posted!: () => void;
    const postedSignal = new Promise<void>((r) => (posted = r));
    const first = w.db.transaction(async (tx) => {
      const r = await postEntry(tx, move(), w.owner);
      posted();
      await gate; // the first approval has posted but not yet committed
      return r;
    });
    await postedSignal;

    const second = w.db.transaction((tx) => postEntry(tx, move(), w.accountant));
    // Give the second approval time to read the unassigned amount before the first commits.
    await new Promise((r) => setTimeout(r, 300));
    release();

    const [a, b] = await Promise.allSettled([first, second]);
    expect(a.status).toBe('fulfilled');
    expect(b.status).toBe('rejected');
    expect((b as PromiseRejectedResult).reason).toMatchObject({ code: 'SITE_CASH_ASSIGN_MORE' });
    expect(await siteCash(w.owner)).toMatchObject({ unassignedPaise: 0 });
    expect(ok(await go(w.owner, 'GET', `/api/projects/${w.otherProjectId}/site-cash`)).cashHeldPaise).toBe(770_000);
  });
});
