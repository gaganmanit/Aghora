import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { seedStarterItems, STARTER_ITEMS } from './items.js';

let w: BillWorld;
let vendorId: string; // MP vendor, verified in the tests below
let cement: string;
let steel: string;
let sand: string;
let lakh: number;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;

async function newItem(u: Signed, body: Record<string, unknown>) {
  return ok(await call(w.app, u, 'POST', '/api/items', body), 201).id as string;
}

async function map(vendor: string, itemId: string, ratePaise: number, gstBps: number, rank = 1) {
  return ok(await call(w.app, w.accountant, 'POST', '/api/vendor-items', { vendorId: vendor, itemId, ratePaise, gstBps, preferredRank: rank, validFrom: '2026-11-01' }), 201);
}

/** Verifies a vendor with a photo and the phone's location, as the manager. */
async function verify(vendor: string) {
  const visit = ok(await call(w.app, w.manager, 'POST', `/api/vendors/${vendor}/verifications`, { outcome: 'verified', note: 'Yard seen', lat: 23.25, lng: 77.41 }), 201);
  ok(await upload(w.app, w.manager, { docType: 'vendor_verification', docId: visit.id }, { filename: 'yard.jpg', content: SAMPLE.jpeg }), 201);
  return ok(await call(w.app, w.manager, 'POST', `/api/vendor-verifications/${visit.id}/record`));
}

type PoLineIn = { itemId: string; qty: string; ratePaise: number; gstBps: number; indentLineId?: string };

async function draftPo(lines: PoLineIn[], opts: { vendor?: string; projectId?: string; by?: Signed; expectedDate?: string } = {}) {
  return ok(
    await call(w.app, opts.by ?? w.accountant, 'POST', '/api/purchase-orders', {
      vendorId: opts.vendor ?? vendorId,
      projectId: opts.projectId ?? w.projectId,
      poDate: '2026-12-01',
      expectedDate: opts.expectedDate ?? '2026-12-05',
      terms: 'Delivery at site. Payment 30 days.',
      lines,
    }),
    201,
  );
}

/** Draft → submitted (accountant) → verified (manager); returns the order. */
async function verifiedPo(lines: PoLineIn[], opts: Parameters<typeof draftPo>[1] = {}) {
  const po = await draftPo(lines, opts);
  ok(await call(w.app, opts.by ?? w.accountant, 'POST', `/api/purchase-orders/${po.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${po.id}/verify`, {}));
  return po;
}

async function issuedPo(lines: PoLineIn[], opts: Parameters<typeof draftPo>[1] = {}) {
  const po = await verifiedPo(lines, opts);
  return ok(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
}

async function receive(po: { id: string; lines: Array<{ id: string }> }, qtys: Array<[string, string?, string?]>, by: Signed = w.supervisor, date = '2026-12-03') {
  const g = ok(
    await call(w.app, by, 'POST', '/api/grns', {
      purchaseOrderId: po.id,
      grnDate: date,
      challanNo: 'CH-1',
      vehicleNo: 'mp04 ab 1234',
      lines: qtys.map(([received, rejected, reason], i) => ({ poLineId: po.lines[i]!.id, receivedQty: received, rejectedQty: rejected ?? '0', rejectReason: reason })),
    }),
    201,
  );
  return call(w.app, by, 'POST', `/api/grns/${g.id}/submit`, {});
}

beforeAll(async () => {
  w = await billWorld();
  const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Shree Cement Traders', gstin: '23ABCDE1234F1Z5', stateCode: '23' }).returning();
  vendorId = v!.id;
  cement = await newItem(w.accountant, { code: 'cem-opc53', name: 'Cement OPC 53', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800, reorderLevel: '50' });
  steel = await newItem(w.manager, { code: 'STL-12', name: 'TMT 12 mm', category: 'material', uom: 'kg', hsnSac: '7214', gstBps: 1800 });
  sand = await newItem(w.owner, { code: 'SND', name: 'River sand', category: 'material', uom: 'cft', gstBps: 500 });
  lakh = 1_00_000_00;
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('item master', () => {
  it('stores codes upper case, refuses duplicates, rates outside gst.rates and supervisors', async () => {
    const [row] = await w.db.select().from(items).where(eq(items.id, cement));
    expect(row!.code).toBe('CEM-OPC53');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM-OPC53', name: 'x', category: 'material', uom: 'bag', gstBps: 1800 }))).toBe('ITEM_CODE_TAKEN');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'X1', name: 'x', category: 'material', uom: 'bag', gstBps: 1700 }))).toBe('GST_RATE_NOT_ALLOWED');
    expect((await call(w.app, w.supervisor, 'POST', '/api/items', { code: 'X2', name: 'x', category: 'tool', uom: 'nos', gstBps: 1800 })).statusCode).toBe(403);
    // Supervisors read the item master (to raise indents).
    expect(ok(await call(w.app, w.supervisor, 'GET', '/api/items')).length).toBe(3);
  });

  it('seeds the starter list only on request, once', async () => {
    const t = await (await import('../test/helpers.js')).createTestDb();
    try {
      const { seed } = await import('../db/seed.js');
      await seed(t.db);
      expect(await t.db.select().from(items)).toHaveLength(0); // never automatic
      expect(await seedStarterItems(t.db)).toBe(STARTER_ITEMS.length);
      expect(await seedStarterItems(t.db)).toBe(0);
    } finally {
      await t.drop();
    }
  });
});

describe('vendor verification', () => {
  it('only an owner or manager records a visit; verified needs a photo and the location', async () => {
    expect((await call(w.app, w.accountant, 'POST', `/api/vendors/${vendorId}/verifications`, { outcome: 'verified' })).statusCode).toBe(403);
    const noPhoto = ok(await call(w.app, w.manager, 'POST', `/api/vendors/${vendorId}/verifications`, { outcome: 'verified', lat: 23.2, lng: 77.4 }), 201);
    expect(code(await call(w.app, w.manager, 'POST', `/api/vendor-verifications/${noPhoto.id}/record`))).toBe('PHOTO_REQUIRED');
    const noGeo = ok(await call(w.app, w.manager, 'POST', `/api/vendors/${vendorId}/verifications`, { outcome: 'verified' }), 201);
    ok(await upload(w.app, w.manager, { docType: 'vendor_verification', docId: noGeo.id }, { filename: 'a.jpg', content: SAMPLE.jpeg }), 201);
    expect(code(await call(w.app, w.manager, 'POST', `/api/vendor-verifications/${noGeo.id}/record`))).toBe('LOCATION_REQUIRED');
    ok(await call(w.app, w.manager, 'POST', `/api/vendor-verifications/${noGeo.id}/discard`));
    // The accountant cannot attach photos to a visit either.
    expect((await upload(w.app, w.accountant, { docType: 'vendor_verification', docId: noPhoto.id }, { filename: 'a.jpg', content: SAMPLE.jpeg })).statusCode).toBe(403);

    const profile = await verify(vendorId);
    expect(profile.verificationStatus).toBe('verified');
    expect(profile.verification).toMatchObject({ outcome: 'verified', lat: 23.25, lng: 77.41, createdByName: 'manager' });
    expect(profile.verification.attachments).toHaveLength(1);
  });

  it('a rejection needs a reason; a GSTIN or bank change makes a verified vendor unverified', async () => {
    const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fly-by Traders', gstin: '23AAAAA1111A1Z5', stateCode: '23' }).returning();
    expect((await call(w.app, w.owner, 'POST', `/api/vendors/${v!.id}/verifications`, { outcome: 'rejected' })).statusCode).toBe(400);
    const visit = ok(await call(w.app, w.owner, 'POST', `/api/vendors/${v!.id}/verifications`, { outcome: 'rejected', note: 'No yard at the address' }), 201);
    expect(ok(await call(w.app, w.owner, 'POST', `/api/vendor-verifications/${visit.id}/record`)).verificationStatus).toBe('rejected');

    await verify(v!.id);
    ok(await call(w.app, w.accountant, 'PATCH', `/api/parties/${v!.id}`, { phone: '9800011111', creditDays: 30, tradeName: 'Fly-by Cement' }));
    expect(ok(await call(w.app, w.owner, 'GET', `/api/vendors/${v!.id}`)).verificationStatus).toBe('verified');
    ok(await call(w.app, w.accountant, 'PATCH', `/api/parties/${v!.id}`, { bank: { accountName: 'Fly-by', accountNo: '1234567890', ifsc: 'SBIN0001234' } }));
    expect(ok(await call(w.app, w.owner, 'GET', `/api/vendors/${v!.id}`)).verificationStatus).toBe('unverified');
    const resets = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, v!.id), eq(auditLog.action, 'verification_reset')));
    expect(resets).toHaveLength(1);

    await verify(v!.id);
    ok(await call(w.app, w.accountant, 'PATCH', `/api/parties/${v!.id}`, { gstin: '23AAAAA1111A2Z5' }));
    const after = ok(await call(w.app, w.owner, 'GET', `/api/vendors/${v!.id}`));
    expect(after).toMatchObject({ verificationStatus: 'unverified', creditDays: 30, tradeName: 'Fly-by Cement' });
  });

  it('lists vendors with status and mapped items for the office only', async () => {
    await map(vendorId, cement, 38000, 1800);
    expect(code(await call(w.app, w.accountant, 'POST', '/api/vendor-items', { vendorId, itemId: cement, ratePaise: 1, gstBps: 1800, preferredRank: 1, validFrom: '2026-11-01' }))).toBe('ALREADY_MAPPED');
    const list = ok(await call(w.app, w.accountant, 'GET', '/api/vendors'));
    expect(list.find((v: { id: string }) => v.id === vendorId)).toMatchObject({ verificationStatus: 'verified', itemCount: 1 });
    expect((await call(w.app, w.supervisor, 'GET', '/api/vendors')).statusCode).toBe(403);
    const item = ok(await call(w.app, w.accountant, 'GET', `/api/items/${cement}`));
    expect(item.vendors).toEqual([expect.objectContaining({ vendorId, ratePaise: 38000, preferredRank: 1 })]);
  });
});

