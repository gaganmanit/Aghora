import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES, TDS_SECTION_393_NOTE, tdsSectionLabel } from '@aghora/shared';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder, postedRaBill, verifiedMeasurement } from '../test/workOrders.js';

/** Pass 9, 3.3: the work order and the RA bill summary go to the contractor on WhatsApp. */
let w: BillWorld;
let verma: string;
let wo: Awaited<ReturnType<typeof issuedWorkOrder>>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  verma = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  await w.db.update(parties).set({ phone: '9876543210' }).where(eq(parties.id, verma));
  wo = await issuedWorkOrder(w, verma, 'Fictional brickwork', { qty: '100' });
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('sending to the contractor', () => {
  it('order text lists the lines without rates', async () => {
    const share = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}/share-text`));
    expect(share.phone).toBe('9876543210');
    expect(share.text).toContain(wo.docNo);
    expect(share.text).toContain('P-1 Verma House');
    expect(share.text).toContain('Fictional brickwork labour: 100 cum');
    expect(share.text).not.toMatch(/₹|1,200/);
    const priced = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}/share-text?rates=1`));
    expect(priced.text).toContain('Fictional brickwork labour: 100 cum at ₹1,200 per cum');
    // Office only, and only an issued order.
    expect((await call(w.app, w.supervisor, 'GET', `/api/work-orders/${wo.id}/share-text`)).statusCode).toBe(403);
    const draft = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId: verma, projectId: w.projectId, rateCardId: (await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`)).json().rateCardId, contractModel: 'labour_only',
      title: 'Fictional draft', woDate: '2026-11-20', retentionBps: 500, items: [{ rateItemId: (await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`)).json().items[0].rateItemId, qty: '5' }],
    }), 201);
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${draft.id}/share-text`), 409)).toMatchObject({ code: 'WO_NOT_ISSUED', message: ERROR_MESSAGES.WO_NOT_ISSUED });
  });

  it('bill text carries the 393 note and the net', async () => {
    await verifiedMeasurement(w, wo, '2026-12-05', '10');
    const bill = await postedRaBill(w, wo.id, '2026-12-06');
    const share = ok(await call(w.app, w.accountant, 'GET', `/api/ra-bills/${bill.id}/share-text`));
    expect(share.phone).toBe('9876543210');
    expect(bill.tdsSection).toBeTruthy();
    expect(share.text).toContain(bill.docNo);
    expect(share.text).toContain('Gross: ₹12,000');
    expect(share.text).toContain(`TDS ${tdsSectionLabel(bill.tdsSection)}`);
    expect(share.text).toContain(TDS_SECTION_393_NOTE);
    const net = (bill.netPayablePaise / 100).toLocaleString('en-IN');
    expect(share.text).toContain(`Net: ₹${net}`);
    expect(share.text).toContain(`To be paid ₹${net}`);
    expect(share.text.length).toBeLessThanOrEqual(1000);
    expect((await call(w.app, w.supervisor, 'GET', `/api/ra-bills/${bill.id}/share-text`)).statusCode).toBe(403);
  });
});
