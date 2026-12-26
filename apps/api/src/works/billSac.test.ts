import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { gstr1Summary } from '../gst/outward.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, postInvoice, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/** Pass 12, 2.3: each line's SAC on the bill. Fictional names, rates and SAC choices (CA to confirm). */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("each line's SAC (2.3)", () => {
  it("two lines with SAC 9954 and 9987 give two rows in GSTR-1's HSN summary, both at the quote's rate", async () => {
    const paint = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'painting', description: 'Interior paint, 2 coats (fictional rate)', unit: 'sqft', sellRatePaise: 1_200, sac: '9954', gstBps: 1800 }), 201);
    const repair = ok(await go(w.owner, 'POST', '/api/trade-rates', { trade: 'plumbing', description: 'Leak repair (fictional rate)', unit: 'sqft', sellRatePaise: 5_000, sac: '9987', gstBps: 1200 }), 201);
    const j = await worksJob(w, [
      { tradeRateId: paint.id, trade: 'painting', description: 'Interior paint, 2 coats', unit: 'sqft', qty: '1000', ratePaise: 1_200 },
      { tradeRateId: repair.id, trade: 'plumbing', description: 'Leak repair', unit: 'sqft', qty: '100', ratePaise: 5_000 },
    ]);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '40'), wall(j.lines[1]!.id, '5', 'Bathroom')]);
    const p = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}/running-bill/preview?billDate=${today}`));
    expect(p.warnings).toEqual(['Line 2: the list says 12%, this bill charges 18%. CA to confirm.']);
    const b = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' }), 201);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${b.salesInvoiceId}`));
    expect(inv.lines.map((l: { sac: string; gstBps: number }) => [l.sac, l.gstBps])).toEqual([['9954', 1800], ['9987', 1800]]);
    await postInvoice(w, b.salesInvoiceId);
    const g = await gstr1Summary(w.db, today.slice(0, 7));
    expect(g.hsn.map((h) => ({ sac: h.sac, gstBps: h.gstBps, taxablePaise: h.taxablePaise }))).toEqual([
      { sac: '9954', gstBps: 1800, taxablePaise: 480_000 },
      { sac: '9987', gstBps: 1800, taxablePaise: 250_000 },
    ]);
  });

  it('a line with no SAC bills as 9954', async () => {
    const j = await worksJob(w, [{ trade: 'painting', description: 'Typed line, no list rate', unit: 'sqft', qty: '500', ratePaise: 1_000 }]);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '20')]);
    const b = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' }), 201);
    const inv = ok(await go(w.accountant, 'GET', `/api/sales-invoices/${b.salesInvoiceId}`));
    expect(inv.lines).toEqual([expect.objectContaining({ sac: '9954', gstBps: 1800, taxablePaise: 200_000 })]);
  });
});
