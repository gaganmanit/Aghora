import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { stockMovements } from '../db/schema/procurement.js';
import { setSetting } from '../masters/settings.js';
import { stockBalance, stockSummary } from '../procurement/stock.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 11, 3.1 (research S1): opening stock on a site, a section of the one opening. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};

interface World extends BillWorld {
  cement: string;
  sand: string;
  partner: string;
  openingId: string;
}

async function world(): Promise<World> {
  const w = await billWorld();
  const item = async (body: Record<string, unknown>) => ok(await call(w.app, w.accountant, 'POST', '/api/items', body), 201).id as string;
  const cement = await item({ code: 'CEM-OB', name: 'Cement OPC 53 (fictional)', category: 'material', uom: 'bag', gstBps: 1800 });
  const sand = await item({ code: 'SAND-OB', name: 'River sand (fictional)', category: 'material', uom: 'cft', gstBps: 500 });
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mrs A. Sharma (fictional)', profitShareBps: 10_000 }), 201);
  const opening = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201);
  return { ...w, cement, sand, partner: partner.id, openingId: opening.opening.id };
}

async function putSection(w: World, section: string, rows: unknown[], user: Signed = w.accountant) {
  const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
  return call(w.app, user, 'PUT', `/api/opening-balances/${w.openingId}/sections/${section}`, { rows, expectedRevision: now.opening.updatedAt });
}

const stockRow = (projectId: string, itemId: string, qty: string, ratePaise: number, valuePaise: number) => ({
  projectId,
  debitPaise: valuePaise,
  ref: { itemId, qty, ratePaise },
});

async function approve(w: World) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, user, 'POST', `/api/opening-balances/${w.openingId}/${action}`));
  }
}

