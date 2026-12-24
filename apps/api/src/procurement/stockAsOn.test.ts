import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { stockSummary } from './stock.js';

/** Pass 10, 3.1: stock as on a date, read only from stock movements (ruling 8). */
let w: BillWorld;
let cement: string;
let sand: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** A delivery as the GRN posts it: a GRN_IN movement and Dr 1195 Site Stock, Cr 2110 for the supplier. */
async function received(itemId: string, date: string, qty: string, unitCostPaise: number) {
  const value = Math.round(Number(qty) * unitCostPaise);
  const id = randomUUID();
  const entry = await w.db.transaction(async (tx) =>
    postEntry(tx, {
      date, narration: `Fictional delivery of ${qty}`, sourceType: 'grn', sourceId: id, prefix: 'JV',
      lines: [
        { accountId: (await systemAccount(tx, '1195')).id, projectId: w.projectId, debitPaise: value },
        { accountId: (await systemAccount(tx, '2110')).id, partyId: w.vendorId, projectId: w.projectId, creditPaise: value },
      ],
    }, { id: w.owner.id, role: 'owner' }),
  );
  await w.db.insert(stockMovements).values({
    id, projectId: w.projectId, itemId, date, type: 'GRN_IN', qty, unitCostPaise, valuePaise: value, sourceType: 'test', journalEntryId: entry.entryId, createdBy: w.owner.id,
  });
}

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Fictional cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  sand = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'SND', name: 'Fictional river sand', category: 'material', uom: 'cft', gstBps: 500 }), 201).id;
  await received(cement, '2027-03-20', '100', 38_000);
  ok(await call(w.app, w.manager, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: '2027-04-02', qty: '30' }), 201);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('stock as on a date', () => {
  it('stock on 31 March leaves out April\'s issues', async () => {
    const march = await stockSummary(w.db, { from: '2027-03-01', to: '2027-03-31' });
    const row = march.rows.find((r) => r.itemId === cement)!;
    expect(row).toMatchObject({ openingQty: '0.000', receivedQty: '100.000', issuedQty: '0.000', closingQty: '100.000', closingValuePaise: 3_800_000 });
    const april = await stockSummary(w.db, { from: '2027-04-01', to: '2027-04-30' });
    expect(april.rows.find((r) => r.itemId === cement)).toMatchObject({ openingQty: '100.000', openingValuePaise: 3_800_000, receivedQty: '0.000', issuedQty: '30.000', closingQty: '70.000', closingValuePaise: 2_660_000 });
  });

  it('value ties to the 1195 ledger', async () => {
    for (const to of ['2027-03-31', '2027-04-30']) {
      const s = await stockSummary(w.db, { from: '2027-03-01', to, projectId: w.projectId });
      const p = s.projects.find((x) => x.projectId === w.projectId)!;
      expect(p.ledgerPaise).toBe(p.closingValuePaise);
      expect(p.differencePaise).toBe(0);
    }
  });

  it('a return nets the issue', async () => {
    await received(sand, '2026-11-02', '50', 6_000);
    const issue = ok(await call(w.app, w.manager, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: sand, date: '2026-11-03', qty: '20' }), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/stock/issues/${issue.id}/return`, { qty: '8', date: '2026-11-03', reason: 'Unused after the plaster' }), 201);
    const s = await stockSummary(w.db, { from: '2026-11-01', to: '2026-11-30', projectId: w.projectId });
    expect(s.rows.find((r) => r.itemId === sand)).toMatchObject({ receivedQty: '50.000', issuedQty: '12.000', closingQty: '38.000' });
    expect(s.projects[0]!.differencePaise).toBe(0);
  });

  it('the route gives a CSV for the office', async () => {
    const res = await call(w.app, w.accountant, 'GET', `/api/stock/summary?from=2027-03-01&to=2027-03-31&format=csv`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body).toContain('Fictional cement OPC 53');
    expect(res.body).toContain('38000.00');
  });

  it('supervisor sees quantities only', async () => {
    const body = ok(await call(w.app, w.supervisor, 'GET', '/api/stock/summary?from=2027-03-01&to=2027-04-30'));
    expect(body.rows.length).toBeGreaterThan(0);
    for (const r of body.rows) {
      expect(r.projectId).toBe(w.projectId);
      expect(r).not.toHaveProperty('valuePaise');
      expect(r).not.toHaveProperty('closingValuePaise');
      expect(r).not.toHaveProperty('openingValuePaise');
    }
    expect(body).not.toHaveProperty('projects');
    expect(JSON.stringify(body)).not.toMatch(/Paise/);
    expect((await call(w.app, w.supervisor, 'GET', `/api/stock/summary?from=2027-03-01&to=2027-04-30&projectId=${w.otherProjectId}`)).statusCode).toBe(403);
  });
});
