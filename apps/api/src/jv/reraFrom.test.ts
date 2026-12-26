import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { attachReceipt, call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 2.6 (research J1; Pass 8 review M-3, second part): the RERA account counts money from
// the day it was designated. What was in it before is shown on its own line, not counted.
let w: VoucherWorld;
let devId: string;
let reraBank: string;
let otherBank: string;
let bookingId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const account = async () => ok(await call(w.app, w.accountant, 'GET', `/api/projects/${devId}/rera-account`));
async function approve(voucherId: string) {
  await attachReceipt(w, voucherId);
  ok(await call(w.app, w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}
const receive = async (date: string, cashBankAccountId: string, amountPaise: number) => {
  const { voucherId } = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date, cashBankAccountId, amountPaise }), 201);
  await approve(voucherId);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-20T05:00:00Z') });
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'GV-9', name: 'Green Valley Phase 9 (fictional)', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' }).returning();
  devId = p!.id;
  const accounts = ok(await call(w.app, w.owner, 'GET', '/api/accounts'));
  const parentId = accounts.find((a: { code: string }) => a.code === '1120').id;
  reraBank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1124', name: 'Fictional RERA account from January', parentId, isCashBank: true }), 201).id;
  otherBank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1125', name: 'Fictional collection account two', parentId, isCashBank: true }), 201).id;
  const [client] = await w.db.insert(parties).values({ type: 'client', name: 'Mrs A. Sharma (fictional allottee)' }).returning();
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: devId, clientPartyId: client!.id,
    bookingDate: '2027-01-02', agreementDate: '2027-01-02', agreementValuePaise: 500_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  // ₹10,00,000 already in the bank account on 5 Jan, before it is designated.
  const contra = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'contra', date: '2027-01-05', narration: 'Fictional transfer before designation', lines: [{ accountId: reraBank, debitPaise: 100_000_000 }, { accountId: otherBank, creditPaise: 100_000_000 }],
  }), 201);
  await approve(contra.id);
}, 60_000);
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

describe('RERA account from its designation date', () => {
  it('choosing the account sets the date, today unless given', async () => {
    const saved = ok(await call(w.app, w.owner, 'PUT', `/api/projects/${devId}/rera`, { reraNo: 'P-BPL-27-0009', reraAccountId: reraBank }));
    expect(saved.reraAccountFrom).toBe('2027-01-20');
    // Changing the date needs a reason, and is audited.
    expect(ok(await call(w.app, w.owner, 'PUT', `/api/projects/${devId}/rera`, { reraNo: 'P-BPL-27-0009', reraAccountId: reraBank, reraAccountFrom: '2027-01-10' }), 422).code).toBe('RERA_FROM_REASON');
    const changed = ok(await call(w.app, w.owner, 'PUT', `/api/projects/${devId}/rera`, { reraNo: 'P-BPL-27-0009', reraAccountId: reraBank, reraAccountFrom: '2027-01-10', reason: 'Bank letter of designation is dated 10 Jan' }));
    expect(changed.reraAccountFrom).toBe('2027-01-10');
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, devId), eq(auditLog.action, 'rera')));
    expect(audits.at(-1)!.after).toMatchObject({ reraAccountFrom: '2027-01-10', reason: 'Bank letter of designation is dated 10 Jan' });
    // Saving again with the same date needs no reason.
    ok(await call(w.app, w.owner, 'PUT', `/api/projects/${devId}/rera`, { reraNo: 'P-BPL-27-0010', reraAccountId: reraBank }));
    expect((await w.db.select().from(projects).where(eq(projects.id, devId)))[0]!.reraAccountFrom).toBe('2027-01-10');
  });

  it('money before designation is not counted', async () => {
    await receive('2027-01-15', reraBank, 70_000_000);
    await receive('2027-01-15', otherBank, 30_000_000);
    const r = await account();
    expect(r).toMatchObject({
      accountFrom: '2027-01-10',
      collectionsPaise: 100_000_000,
      requiredPaise: 70_000_000,
      paidInPaise: 70_000_000,
      takenOutPaise: 0,
      balancePaise: 70_000_000,
      shortPaise: 0,
      beforePaise: 100_000_000,
    });
  });

  it('shortfall uses only movements from the date', async () => {
    await receive('2027-01-16', otherBank, 100_000_000);
    const r = await account();
    expect(r).toMatchObject({ collectionsPaise: 200_000_000, requiredPaise: 140_000_000, paidInPaise: 70_000_000, shortPaise: 70_000_000, beforePaise: 100_000_000 });
  });

  it('migration 0083 dates an account already chosen, and runs twice', async () => {
    const [p] = await w.db.insert(projects).values({ code: 'GV-10', name: 'Green Valley Phase 10 (fictional)', type: 'development', siteAddress: 'Bhopal', stateCode: '23', reraAccountId: otherBank }).returning();
    await w.db.insert(auditLog).values({ actorId: w.owner.id, role: 'owner', action: 'rera', entity: 'projects', entityId: p!.id, before: { reraNo: null, reraAccountId: null }, after: { reraNo: null, reraAccountId: otherBank }, at: new Date('2026-12-28T20:00:00Z') });
    const [q] = await w.db.insert(projects).values({ code: 'GV-11', name: 'Green Valley Phase 11 (fictional)', type: 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning();
    const statements = readFileSync(join(MIGRATIONS_DIR, '0083_rera_designated_on.sql'), 'utf8').split('--> statement-breakpoint');
    for (let pass = 0; pass < 2; pass++) {
      await w.db.transaction(async (tx) => {
        for (const s of statements) if (s.trim()) await tx.execute(sql.raw(s));
      });
      const rows = await w.db.select({ id: projects.id, from: projects.reraAccountFrom }).from(projects);
      const by = new Map(rows.map((r) => [r.id, r.from]));
      // 28 Dec 2026, 20:00 UTC is 29 Dec in India.
      expect(by.get(p!.id)).toBe('2026-12-29');
      expect(by.get(q!.id)).toBeNull();
      expect(by.get(devId)).toBe('2027-01-10');
    }
  });
});
