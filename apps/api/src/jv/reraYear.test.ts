import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RERA_YEAR_NOTE } from '@aghora/shared';
import { parties, projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { reraYear } from './rera.js';

// Pass 10, 2.6 (research J1): the RERA account for the financial year, for the CA to certify.
let w: VoucherWorld;
let devId: string;
let reraBank: string;
let otherBank: string;
let bookingId: string;
let withdrawalNo: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
async function approve(voucherId: string, receipt = false) {
  if (receipt) await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}
async function contra(date: string, from: string, to: string, paise: number, narration: string) {
  const v = ok(await go(w.accountant, 'POST', '/api/vouchers', { type: 'contra', date, narration, lines: [{ accountId: to, debitPaise: paise }, { accountId: from, creditPaise: paise }] }), 201);
  await approve(v.id);
  return ok(await go(w.accountant, 'GET', `/api/vouchers/${v.id}`)).docNo as string;
}
async function receive(date: string, amountPaise: number) {
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date, cashBankAccountId: otherBank, amountPaise }), 201);
  await approve(voucherId, true);
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-04-05T05:00:00Z') });
  w = await voucherWorld();
  const accounts = ok(await go(w.owner, 'GET', '/api/accounts'));
  const parentId = accounts.find((a: { code: string }) => a.code === '1120').id;
  reraBank = ok(await go(w.owner, 'POST', '/api/accounts', { code: '1126', name: 'Fictional RERA account', parentId, isCashBank: true }), 201).id;
  otherBank = ok(await go(w.owner, 'POST', '/api/accounts', { code: '1127', name: 'Fictional collection account', parentId, isCashBank: true }), 201).id;
  const [p] = await w.db
    .insert(projects)
    .values({ code: 'GV-12', name: 'Green Valley Phase 12 (fictional)', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23', reraNo: 'P-BPL-26-0012', reraAccountId: reraBank, reraAccountFrom: '2026-06-01' })
    .returning();
  devId = p!.id;
  const [client] = await w.db.insert(parties).values({ type: 'client', name: 'Mrs A. Sharma (fictional allottee)' }).returning();
  const [b] = await w.db
    .insert(bookings)
    .values({ bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: devId, clientPartyId: client!.id, bookingDate: '2026-05-01', agreementDate: '2026-05-01', agreementValuePaise: 500_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id })
    .returning();
  bookingId = b!.id;
  await contra('2026-05-10', otherBank, reraBank, 20_000_000, 'Fictional deposit before designation');
  await contra('2026-07-15', otherBank, reraBank, 70_000_000, 'Fictional deposit of collections');
  withdrawalNo = await contra('2026-11-10', reraBank, otherBank, 15_000_000, 'Fictional withdrawal on the engineer, architect and CA certificate');
  await receive('2027-03-31', 100_000_000);
  await receive('2027-04-01', 40_000_000);
}, 90_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('the RERA account for the financial year', () => {
  it('closing and before add to the ledger', async () => {
    const r = await reraYear(w.db, devId, '26-27');
    expect(r).toMatchObject({
      fy: '26-27',
      from: '2026-04-01',
      to: '2027-03-31',
      accountFrom: '2026-06-01',
      countedFrom: '2026-06-01',
      openingPaise: 0,
      depositedPaise: 70_000_000,
      withdrawnPaise: 15_000_000,
      closingPaise: 55_000_000,
      beforeDesignationPaise: 20_000_000,
      ledgerPaise: 75_000_000,
      note: RERA_YEAR_NOTE,
    });
    expect(r.withdrawals).toEqual([{ date: '2026-11-10', voucherNo: withdrawalNo, narration: 'Fictional withdrawal on the engineer, architect and CA certificate', paise: 15_000_000 }]);
    expect(r.closingPaise + r.beforeDesignationPaise).toBe(r.ledgerPaise);
    expect(RERA_YEAR_NOTE).toBe("Working statement for the CA. MP RERA's form: CA to confirm.");
  });

  it('a receipt on 1 April is next year\'s', async () => {
    const r = await reraYear(w.db, devId, '26-27');
    expect(r).toMatchObject({ collectedPaise: 100_000_000, requiredPaise: 70_000_000 });
    const next = ok(await go(w.accountant, 'GET', `/api/projects/${devId}/rera-year?fy=27-28`));
    expect(next).toMatchObject({ collectedPaise: 40_000_000, openingPaise: 55_000_000, depositedPaise: 0, closingPaise: 55_000_000, beforeDesignationPaise: 20_000_000, ledgerPaise: 75_000_000 });
  });

  it('as a CSV for the CA', async () => {
    const res = await go(w.accountant, 'GET', `/api/projects/${devId}/rera-year?fy=26-27&format=csv`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('rera-year-GV-12-26-27.csv');
    expect(res.body).toContain('Withdrawal,2026-11-10,' + withdrawalNo);
    expect(res.body).toContain('Closing balance (counted),,,,550000.00');
    expect(res.body).toContain('Before designation (not counted; CA to confirm),,,,200000.00');
  });

  it('turnkey has none', async () => {
    const [t] = await w.db.select({ id: projects.id }).from(projects).where(eq(projects.id, w.projectId));
    fails(await go(w.accountant, 'GET', `/api/projects/${t!.id}/rera-year?fy=26-27`), 404, 'NOT_A_DEVELOPMENT_PROJECT');
    const [bare] = await w.db.insert(projects).values({ code: 'GV-13', name: 'No account yet (fictional)', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning();
    fails(await go(w.accountant, 'GET', `/api/projects/${bare!.id}/rera-year?fy=26-27`), 404, 'RERA_ACCOUNT_NOT_CHOSEN');
  });

  it('supervisor cannot read it', async () => {
    fails(await go(w.supervisor, 'GET', `/api/projects/${devId}/rera-year?fy=26-27`), 403, 'FORBIDDEN');
  });
});