describe('purchase orders', () => {
  it('works out GST by vendor state against the site state and numbers only on approval', async () => {
    const intra = await draftPo([{ itemId: cement, qty: '100', ratePaise: 38000, gstBps: 1800 }]);
    expect(intra).toMatchObject({ docNo: null, interState: false, taxablePaise: 38_00_000, cgstPaise: 3_42_000, sgstPaise: 3_42_000, igstPaise: 0, totalPaise: 44_84_000 });
    expect(intra.lines[0]).toMatchObject({ unit: 'bag', hsnSac: '2523', description: 'Cement OPC 53' });
    const inter = await draftPo([{ itemId: steel, qty: '1000', ratePaise: 6500, gstBps: 1800 }], { vendor: w.mhVendorId });
    expect(inter).toMatchObject({ interState: true, igstPaise: 11_70_000, cgstPaise: 0 });
    // Supervisors do not create orders.
    expect((await call(w.app, w.supervisor, 'POST', '/api/purchase-orders', {})).statusCode).toBe(403);
  });

  it('refuses approval for an unverified or unmapped vendor without using a number', async () => {
    const unverified = await verifiedPo([{ itemId: steel, qty: '10', ratePaise: 6500, gstBps: 1800 }], { vendor: w.mhVendorId });
    expect(code(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${unverified.id}/approve`, {}))).toBe('VENDOR_NOT_VERIFIED');
    const unmapped = await verifiedPo([{ itemId: steel, qty: '10', ratePaise: 6500, gstBps: 1800 }]);
    const res = await call(w.app, w.owner, 'POST', `/api/purchase-orders/${unmapped.id}/approve`, {});
    expect(code(res)).toBe('VENDOR_ITEM_NOT_MAPPED');
    expect(JSON.parse(res.body).message).toContain('TMT 12 mm');

    await map(vendorId, steel, 6500, 1800);
    const issued = ok(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${unmapped.id}/approve`, {}));
    expect(issued).toMatchObject({ status: 'posted', docNo: 'PO/26-27/00001', receiptStatus: 'open' });
    expect(issued.issuedAt).toBeTruthy();
  });

  it('lets a manager approve within po.owner_approval_threshold_paise; above it only the owner', async () => {
    const small = await verifiedPo([{ itemId: cement, qty: '10', ratePaise: 38000, gstBps: 1800 }]);
    // The manager who verified may also approve a small order (maker is the accountant).
    expect(ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${small.id}/approve`, {})).docNo).toBe('PO/26-27/00002');

    const big = await verifiedPo([{ itemId: cement, qty: '300', ratePaise: 38000, gstBps: 1800 }]);
    expect(big.totalPaise).toBeGreaterThan(lakh);
    const inboxBefore = ok(await call(w.app, w.manager, 'GET', '/api/approvals/inbox'));
    expect(inboxBefore.some((d: { id: string }) => d.id === big.id)).toBe(false);
    expect(inboxBefore.some((d: { id: string }) => d.id === small.id)).toBe(false);
    const res = await call(w.app, w.manager, 'POST', `/api/purchase-orders/${big.id}/approve`, {});
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe('OWNER_APPROVAL_REQUIRED');
    expect(ok(await call(w.app, w.owner, 'GET', '/api/approvals/inbox')).some((d: { id: string }) => d.id === big.id)).toBe(true);
    expect(ok(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${big.id}/approve`, {})).docNo).toBe('PO/26-27/00003');

    // A null limit means every order goes to the owner.
    await setSetting(w.db, 'po.owner_approval_threshold_paise', null);
    const tiny = await verifiedPo([{ itemId: cement, qty: '1', ratePaise: 38000, gstBps: 1800 }]);
    expect(code(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${tiny.id}/approve`, {}))).toBe('OWNER_APPROVAL_REQUIRED');
    await setSetting(w.db, 'po.owner_approval_threshold_paise', lakh);
    const inbox = ok(await call(w.app, w.manager, 'GET', '/api/approvals/inbox'));
    expect(inbox.find((d: { id: string }) => d.id === tiny.id)).toMatchObject({ docType: 'purchase_order', status: 'verified' });
    ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${tiny.id}/approve`, {}));
  });

  it('cancels an issued order only while nothing is received; short-closes with a reason', async () => {
    const po = await issuedPo([{ itemId: cement, qty: '5', ratePaise: 38000, gstBps: 1800 }]);
    expect(code(await call(w.app, w.accountant, 'POST', `/api/purchase-orders/${po.id}/cancel`, { comment: 'x' }))).toBe('FORBIDDEN');
    expect(code(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${po.id}/cancel`, {}))).toBe('REASON_REQUIRED');
    expect(ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${po.id}/cancel`, { comment: 'Ordered twice' })).status).toBe('cancelled');

    const got = await issuedPo([{ itemId: cement, qty: '10', ratePaise: 38000, gstBps: 1800 }]);
    ok(await receive(got, [['4']]));
    expect(code(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${got.id}/cancel`, { comment: 'x' }))).toBe('PO_HAS_RECEIPTS');
    expect((await call(w.app, w.accountant, 'POST', `/api/purchase-orders/${got.id}/short-close`, { reason: 'x' })).statusCode).toBe(403);
    const closed = ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${got.id}/short-close`, { reason: 'Vendor out of stock' }));
    expect(closed).toMatchObject({ receiptStatus: 'short_closed', shortCloseReason: 'Vendor out of stock' });
    expect(closed.history.at(-1)).toMatchObject({ action: 'short_close', comment: 'Vendor out of stock' });
    // Nothing more can be received against it.
    const res = await call(w.app, w.supervisor, 'POST', '/api/grns', { purchaseOrderId: got.id, grnDate: '2026-12-04', lines: [{ poLineId: got.lines[0].id, receivedQty: '1' }] });
    expect(code(res)).toBe('PO_NOT_OPEN');
  });

  it('shows supervisors issued orders of their projects without money', async () => {
    const list = ok(await call(w.app, w.supervisor, 'GET', '/api/purchase-orders'));
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((p: { status: string; totalPaise?: number }) => p.status === 'posted' && p.totalPaise === undefined)).toBe(true);
    const one = ok(await call(w.app, w.supervisor, 'GET', `/api/purchase-orders/${list[0].id}`));
    expect(one.lines[0].ratePaise).toBeUndefined();
    expect(one.bills).toBeUndefined();
    const other = await issuedPo([{ itemId: cement, qty: '1', ratePaise: 38000, gstBps: 1800 }], { projectId: w.otherProjectId });
    expect((await call(w.app, w.supervisor, 'GET', `/api/purchase-orders/${other.id}`)).statusCode).toBe(403);

  });
});

