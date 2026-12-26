import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Review M-11: a debit note dated November whose supplier credit note reaches December's GSTR-2B is
 * matched in December. November's "missing in 2B" row for it then goes stale ("reported later"),
 * as a bill's does, instead of staying open until someone reconciles November again.
 */
let w: BillWorld;
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, u, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const steps = [['submit', 'accountant'], ['verify', 'manager'], ['approve', 'owner']] as const;

const file2b = (period: string, notes: Array<{ no: string; dt: string; cgst: number; sgst: number; txval: number }>) =>
  JSON.stringify({
    data: {
      gstin: '23AAAFA1234B1Z9',
      rtnprd: `${period.slice(5, 7)}${period.slice(0, 4)}`,
      gendt: '14-01-2027',
      docdata: {
        cdnr: notes.length === 0 ? [] : [{
          ctin: '23ABCDE1234F1Z5',
          trdnm: 'Ram Civil Works',
          supprd: `${period.slice(5, 7)}${period.slice(0, 4)}`,
          nt: notes.map((n) => ({
            ntnum: n.no, typ: 'C', suptyp: 'R', dt: n.dt, val: n.txval + n.cgst + n.sgst, pos: '23', rev: 'N', itcavl: 'Y',
            items: [{ num: 1, rt: 18, txval: n.txval, igst: 0, cgst: n.cgst, sgst: n.sgst, cess: 0 }],
          })),
        }],
      },
    },
  });

let noteId: string;
beforeAll(async () => {
  w = await billWorld();
  const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.contractorId, billNo: 'RCW-77', billDate: '2026-11-01', projectId: w.projectId, placeOfSupply: '23',
    lines: [{ description: 'Cement', hsnSac: '2523', accountId: w.A['5100'], qty: '200', unit: 'bag', ratePaise: 38_000, gstBps: 1800 }],
  }), 201);
  await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/purchase-bills/${b.id}/${a}`, {}));
  const bill = await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${b.id}`));
  const n = await ok(await go(w.accountant, 'POST', '/api/debit-notes', {
    billId: b.id, date: '2026-11-20', reason: 'Rate cut agreed', supplierNoteNo: 'CN/77', supplierNoteDate: '2026-11-20',
    lines: [{ billLineId: bill.lines[0].id, taxablePaise: 760_000 }],
  }), 201);
  for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/debit-notes/${n.id}/${a}`, {}));
  noteId = n.id;
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('debit note reported in a later 2B (M-11)', () => {
  it("November's missing row goes stale once December matches the credit note", async () => {
    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b('2026-11', []) }), 201);
    const nov = async () =>
      ((await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-11'))).items as Array<{ debitNoteId: string | null; status: string; stale: boolean; staleReason: string | null }>)
        .find((r) => r.debitNoteId === noteId)!;
    expect(await nov()).toMatchObject({ status: 'missing_in_2b', stale: false });
    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b('2026-12', [{ no: 'CN/77', dt: '20-11-2026', txval: 7600, cgst: 684, sgst: 684 }]) }), 201);
    const dec = (await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12'))).items as Array<{ debitNoteId: string | null; status: string }>;
    expect(dec.find((r) => r.debitNoteId === noteId)).toMatchObject({ status: 'matched' });
    expect(await nov()).toMatchObject({ stale: true, staleReason: 'reported_later' });
  });
});
