import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 8, 2.5 (research J1): the RERA 70% account of a development project.
let w: VoucherWorld;
let devId: string;
let reraBank: string;
let otherBank: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const setRera = (user: Signed, id: string, body: object) => call(w.app, user, 'PUT', `/api/projects/${id}/rera`, body);
async function approve(voucherId: string) {
  await attachReceipt(w, voucherId);
  ok(await call(w.app, w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'GV-3', name: 'Green Valley Phase 3', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' }).returning();
  devId = p!.id;
  const accounts = ok(await call(w.app, w.owner, 'GET', '/api/accounts'));
  const parentId = accounts.find((a: { code: string }) => a.code === '1120').id;
  reraBank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1122', name: 'Fictional RERA designated account', parentId, isCashBank: true }), 201).id;
  otherBank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1123', name: 'Fictional collection account', parentId, isCashBank: true }), 201).id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('RERA account', () => {
  it('only a bank ledger', async () => {
    fails(await setRera(w.owner, devId, { reraNo: 'P-BPL-26-1234', reraAccountId: w.A['1110'] }), 422, 'NOT_A_BANK_ACCOUNT');
    fails(await setRera(w.owner, devId, { reraNo: 'P-BPL-26-1234', reraAccountId: w.A['4100'] }), 422, 'NOT_A_BANK_ACCOUNT');
  });

  it('only the owner sets it', async () => {
    fails(await setRera(w.manager, devId, { reraNo: 'P-BPL-26-1234', reraAccountId: reraBank }), 403, 'FORBIDDEN');
    // Pass 9, 2.6: designated from 1 Dec, before the receipts below.
    const saved = ok(await setRera(w.owner, devId, { reraNo: 'P-BPL-26-1234', reraAccountId: reraBank, reraAccountFrom: '2026-12-01' }));
    expect(saved).toMatchObject({ reraNo: 'P-BPL-26-1234', reraAccountId: reraBank });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, devId), eq(auditLog.action, 'rera')));
    expect(audits).toHaveLength(1);
  });

  it('short by ten lakh', async () => {
    const [client] = await w.db.insert(parties).values({ type: 'client', name: 'Fictional allottee' }).returning();
    const [b] = await w.db.insert(bookings).values({
      bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: devId, clientPartyId: client!.id,
      bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 2_000_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
    }).returning();
    const receive = async (kind: 'token' | 'payment', cashBankAccountId: string, amountPaise: number) => {
      const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind, date: '2026-12-10', cashBankAccountId, amountPaise }), 201);
      await approve(voucherId);
    };
    // Collections ₹1,00,00,000: ₹40,00,000 into the RERA account, ₹60,00,000 elsewhere.
    await receive('token', reraBank, 100_000_000);
    await receive('payment', reraBank, 300_000_000);
    await receive('payment', otherBank, 600_000_000);
    // A draft receipt is not collected yet.
    ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${b!.id}/receipts`, { kind: 'payment', date: '2026-12-11', cashBankAccountId: reraBank, amountPaise: 50_000_000 }), 201);
    // ₹20,00,000 moved into the RERA account.
    const contra = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'contra', date: '2026-12-12', narration: 'Fictional transfer to the RERA account', lines: [{ accountId: reraBank, debitPaise: 200_000_000 }, { accountId: otherBank, creditPaise: 200_000_000 }],
    }), 201);
    await approve(contra.id);

    const r = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-account`));
    expect(r).toEqual({
      reraNo: 'P-BPL-26-1234',
      reraAccountId: reraBank,
      exemptReason: null,
      exemptDocument: null,
      accountName: 'Fictional RERA designated account',
      accountFrom: '2026-12-01',
      beforePaise: 0,
      collectionsPaise: 1_000_000_000,
      requiredPaise: 700_000_000,
      paidInPaise: 600_000_000,
      takenOutPaise: 0,
      balancePaise: 600_000_000,
      shortPaise: 100_000_000,
      note: "Withdrawals need the engineer's, architect's and CA's certificate. CA to confirm whether GST and TDS count in collections.",
    });
    fails(await call(w.app, w.supervisor, 'GET', `/api/projects/${devId}/rera-account`), 403, 'FORBIDDEN');
  });

  it('turnkey project 404', async () => {
    fails(await call(w.app, w.accountant, 'GET', `/api/projects/${w.projectId}/rera-account`), 404, 'NOT_A_DEVELOPMENT_PROJECT');
    fails(await setRera(w.owner, w.projectId, { reraNo: 'X', reraAccountId: reraBank }), 404, 'NOT_A_DEVELOPMENT_PROJECT');
  });

  it('a development project without a RERA account says so', async () => {
    const [p] = await w.db.insert(projects).values({ code: 'GV-4', name: 'Green Valley Phase 4', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning();
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${p!.id}/rera-account`));
    expect(r).toMatchObject({ reraNo: null, accountName: null, collectionsPaise: 0, requiredPaise: 0, paidInPaise: 0, shortPaise: 0 });
  });

  it('one bank account is the RERA account of one project only (M-3)', async () => {
    const [p] = await w.db.insert(projects).values({ code: 'GV-5', name: 'Green Valley Phase 5', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' }).returning();
    const refused = await setRera(w.owner, p!.id, { reraNo: 'P-BPL-26-5678', reraAccountId: reraBank });
    fails(refused, 409, 'RERA_ACCOUNT_IN_USE');
    expect(JSON.parse(refused.body).message).toBe(ERROR_MESSAGES.RERA_ACCOUNT_IN_USE('GV-3'));
    ok(await setRera(w.owner, p!.id, { reraNo: 'P-BPL-26-5678', reraAccountId: otherBank }));
    // The database refuses it too.
    await expect(w.db.update(projects).set({ reraAccountId: reraBank }).where(eq(projects.id, p!.id))).rejects.toThrow();
  });
});
