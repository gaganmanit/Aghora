import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { projectCloseCheck } from './projectClose.js';

/** Pass 10, 3.6: a project closes only after a check of what is still open (R1, U7). */
let w: BillWorld;
let cement: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fail = (res: { statusCode: number; body: string }, status: number) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body) as { code: string; message: string; items?: Array<{ key: string; label: string; count: number; link: string }> };
};
const reopen = async () => {
  await w.db.update(projects).set({ status: 'active' }).where(eq(projects.id, w.projectId));
};

/** Twelve bags received at the site as the GRN posts them: GRN_IN and Dr 1195, Cr 2110. */
async function twelveBags() {
  const value = 12 * 38_000;
  const id = randomUUID();
  const entry = await w.db.transaction(async (tx) =>
    postEntry(tx, {
      date: '2026-12-01', narration: 'Fictional delivery of 12 bags', sourceType: 'grn', sourceId: id, prefix: 'JV',
      lines: [
        { accountId: (await systemAccount(tx, '1195')).id, projectId: w.projectId, debitPaise: value },
        { accountId: (await systemAccount(tx, '2110')).id, partyId: w.vendorId, projectId: w.projectId, creditPaise: value },
      ],
    }, { id: w.owner.id, role: 'owner' }),
  );
  await w.db.insert(stockMovements).values({
    id, projectId: w.projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '12', unitCostPaise: 38_000, valuePaise: value, sourceType: 'test', journalEntryId: entry.entryId, createdBy: w.owner.id,
  });
}

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM-C', name: 'Fictional cement for closing', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  await twelveBags();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('closing a project', () => {
  it('twelve bags on site stop the close', async () => {
    const list = await projectCloseCheck(w.db, w.projectId, '2026-12-24');
    expect(list.find((i) => i.key === 'stock')).toMatchObject({ label: 'Stock on hand', count: 1, link: '/stock' });
    const check = ok(await call(w.app, w.accountant, 'GET', `/api/projects/${w.projectId}/close-check`));
    expect(check.items.map((i: { label: string }) => i.label)).toContain('Stock on hand');
    const body = fail(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/close`, {}), 409);
    expect(body.code).toBe('PROJECT_HAS_OPEN_ITEMS');
    expect(body.items).toEqual([expect.objectContaining({ key: 'stock', label: 'Stock on hand', count: 1 })]);
    const [p] = await w.db.select({ status: projects.status }).from(projects).where(eq(projects.id, w.projectId));
    expect(p!.status).toBe('active');
  });

  it('manager cannot override', async () => {
    const body = fail(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/close`, { reason: 'Bags written off by the CA (fictional)' }), 409);
    expect(body.code).toBe('PROJECT_HAS_OPEN_ITEMS');
  });

  it('owner closes with a reason', async () => {
    expect(fail(await call(w.app, w.owner, 'POST', `/api/projects/${w.projectId}/close`, { reason: 'too short' }), 409).code).toBe('PROJECT_HAS_OPEN_ITEMS');
    const closed = ok(await call(w.app, w.owner, 'POST', `/api/projects/${w.projectId}/close`, { reason: 'Bags written off by the CA (fictional)' }));
    expect(closed.status).toBe('closed');
    const rows = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, w.projectId), eq(auditLog.action, 'close')));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({ status: 'closed', reason: 'Bags written off by the CA (fictional)', openItems: [expect.objectContaining({ key: 'stock', count: 1 })] });
    await reopen();
  });

  it('plain status change is refused', async () => {
    const body = fail(await call(w.app, w.owner, 'PATCH', `/api/projects/${w.projectId}`, { status: 'closed' }), 409);
    expect(body.code).toBe('PROJECT_CLOSE_CHECK');
    expect(body.message).toBe('Use Close, which checks what is still open.');
  });

  it('after the transfer it closes', async () => {
    const t = ok(await call(w.app, w.manager, 'POST', '/api/stock-transfers', { fromProjectId: w.projectId, toProjectId: w.otherProjectId, transferDate: '2026-12-09', lines: [{ itemId: cement, qty: '12' }] }), 201);
    ok(await call(w.app, w.manager, 'POST', `/api/stock-transfers/${t.id}/submit`, {}));
    ok(await call(w.app, w.owner, 'POST', `/api/stock-transfers/${t.id}/approve`, {}));
    expect(await projectCloseCheck(w.db, w.projectId, '2026-12-24')).toEqual([]);
    const closed = ok(await call(w.app, w.manager, 'POST', `/api/projects/${w.projectId}/close`, {}));
    expect(closed.status).toBe('closed');
  });

  it('reopen is unchanged', async () => {
    const reopened = ok(await call(w.app, w.manager, 'PATCH', `/api/projects/${w.projectId}`, { status: 'active' }));
    expect(reopened.status).toBe('active');
  });
});
