import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SAC } from '@aghora/shared';
import { parties } from '../db/schema/masters.js';
import { createSalesCreditNote } from '../sales/creditNotes.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { gstr1Summary } from './outward.js';
import { gstSummary } from '../reports/gst-summary.js';

/**
 * Pass 10 review I-5: credit notes are GSTR-1 table 9B, and the HSN summary (table 12) and B2C
 * others (table 7) are net of them, so GSTR-1 agrees with the GSTR-3B working.
 */
let w: BillWorld;
let walkIn: string;
const steps = [['accountant', 'submit'], ['manager', 'verify'], ['owner', 'approve']] as const;
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);

async function invoice(partyId: string, invoiceDate: string, taxablePaise: number) {
  const i = await go(w.accountant, 'POST', '/api/sales-invoices', {
    partyId, projectId: w.projectId, invoiceDate, placeOfSupply: '23',
    lines: [{ description: 'Flat, stage demand', sac: DEFAULT_SAC, taxablePaise, gstBps: 1800 }],
  });
  expect(i.statusCode, i.body).toBe(201);
  const id = i.json().id as string;
  for (const [u, a] of steps) expect((await go(w[u], 'POST', `/api/sales-invoices/${id}/${a}`, {})).statusCode).toBe(200);
  return id;
}
async function creditNote(invoiceId: string, noteDate: string, taxablePaise: number) {
  const id = await w.db.transaction((tx) =>
    createSalesCreditNote(tx, { invoiceId, noteDate, reason: 'Agreed credit for tiles left out', description: 'Agreed credit CR-1', taxablePaise, gstBps: 1800 }, { id: w.accountant.id, role: 'accountant' }),
  );
  for (const [u, a] of steps) {
    const r = await go(w[u], 'POST', `/api/sales-credit-notes/${id}/${a}`, {});
    expect(r.statusCode, r.body).toBe(200);
  }
}

beforeAll(async () => {
  w = await billWorld();
  const [p] = await w.db.insert(parties).values({ type: 'client', name: 'Mrs A. Sharma (fictional)', gstin: null, stateCode: '23' }).returning({ id: parties.id });
  walkIn = p!.id;
  // December: a registered buyer's invoice of ₹10,00,000 and an unregistered buyer's of ₹5,00,000, at 18%.
  // Later in December: a ₹1,00,000 credit note on each of the first two.
  const registered = await invoice(w.gstClientId, '2026-12-05', 100_000_000);
  const unregistered = await invoice(walkIn, '2026-12-06', 50_000_000);
  await invoice(w.gstClientId, '2026-12-07', 20_000_000);
  await creditNote(registered, '2026-12-20', 10_000_000);
  await creditNote(unregistered, '2026-12-21', 10_000_000);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('review I-5: GSTR-1 credit notes', () => {
  it('lists both notes as table 9B, note-wise and rate-wise, with the table each goes in', async () => {
    const g = await gstr1Summary(w.db, '2026-12');
    expect(g.creditNotes).toEqual([
      expect.objectContaining({ noteNo: 'CN/26-27/00001', registered: true, table: 'cdnr', gstin: '23AAACV1234K1Z2', noteType: 'C', rates: [{ gstBps: 1800, taxablePaise: 10_000_000, igstPaise: 0, cgstPaise: 900_000, sgstPaise: 900_000 }] }),
      expect.objectContaining({ noteNo: 'CN/26-27/00002', registered: false, table: 'b2cs', gstin: null, rates: [{ gstBps: 1800, taxablePaise: 10_000_000, igstPaise: 0, cgstPaise: 900_000, sgstPaise: 900_000 }] }),
    ]);
    expect(g.totals.creditNotes).toEqual({ taxablePaise: 20_000_000, igstPaise: 0, cgstPaise: 1_800_000, sgstPaise: 1_800_000 });
  });

  it('nets HSN (table 12) and B2C others (table 7)', async () => {
    const g = await gstr1Summary(w.db, '2026-12');
    expect(g.hsnB2b).toEqual([{ sac: DEFAULT_SAC, gstBps: 1800, count: 2, taxablePaise: 110_000_000, igstPaise: 0, cgstPaise: 9_900_000, sgstPaise: 9_900_000 }]);
    expect(g.hsnB2c).toEqual([{ sac: DEFAULT_SAC, gstBps: 1800, count: 1, taxablePaise: 40_000_000, igstPaise: 0, cgstPaise: 3_600_000, sgstPaise: 3_600_000 }]);
    expect(g.b2cs).toEqual([{ placeOfSupply: '23', type: 'intra', gstBps: 1800, taxablePaise: 40_000_000, igstPaise: 0, cgstPaise: 3_600_000, sgstPaise: 3_600_000 }]);
  });

  it("GSTR-1's totals agree with the GSTR-3B working", async () => {
    const g = await gstr1Summary(w.db, '2026-12');
    const s = await gstSummary(w.db, '2026-12');
    expect({ cgst: g.totals.all.cgstPaise, sgst: g.totals.all.sgstPaise, igst: g.totals.all.igstPaise }).toEqual(s.output.totals);
    expect(s.output.totals).toEqual({ cgst: 13_500_000, sgst: 13_500_000, igst: 0 });
  });
});
