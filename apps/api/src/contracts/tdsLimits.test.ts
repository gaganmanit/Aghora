import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TDS_LIMIT_BELOW_NOTE, TDS_LIMIT_PAST_YEAR_NOTE } from '@aghora/shared';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';

/**
 * Pass 12, 4.5 (research A2): the 194C limits in Settings warn on the RA bill, "CA to confirm";
 * the bill still deducts at the section's rate. Fictional names.
 */
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

let w: BillWorld;
let mohan: string;
let order: { id: string; itemId: string };
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);

/** An issued order of 300 cum at ₹1,000 a cum for `who`, with no retention. */
async function issued(who: string, title: string, extra: Record<string, unknown> = {}) {
  const card = ok(await go(w.accountant, 'POST', '/api/rate-cards', { contractorId: who, title: `${title} rates`, validFrom: '2026-11-01', items: [{ description: `${title} labour`, uom: 'cum', measureType: 'volume', ratePaise: 100_000, gstBps: 0 }] }), 201);
  const wo = ok(await go(w.accountant, 'POST', '/api/work-orders', { contractorId: who, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-11-15', retentionBps: 0, items: [{ rateItemId: card.items[0].id, qty: '300' }], ...extra }), 201);
  ok(await go(w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  const done = ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  return { id: wo.id as string, itemId: done.items[0].id as string };
}

async function measured(o: { id: string; itemId: string }, date: string, cum: string) {
  const mb = ok(await go(w.supervisor, 'POST', '/api/measurements', { workOrderId: o.id, mbDate: date, lines: [{ woItemId: o.itemId, location: 'Site', description: 'Work done', nos: '1', length: cum, breadth: '1', height: '1' }] }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await go(w.supervisor, 'POST', `/api/measurements/${mb.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/measurements/${mb.id}/approve`, {}));
}

async function posted(o: { id: string }, billDate: string) {
  const ra = ok(await go(w.accountant, 'POST', '/api/ra-bills', { workOrderId: o.id, billDate, deductions: [] }), 201);
  ok(await go(w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
}

const preview = async (o: { id: string }, billDate: string) => ok(await go(w.accountant, 'GET', `/api/work-orders/${o.id}/ra-preview?billDate=${billDate}`));

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'tds.194c_single_limit_paise', 3_000_000);
  await setSetting(w.db, 'tds.194c_year_limit_paise', 10_000_000);
  mohan = await contractor(w, 'Mohan Shuttering Labour (fictional)', 'AAAPM5555M');
  order = await issued(mohan, 'Shuttering, Verma House');
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the 194C limits in Settings (4.5)', () => {
  it('a ₹20,000 bill, first of the year, says TDS may not be due and still deducts at the section rate', async () => {
    await measured(order, '2026-12-02', '20');
    const p = await preview(order, '2026-12-03');
    expect(p).toMatchObject({ grossPaise: 2_000_000, tdsSection: '194C-IND', tdsPaise: 20_000, tdsLimitNote: TDS_LIMIT_BELOW_NOTE });
    const bill = await posted(order, '2026-12-03');
    expect(bill).toMatchObject({ tdsPaise: 20_000, tdsLimitNote: TDS_LIMIT_BELOW_NOTE });
    expect(ok(await go(w.accountant, 'GET', `/api/ra-bills/${bill.id}`)).tdsLimitNote).toBe(TDS_LIMIT_BELOW_NOTE);
  });

  it('the bill that takes the year past ₹1,00,000 says TDS applies', async () => {
    await measured(order, '2026-12-05', '30');
    await posted(order, '2026-12-06');
    await measured(order, '2026-12-08', '30');
    await posted(order, '2026-12-09');
    // ₹80,000 so far this year; ₹25,000 more takes it to ₹1,05,000.
    await measured(order, '2026-12-11', '25');
    const p = await preview(order, '2026-12-12');
    expect(p).toMatchObject({ grossPaise: 2_500_000, tdsPaise: 25_000, tdsLimitNote: TDS_LIMIT_PAST_YEAR_NOTE });
    const draft = ok(await go(w.accountant, 'POST', '/api/ra-bills', { workOrderId: order.id, billDate: '2026-12-12', deductions: [] }), 201);
    expect(draft.tdsLimitNote).toBe(TDS_LIMIT_PAST_YEAR_NOTE);
  });

  it('no limits set: no note', async () => {
    await setSetting(w.db, 'tds.194c_year_limit_paise', null);
    const fresh = await issued(mohan, 'Shuttering, porch');
    await measured(fresh, '2026-12-13', '5');
    expect((await preview(fresh, '2026-12-14')).tdsLimitNote).toBeNull();
    await setSetting(w.db, 'tds.194c_year_limit_paise', 10_000_000);
  });

  it('a section other than 194C: no note', async () => {
    const none = await issued(mohan, 'Shuttering, stair', { tdsSection: null });
    await measured(none, '2026-12-13', '5');
    const p = await preview(none, '2026-12-14');
    expect(p.tdsSection).toBeNull();
    expect(p.tdsLimitNote).toBeNull();
  });
});
