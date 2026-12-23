import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { postedBill } from '../bills/testing.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 8, 3.3: a hire bill linked to the hire, against the expected hire charge. */
let w: BillWorld;
let hireId: string;
let bill: string;
const go = (u: Signed, method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  w.app.inject({ method, url, headers: { authorization: `Bearer ${u.token}` }, ...(body === undefined ? {} : { payload: body as Record<string, unknown> }) });
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const hireRow = async (u: Signed = w.accountant) => (ok(await go(u, 'GET', `/api/equipment-hires?projectId=${w.projectId}`)) as Array<Record<string, unknown>>).find((h) => h.id === hireId)!;

beforeAll(async () => {
  w = await billWorld();
  hireId = ok(await call(w.app, w.accountant, 'POST', '/api/equipment-hires', {
    projectId: w.projectId, partyId: w.vendorId, description: 'JCB 3DX with operator', qty: '1', ratePaise: 450_000, ratePer: 'day', onHire: '2026-12-01',
  }), 201).id;
  ok(await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hireId}/off-hire`, { offHire: '2026-12-09' }));
  bill = await postedBill(w, w.vendorId, 'JCB-77', '2026-12-10', 5_400_000);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('linking a hire bill to the hire', () => {
  it('billed more than expected', async () => {
    expect(await hireRow()).toMatchObject({ chargePaise: 4_050_000, billedPaise: 0, differencePaise: -4_050_000, bills: [] });
    const link = ok(await go(w.accountant, 'POST', `/api/equipment-hires/${hireId}/bills`, { purchaseBillId: bill, amountPaise: 5_400_000 }), 201);
    expect(link).toMatchObject({ hireId, purchaseBillId: bill, amountPaise: 5_400_000 });
    expect(await hireRow()).toMatchObject({ chargePaise: 4_050_000, billedPaise: 5_400_000, differencePaise: 1_350_000, bills: [expect.objectContaining({ id: link.id, billNo: 'JCB-77', amountPaise: 5_400_000 })] });
  });

  it("other supplier's bill refused", async () => {
    const [{ id: other }] = (await w.db.insert(parties).values({ type: 'vendor', name: 'Other Hire Co' }).returning({ id: parties.id })) as [{ id: string }];
    const theirs = await postedBill(w, other, 'OH-1', '2026-12-10', 100_000);
    const res = ok(await go(w.accountant, 'POST', `/api/equipment-hires/${hireId}/bills`, { purchaseBillId: theirs, amountPaise: 100_000 }), 422);
    expect(res).toMatchObject({ code: 'HIRE_BILL_PARTY', message: ERROR_MESSAGES.HIRE_BILL_PARTY });
    // Another project's bill of the same supplier is refused too.
    const elsewhere = await postedBill(w, w.vendorId, 'JCB-78', '2026-12-10', 100_000, w.otherProjectId);
    expect(ok(await go(w.accountant, 'POST', `/api/equipment-hires/${hireId}/bills`, { purchaseBillId: elsewhere, amountPaise: 100_000 }), 422).code).toBe('HIRE_BILL_PARTY');
  });

  it('links cannot exceed the bill', async () => {
    const second = ok(await call(w.app, w.accountant, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Second JCB', qty: '1', ratePaise: 450_000, ratePer: 'day', onHire: '2026-12-02',
    }), 201).id;
    const res = ok(await go(w.accountant, 'POST', `/api/equipment-hires/${second}/bills`, { purchaseBillId: bill, amountPaise: 1 }), 422);
    expect(res).toMatchObject({ code: 'HIRE_BILL_OVER', message: ERROR_MESSAGES.HIRE_BILL_OVER('₹0') });
  });

  it('a link is removed with an audit row', async () => {
    const [link] = (await hireRow()).bills as Array<{ id: string }>;
    ok(await go(w.manager, 'DELETE', `/api/equipment-hires/${hireId}/bills/${link!.id}`));
    expect(await hireRow()).toMatchObject({ billedPaise: 0, bills: [] });
    const audit = await w.db.select().from(auditLog).where(eq(auditLog.entityId, link!.id));
    expect(audit.map((a) => a.action).sort()).toEqual(['link_bill', 'unlink_bill']);
    ok(await go(w.accountant, 'POST', `/api/equipment-hires/${hireId}/bills`, { purchaseBillId: bill, amountPaise: 5_400_000 }), 201);
  });

  it('supervisor list has no billed figures', async () => {
    const row = await hireRow(w.supervisor);
    expect(row).not.toHaveProperty('billedPaise');
    expect(row).not.toHaveProperty('bills');
    expect(JSON.stringify(row)).not.toMatch(/Paise/);
    expect((await go(w.supervisor, 'POST', `/api/equipment-hires/${hireId}/bills`, { purchaseBillId: bill, amountPaise: 1 })).statusCode).toBe(403);
  });
});
