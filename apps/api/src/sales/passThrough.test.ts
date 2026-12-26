import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { demandWorld, ok, refused, type DemandWorld } from '../test/demands.js';
import { unitPrice } from './units.js';

/**
 * Pass 13, 2.8 (research J2): stamp duty and registry money paid for the buyer, kept out of the
 * price, revenue and GST. Fictional buyers, offices and figures.
 */
let w: DemandWorld;
const today = todayIst();
const STAMP = 34_000_000; // ₹3,40,000

beforeAll(async () => {
  w = await demandWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

/** The buyer's written authority, filed in Documents under the buyer. */
async function authority(partyId: string) {
  const [d] = await w.db.insert(dmsDocuments).values({ title: 'Authority to pay stamp duty and registry (fictional)', category: 'client', partyId, createdBy: w.accountant.id }).returning({ id: dmsDocuments.id });
  return d!.id;
}
async function charge(bookingId: string, partyId: string, amountPaise = STAMP) {
  return ok(await w.go(w.accountant, 'POST', `/api/bookings/${bookingId}/pass-through`, { what: 'Stamp duty', paidTo: 'Sub-registrar, Bhopal', amountPaise, authorityDocumentId: await authority(partyId) }), 201).id as string;
}
async function pay(chargeId: string) {
  const { voucherId } = ok(await w.go(w.accountant, 'POST', `/api/booking-pass-through/${chargeId}/pay`, { date: today, cashBankAccountId: w.bank }), 201);
  await w.postVoucher(voucherId);
  return voucherId as string;
}
/** Credit less debit on a system account, for one party (all parties when none). */
async function balance(code: string, partyId?: string) {
  const r = await w.db.execute<{ net: string }>(sql`select coalesce(sum(l.credit_paise - l.debit_paise), 0)::text as net from journal_lines l join accounts a on a.id = l.account_id
    where a.system_key = ${code} and (${partyId ?? null}::uuid is null or l.party_id = ${partyId ?? null}::uuid)`);
  return Number(r.rows[0]!.net);
}

describe('money paid for the buyer (Pass 13, 2.8)', () => {
  it('₹3,40,000 collected and paid leaves revenue and GST unchanged', async () => {
    const b = await w.booking(9_000_000, 1800);
    const before = { revenue: await balance('4100'), cgst: await balance('2130'), sgst: await balance('2131'), booking: ok(await w.go(w.owner, 'GET', `/api/bookings/${b.id}`)) };
    const id = await charge(b.id, b.clientId);
    await w.receive(b.id, STAMP, today, { kind: 'pass_through' });
    await pay(id);
    expect(await balance('4100')).toBe(before.revenue);
    expect(await balance('2130')).toBe(before.cgst);
    expect(await balance('2131')).toBe(before.sgst);
    const after = ok(await w.go(w.owner, 'GET', `/api/bookings/${b.id}`));
    expect(after.agreementValuePaise).toBe(before.booking.agreementValuePaise);
    expect(after.money).toEqual(before.booking.money);
    expect(after.buyersMoney).toEqual({ chargesPaise: STAMP, receivedPaise: STAMP, paidOutPaise: STAMP, heldPaise: 0, owedPaise: 0 });
    // A second press of Pay returns the same payment.
    const again = await w.go(w.accountant, 'POST', `/api/booking-pass-through/${id}/pay`, { date: today, cashBankAccountId: w.bank });
    expect(again.statusCode).toBe(200);
    // TDS has no place on the buyer's money.
    refused(await w.go(w.accountant, 'POST', `/api/bookings/${b.id}/receipts`, { kind: 'pass_through', date: today, cashBankAccountId: w.bank, amountPaise: 100_000, tdsPaise: 1_000, tdsSection: '194-IA' }), 422, 'PASS_THROUGH_NO_TDS');
  });

  it('2190 nets to zero', async () => {
    const b = await w.booking(9_000_000, 1800);
    const id = await charge(b.id, b.clientId);
    await w.receive(b.id, STAMP, today, { kind: 'pass_through' });
    expect(await balance('2190', b.clientId)).toBe(STAMP);
    await pay(id);
    expect(await balance('2190', b.clientId)).toBe(0);
    // The client's debtor ledger never saw it.
    expect(await balance('1130', b.clientId)).toBe(0);
  });

  it('no authority document is refused', async () => {
    const b = await w.booking(9_000_000, 1800);
    const body = { what: 'Registry fee', paidTo: 'Sub-registrar, Bhopal', amountPaise: 2_000_000 };
    refused(await w.go(w.accountant, 'POST', `/api/bookings/${b.id}/pass-through`, { ...body, authorityDocumentId: '00000000-0000-4000-8000-000000000009' }), 422, 'AUTHORITY_NOT_FILED');
    // Filed under another buyer is not this buyer's authority.
    refused(await w.go(w.accountant, 'POST', `/api/bookings/${b.id}/pass-through`, { ...body, authorityDocumentId: await authority(await w.client()) }), 422, 'AUTHORITY_NOT_FILED');
    refused(await w.go(w.accountant, 'POST', `/api/bookings/${b.id}/pass-through`, body), 400, 'VALIDATION');
  });

  it('the demand shows it under Paid on your behalf', async () => {
    const b = await w.booking(9_000_000, 1800);
    await charge(b.id, b.clientId);
    const invoiceId = await w.demand(b.id, b.stageIds[0]!, today);
    const inv = ok(await w.go(w.owner, 'GET', `/api/sales-invoices/${invoiceId}`));
    expect(inv.taxablePaise).toBe(4_500_000);
    const share = ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/demand-text`));
    expect(share.text).toContain('\nPaid on your behalf (not part of the price): Stamp duty ₹3,40,000 to Sub-registrar, Bhopal. Still to pay us for these: ₹3,40,000.');
    // The amount of the demand itself is unchanged.
    expect(share.text).toContain('Amount ₹53,100 (₹45,000 + GST ₹8,100)');
    const block = ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/pass-through`));
    expect(block).toEqual({ items: [{ what: 'Stamp duty', paidTo: 'Sub-registrar, Bhopal', amountPaise: STAMP }], owedPaise: STAMP });
    // Once the buyer has paid it, the demand no longer asks for it.
    await w.receive(b.id, STAMP, today, { kind: 'pass_through' });
    expect(ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/demand-text`)).text).not.toContain('Paid on your behalf');
  });

  it('unitPrice leaves out pass-through charges', async () => {
    const [p] = await w.db.insert(projects).values({ code: 'PT-G2', name: 'Fictional Arera flats', type: 'development', reraNo: 'P-BPL-26-0201', stateCode: '23', siteAddress: 'Fictional Bhopal' }).returning();
    const u = ok(await w.go(w.owner, 'POST', '/api/units', { projectId: p!.id, unitNo: 'PT-1', unitType: '2BHK', areaSqft: '900', ratePaise: 400_000, otherChargesPaise: 50_000_000 }), 201);
    const price = u.listPricePaise;
    expect(price).toBe(900 * 400_000 + 50_000_000);
    const pre = ok(await w.go(w.accountant, 'POST', '/api/bookings', { unitId: u.id, client: { partyId: await w.client() }, bookingDate: today, agreementValuePaise: price, gstBps: 500, stages: [{ name: 'Booking', bps: 10000 }] }), 201);
    await charge(pre.id, pre.client.id);
    const units = ok(await w.go(w.owner, 'GET', `/api/units?projectId=${p!.id}`));
    expect(units[0].listPricePaise).toBe(price);
    expect(unitPrice({ areaSqft: '900', ratePaise: 400_000, otherChargesPaise: 50_000_000 })).toBe(price);
    const booking = ok(await w.go(w.owner, 'GET', `/api/bookings/${pre.id}`));
    expect(booking.agreementValuePaise).toBe(price);
    expect(booking.money.contractTotalPaise).toBe(price + Math.round(price * 0.05));
  });

  it("handover readiness waits while buyer's money is held", async () => {
    const b = await w.booking(9_000_000, 1800);
    const id = await charge(b.id, b.clientId);
    await w.receive(b.id, STAMP, today, { kind: 'pass_through' });
    const gate = async () => {
      const r = ok(await w.go(w.owner, 'GET', `/api/dashboard/handover-readiness?projectId=${w.projectId}`));
      const house = r.projects.flatMap((p: { houses: Array<{ bookingId: string; gates: Array<{ id: string; state: string; detail: string }> }> }) => p.houses).find((h: { bookingId: string }) => h.bookingId === b.id);
      return house.gates.find((g: { id: string }) => g.id === 'client_money');
    };
    const held = await gate();
    expect(held.state).toBe('open');
    expect(held.detail).toContain("Buyer's money held: ₹3,40,000, still to pay out.");
    await pay(id);
    expect((await gate()).detail).not.toContain("Buyer's money");
  });
});
