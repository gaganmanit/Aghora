import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TDS_SECTION_393_NOTE } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { clientTds, type ClientTds } from './clientTds.js';
import { signedBooking } from './signedBookingFixture.js';

// Pass 10, 2.4 (research A6): TDS deducted from us by clients, checked against Form 168.
let w: BillWorld;
let b: Awaited<ReturnType<typeof signedBooking>>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);

async function receive(date: string, amountPaise: number, tdsPaise: number) {
  const { voucherId } = ok(
    await go(w.accountant, 'POST', `/api/bookings/${b.id}/receipts`, { kind: 'payment', date, cashBankAccountId: w.A['1110'], amountPaise, tdsPaise, tdsSection: '194C' }),
    201,
  );
  await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
  return voucherId as string;
}
const deductor = (r: ClientTds, partyId: string | null) => r.deductors.find((d) => d.partyId === partyId)!;

beforeAll(async () => {
  w = await billWorld();
  w.A['1180'] = (await systemAccount(w.db, '1180')).id;
  await w.db.update(parties).set({ pan: 'AAACV1234K', phone: '9826000072' }).where(eq(parties.id, w.gstClientId));
  b = await signedBooking(w);
  await receive('2026-12-20', 10_000_000, 500_000);
  await receive('2026-12-22', 10_000_000, 500_000);
  // A TDS entry posted by hand with no client named.
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        date: '2026-12-21',
        narration: 'TDS by a client, party not named (fictional)',
        sourceType: 'journal_voucher',
        sourceId: '00000000-0000-4000-8000-0000000000aa',
        prefix: 'JV',
        lines: [
          { accountId: w.A['1180']!, debitPaise: 120_000 },
          { accountId: w.A['1110']!, creditPaise: 120_000 },
        ],
      },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('TDS deducted from us', () => {
  it('two receipts in a quarter show ten thousand', async () => {
    const r = await clientTds(w.db, { fy: '26-27' });
    const client = deductor(r, w.gstClientId);
    expect(client).toMatchObject({ name: 'Verma Developers', pan: 'AAACV1234K', deductedPaise: 1_000_000, unmatchedPaise: 1_000_000 });
    const q3 = client.quarters.find((q) => q.quarter === '2026-Q3')!;
    expect(q3).toMatchObject({ label: 'Oct to Dec 2026 (Q3)', deductedPaise: 1_000_000 });
    expect(q3.lines).toHaveLength(2);
    expect(q3.lines[0]).toMatchObject({ amountPaise: 500_000, bookingNo: b.bookingNo, section: '194C', seen: null, unmatchedPaise: 500_000 });
    expect(q3.lines[0]!.sectionLabel).toContain(TDS_SECTION_393_NOTE);
    expect(q3.lines[0]!.voucherNo).toMatch(/^RV\//);
    expect(q3.shareText).toBe(
      'Dear Verma Developers, please send the TDS certificate (Form 16A, may now be Form 131 under the Income-tax Act 2025; CA to confirm) for ₹10,000 deducted in Oct to Dec 2026 (Q3). – Aghora Buildcon',
    );
  });

  it('marking one leaves the other unmatched', async () => {
    const r = await clientTds(w.db, { fy: '26-27' });
    const [first] = deductor(r, w.gstClientId).quarters[0]!.lines;
    const marked = ok(await go(w.accountant, 'POST', `/api/client-tds/${first!.journalLineId}/seen`, { seenOn: '2026-12-23', seenPaise: 500_000, note: 'In Form 168 (fictional)' }));
    const client = deductor(marked, w.gstClientId);
    expect(client).toMatchObject({ seenPaise: 500_000, unmatchedPaise: 500_000 });
    expect(client.quarters[0]!.lines[0]).toMatchObject({ seen: { seenOn: '2026-12-23', seenPaise: 500_000, note: 'In Form 168 (fictional)' }, unmatchedPaise: 0 });
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entity, 'client_tds_checks'));
    expect(audit).toHaveLength(1);
    // Marking again (a retry, or a corrected amount) changes the one check.
    ok(await go(w.accountant, 'POST', `/api/client-tds/${first!.journalLineId}/seen`, { seenOn: '2026-12-23', seenPaise: 400_000 }));
    expect(deductor(await clientTds(w.db, { fy: '26-27' }), w.gstClientId).unmatchedPaise).toBe(600_000);
  });

  it('list total equals the 1180 balance', async () => {
    const r = ok(await go(w.manager, 'GET', '/api/client-tds?fy=26-27'));
    expect(r.ledgerPaise).toBe(1_120_000);
    expect(r.totalPaise).toBe(r.ledgerPaise);
    expect(deductor(r, null)).toMatchObject({ name: 'No deductor named', deductedPaise: 120_000 });
    expect(r.note).toBe(`Form 168 (earlier 26AS). ${TDS_SECTION_393_NOTE}.`);
  });

  it('seen more than deducted is refused', async () => {
    const r = await clientTds(w.db, { fy: '26-27' });
    const line = deductor(r, w.gstClientId).quarters[0]!.lines[1]!;
    fails(await go(w.accountant, 'POST', `/api/client-tds/${line.journalLineId}/seen`, { seenOn: '2026-12-23', seenPaise: 500_001 }), 422, 'SEEN_MORE_THAN_DEDUCTED');
    fails(await go(w.accountant, 'POST', `/api/client-tds/${line.journalLineId}/seen`, { seenOn: '2099-01-01', seenPaise: 100 }), 422, 'DATE_IN_FUTURE');
    fails(await go(w.accountant, 'POST', `/api/client-tds/${w.A['1180']}/seen`, { seenOn: '2026-12-23', seenPaise: 100 }), 404, 'NOT_FOUND');
  });

  it('supervisor cannot read it', async () => {
    fails(await go(w.supervisor, 'GET', '/api/client-tds?fy=26-27'), 403, 'FORBIDDEN');
    const r = await clientTds(w.db, { fy: '26-27' });
    const line = deductor(r, w.gstClientId).quarters[0]!.lines[1]!;
    fails(await go(w.supervisor, 'POST', `/api/client-tds/${line.journalLineId}/seen`, { seenOn: '2026-12-23', seenPaise: 100 }), 403, 'FORBIDDEN');
    fails(await go(w.manager, 'POST', `/api/client-tds/${line.journalLineId}/seen`, { seenOn: '2026-12-23', seenPaise: 100 }), 403, 'FORBIDDEN');
  });

  it('a cancelled receipt drops out of the list and the ledger alike', async () => {
    const v = await receive('2026-12-23', 5_000_000, 200_000);
    const before = await clientTds(w.db, { fy: '26-27' });
    expect(before.ledgerPaise).toBe(1_320_000);
    ok(await go(w.owner, 'POST', `/api/vouchers/${v}/cancel`, { comment: 'Cheque bounced (fictional)' }));
    const after = await clientTds(w.db, { fy: '26-27' });
    expect(after.ledgerPaise).toBe(1_120_000);
    expect(after.totalPaise).toBe(after.ledgerPaise);
    expect(deductor(after, w.gstClientId).quarters[0]!.lines).toHaveLength(2);
  });
});
