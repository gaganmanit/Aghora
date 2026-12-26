import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { handovers } from '../db/schema/quality.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 9, 4.3 (research QA1): keys are not handed over with client money due unless the owner
// records it, with the figure and a note.
let w: BillWorld;
let bookingId: string;
let bank: string;
const stageId = new Map<string, string>();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, user, method, url, body);
async function approve(path: string, id: string) {
  if (path === 'vouchers') await attachReceipt(w, id);
  ok(await go(w.accountant, 'POST', `/api/${path}/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/${path}/${id}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/${path}/${id}/approve`, {}));
}
async function demandAndReceive(stage: string, amountPaise: number, date: string) {
  const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId.get(stage)}/demand`, { invoiceDate: date, earlyReason: 'Fictional stage done' }), 201);
  await approve('sales-invoices', invoiceId);
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date, cashBankAccountId: bank, amountPaise }), 201);
  await approve('vouchers', voucherId);
}
async function preparedHandover(unit: string, by: Signed = w.manager) {
  const h = ok(await go(by, 'POST', '/api/handovers', { projectId: w.projectId, unit, handoverDate: '2026-12-22', receivedBy: 'Mr A. Verma (fictional)', dlpMonths: 12, checklist: [] }), 201);
  ok(await go(by, 'POST', `/api/handovers/${h.id}/submit`, {}));
  return h.id as string;
}

beforeAll(async () => {
  w = await billWorld();
  const accounts = ok(await go(w.owner, 'GET', '/api/accounts'));
  bank = ok(await call(w.app, w.owner, 'POST', '/api/accounts', { code: '1121', name: 'Fictional SBI current', parentId: accounts.find((a: { code: string }) => a.code === '1120').id, isCashBank: true }), 201).id;
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 400_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  const rows = await w.db.insert(bookingStages).values([
    { bookingId, lineNo: 1, name: 'Structure', bps: 9000, amountPaise: 360_000_000 },
    { bookingId, lineNo: 2, name: 'Handover', bps: 1000, amountPaise: 40_000_000 },
  ]).returning();
  for (const r of rows) stageId.set(r.name, r.id);
  // ₹36,00,000 demanded and received; the Handover stage (₹4,00,000) is not demanded.
  await demandAndReceive('Structure', 360_000_000, '2026-12-10');
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('handover with money due', () => {
  let handoverId: string;

  it('manager cannot hand over with money due', async () => {
    handoverId = await preparedHandover('Main house', w.manager2);
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${handoverId}`));
    expect(detail.clientBalance).toMatchObject({
      bookingId,
      agreedPaise: 400_000_000,
      extrasAgreedPaise: 0,
      demandedPaise: 360_000_000,
      receivedPaise: 360_000_000,
      notDemandedPaise: 40_000_000,
      duePaise: 0,
    });
    const res = await go(w.manager, 'POST', `/api/handovers/${handoverId}/approve`, { acknowledgeDuesPaise: 40_000_000, note: 'Client will pay on handover day' });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe('HANDOVER_DUES_OWNER');
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, handoverId));
    expect(h).toMatchObject({ status: 'submitted', duesAckPaise: null });
  });

  it('owner without the tick is asked for it', async () => {
    const res = await go(w.owner, 'POST', `/api/handovers/${handoverId}/approve`, {});
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('HANDOVER_DUES_ACK');
    const wrong = await go(w.owner, 'POST', `/api/handovers/${handoverId}/approve`, { acknowledgeDuesPaise: 30_000_000, note: 'Client will pay on handover day' });
    expect(wrong.json().code).toBe('HANDOVER_DUES_ACK');
    const noNote = await go(w.owner, 'POST', `/api/handovers/${handoverId}/approve`, { acknowledgeDuesPaise: 40_000_000, note: '  ' });
    expect(noNote.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('owner hands over with a note', async () => {
    const issued = ok(await go(w.owner, 'POST', `/api/handovers/${handoverId}/approve`, { acknowledgeDuesPaise: 40_000_000, note: 'Client will pay on handover day' }));
    expect(issued.status).toBe('posted');
    expect(issued.duesAck).toMatchObject({ paise: 40_000_000, note: 'Client will pay on handover day', byName: 'Owner' });
    const [h] = await w.db.select().from(handovers).where(eq(handovers.id, handoverId));
    expect(h).toMatchObject({ duesAckPaise: 40_000_000, duesAckNote: 'Client will pay on handover day', duesAckBy: w.owner.id });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'handovers'), eq(auditLog.entityId, handoverId), eq(auditLog.action, 'acknowledge_dues')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ duesAckPaise: 40_000_000, note: 'Client will pay on handover day' });
  });

  it('fully paid is unchanged', async () => {
    await demandAndReceive('Handover', 40_000_000, '2026-12-20');
    const id = await preparedHandover('Garage', w.manager2);
    const detail = ok(await go(w.manager, 'GET', `/api/handovers/${id}`));
    expect(detail.clientBalance).toMatchObject({ notDemandedPaise: 0, duePaise: 0 });
    const issued = ok(await go(w.manager, 'POST', `/api/handovers/${id}/approve`, {}));
    expect(issued.status).toBe('posted');
    expect(issued.duesAck).toBeNull();
  });

  it('supervisor sees no balance', async () => {
    const detail = ok(await go(w.supervisor, 'GET', `/api/handovers/${handoverId}`));
    expect(detail.clientBalance).toBeNull();
    expect(detail.duesAck).toBeNull();
    expect(JSON.stringify(detail)).not.toMatch(/Paise/);
  });
});
