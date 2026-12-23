import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bookingReceipts, bookings } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, entryLines, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 7, 2.6 (research B3): TDS the client deducted (194-IA on property, 194C on works).
let w: VoucherWorld;
let bookingId: string;
const date = '2026-12-20';
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const receive = (body: object) => call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date, cashBankAccountId: w.A['1110'], ...body });
const received = async () => ok(await call(w.app, w.accountant, 'GET', `/api/bookings/${bookingId}`)).money.receivedPaise as number;
async function post(voucherId: string) {
  await attachReceipt(w, voucherId);
  ok(await call(w.app, w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
  const [v] = await w.db.select().from(vouchers).where(eq(vouchers.id, voucherId));
  return entryLines(w.db, v!.journalEntryId!);
}

beforeAll(async () => {
  w = await voucherWorld();
  // These receipts land in Cash in Hand for amounts above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID(), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.clientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 6_000_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
});
afterAll(async () => { await w?.ctx.close(); });

it('1% TDS on a 50 lakh payment', async () => {
  const before = await received();
  const { voucherId } = ok(await receive({ amountPaise: 500_000_000, tdsPaise: 5_000_000, tdsSection: '194-IA' }), 201);
  const [row] = await w.db.select().from(bookingReceipts).where(eq(bookingReceipts.voucherId, voucherId));
  expect(row).toMatchObject({ amountPaise: 500_000_000, tdsPaise: 5_000_000, tdsSection: '194-IA' });
  const lines = await post(voucherId);
  expect(lines.map(({ code, debit, credit }) => ({ code, debit, credit }))).toEqual([
    { code: '1110', debit: 495_000_000, credit: 0 },
    { code: '1130', debit: 0, credit: 500_000_000 },
    { code: '1180', debit: 5_000_000, credit: 0 },
  ]);
  expect(lines.find((l) => l.code === '1130')!.partyId).toBe(w.clientId);
  expect(lines.find((l) => l.code === '1180')!.partyId).toBe(w.clientId);
  expect(await received()).toBe(before + 500_000_000);
});

it('TDS equal to the amount is refused', async () => {
  const res = await receive({ amountPaise: 1_000_000, tdsPaise: 1_000_000, tdsSection: '194C' });
  expect(res.statusCode, res.body).toBe(422);
  expect(res.json()).toEqual({ code: 'TDS_TOO_HIGH', message: 'The TDS must be less than the amount received.' });
  const noSection = await receive({ amountPaise: 1_000_000, tdsPaise: 10_000 });
  expect(noSection.statusCode, noSection.body).toBe(422);
  expect(noSection.json().code).toBe('TDS_SECTION_REQUIRED');
});

it('no TDS posts as before', async () => {
  const { voucherId } = ok(await receive({ amountPaise: 2_000_000 }), 201);
  const lines = await post(voucherId);
  expect(lines.map(({ code, debit, credit }) => ({ code, debit, credit }))).toEqual([
    { code: '1110', debit: 2_000_000, credit: 0 },
    { code: '1130', debit: 0, credit: 2_000_000 },
  ]);
  const [row] = await w.db.select().from(bookingReceipts).where(eq(bookingReceipts.voucherId, voucherId));
  expect(row).toMatchObject({ tdsPaise: 0, tdsSection: null });
});
