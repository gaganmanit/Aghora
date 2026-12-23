import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 9, 1.7: the approved order goes to the supplier on WhatsApp, with no rates in the message. */
let w: BillWorld;
let supplier: string;
let cement: string;
let steel: string;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);

beforeAll(async () => {
  w = await billWorld();
  const [v] = await w.db
    .insert(parties)
    .values({ type: 'vendor', name: 'Vindhya Cement Agency (fictional)', stateCode: '23', verificationStatus: 'verified', phone: '9826055501' })
    .returning({ id: parties.id });
  supplier = v!.id;
  cement = ok(await go(w.accountant, 'POST', '/api/items', { code: 'CEM-SH', name: 'Cement (fictional)', category: 'material', uom: 'bag', gstBps: 2800 }), 201).id;
  steel = ok(await go(w.accountant, 'POST', '/api/items', { code: 'TMT-SH', name: 'TMT bar (fictional)', category: 'material', uom: 'kg', gstBps: 1800 }), 201).id;
  ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: supplier, itemId: cement, ratePaise: 38_000, gstBps: 2800, preferredRank: 1, validFrom: today }), 201);
  ok(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: supplier, itemId: steel, ratePaise: 6_200, gstBps: 1800, preferredRank: 1, validFrom: today }), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

async function draftOrder() {
  return ok(
    await go(w.accountant, 'POST', '/api/purchase-orders', {
      vendorId: supplier, projectId: w.projectId, poDate: today, expectedDate: today,
      lines: [
        { itemId: cement, qty: '100', ratePaise: 38_000, gstBps: 2800 },
        { itemId: steel, qty: '500', ratePaise: 6_200, gstBps: 1800 },
      ],
    }),
    201,
  );
}
async function approvedOrder() {
  const po = await draftOrder();
  for (const [actor, verb] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${verb}`, {}));
  return ok(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
}

describe('send the order on WhatsApp', () => {
  it('text names the order and no rate', async () => {
    const po = await approvedOrder();
    const share = ok(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}/share-text`));
    expect(share.phone).toBe('9826055501');
    expect(share.text).toContain(po.docNo);
    expect(share.text).toContain('2 items');
    expect(share.text).toContain('Aghora Buildcon');
    // The site's supervisor is the contact.
    expect(share.text).toMatch(/Site contact supervisor 9800000023\./);
    expect(share.text).not.toContain('₹');
    expect(share.text).not.toMatch(/380|62/);

    const sent = ok(await go(w.accountant, 'POST', `/api/purchase-orders/${po.id}/sent`, {}));
    expect(sent.sentAt).toBeTruthy();
    expect(sent.sentByName).toBe('accountant');
    const again = ok(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}`));
    expect(again).toMatchObject({ sentBy: w.accountant.id, sentByName: 'accountant' });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, po.id), eq(auditLog.action, 'sent')));
    expect(audits).toHaveLength(1);
  });

  it('draft order cannot be sent', async () => {
    const po = await draftOrder();
    expect(ok(await go(w.accountant, 'GET', `/api/purchase-orders/${po.id}/share-text`), 409).code).toBe('PO_NOT_APPROVED');
    expect(ok(await go(w.accountant, 'POST', `/api/purchase-orders/${po.id}/sent`, {}), 409).code).toBe('PO_NOT_APPROVED');
  });

  it('only purchase.manage', async () => {
    const po = await approvedOrder();
    ok(await go(w.supervisor, 'GET', `/api/purchase-orders/${po.id}/share-text`), 403);
    ok(await go(w.supervisor, 'POST', `/api/purchase-orders/${po.id}/sent`, {}), 403);
  });
});