describe('indents', () => {
  it('a supervisor raises an indent on their project; a manager approves; orders draw on its lines', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/indents', { projectId: w.otherProjectId, requiredBy: '2026-12-10', lines: [{ itemId: cement, qty: '10' }] })).statusCode).toBe(403);
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: '2026-12-10', lines: [{ itemId: cement, qty: '1' }, { itemId: cement, qty: '2' }] }))).toBe('DUPLICATE_ITEM');
    const ind = ok(
      await call(w.app, w.supervisor, 'POST', '/api/indents', {
        projectId: w.projectId,
        requiredBy: '2026-12-10',
        note: 'Slab casting on Monday',
        lines: [
          { itemId: cement, qty: '120', note: 'OPC only' },
          { itemId: sand, qty: '400' },
        ],
      }),
      201,
    );
    expect(ind).toMatchObject({ docNo: null, status: 'draft' });
    const sub = ok(await call(w.app, w.supervisor, 'POST', `/api/indents/${ind.id}/submit`, {}));
    expect(sub.status).toBe('submitted');
    expect(sub.docNo).toMatch(/^IND\/\d\d-\d\d\/00001$/);
    expect((await call(w.app, w.supervisor, 'POST', `/api/indents/${ind.id}/approve`, {})).statusCode).toBe(403);
    expect(ok(await call(w.app, w.manager, 'GET', '/api/approvals/inbox')).find((d: { id: string }) => d.id === ind.id)).toMatchObject({ docType: 'indent' });
    expect(code(await call(w.app, w.manager, 'POST', `/api/indents/${ind.id}/reject`, {}))).toBe('COMMENT_REQUIRED');
    ok(await call(w.app, w.manager, 'POST', `/api/indents/${ind.id}/reject`, { comment: 'Say how much sand exactly' }));
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/indents/${ind.id}`, { lines: [{ itemId: cement, qty: '120' }, { itemId: sand, qty: '350' }] }));
    // Resubmitting keeps its number.
    expect(ok(await call(w.app, w.supervisor, 'POST', `/api/indents/${ind.id}/submit`, {})).docNo).toBe(sub.docNo);
    const approved = ok(await call(w.app, w.manager, 'POST', `/api/indents/${ind.id}/approve`, {}));
    expect(approved).toMatchObject({ status: 'posted', docNo: sub.docNo, orderStatus: 'none' });

    // Line-wise conversion: cement now, sand later.
    const cementLine = approved.lines.find((l: { itemId: string }) => l.itemId === cement);
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-orders', { vendorId, projectId: w.otherProjectId, poDate: '2026-12-02', lines: [{ itemId: cement, qty: '120', ratePaise: 38000, gstBps: 1800, indentLineId: cementLine.id }] }))).toBe('BAD_INDENT_LINE');
    await draftPo([{ itemId: cement, qty: '120', ratePaise: 38000, gstBps: 1800, indentLineId: cementLine.id }]);
    const partly = ok(await call(w.app, w.supervisor, 'GET', `/api/indents/${ind.id}`));
    expect(partly.orderStatus).toBe('partial');
    expect(partly.lines.find((l: { itemId: string }) => l.itemId === cement).orderedQty).toBe('120.000');
    expect(partly.orders).toHaveLength(1);
    expect(code(await call(w.app, w.manager, 'POST', `/api/indents/${ind.id}/cancel`, { comment: 'Not needed' }))).toBe('INDENT_HAS_ORDERS');
    // A supervisor on another project cannot see it.
    const outsider = await w.newUser('9800000031', 'supervisor', [w.otherProjectId]);
    expect((await call(w.app, outsider, 'GET', `/api/indents/${ind.id}`)).statusCode).toBe(403);
    expect(ok(await call(w.app, outsider, 'GET', '/api/indents'))).toHaveLength(0);
  });
});

describe('GRN and site stock', () => {
  let po: { id: string; docNo: string; lines: Array<{ id: string }> };

  it('posts a partial delivery with a rejection: GRN number, PO progress, stock and a balanced ST entry', async () => {
    po = await issuedPo([
      { itemId: cement, qty: '200', ratePaise: 38000, gstBps: 1800 },
      { itemId: steel, qty: '500', ratePaise: 6500, gstBps: 1800 },
    ]);
    const g = ok(
      await call(w.app, w.supervisor, 'POST', '/api/grns', {
        purchaseOrderId: po.id,
        grnDate: '2026-12-03',
        challanNo: 'SCT/CH/101',
        vehicleNo: 'mp04 ab 1234',
        lines: [
          { poLineId: po.lines[0]!.id, receivedQty: '120', rejectedQty: '5', rejectReason: 'Bags wet' },
          { poLineId: po.lines[1]!.id, receivedQty: '0' },
        ],
      }),
      201,
    );
    expect(g).toMatchObject({ status: 'draft', docNo: null, vehicleNo: 'MP04 AB 1234' });
    expect(g.acceptedValuePaise).toBeUndefined(); // supervisor view
    ok(await upload(w.app, w.supervisor, { docType: 'grn', docId: g.id }, { filename: 'challan.jpg', content: SAMPLE.jpeg }), 201);
    const posted = ok(await call(w.app, w.supervisor, 'POST', `/api/grns/${g.id}/submit`, {}));
    expect(posted).toMatchObject({ status: 'posted', docNo: 'GRN/26-27/00002' });
    expect(posted.lines[0]).toMatchObject({ acceptedQty: '115.000', previouslyAcceptedQty: '0.000', rejectedQty: '5.000' });
    expect(code(await call(w.app, w.supervisor, 'POST', `/api/grns/${g.id}/submit`, {}))).toBe('INVALID_TRANSITION');

    const after = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
    expect(after.receiptStatus).toBe('partial');
    expect(after.lines[0]).toMatchObject({ receivedQty: '115.000', rejectedQty: '5.000' });
    expect(after.receipts).toHaveLength(1);

    const office = ok(await call(w.app, w.accountant, 'GET', `/api/grns/${g.id}`));
    expect(office.acceptedValuePaise).toBe(115 * 38000);
    const lines = await entryLines(w.db, office.journalEntryId);
    expect(lines).toEqual([
      { code: '1195', debit: 43_70_000, credit: 0, partyId: null, projectId: w.projectId },
      { code: '2170', debit: 0, credit: 43_70_000, partyId: vendorId, projectId: w.projectId },
    ]);
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, office.journalEntryId));
    expect(entry!.entryNo).toMatch(/^ST\/26-27\/\d{5}$/);
  });

  it('refuses receipt beyond ordered + grn.over_receipt_tolerance_pct; accepts within it', async () => {
    // 200 ordered, 115 accepted, 5% tolerance: at most 95 more.
    const res = await receive(po, [['95.001'], ['0']]);
    expect(code(res)).toBe('OVER_RECEIPT');
    expect(JSON.parse(res.body).message).toContain('95 bag left');
    // Rejected goods do not count against the order.
    ok(await receive(po, [['100', '5', 'Torn bags'], ['500']], w.supervisor, '2026-12-04'));
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
    expect(after.receiptStatus).toBe('received');
    expect(after.lines[0].receivedQty).toBe('210.000');
  });

  it('values issues at the weighted average cost per project and item, and blocks negative stock', async () => {
    // Earlier cement receipts in this project: 4 bags (short-closed PO) + 115 + 95 at ₹380 = 214 bags.
    const second = await issuedPo([{ itemId: cement, qty: '100', ratePaise: 40000, gstBps: 1800 }]);
    ok(await receive(second, [['100']], w.supervisor, '2026-12-05'));
    const before = ok(await call(w.app, w.accountant, 'GET', `/api/stock/balances?projectId=${w.projectId}`)).find((r: { itemId: string }) => r.itemId === cement);
    expect(before).toMatchObject({ qty: '314.000', valuePaise: 214 * 38000 + 100 * 40000 });
    // 1,21,32,000 / 314 = 38,636.94 paise a bag.
    expect(before.avgCostPaise).toBe(38637);

    const issue = ok(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: '2026-12-06', qty: '100', note: 'Slab' }), 201);
    expect(issue).toMatchObject({ type: 'ISSUE', qty: '-100.000' });
    expect(issue.valuePaise).toBeUndefined(); // supervisor view
    const [mv] = await w.db.select().from(stockMovements).where(eq(stockMovements.id, issue.id));
    expect(mv!.valuePaise).toBe(-Math.round((100 * (214 * 38000 + 100 * 40000)) / 314));
    const lines = await entryLines(w.db, mv!.journalEntryId!);
    expect(lines).toEqual([
      { code: '1195', debit: 0, credit: -mv!.valuePaise, partyId: null, projectId: w.projectId },
      { code: '5100', debit: -mv!.valuePaise, credit: 0, partyId: null, projectId: w.projectId },
    ]);

    expect(code(await call(w.app, w.supervisor, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: '2026-12-06', qty: '214.001' }))).toBe('INSUFFICIENT_STOCK');
    // Issuing the rest takes exactly the remaining value: nothing is left in 1195 for cement.
    ok(await call(w.app, w.manager, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: cement, date: '2026-12-07', qty: '214' }), 201);
    const rest = ok(await call(w.app, w.accountant, 'GET', `/api/stock/balances?projectId=${w.projectId}`)).find((r: { itemId: string }) => r.itemId === cement);
    expect(rest).toMatchObject({ qty: '0.000', valuePaise: 0, low: true });
    expect((await call(w.app, w.accountant, 'POST', '/api/stock/issues', { projectId: w.projectId, itemId: steel, date: '2026-12-07', qty: '1' })).statusCode).toBe(403);
  });

  it('keeps the site stock ledger tied to 1195 and append-only', async () => {
    const [acct] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.code, '1195'));
    const jl = await w.db.select().from(journalLines).where(eq(journalLines.accountId, acct!.id));
    const ledger = jl.reduce((s, l) => s + l.debitPaise - l.creditPaise, 0);
    const mv = await w.db.select().from(stockMovements);
    expect(ledger).toBe(mv.reduce((s, m) => s + m.valuePaise, 0));
    const err = await w.db.update(stockMovements).set({ note: 'x' }).then(
      () => null,
      (e: unknown) => e as { message: string; cause?: { message: string } },
    );
    expect(err?.cause?.message ?? err?.message).toMatch(/append-only/);
    const balances = ok(await call(w.app, w.supervisor, 'GET', '/api/stock/balances'));
    expect(balances.every((r: { valuePaise?: number }) => r.valuePaise === undefined)).toBe(true);
  });

  it('only lets supervisors receive on their projects', async () => {
    const other = await issuedPo([{ itemId: cement, qty: '5', ratePaise: 38000, gstBps: 1800 }], { projectId: w.otherProjectId });
    const res = await call(w.app, w.supervisor, 'POST', '/api/grns', { purchaseOrderId: other.id, grnDate: '2026-12-03', lines: [{ poLineId: other.lines[0].id, receivedQty: '1' }] });
    expect(res.statusCode).toBe(403);
    expect(code(await call(w.app, w.accountant, 'POST', '/api/grns', { purchaseOrderId: other.id, grnDate: '2026-12-03', lines: [{ poLineId: other.lines[0].id, receivedQty: '1' }] }))).toBe('FORBIDDEN');
  });
});

describe('3-way match on purchase bills', () => {
  let po: { id: string; lines: Array<{ id: string }> };
  let A2170: string;

  async function billAgainst(lines: Array<{ poLineId: string; qty: string; ratePaise: number; gstBps?: number }>, billNo: string) {
    return ok(
      await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
        partyId: vendorId,
        billNo,
        billDate: '2026-12-08',
        projectId: w.projectId,
        placeOfSupply: '23',
        purchaseOrderId: po.id,
        lines: lines.map((l) => ({ description: 'Cement OPC 53', hsnSac: '2523', accountId: A2170, qty: l.qty, unit: 'bag', ratePaise: l.ratePaise, gstBps: l.gstBps ?? 1800, poLineId: l.poLineId })),
      }),
      201,
    );
  }

  async function toVerified(billId: string) {
    ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: billId }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/purchase-bills/${billId}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/purchase-bills/${billId}/verify`, {}));
  }

  beforeAll(async () => {
    const [acct] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.code, '2170'));
    A2170 = acct!.id;
    po = await issuedPo([{ itemId: cement, qty: '100', ratePaise: 38000, gstBps: 1800 }]);
    ok(await receive(po, [['60']], w.supervisor, '2026-12-06'));
  });

  it('offers received-but-not-billed quantities at PO rates', async () => {
    const b = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-orders/${po.id}/billable`));
    expect(b.lines[0]).toMatchObject({ orderedQty: '100.000', receivedQty: '60.000', billedQty: '0.000', billableQty: '60.000', ratePaise: 38000 });
  });

  it('checks the link: same vendor and project, PO lines on 2170 only', async () => {
    const base = { billNo: 'X-1', billDate: '2026-12-08', placeOfSupply: '23', purchaseOrderId: po.id };
    const line = { description: 'Cement', accountId: A2170, qty: '1', unit: 'bag', ratePaise: 38000, gstBps: 1800, poLineId: po.lines[0]!.id };
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...base, partyId: w.contractorId, projectId: w.projectId, lines: [line] }))).toBe('PO_VENDOR_MISMATCH');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...base, partyId: vendorId, projectId: w.otherProjectId, lines: [line] }))).toBe('PO_PROJECT_MISMATCH');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...base, partyId: vendorId, projectId: w.projectId, lines: [{ ...line, accountId: w.A['5100'] }] }))).toBe('BAD_LINE_ACCOUNT');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...base, partyId: vendorId, projectId: w.projectId, purchaseOrderId: undefined, lines: [line] }))).toBe('BAD_PO_LINE');
    // 2170 is not a ledger for ordinary bill lines.
    expect(code(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...base, partyId: vendorId, projectId: w.projectId, lines: [{ ...line, poLineId: undefined }] }))).toBe('BAD_LINE_ACCOUNT');
  });

  it('a matched bill clears 2170 and posts the usual GST and payable', async () => {
    const bill = await billAgainst([{ poLineId: po.lines[0]!.id, qty: '60', ratePaise: 38000 }], 'SCT/77');
    expect(bill.match).toMatchObject({ status: 'matched', tolerancePct: 1 });
    expect(bill.match.lines[0]).toMatchObject({ orderedQty: '100.000', receivedQty: '60.000', billQty: '60.000', billedTotalQty: '60.000', poRatePaise: 38000, billRatePaise: 38000 });
    await toVerified(bill.id);
    const posted = ok(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${bill.id}/approve`, {}));
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines).toEqual([
      { code: '1170', debit: 2_05_200, credit: 0, partyId: null, projectId: null },
      { code: '1171', debit: 2_05_200, credit: 0, partyId: null, projectId: null },
      { code: '2110', debit: 0, credit: 26_90_400, partyId: vendorId, projectId: null },
      { code: '2170', debit: 22_80_000, credit: 0, partyId: vendorId, projectId: w.projectId },
    ]);
    // This PO's receipt (60 × ₹380, credited at the GRN) is now cleared by the bill.
    const grnb = await w.db.select().from(journalLines).where(and(eq(journalLines.accountId, A2170), eq(journalLines.projectId, w.projectId)));
    const fromThisPo = grnb.filter((l) => l.debitPaise === 22_80_000 || l.creditPaise === 22_80_000);
    expect(fromThisPo.reduce((s, l) => s + l.debitPaise - l.creditPaise, 0)).toBe(0);
  });

  it('a rate or quantity mismatch needs a comment to approve, and the approval is audited', async () => {
    ok(await receive(po, [['20']], w.supervisor, '2026-12-07'));
    const rate = await billAgainst([{ poLineId: po.lines[0]!.id, qty: '20', ratePaise: 39000 }], 'SCT/78');
    expect(rate.match.status).toBe('rate_mismatch');
    await toVerified(rate.id);
    expect(code(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${rate.id}/approve`, {}))).toBe('MATCH_COMMENT_REQUIRED');
    ok(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${rate.id}/approve`, { comment: 'Price rise agreed on phone' }));
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, rate.id), eq(auditLog.action, 'approve_with_mismatch')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ comment: 'Price rise agreed on phone', match: { status: 'rate_mismatch' } });

    // 80 accepted, 80 billed so far: one more bag is a quantity mismatch.
    const qty = await billAgainst([{ poLineId: po.lines[0]!.id, qty: '2', ratePaise: 38000 }], 'SCT/79');
    expect(qty.match.status).toBe('qty_mismatch');
    expect(qty.match.lines[0]).toMatchObject({ billedTotalQty: '82.000', receivedQty: '80.000', qtyOk: false });
    // Within 1% tolerance a fraction is fine.
    const small = ok(await call(w.app, w.accountant, 'PATCH', `/api/purchase-bills/${qty.id}`, { lines: [{ description: 'Cement', accountId: A2170, qty: '0.8', unit: 'bag', ratePaise: 38000, gstBps: 1800, poLineId: po.lines[0]!.id }] }));
    expect(small.match.status).toBe('matched');
  });
});

