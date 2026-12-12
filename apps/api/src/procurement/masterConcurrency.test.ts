import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { items, purchaseOrders, vendorItems } from '../db/schema/procurement.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let sequence = 0;

const ok = (response: { statusCode: number; body: string }, status = 200) => {
  expect(response.statusCode, response.body).toBe(status);
  return JSON.parse(response.body);
};

const itemBody = (code: string) => ({
  code, name: `Fictional master ${code.trim()}`, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800,
});

async function newItem(by: Signed = w.accountant) {
  return ok(await call(w.app, by, 'POST', '/api/items', itemBody(`M6-ITEM-${++sequence}`)), 201);
}

async function newVendor(by: Signed = w.accountant) {
  return ok(await call(w.app, by, 'POST', '/api/parties', {
    type: 'vendor', name: `Fictional M6 vendor ${++sequence}`, stateCode: '23',
  }), 201);
}

const mappingBody = (vendorId: string, itemId: string, ratePaise = 40_000) => ({
  vendorId, itemId, ratePaise, gstBps: 1800, preferredRank: 1, validFrom: todayIst(),
});

beforeAll(async () => {
  w = await billWorld();
}, 60_000);

afterAll(async () => { await w?.ctx.close(); });

describe('concurrent procurement master writes', () => {
  it('gives one normalized item-code creator a stable 409 and persists only the winner', async () => {
    const normalized = 'M6-CONCURRENT-CODE';
    const responses = await Promise.all([
      call(w.app, w.accountant, 'POST', '/api/items', itemBody(`  ${normalized.toLowerCase()}  `)),
      call(w.app, w.manager, 'POST', '/api/items', itemBody(normalized)),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const winner = responses.find((r) => r.statusCode === 201)!;
    const loser = responses.find((r) => r.statusCode === 409)!;
    expect(loser.json()).toMatchObject({ code: 'ITEM_CODE_TAKEN' });
    const persisted = await w.db.select().from(items).where(eq(items.code, normalized));
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ id: winner.json().id, code: normalized });
    const retry = await call(w.app, w.owner, 'POST', '/api/items', itemBody(normalized.toLowerCase()));
    expect(retry.statusCode, retry.body).toBe(409);
    expect(retry.json().code).toBe('ITEM_CODE_TAKEN');
  });

  it('preserves the losing item when concurrent renames target the same normalized code', async () => {
    const originals = await Promise.all([newItem(), newItem()]);
    const normalized = 'M6-CONCURRENT-RENAME';
    const responses = await Promise.all(originals.map((item, i) => call(
      w.app, i === 0 ? w.accountant : w.manager, 'PATCH', `/api/items/${item.id}`,
      { code: i === 0 ? ` ${normalized.toLowerCase()} ` : normalized },
    )));
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const loserIndex = responses.findIndex((r) => r.statusCode === 409);
    expect(responses[loserIndex]!.json().code).toBe('ITEM_CODE_TAKEN');
    const persisted = await w.db.select().from(items).where(eq(items.code, normalized));
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.id).toBe(responses.find((r) => r.statusCode === 200)!.json().id);
    const unchanged = ok(await call(w.app, w.owner, 'GET', `/api/items/${originals[loserIndex]!.id}`));
    expect(unchanged.code).toBe(originals[loserIndex]!.code);
  });

  it('gives one vendor-item mapping creator a stable 409 without overwriting the winner rate', async () => {
    const vendor = await newVendor();
    const item = await newItem();
    const responses = await Promise.all([
      call(w.app, w.accountant, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id, 40_000)),
      call(w.app, w.manager, 'POST', '/api/vendor-items', mappingBody(vendor.id.toUpperCase(), item.id.toUpperCase(), 41_000)),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const winner = responses.find((r) => r.statusCode === 201)!.json();
    expect(responses.find((r) => r.statusCode === 409)!.json().code).toBe('ALREADY_MAPPED');
    const persisted = await w.db.select().from(vendorItems).where(and(
      eq(vendorItems.vendorId, vendor.id), eq(vendorItems.itemId, item.id),
    ));
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ id: winner.id, ratePaise: winner.ratePaise });
    const retry = await call(w.app, w.owner, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id, 99_999));
    expect(retry.statusCode, retry.body).toBe(409);
    expect(retry.json().code).toBe('ALREADY_MAPPED');
    expect(ok(await call(w.app, w.owner, 'GET', `/api/vendor-items?vendorId=${vendor.id}`)))
      .toEqual([expect.objectContaining({ id: winner.id, ratePaise: winner.ratePaise })]);
  });
});

