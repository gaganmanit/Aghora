import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let card: { id: string; items: Array<{ id: string; description: string }> };
let wo: { id: string; docNo: string; valuePaise: number; items: Array<{ id: string; description: string; qty: string }> };

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;
const act = (u: Signed, path: string, id: string, action: string, body: unknown = {}) => call(w.app, u, 'POST', `/api/${path}/${id}/${action}`, body);

async function issuedOrder(items: Array<{ rateItemId: string; qty: string }>) {
  const draft = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: w.contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only',
    title: 'Brickwork, Block A', woDate: '2026-11-15', retentionBps: 500, items,
  }), 201);
  ok(await act(w.accountant, 'work-orders', draft.id, 'submit'));
  ok(await act(w.manager, 'work-orders', draft.id, 'verify'));
  return ok(await act(w.owner, 'work-orders', draft.id, 'approve'));
}

async function verifiedMb(woId: string, lines: unknown[]) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: woId, mbDate: '2026-12-05', lines }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'mb.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  return ok(await act(w.manager, 'measurements', mb.id, 'approve'));
}

async function approve(id: string) {
  ok(await act(w.accountant, 'wo-variations', id, 'submit'));
  ok(await act(w.manager, 'wo-variations', id, 'verify'));
  return ok(await act(w.owner, 'wo-variations', id, 'approve'));
}

beforeAll(async () => {
  w = await billWorld();
  ok(await call(w.app, w.accountant, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'labour_only' }));
  card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: w.contractorId, title: 'Ram labour rates', validFrom: '2026-11-01',
    items: [
      { description: 'Brickwork 230 mm', uom: 'cum', measureType: 'direct', ratePaise: 120_000, gstBps: 0 },
      { description: 'Chajja 0.6 m', uom: 'rm', measureType: 'length', ratePaise: 45_000, gstBps: 0 },
    ],
  }), 201);
  wo = await issuedOrder([{ rateItemId: card.items[0]!.id, qty: '100' }]);
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('work order variation', () => {
  it('new item can be measured after the variation', async () => {
    const v = ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/variations`, {
      reason: 'Chajja over the front windows, asked by the client',
      lines: [{ rateItemId: card.items[1]!.id, qty: '12' }],
    }), 201);
    expect(v).toMatchObject({ variationNo: 1, status: 'draft', workOrderId: wo.id });
    expect(v.lines).toEqual([expect.objectContaining({ woItemId: null, description: 'Chajja 0.6 m', unit: 'rm', qty: '12.000', ratePaise: 45_000, cardRatePaise: 45_000 })]);

    // One variation at a time.
    const second = await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/variations`, { reason: 'Another change', lines: [{ woItemId: wo.items[0]!.id, qty: '110' }] });
    expect(second.statusCode).toBe(409);
    expect(code(second)).toBe('WO_VARIATION_PENDING');

    const posted = await approve(v.id);
    expect(posted).toMatchObject({ status: 'posted', docNo: `${wo.docNo}/V1` });
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    const chajja = after.items.find((i: { description: string }) => i.description === 'Chajja 0.6 m');
    expect(chajja).toMatchObject({ qty: '12.000', ratePaise: 45_000, amountPaise: 540_000, uom: 'rm' });
    expect(after.valuePaise).toBe(wo.valuePaise + 540_000);
    expect(after.variations).toEqual([expect.objectContaining({ variationNo: 1, status: 'posted', reason: 'Chajja over the front windows, asked by the client' })]);

    const mb = await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: '2026-12-20', lines: [{ woItemId: chajja.id, length: '5' }] });
    expect(mb.statusCode, mb.body).toBe(201);
  });

  it('cannot reduce below measured', async () => {
    await verifiedMb(wo.id, [{ woItemId: wo.items[0]!.id, qty: '30' }]);
    const res = await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/variations`, {
      reason: 'Less brickwork on the terrace',
      lines: [{ woItemId: wo.items[0]!.id, qty: '25' }],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(code(res)).toBe('WO_QTY_BELOW_MEASURED');
  });

  it('closed order cannot vary', async () => {
    const other = await issuedOrder([{ rateItemId: card.items[0]!.id, qty: '10' }]);
    ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${other.id}/close`, { reason: 'Work handed to another team' }));
    const res = await call(w.app, w.accountant, 'POST', `/api/work-orders/${other.id}/variations`, {
      reason: 'Extra lintel on the stair',
      lines: [{ woItemId: other.items[0].id, qty: '12' }],
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(code(res)).toBe('NOT_VARIABLE');
  });

  it('draft variation changes nothing', async () => {
    const before = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    const v = ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/variations`, {
      reason: 'Wall thickness changed on grid 4',
      lines: [{ woItemId: wo.items[0]!.id, qty: '120' }],
    }), 201);
    expect(v.variationNo).toBe(2);
    const still = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(still.items.map((i: { qty: string }) => i.qty)).toEqual(before.items.map((i: { qty: string }) => i.qty));
    expect(still.valuePaise).toBe(before.valuePaise);

    // Once approved, the history keeps the quantity it replaced.
    await approve(v.id);
    const detail = ok(await call(w.app, w.accountant, 'GET', `/api/wo-variations/${v.id}`));
    expect(detail.lines).toEqual([expect.objectContaining({ woItemId: wo.items[0]!.id, prevQty: '100.000', qty: '120.000' })]);
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(after.items.find((i: { id: string }) => i.id === wo.items[0]!.id)).toMatchObject({ qty: '120.000', amountPaise: 14_400_000 });
    // A posted variation stays on record.
    expect(code(await act(w.owner, 'wo-variations', v.id, 'cancel', { comment: 'Undo it' }))).toBe('INVALID_TRANSITION');
  });
});
