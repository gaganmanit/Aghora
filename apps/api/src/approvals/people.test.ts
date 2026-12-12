import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { todayIst } from './workflow.js';

/**
 * Document detail responses name the creator and each approval step's actor (with their
 * roles) for the office; supervisors never get them.
 */

let w: BillWorld;

beforeAll(async () => {
  w = await billWorld();
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);

async function ok(res: { statusCode: number; body: string; json(): any }, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

/** Submits as the accountant and verifies as the manager. */
async function submitAndVerify(path: string, id: string) {
  await ok(await go(w.accountant, 'POST', `${path}/${id}/submit`, {}));
  return ok(await go(w.manager, 'POST', `${path}/${id}/verify`, {}));
}

const PEOPLE = {
  createdByName: 'accountant',
  createdByRole: 'accountant',
};
const HISTORY = [
  { action: 'submit', actorName: 'accountant', actorRole: 'accountant' },
  { action: 'verify', actorName: 'manager', actorRole: 'manager' },
];

describe('creator and actor names on document detail', () => {
  it('vouchers: create, action and GET responses name the creator and actors', async () => {
    const created = await ok(
      await go(w.accountant, 'POST', '/api/vouchers', {
        type: 'payment',
        date: '2026-12-11',
        narration: 'Cement advance',
        lines: [
          { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 10_000 },
          { accountId: w.A['1110'], creditPaise: 10_000 },
        ],
      }),
      201,
    );
    expect(created).toMatchObject(PEOPLE);
    await attachReceipt(w, created.id);
    const acted = await submitAndVerify('/api/vouchers', created.id);
    expect(acted).toMatchObject({ ...PEOPLE, history: HISTORY });

    for (const reader of [w.owner, w.manager, w.accountant]) {
      const got = await ok(await go(reader, 'GET', `/api/vouchers/${created.id}`));
      expect(got).toMatchObject({ ...PEOPLE, history: HISTORY });
      expect(got.history[0].actorId).toBe(w.accountant.id);
    }
  });

  it('purchase bills: the office sees names; the supervisor view has none', async () => {
    const created = await ok(
      await go(w.accountant, 'POST', '/api/purchase-bills', {
        partyId: w.contractorId,
        billNo: 'PEOPLE-1',
        billDate: '2026-12-11',
        projectId: w.projectId,
        placeOfSupply: '23',
        lines: [{ description: 'Cement', accountId: w.A['5100'], qty: '1', unit: 'bag', ratePaise: 35_000, gstBps: 1800 }],
      }),
      201,
    );
    expect(created).toMatchObject(PEOPLE);
    const photo = await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: created.id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
    expect(photo.statusCode, photo.body).toBe(201);
    expect(await submitAndVerify('/api/purchase-bills', created.id)).toMatchObject({ ...PEOPLE, history: HISTORY });
    expect(await ok(await go(w.manager, 'GET', `/api/purchase-bills/${created.id}`))).toMatchObject({ ...PEOPLE, history: HISTORY });

    const seen = await ok(await go(w.supervisor, 'GET', `/api/purchase-bills/${created.id}`));
    expect(seen).not.toHaveProperty('createdByName');
    expect(seen).not.toHaveProperty('createdByRole');
    expect(seen.history).toHaveLength(2);
    for (const h of seen.history) {
      expect(h).not.toHaveProperty('actorName');
      expect(h).not.toHaveProperty('actorRole');
    }
  });

  it('sales invoices: the office sees names; the supervisor view has none', async () => {
    const created = await ok(
      await go(w.accountant, 'POST', '/api/sales-invoices', {
        partyId: w.gstClientId,
        projectId: w.projectId,
        invoiceDate: '2026-12-11',
        placeOfSupply: '23',
        lines: [{ description: 'Running bill', taxablePaise: 100_000, gstBps: 1800 }],
      }),
      201,
    );
    expect(created).toMatchObject(PEOPLE);
    expect(await submitAndVerify('/api/sales-invoices', created.id)).toMatchObject({ ...PEOPLE, history: HISTORY });
    expect(await ok(await go(w.owner, 'GET', `/api/sales-invoices/${created.id}`))).toMatchObject({ ...PEOPLE, history: HISTORY });

    const seen = await ok(await go(w.supervisor, 'GET', `/api/sales-invoices/${created.id}`));
    expect(seen).not.toHaveProperty('createdByName');
    for (const h of seen.history) expect(h).not.toHaveProperty('actorName');
  });

  it('wage sheets: create, action and GET responses name the creator and actors', async () => {
    const [labourer] = await w.db.insert(parties).values({ type: 'labour', name: 'Dinesh', dailyRatePaise: 70_000 }).returning({ id: parties.id });
    const d = new Date(`${todayIst()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    await ok(await go(w.manager, 'PUT', `/api/projects/${w.projectId}/attendance/${yesterday}`, { entries: [{ partyId: labourer!.id, status: 'P' }] }));

    const created = await ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: yesterday, to: yesterday }), 201);
    expect(created).toMatchObject(PEOPLE);
    expect(await submitAndVerify('/api/wage-sheets', created.id)).toMatchObject({ ...PEOPLE, history: HISTORY });
    expect(await ok(await go(w.owner, 'GET', `/api/wage-sheets/${created.id}`))).toMatchObject({ ...PEOPLE, history: HISTORY });
  });
});
