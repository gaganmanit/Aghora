import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { journalEntries } from '../db/schema/accounting.js';
import { raBills } from '../db/schema/contracts.js';
import { setSetting } from '../masters/settings.js';
import { gstSummary } from '../reports/gst-summary.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 11, 3.8 (carry-over from Passes 9 and 10): an RA bill dated in a locked month posts on the
 * first open day. The bill date stays as printed; the books and the GST working take the posting date.
 */
let w: BillWorld;
let wo: { id: string; itemId: string };
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const body = (extra: Record<string, unknown> = {}) => ({ workOrderId: wo.id, billDate: '2026-12-28', contractorBillNo: 'RCW/101', deductions: [], ...extra });

beforeAll(async () => {
  // January 2027: December's books are closed and a late December RA bill arrives.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T05:00:00Z') });
  w = await billWorld();
  await setSetting(w.db, 'tds.sections', { '194C-IND': 100, '194C-OTH': 200 });
  // The world's contractor is GST-registered in MP; a works contract line at 18%.
  ok(await call(w.app, w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'labour_only', trades: 'Civil', defaultRetentionBps: 500, tdsSection: '194C-OTH' }));
  const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
    contractorId: w.contractorId, title: 'Fictional civil rates', validFrom: '2026-11-01',
    items: [{ description: 'Brickwork 230 mm (fictional)', uom: 'cum', measureType: 'volume', ratePaise: 500_000, gstBps: 1800, sac: '995454' }],
  }), 201);
  const order = ok(await go(w.accountant, 'POST', '/api/work-orders', {
    contractorId: w.contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title: 'Brickwork', woDate: '2026-11-15', retentionBps: 500,
    items: [{ rateItemId: card.items[0].id, qty: '100' }],
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/work-orders/${order.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/work-orders/${order.id}/verify`, {}));
  const issued = ok(await go(w.owner, 'POST', `/api/work-orders/${order.id}/approve`, {}));
  wo = { id: order.id, itemId: issued.items[0].id };
  await verifiedMeasurement(w, wo, '2026-12-20', '10');
  ok(await go(w.owner, 'POST', '/api/periods/2026-12/lock'));
}, 120_000);

afterAll(async () => {
  await w?.ctx.close();
  vi.useRealTimers();
});

describe('posting date of a late RA bill', () => {
  it('a locked bill month is refused early, naming the first open day', async () => {
    const res = await go(w.accountant, 'POST', '/api/ra-bills', body());
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toEqual({ code: 'PERIOD_LOCKED', message: ERROR_MESSAGES.BILL_MONTH_LOCKED('December 2026', '1 Jan 2027') });
  });

  it('a posting date before the bill date is refused', async () => {
    const res = await go(w.accountant, 'POST', '/api/ra-bills', body({ postingDate: '2026-12-27' }));
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('POSTING_BEFORE_BILL');
  });

  it('an RA bill in a locked month posts on the first open day', async () => {
    const ra = ok(await go(w.accountant, 'POST', '/api/ra-bills', body({ postingDate: '2027-01-01' })), 201);
    expect(ra).toMatchObject({ billDate: '2026-12-28', postingDate: '2027-01-01' });
    ok(await go(w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
    const posted = ok(await go(w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
    expect(posted).toMatchObject({ status: 'posted', billDate: '2026-12-28', postingDate: '2027-01-01' });
    const [entry] = await w.db.select({ date: journalEntries.date }).from(journalEntries).where(eq(journalEntries.id, posted.journalEntryId));
    expect(entry!.date).toBe('2027-01-01');
  });

  it('input tax counts in the posting month', async () => {
    const jan = await gstSummary(w.db, '2027-01');
    const dec = await gstSummary(w.db, '2026-12');
    // ₹50,000 at 18% within MP: ₹4,500 CGST and ₹4,500 SGST.
    expect(jan.input.totals).toMatchObject({ cgst: 450_000, sgst: 450_000, igst: 0 });
    expect(dec.input.totals).toMatchObject({ cgst: 0, sgst: 0, igst: 0 });
  });

  it('a Pass 10 style insert without a posting date saves', async () => {
    const [ra] = await w.db.select({ id: raBills.id }).from(raBills).limit(1);
    const inserted = await w.db.execute<{ posting_date: string; bill_date: string }>(sql`
      insert into ra_bills (work_order_id, ra_seq, contractor_id, project_id, bill_date, fy, place_of_supply, inter_state, gst_registered, itc_eligible,
        retention_bps, tds_section, tds_bps, previous_gross_paise, gross_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise,
        retention_paise, tds_paise, advance_recovery_paise, deductions_paise, net_payable_paise, status, created_by)
      select work_order_id, 99, contractor_id, project_id, '2027-01-03', fy, place_of_supply, inter_state, gst_registered, itc_eligible,
        retention_bps, tds_section, tds_bps, previous_gross_paise, gross_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise,
        retention_paise, tds_paise, advance_recovery_paise, deductions_paise, net_payable_paise, 'cancelled', created_by
      from ra_bills where id = ${ra!.id}
      returning posting_date::text, bill_date::text`);
    expect(inserted.rows[0]).toEqual({ posting_date: '2027-01-03', bill_date: '2027-01-03' });
  });
});
