import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { parties } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, entryLines, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused, worksJob } from '../works/billFixture.js';
import { cashPurchasesByTrade } from './siteCash.js';

/** Pass 12, 3.8: what a site cash spend bought, against the job, with the books unchanged. Fictional names. */
let w: VoucherWorld;
let projectId: string;
let putty: string;
let materials: string;
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const photo = (u: Signed, id: string) => upload(w.app, u, { docType: 'site_cash', docId: id }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
async function approve(id: string) {
  ok(await photo(w.supervisor, id), 201);
  ok(await go(w.supervisor, 'POST', `/api/site-cash/${id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/site-cash/${id}/verify`, {}));
  return ok(await go(w.accountant, 'POST', `/api/site-cash/${id}/approve`, {}));
}
const spend = (extra: Record<string, unknown> = {}) =>
  go(w.supervisor, 'POST', '/api/site-cash', { projectId, date: '2026-12-20', kind: 'spend', accountId: materials, amountPaise: 85_000, note: 'Putty from the hardware shop', ...extra });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  projectId = (await worksJob(w)).booking.projectId;
  materials = (await systemAccount(w.db, '5100')).id;
  const [p] = await w.db.insert(items).values({ code: 'PUTTY-CASH', name: 'Wall putty (fictional)', category: 'material', uom: 'kg', gstBps: 1800 }).returning({ id: items.id });
  putty = p!.id;
  const imprest = (await systemAccount(w.db, '1160')).id;
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-12-01', prefix: 'CV', sourceType: 'imprest_fixture', sourceId: randomUUID(), narration: 'Imprest to site',
      lines: [{ accountId: imprest, projectId, debitPaise: 500_000 }, { accountId: w.A['1110']!, creditPaise: 500_000 }],
    }, w.owner),
  );
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('what site cash bought (3.8)', () => {
  it('₹850 of putty appears under the putty line of the job; the books are unchanged', async () => {
    const plain = await approve(ok(await spend(), 201).id);
    const bought = ok(await spend({ itemId: putty, itemQty: '20', trade: 'painting' }), 201);
    expect(bought).toMatchObject({ itemId: putty, itemName: 'Wall putty (fictional)', itemUom: 'kg', itemQty: '20.000', trade: 'painting' });
    const posted = await approve(bought.id);
    const strip = (rows: Array<Record<string, unknown>>) => rows.map(({ code, debit, credit, projectId: p }) => ({ code, debit, credit, projectId: p }));
    expect(strip(await entryLines(w.db, posted.journalEntryId))).toEqual(strip(await entryLines(w.db, plain.journalEntryId)));
    const rows = await cashPurchasesByTrade(w.db, projectId);
    expect(rows).toEqual([
      expect.objectContaining({ trade: 'painting', label: 'Painting', itemId: putty, itemName: 'Wall putty (fictional)', uom: 'kg', qty: '20.000', paise: 85_000, note: 'Bought in cash, not in stock' }),
    ]);
  });

  it('an item without a quantity is refused', async () => {
    refused(await spend({ itemId: putty }), 422, 'SITE_CASH_ITEM_QTY');
    refused(await spend({ itemQty: '5' }), 422, 'SITE_CASH_ITEM_QTY');
    refused(await spend({ trade: 'rcc' }), 422, 'TRADE_NOT_ON_JOB');
  });

  it('kharchi cannot carry an item', async () => {
    const [l] = await w.db.insert(parties).values({ type: 'labour', name: 'Bhola (fictional labourer)' }).returning({ id: parties.id });
    refused(
      await go(w.supervisor, 'POST', '/api/site-cash', { projectId, date: '2026-12-20', kind: 'kharchi', labourPartyId: l!.id, amountPaise: 20_000, itemId: putty, itemQty: '2' }),
      422,
      'SITE_CASH_KHARCHI_ITEM',
    );
  });
});