describe('goods received not billed clears at the PO rate', () => {
  /** Net 2170 (debit − credit) over the GRN and bill entries of one order. */
  async function grniNet(entryIds: string[]) {
    const rows = await w.db
      .select({ net: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(accounts.systemKey, '2170'), sql`${journalLines.entryId} in ${entryIds}`));
    return Number(rows[0]!.net);
  }

  it('a rate difference within tolerance and GST without input credit go to 5100, so 2170 nets to zero', async () => {
    const po = await issuedPo([{ itemId: cement, qty: '100', ratePaise: 38000, gstBps: 1800 }]);
    ok(await receive(po, [['100']], w.supervisor, '2026-12-06'));
    const [grn] = await w.db.execute<{ journal_entry_id: string }>(sql`select journal_entry_id from grns where purchase_order_id = ${po.id}`).then((r) => r.rows);
    const [a2170] = await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '2170'));
    const bill = ok(
      await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
        partyId: vendorId,
        billNo: 'SCT/GRNI-1',
        billDate: '2026-12-08',
        projectId: w.projectId,
        placeOfSupply: '23',
        purchaseOrderId: po.id,
        lines: [{ description: 'Cement OPC 53', hsnSac: '2523', accountId: a2170!.id, qty: '100', unit: 'bag', ratePaise: 38300, gstBps: 1800, itcEligible: false, poLineId: po.lines[0]!.id }],
      }),
      201,
    );
    expect(bill.match.status).toBe('matched'); // ₹383 against ₹380 is within 1%
    ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/purchase-bills/${bill.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/purchase-bills/${bill.id}/verify`, {}));
    const posted = ok(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${bill.id}/approve`, {}));
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '2110', debit: 0, credit: 45_19_400, partyId: vendorId, projectId: null },
      { code: '2170', debit: 38_00_000, credit: 0, partyId: vendorId, projectId: w.projectId },
      // ₹300 rate difference + ₹6,894 GST without input credit, charged to the project's material cost.
      { code: '5100', debit: 7_19_400, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    expect(await grniNet([grn!.journal_entry_id, posted.journalEntryId])).toBe(0);
  });
});

