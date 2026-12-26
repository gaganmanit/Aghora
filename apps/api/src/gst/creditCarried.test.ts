import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gstSummary } from '../reports/gst-summary.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { inputBill, outputInvoice } from '../test/gst.js';

/**
 * Pass 10, 1.3 (research A1): the input credit left over in one month lowers the next month's
 * cash. The chain is worked out from the books each time; the portal's figure is typed beside it.
 */
let w: BillWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
beforeAll(async () => {
  w = await billWorld();
  // November: ₹90,000 CGST and SGST input (₹10,00,000 at 18%), no output.
  await inputBill(w, 'NOV-1', '2026-11-10', 100_000_000, 1800);
  // December: ₹1,50,000 CGST and SGST output (₹25,00,000 at 12%); ₹40,000 of each input (₹16,00,000 at 5%).
  await outputInvoice(w, '2026-12-10', 250_000_000, 1200);
  await inputBill(w, 'DEC-1', '2026-12-12', 160_000_000, 500);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('GST credit carried from earlier months', () => {
  it("November's credit lowers December's cash", async () => {
    const nov = await gstSummary(w.db, '2026-11');
    expect(nov.openingCredit).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(nov.carryForward).toEqual({ cgst: 9_000_000, sgst: 9_000_000, igst: 0 });
    const dec = await gstSummary(w.db, '2026-12');
    expect(dec.openingCredit.cgst).toBe(9_000_000);
    expect(dec.openingCredit.sgst).toBe(9_000_000);
    expect(dec.netPayable.cgst).toBe(2_000_000);
    expect(dec.netPayable.sgst).toBe(2_000_000);
    expect(dec.carryForward).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    // A month before the chain starts has no opening.
    expect((await gstSummary(w.db, '2026-10')).openingCredit).toEqual({ cgst: 0, sgst: 0, igst: 0 });
  });

  it('portal figure shows the difference', async () => {
    const put = await ok(await go(w.accountant, 'PUT', '/api/gst/portal-credit/2026-11', { cgstPaise: 8_500_000, sgstPaise: 9_000_000, igstPaise: 0 }));
    expect(put).toMatchObject({ period: '2026-11', cgstPaise: 8_500_000 });
    const s = await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-11'));
    expect(s.portalCredit).toMatchObject({ cgst: 8_500_000, sgst: 9_000_000, igst: 0 });
    expect(s.portalDifference).toEqual({ cgst: -500_000, sgst: 0, igst: 0 });
    expect(s.books.openingCredit).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    // Typed again: the latest figure stands.
    await ok(await go(w.accountant, 'PUT', '/api/gst/portal-credit/2026-11', { cgstPaise: 9_000_000, sgstPaise: 9_000_000, igstPaise: 0 }));
    expect((await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-11'))).portalDifference).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    // No figure typed: none shown.
    expect((await ok(await go(w.manager, 'GET', '/api/gst/summary?period=2026-12'))).portalCredit).toBeNull();
  });

  it('supervisor cannot enter it', async () => {
    expect((await go(w.supervisor, 'PUT', '/api/gst/portal-credit/2026-11', { cgstPaise: 1, sgstPaise: 1, igstPaise: 0 })).statusCode).toBe(403);
    expect((await go(w.manager, 'PUT', '/api/gst/portal-credit/2026-11', { cgstPaise: 1, sgstPaise: 1, igstPaise: 0 })).statusCode).toBe(403);
  });

  it('opening setting starts the chain', async () => {
    await ok(await go(w.owner, 'PUT', '/api/settings/gst.itc_opening', { value: { month: '2026-11', cgstPaise: 500_000, sgstPaise: 500_000, igstPaise: 0 } }));
    const nov = await gstSummary(w.db, '2026-11');
    expect(nov.openingCredit.cgst).toBe(500_000);
    expect(nov.carryForward.cgst).toBe(9_500_000);
    expect((await gstSummary(w.db, '2026-12')).netPayable.cgst).toBe(1_500_000);
    await setSetting(w.db, 'gst.itc_opening', null);
  });
});