describe('procurement master office and site permissions', () => {
  it.each(['owner', 'manager', 'accountant'] as const)('%s can create and edit items and vendor rates', async (role) => {
    const user = w[role];
    const item = await newItem(user);
    const vendor = await newVendor(user);
    const mapping = ok(await call(w.app, user, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id)), 201);
    expect(ok(await call(w.app, user, 'PATCH', `/api/items/${item.id}`, { name: 'Fictional updated item' })).name)
      .toBe('Fictional updated item');
    expect(ok(await call(w.app, user, 'PATCH', `/api/vendor-items/${mapping.id}`, { ratePaise: 45_000 })).ratePaise)
      .toBe(45_000);
    expect(ok(await call(w.app, user, 'GET', `/api/items/${item.id}`)).vendors)
      .toEqual([expect.objectContaining({ id: mapping.id, ratePaise: 45_000 })]);
  });

  it('lets the site read items but neither see rates nor mutate procurement masters', async () => {
    const vendor = await newVendor();
    const item = await newItem();
    const mapping = ok(await call(w.app, w.owner, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id)), 201);
    const denied = await Promise.all([
      call(w.app, w.supervisor, 'POST', '/api/items', itemBody('M6-SITE-DENIED')),
      call(w.app, w.supervisor, 'PATCH', `/api/items/${item.id}`, { active: false }),
      call(w.app, w.supervisor, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id)),
      call(w.app, w.supervisor, 'PATCH', `/api/vendor-items/${mapping.id}`, { active: false }),
      call(w.app, w.supervisor, 'GET', `/api/vendor-items?vendorId=${vendor.id}`),
      call(w.app, w.supervisor, 'GET', `/api/vendors/${vendor.id}`),
    ]);
    for (const response of denied) {
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json().code).toBe('FORBIDDEN');
    }
    const siteView = ok(await call(w.app, w.supervisor, 'GET', `/api/items/${item.id}`));
    expect(siteView).toMatchObject({ id: item.id, active: true, vendors: [] });
    expect(ok(await call(w.app, w.owner, 'GET', `/api/items/${item.id}`)).vendors)
      .toEqual([expect.objectContaining({ id: mapping.id, ratePaise: 40_000, active: true })]);
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/items')))
      .toContainEqual(expect.objectContaining({ id: item.id }));
  });
});

async function verifiedOrder() {
  const vendor = await newVendor();
  const item = await newItem();
  const rate = ok(await call(w.app, w.accountant, 'POST', '/api/vendor-items', mappingBody(vendor.id, item.id)), 201);
  const visit = ok(await call(w.app, w.manager, 'POST', `/api/vendors/${vendor.id}/verifications`, {
    outcome: 'verified', note: 'Fictional local test yard', lat: 23.25, lng: 77.41,
  }), 201);
  ok(await upload(w.app, w.manager, { docType: 'vendor_verification', docId: visit.id }, {
    filename: 'fictional-yard.jpg', content: SAMPLE.jpeg,
  }), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/vendor-verifications/${visit.id}/record`));
  const po = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-orders', {
    vendorId: vendor.id, projectId: w.projectId, poDate: todayIst(),
    lines: [{ itemId: item.id, qty: '10', ratePaise: 40_000, gstBps: 1800 }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/purchase-orders/${po.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${po.id}/verify`, {}));
  return { vendor, item, rate, po };
}

describe('PO approval revalidates masters after verification', () => {
  it.each([
    ['vendor', 'BAD_PARTY'],
    ['item', 'ITEM_INACTIVE'],
    ['rate', 'VENDOR_ITEM_NOT_MAPPED'],
  ] as const)('rejects an inactive %s without issuing the verified purchase order', async (kind, expectedCode) => {
    const { vendor, item, rate, po } = await verifiedOrder();
    const endpoint = kind === 'vendor' ? `/api/parties/${vendor.id}`
      : kind === 'item' ? `/api/items/${item.id}` : `/api/vendor-items/${rate.id}`;
    ok(await call(w.app, w.accountant, 'PATCH', endpoint, { active: false }));
    const approval = await call(w.app, w.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {});
    expect(approval.statusCode, `${kind} deactivated after verify: ${approval.body}`).toBe(422);
    expect(approval.json().code).toBe(expectedCode);
    const [unchanged] = await w.db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(unchanged).toMatchObject({ status: 'verified', docNo: null, issuedAt: null });
    // Reactivating the same master permits a clean retry of the original order.
    ok(await call(w.app, w.accountant, 'PATCH', endpoint, { active: true }));
    ok(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
    const [issued] = await w.db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(issued).toMatchObject({ status: 'posted', receiptStatus: 'open' });
    expect(issued!.docNo).toMatch(/^PO\//);
    expect(issued!.issuedAt).toBeInstanceOf(Date);
  });
});