describe('bills that skip the purchase order', () => {
  it('refuses cost lines without the PO while the vendor has goods received and not billed, unless the bill says why', async () => {
    const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Bhopal Steel', gstin: '23ABCDE9876F1Z5', stateCode: '23' }).returning();
    await map(v!.id, steel, 6500, 1800);
    await verify(v!.id);
    const po = await issuedPo([{ itemId: steel, qty: '500', ratePaise: 6500, gstBps: 1800 }], { vendor: v!.id });
    ok(await receive(po, [['500']], w.supervisor, '2026-12-06'));

    const open = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-bills/open-grns?partyId=${v!.id}&projectId=${w.projectId}`));
    expect(open).toEqual([{ purchaseOrderId: po.id, poNo: po.docNo, projectId: w.projectId, valuePaise: 500 * 6500 }]);

    const bill = {
      partyId: v!.id,
      billNo: 'BS/501',
      billDate: '2026-12-08',
      projectId: w.projectId,
      placeOfSupply: '23',
      lines: [{ description: 'TMT 12 mm', accountId: w.A['5100'], qty: '500', unit: 'kg', ratePaise: 6500, gstBps: 1800 }],
    };
    const refused = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', bill);
    expect(code(refused)).toBe('OPEN_GRNS_UNBILLED');
    expect(JSON.parse(refused.body).message).toContain(po.docNo);
    // An office expense of the same vendor is not material and goes through.
    ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...bill, billNo: 'BS/502', projectId: null, lines: [{ ...bill.lines[0], accountId: w.A['5800'] }] }), 201);
    // With a reason the bill can be drafted; the reason stays on the bill for the approver.
    const withNote = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...bill, billNo: 'BS/503', openGrnNote: 'Cutting and bending charged separately' }), 201);
    expect(withNote.openGrnNote).toBe('Cutting and bending charged separately');
    // Billed against the order, nothing is open any more and the check stops.
    const a2170 = (await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '2170')))[0]!.id;
    ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...bill, billNo: 'BS/504', purchaseOrderId: po.id, lines: [{ ...bill.lines[0], accountId: a2170, poLineId: po.lines[0]!.id }] }), 201);
    ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { ...bill, billNo: 'BS/505' }), 201);
  });
});

describe('dashboard procurement figures', () => {
  it('counts open, due and overdue orders, unverified vendors, pending indents, stock and recent GRNs', async () => {
    const open = await issuedPo([{ itemId: cement, qty: '10', ratePaise: 38000, gstBps: 1800 }], { expectedDate: '2026-12-09' });
    await issuedPo([{ itemId: cement, qty: '10', ratePaise: 38000, gstBps: 1800 }], { expectedDate: '2026-12-01' });
    const ind = ok(await call(w.app, w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: '2026-12-12', lines: [{ itemId: steel, qty: '50' }] }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/indents/${ind.id}/submit`, {}));
    const s = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/summary?date=2026-12-08')).procurement;
    expect(s.dueThisWeek.count).toBeGreaterThanOrEqual(1);
    expect(s.overduePos.count).toBeGreaterThanOrEqual(1);
    expect(s.openPos.count).toBeGreaterThanOrEqual(s.dueThisWeek.count + s.overduePos.count);
    expect(s.openPos.valuePaise).toBeGreaterThanOrEqual(open.totalPaise);
    expect(s.pendingIndents).toBe(1);
    expect(s.unverifiedVendors).toBeGreaterThanOrEqual(1); // Pune Steel
    expect(s.stockByProject[0]).toMatchObject({ projectId: w.projectId });
    expect(s.stockValuePaise).toBe(s.stockByProject.reduce((t: number, p: { valuePaise: number }) => t + p.valuePaise, 0));
    expect(s.recentGrns.length).toBeGreaterThan(0);
    expect(s.recentGrns[0]).toMatchObject({ projectCode: 'P-1' });
  });

  it('adds the pipeline, monthly order value, vendor ranking, delivery performance, low stock and payables ageing', async () => {
    const s = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/summary?date=2026-12-08')).procurement;
    expect(s.pipeline.requested).toBe(s.pendingIndents);
    expect(s.pipeline.issued.count + s.pipeline.partReceived.count).toBe(s.openPos.count);
    expect(s.pipeline.issued.valuePaise + s.pipeline.partReceived.valuePaise).toBe(s.openPos.valuePaise);
    expect(s.pipeline.receivedThisFy.count).toBeGreaterThanOrEqual(0);
    expect(s.dueNext15.count).toBeGreaterThanOrEqual(s.dueThisWeek.count);
    // Six calendar months ending with the as-of month; December holds every order dated 1 Dec.
    expect(s.poValueByMonth.map((m: { month: string }) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(s.poValueByMonth[5].count).toBeGreaterThan(0);
    expect(s.topVendors.top.length).toBeGreaterThan(0);
    expect(s.topVendors.top.length).toBeLessThanOrEqual(5);
    const shares = s.topVendors.top.map((v: { shareBps: number }) => v.shareBps);
    expect(shares).toEqual([...shares].sort((a: number, b: number) => b - a));
    expect(s.topVendors.top.reduce((t: number, v: { valuePaise: number }) => t + v.valuePaise, 0)).toBeLessThanOrEqual(s.topVendors.totalValuePaise);
    expect(s.delivery.deliveries).toBeGreaterThan(0);
    expect(s.delivery.onTimeBps).toBeGreaterThanOrEqual(0);
    expect(s.delivery.onTimeBps).toBeLessThanOrEqual(10_000);
    // Closed orders, in full and days to deliver, checked against the same figures worked out here.
    const { rows } = await w.db.execute(sql`
      select count(*)::int as closed,
        (count(*) filter (where po.receipt_status = 'received' and not exists (select 1 from purchase_order_lines l where l.po_id = po.id and l.rejected_qty > 0)))::int as in_full,
        avg((select min(g.grn_date) from grns g where g.purchase_order_id = po.id and g.status = 'posted') - po.po_date)::float8 as avg_days
      from purchase_orders po
      where po.status = 'posted' and po.receipt_status in ('received', 'short_closed') and po.po_date >= '2026-06-11'`);
    const want = rows[0] as { closed: number; in_full: number; avg_days: number | null };
    expect(want.closed).toBeGreaterThan(0);
    expect(s.delivery.closedOrders).toBe(want.closed);
    expect(s.delivery.inFullBps).toBe(Math.round((want.in_full * 10_000) / want.closed));
    expect(s.delivery.avgDaysToDeliver).not.toBeNull();
    expect(s.delivery.avgDaysToDeliver).toBe(Math.round(want.avg_days! * 10) / 10);
    expect(s.vendorExceptions.length).toBeGreaterThan(0); // the overdue order above
    expect(s.vendorExceptions[0].overdueOrders + s.vendorExceptions[0].lateDeliveries + s.vendorExceptions[0].rejectedLines).toBeGreaterThan(0);
    expect(s.payablesAging.map((b: { label: string }) => b.label)).toEqual(['0-15 days', '16-30 days', '31-45 days', 'Over 45 days']);
    expect(s.lowStockCount).toBe(s.lowStock.length);

    // An item with a reorder level above the site's stock shows up as low.
    ok(await call(w.app, w.owner, 'PATCH', `/api/items/${cement}`, { reorderLevel: '100000' }));
    const after = ok(await call(w.app, w.owner, 'GET', '/api/dashboard/summary?date=2026-12-08')).procurement;
    expect(after.lowStock).toEqual(expect.arrayContaining([expect.objectContaining({ itemId: cement, projectCode: 'P-1', reorderLevel: '100000.000' })]));
  });
});

