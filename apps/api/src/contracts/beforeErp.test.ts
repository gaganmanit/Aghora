import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { journalEntries } from '../db/schema/accounting.js';
import { SAMPLE, billWorld, call, upload, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/** Pass 11, 3.4 (research C2): work done and settled before the ERP. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};

describe('work settled before the ERP', () => {
  let w: BillWorld;
  let wo: { id: string; itemId: string };
  let statement: string;
  let elsewhere: string;
  beforeAll(async () => {
    w = await billWorld();
    const ram = await contractor(w, 'Ram Lal Civil Labour (fictional)', 'AAAPL1234C');
    wo = await issuedWorkOrder(w, ram, 'Fictional footings');
    const doc = async (projectId: string, title: string) =>
      (await w.db.insert(dmsDocuments).values({ title, category: 'project', projectId, createdBy: w.owner.id }).returning({ id: dmsDocuments.id }))[0]!.id;
    statement = await doc(w.projectId, 'Signed statement of work done before the ERP (fictional)');
    elsewhere = await doc(w.otherProjectId, 'A paper of another site (fictional)');
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  const settle = (body: Record<string, unknown>) => call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/before-erp`, body);

  it('the signed statement is needed', async () => {
    fails(await settle({ lines: [{ woItemId: wo.itemId, qty: '40', settledPaise: 4_800_000, tdsPaise: 48_000 }], statementDocumentId: elsewhere }), 422, 'BEFORE_ERP_NEEDS_STATEMENT');
  });

  it('more than the order is refused', async () => {
    fails(await settle({ lines: [{ woItemId: wo.itemId, qty: '100.5', settledPaise: 4_800_000 }], statementDocumentId: statement }), 422, 'BEFORE_ERP_MORE_THAN_ORDER');
  });

  it('100 ordered and 40 settled earlier: previous is 40', async () => {
    const entries = (await w.db.select({ id: journalEntries.id }).from(journalEntries)).length;
    const saved = ok(await settle({ lines: [{ woItemId: wo.itemId, qty: '40', settledPaise: 4_800_000, tdsPaise: 48_000 }], statementDocumentId: statement }), 201);
    expect(saved.lines[0]).toMatchObject({ woItemId: wo.itemId, qty: '40.000', settledPaise: 4_800_000, tdsPaise: 48_000 });
    // Nothing posts.
    expect((await w.db.select({ id: journalEntries.id }).from(journalEntries)).length).toBe(entries);
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entity, 'work_order_items_before_erp'));
    expect(audit).toHaveLength(1);
    const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id, mbDate: '2026-12-10', lines: [{ woItemId: wo.itemId, location: 'Footing F1', description: 'Work done', nos: '1', length: '20', breadth: '1', height: '1' }],
    }), 201);
    expect(mb.abstract[0]).toMatchObject({ previousQty: '40.000', thisQty: '20.000', cumulativeQty: '60.000', exceeds: false });
    ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/measurements/${mb.id}/submit`, {}));
    ok(await call(w.app, w.manager, 'POST', `/api/measurements/${mb.id}/approve`, {}));
    const order = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(order.items[0]).toMatchObject({ beforeErpQty: '40.000', verifiedQty: '20.000', unbilledQty: '20.000' });
  });

  it('the RA bill bills 20 only', async () => {
    const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-15', deductions: [] }), 201);
    expect(ra.lines).toHaveLength(1);
    expect(ra.lines[0].thisQty).toBe('20.000');
    expect(ra.grossPaise).toBe(20 * 120_000);
  });

  it('61 more needs the over-quantity reason', async () => {
    const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id, mbDate: '2026-12-16', lines: [{ woItemId: wo.itemId, location: 'Footing F2', description: 'Work done', nos: '1', length: '41', breadth: '1', height: '1' }],
    }), 201);
    // 40 before the ERP + 20 + 41 = 101, over the 100 ordered.
    expect(mb.abstract[0]).toMatchObject({ previousQty: '60.000', thisQty: '41.000', cumulativeQty: '101.000', exceeds: true });
    ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await call(w.app, w.supervisor, 'POST', `/api/measurements/${mb.id}/submit`, {}));
    fails(await call(w.app, w.manager, 'POST', `/api/measurements/${mb.id}/approve`, {}), 422, 'MB_EXCEEDS_CONTRACT');
  });

  it('once per item', async () => {
    fails(await settle({ lines: [{ woItemId: wo.itemId, qty: '5', settledPaise: 600_000 }], statementDocumentId: statement }), 409, 'BEFORE_ERP_EXISTS');
  });

  it('the final account shows what was settled and the TDS then', async () => {
    const f = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}/final-account`));
    expect(f.beforeErp).toMatchObject({ settledPaise: 4_800_000, tdsPaise: 48_000 });
    expect(f.beforeErp.text).toBe('Settled before the ERP: ₹48,000, TDS deducted then ₹480');
    expect(f.beforeErp.tdsLabel).toMatch(/393/);
  });

  it('a supervisor cannot', async () => {
    expect((await call(w.app, w.supervisor, 'POST', `/api/work-orders/${wo.id}/before-erp`, { lines: [], statementDocumentId: statement })).statusCode).toBe(403);
  });
});