async function ledger(w: World, code: string, projectId?: string) {
  const [row] = await w.db
    .select({ paise: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text`, n: sql<number>`count(*)::int` })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.code, code), projectId ? eq(journalLines.projectId, projectId) : undefined));
  return { paise: Number(row!.paise), lines: row!.n };
}

describe('opening stock on a site', () => {
  let w: World;
  let first: { added: number; rows: unknown[] };
  const requestId = randomUUID();
  const csv = 'item_code,qty,rate\nCEM-OB,50,350\n';
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('the CSV adds each item once', async () => {
    const url = `/api/opening-balances/${w.openingId}/site-stock/import`;
    const preview = ok(await call(w.app, w.accountant, 'POST', `${url}/preview`, { projectId: w.projectId, csv: `${csv}NOPE,2,10\n` }));
    expect(preview.rows.map((r: { status: string }) => r.status)).toEqual(['new', 'error']);
    first = ok(await call(w.app, w.accountant, 'POST', url, { projectId: w.projectId, csv, requestId }), 201);
    expect(first.added).toBe(1);
    // The same list again, as a new press: the item is already on this site's rows.
    const again = ok(await call(w.app, w.accountant, 'POST', url, { projectId: w.projectId, csv, requestId: randomUUID() }), 201);
    expect(again.added).toBe(0);
    expect(again.rows[0].status).toBe('already_there');
    // A lost answer pressed again: the first result, and nothing added.
    const retry = ok(await call(w.app, w.accountant, 'POST', url, { projectId: w.projectId, csv, requestId }), 200);
    expect(retry).toMatchObject({ ...first, replayed: true });
    const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
    expect(now.opening.bySection.site_stock.rows).toHaveLength(1);
    expect(now.opening.bySection.site_stock.rows[0]).toMatchObject({ projectId: w.projectId, debitPaise: 1_750_000, ref: { itemId: w.cement, qty: '50.000', ratePaise: 35_000 } });
  });

  it('the same item twice on one site is refused', async () => {
    const row = stockRow(w.projectId, w.cement, '50', 35_000, 1_750_000);
    fails(await putSection(w, 'site_stock', [row, row]), 422, 'OPENING_ITEM_TWICE');
  });

  it('a value that is not quantity times rate is refused', async () => {
    fails(await putSection(w, 'site_stock', [stockRow(w.projectId, w.cement, '50', 35_000, 1_700_000)]), 422, 'OPENING_STOCK_ROW');
  });

  it('refused after the site has movements', async () => {
    // A delivery is already on the other site.
    await w.db.insert(stockMovements).values({ projectId: w.otherProjectId, itemId: w.sand, date: '2026-12-02', type: 'GRN_IN', qty: '100', unitCostPaise: 6_000, valuePaise: 600_000, sourceType: 'grn', createdBy: w.owner.id });
    fails(await putSection(w, 'site_stock', [stockRow(w.projectId, w.cement, '50', 35_000, 1_750_000), stockRow(w.otherProjectId, w.cement, '10', 35_000, 350_000)]), 409, 'OPENING_STOCK_AFTER_MOVEMENTS');
  });

  it('fifty bags at ₹350 are worth ₹17,500', async () => {
    ok(await putSection(w, 'partners', [{ partyId: w.partner, creditPaise: 1_750_000, ref: { ledger: 'capital' } }]));
    await approve(w);
    const bal = await stockBalance(w.db, w.projectId, w.cement);
    expect(bal).toEqual({ qtyMilli: 50_000n, valuePaise: 1_750_000 });
    expect((await ledger(w, '1195', w.projectId)).paise).toBe(1_750_000);
    expect((await ledger(w, '5620')).lines).toBe(0);
    const [mv] = await w.db.select().from(stockMovements).where(and(eq(stockMovements.type, 'OPENING'), eq(stockMovements.projectId, w.projectId)));
    const now = ok(await call(w.app, w.accountant, 'GET', '/api/opening-balances/current'));
    expect(mv).toMatchObject({ date: '2026-12-01', qty: '50.000', unitCostPaise: 35_000, valuePaise: 1_750_000, sourceType: 'opening_balance', sourceId: w.openingId, sourceNo: now.opening.docNo, journalEntryId: now.opening.journalEntryId });
  });

  it('stock from the start date shows it', async () => {
    const s = await stockSummary(w.db, { from: '2026-12-01', to: '2026-12-31', projectId: w.projectId });
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ itemId: w.cement, openingQty: '0.000', receivedQty: '50.000', receivedValuePaise: 1_750_000, closingQty: '50.000' });
    expect(s.projects[0]).toMatchObject({ closingValuePaise: 1_750_000, ledgerPaise: 1_750_000, differencePaise: 0 });
  });

  it('a later audit of 48 values the shortage at ₹350', async () => {
    await setSetting(w.db, 'stock_audit.tolerance_pct', 5);
    const a = ok(await call(w.app, w.supervisor, 'POST', '/api/stock-audits', { projectId: w.projectId, auditDate: '2026-12-10' }), 201);
    expect(a.lines.find((l: { itemId: string }) => l.itemId === w.cement).bookQty).toBe('50.000');
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/stock-audits/${a.id}`, { lines: [{ itemId: w.cement, countedQty: '48' }] }));
    ok(await call(w.app, w.supervisor, 'POST', `/api/stock-audits/${a.id}/submit`, {}));
    const posted = ok(await call(w.app, w.manager, 'POST', `/api/stock-audits/${a.id}/approve`, { comment: 'Two bags set hard' }));
    expect(posted.shortagePaise).toBe(70_000);
    const line = posted.lines.find((l: { itemId: string }) => l.itemId === w.cement);
    expect(line).toMatchObject({ unitCostPaise: 35_000, varianceValuePaise: -70_000 });
    expect((await ledger(w, '5620', w.projectId)).paise).toBe(70_000);
  });
});

describe('cancelling the opening', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('takes the opening stock back out', async () => {
    ok(await putSection(w, 'site_stock', [stockRow(w.projectId, w.sand, '200.5', 6_000, 1_203_000)]));
    ok(await putSection(w, 'partners', [{ partyId: w.partner, creditPaise: 1_203_000, ref: { ledger: 'capital' } }]));
    await approve(w);
    expect(await stockBalance(w.db, w.projectId, w.sand)).toEqual({ qtyMilli: 200_500n, valuePaise: 1_203_000 });
    ok(await call(w.app, w.owner, 'POST', `/api/opening-balances/${w.openingId}/cancel`, { comment: 'Wrong start date' }));
    expect(await stockBalance(w.db, w.projectId, w.sand)).toEqual({ qtyMilli: 0n, valuePaise: 0 });
    const moves = await w.db.select({ qty: stockMovements.qty, type: stockMovements.type }).from(stockMovements).where(eq(stockMovements.itemId, w.sand));
    expect(moves.map((m) => [m.type, m.qty]).sort()).toEqual([
      ['OPENING', '-200.500'],
      ['OPENING', '200.500'],
    ]);
    // A new opening may bring the same stock in again: the cancelled opening's movements do not count.
    const opening = ok(await call(w.app, w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201);
    w.openingId = opening.opening.id;
    ok(await putSection(w, 'site_stock', [stockRow(w.projectId, w.sand, '200.5', 6_000, 1_203_000)]));
  });
});