describe('cancelling a posted GRN', () => {
  it('the owner undoes a wrong delivery: stock, PO progress and the ST entry; refused while billed or used', async () => {
    const bricks = await newItem(w.owner, { code: 'BRK-GRN', name: 'Fly-ash brick', category: 'material', uom: 'nos', gstBps: 500 });
    await map(vendorId, bricks, 800, 500);
    const po = await issuedPo([{ itemId: bricks, qty: '10000', ratePaise: 800, gstBps: 500 }], { projectId: w.otherProjectId });
    // 9,000 keyed in for a load of 900.
    ok(await receive(po, [['9000']], w.manager, '2026-12-06'));
    const [grn] = (await w.db.execute<{ id: string; doc_no: string; journal_entry_id: string }>(sql`select id, doc_no, journal_entry_id from grns where purchase_order_id = ${po.id}`)).rows;

    expect(code(await call(w.app, w.manager, 'POST', `/api/grns/${grn!.id}/cancel`, { reason: 'Typo' }))).toBe('FORBIDDEN');

    // A draft bill for 9,000 depends on the quantity.
    const a2170 = (await w.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '2170')))[0]!.id;
    const bill = ok(
      await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
        partyId: vendorId, billNo: 'SCT/BRK-1', billDate: '2026-12-07', projectId: w.otherProjectId, placeOfSupply: '23', purchaseOrderId: po.id,
        lines: [{ description: 'Fly-ash brick', accountId: a2170, qty: '9000', unit: 'nos', ratePaise: 800, gstBps: 500, poLineId: po.lines[0]!.id }],
      }),
      201,
    );
    expect(code(await call(w.app, w.owner, 'POST', `/api/grns/${grn!.id}/cancel`, { reason: 'Typo' }))).toBe('GRN_BILLED');
    ok(await call(w.app, w.accountant, 'POST', `/api/purchase-bills/${bill.id}/discard`, {}));

    // Bricks issued since cannot be taken back.
    ok(await call(w.app, w.manager, 'POST', '/api/stock/issues', { projectId: w.otherProjectId, itemId: bricks, date: '2026-12-07', qty: '8500' }), 201);
    expect(code(await call(w.app, w.owner, 'POST', `/api/grns/${grn!.id}/cancel`, { reason: 'Typo' }))).toBe('STOCK_ALREADY_USED');
    // Nothing changed on the refused attempts.
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/grns/${grn!.id}`)).status).toBe('posted');
  });

  it('reverses stock, the order and the entry once nothing depends on the delivery', async () => {
    const tiles = await newItem(w.owner, { code: 'TIL-GRN', name: 'Vitrified tile', category: 'material', uom: 'box', gstBps: 1800 });
    await map(vendorId, tiles, 90000, 1800);
    const po = await issuedPo([{ itemId: tiles, qty: '50', ratePaise: 90000, gstBps: 1800 }], { projectId: w.otherProjectId });
    ok(await receive(po, [['5']], w.manager, '2026-12-06'));
    ok(await receive(po, [['50', '5', 'Broken']], w.manager, '2026-12-06')); // 45 accepted: should have been 4.5 boxes
    const grns = (await w.db.execute<{ id: string; doc_no: string; journal_entry_id: string }>(sql`select id, doc_no, journal_entry_id from grns where purchase_order_id = ${po.id} order by doc_no`)).rows;
    const wrong = grns[1]!;
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/purchase-orders/${po.id}`)).receiptStatus).toBe('received');

    expect(code(await call(w.app, w.owner, 'POST', `/api/grns/${wrong.id}/cancel`, {}))).toBe('VALIDATION');
    const cancelled = ok(await call(w.app, w.owner, 'POST', `/api/grns/${wrong.id}/cancel`, { reason: 'Quantity keyed wrongly', date: '2026-12-08' }));
    expect(cancelled).toMatchObject({ status: 'cancelled', docNo: wrong.doc_no });
    expect(code(await call(w.app, w.owner, 'POST', `/api/grns/${wrong.id}/cancel`, { reason: 'Again' }))).toBe('INVALID_TRANSITION');

    const after = ok(await call(w.app, w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
    expect(after.receiptStatus).toBe('partial');
    expect(after.lines[0]).toMatchObject({ receivedQty: '5.000', rejectedQty: '0.000' });
    const stock = ok(await call(w.app, w.accountant, 'GET', `/api/stock/balances?projectId=${w.otherProjectId}`)).find((r: { itemId: string }) => r.itemId === tiles);
    expect(stock).toMatchObject({ qty: '5.000', valuePaise: 5 * 90000 });

    const [rev] = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, wrong.journal_entry_id));
    expect(rev!.date).toBe('2026-12-08');
    expect(await entryLines(w.db, rev!.id)).toEqual([
      { code: '1195', debit: 0, credit: 45 * 90000, partyId: null, projectId: w.otherProjectId },
      { code: '2170', debit: 45 * 90000, credit: 0, partyId: vendorId, projectId: w.otherProjectId },
    ]);
    // The right quantity can now be received again.
    ok(await receive(po, [['4.5']], w.manager, '2026-12-08'));
  });
});

describe('purchase order attachments', () => {
  it("the vendor's quotation attached to an order is for the office, not for supervisors", async () => {
    const po = await draftPo([{ itemId: cement, qty: '5', ratePaise: 38000, gstBps: 1800 }]);
    const quote = ok(await upload(w.app, w.accountant, { docType: 'purchase_order', docId: po.id }, { filename: 'quotation.jpg', content: SAMPLE.jpeg }), 201);
    ok(await call(w.app, w.accountant, 'POST', `/api/purchase-orders/${po.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/purchase-orders/${po.id}/verify`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/purchase-orders/${po.id}/approve`, {}));
    expect((await call(w.app, w.supervisor, 'GET', `/api/purchase-orders/${po.id}`)).statusCode).toBe(200);
    expect((await call(w.app, w.supervisor, 'GET', `/api/files/${quote.id}`)).statusCode).toBe(403);
    expect((await call(w.app, w.accountant, 'GET', `/api/files/${quote.id}`)).statusCode).toBe(200);
  });
});

describe('remaining procurement', () => {
  const dashboard = async (date: string) => ok(await call(w.app, w.owner, 'GET', '/api/dashboard/summary?date=' + date)).procurement;
  const close = async (id: string) => ok(await call(w.app, w.manager, 'POST', '/api/purchase-orders/' + id + '/short-close', { reason: 'Fictional supplier unable to fulfil the balance' }));
  let supplier: string;
  let aggregate: string;
  beforeAll(async () => {
    const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional local aggregate', stateCode: '23', verificationStatus: 'verified', creditDays: 0 }).returning();
    supplier = v!.id;
    aggregate = await newItem(w.accountant, { code: 'GRIT-PAISE', name: 'Fictional grit', category: 'material', uom: 'kg', gstBps: 1800 });
    await map(supplier, aggregate, 12345, 1800);
    await map(supplier, cement, 38000, 1800);
  });

  it('counts a partially ordered indent once and reopens only the unmet requirement after short-close', async () => {
    const n = async () => (await dashboard('2026-12-05')).pipeline.approvedNotOrdered;
    const before = await n();
    const draft = ok(await call(w.app, w.supervisor, 'POST', '/api/indents', {
      projectId: w.projectId, requiredBy: '2026-12-10', lines: [{ itemId: aggregate, qty: '100.501' }, { itemId: cement, qty: '1' }],
    }), 201);
    ok(await call(w.app, w.supervisor, 'POST', '/api/indents/' + draft.id + '/submit', {}));
    expect(await n()).toBe(before);
    const approved = ok(await call(w.app, w.manager, 'POST', '/api/indents/' + draft.id + '/approve', {}));
    expect(await n()).toBe(before + 1);
    const line = { itemId: aggregate, ratePaise: 12345, gstBps: 1800, indentLineId: approved.lines[0].id };
    const po = await issuedPo([{ ...line, qty: '100.5' }, { itemId: cement, qty: '1', ratePaise: 38000, gstBps: 1800, indentLineId: approved.lines[1].id }], { vendor: supplier });
    expect(await n()).toBe(before + 1);
    await draftPo([{ ...line, qty: '0.001' }], { vendor: supplier });
    expect(await n()).toBe(before);
    ok(await receive(po, [['41', '1', 'Damaged'], ['1']]));
    expect(await n()).toBe(before);
    await close(po.id);
    expect(await n()).toBe(before + 1);
    const replacement = await draftPo([{ ...line, qty: '60.5' }], { vendor: supplier });
    expect(await n()).toBe(before);
    ok(await call(w.app, w.accountant, 'POST', '/api/purchase-orders/' + replacement.id + '/discard', {}));
    expect(await n()).toBe(before + 1);
  });

  it('keeps 7 and 15 day boundaries inclusive and omits undated orders from due amounts', async () => {
    const date = '2026-12-05';
    const before = await dashboard(date);
    const line = { itemId: aggregate, qty: '1', ratePaise: 12345, gstBps: 1800 };
    const orders = [];
    for (const expectedDate of ['2026-12-11', '2026-12-12', '2026-12-19', '2026-12-20']) {
      orders.push(await issuedPo([line], { vendor: supplier, expectedDate }));
    }
    const draft = await draftPo([line], { vendor: supplier });
    ok(await call(w.app, w.accountant, 'PATCH', '/api/purchase-orders/' + draft.id, { expectedUpdatedAt: draft.updatedAt, expectedDate: null }));
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      ok(await call(w.app, user, 'POST', '/api/purchase-orders/' + draft.id + '/' + action, {}));
    }
    const after = await dashboard(date);
    // The original PO rounds to rupees. 12345 paise plus GST estimates to 14567 paise.
    for (const [key, count] of [['openPos', 5], ['overduePos', 0], ['dueThisWeek', 1], ['dueNext15', 3]] as const) {
      expect(after[key].count).toBe(before[key].count + count);
      expect(after[key].remainingPaise - before[key].remainingPaise).toBe(14567 * count);
    }
    for (const po of [...orders, draft]) await close(po.id);
  });

  it('reconciles partial order estimates to the cash forecast without changing original values', async () => {
    const date = '2026-12-05';
    const before = await dashboard(date);
    const later = await dashboard('2026-12-06');
    const po = await issuedPo([
      { itemId: aggregate, qty: '10.501', ratePaise: 12345, gstBps: 1800 },
      { itemId: cement, qty: '2', ratePaise: 38000, gstBps: 1800 },
    ], { vendor: supplier, expectedDate: date, projectId: w.otherProjectId });
    ok(await receive(po, [['5.123', '0.122', 'Crushed'], ['1']], w.manager));
    const partial = await dashboard(date);
    // One bag and 5.5 kg remain. Estimate inclusive of GST, rounded per line to paise.
    const expected = 44840 + 80119;
    const { cashForecast } = await import('../analytics/analytics.js');
    const forecast = () => cashForecast(w.db, { today: date, projectId: w.otherProjectId });
    const link = '/purchase-orders/' + po.id;
    expect((await forecast()).upcoming.find(flow => flow.link === link)?.paise).toBe(expected);
    for (const key of ['openPos', 'dueNext15', 'dueThisWeek']) {
      expect(partial[key].count).toBe(before[key].count + 1);
      expect(partial[key].valuePaise).toBe(before[key].valuePaise + po.totalPaise);
      expect(partial[key].remainingPaise).toBe(before[key].remainingPaise + expected);
    }
    const overdue = (await dashboard('2026-12-06')).overduePos;
    expect(overdue.remainingPaise).toBe(later.overduePos.remainingPaise + expected);
    expect(partial.overduePos).toEqual(before.overduePos);
    await close(po.id);
    const closed = await dashboard(date);
    expect(closed.openPos).toEqual(before.openPos);
    expect(closed.dueThisWeek).toEqual(before.dueThisWeek);
    expect(closed.poValueByMonth).toEqual(partial.poValueByMonth);
    expect((await forecast()).upcoming.some(flow => flow.link === link)).toBe(false);
  });
});
