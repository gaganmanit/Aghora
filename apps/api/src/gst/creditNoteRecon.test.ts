import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ERROR_MESSAGES, GSTR2B_CDNR_UNVERIFIED } from '@aghora/shared';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';

/** Pass 8, 1.3: GSTR-2B credit notes matched to our debit notes. */
let w: BillWorld;
let bill: { id: string; lines: Array<{ id: string }> };
const go = (u: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, u, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const steps = [['submit', 'accountant'], ['verify', 'manager'], ['approve', 'owner']] as const;

/** A GSTR-2B file for December 2026 with these credit notes of Ram Civil Works. */
const file2b = (notes: Array<{ no: string; dt: string; cgst: number; sgst: number; txval: number }>) =>
  JSON.stringify({
    data: {
      gstin: '23AAAFA1234B1Z9',
      rtnprd: '122026',
      gendt: '14-01-2027',
      docdata: {
        cdnr: [
          {
            ctin: '23ABCDE1234F1Z5',
            trdnm: 'Ram Civil Works',
            supprd: '122026',
            nt: notes.map((n) => ({
              ntnum: n.no, typ: 'C', suptyp: 'R', dt: n.dt, val: n.txval + n.cgst + n.sgst, pos: '23', rev: 'N', itcavl: 'Y',
              items: [{ num: 1, rt: 18, txval: n.txval, igst: 0, cgst: n.cgst, sgst: n.sgst, cess: 0 }],
            })),
          },
        ],
      },
    },
  });

/** A debit note claiming ₹7,600 + GST on the bill (CGST ₹684, SGST ₹684), dated in December. */
async function debitNote(extra: Record<string, unknown> = {}, approve = true) {
  const n = await ok(await go(w.accountant, 'POST', '/api/debit-notes', {
    billId: bill.id, date: '2026-12-15', reason: 'Rate cut agreed', lines: [{ billLineId: bill.lines[0]!.id, taxablePaise: 760_000 }], ...extra,
  }), 201);
  if (approve) for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/debit-notes/${n.id}/${a}`, {}));
  return n.id as string;
}

const creditRows = async () =>
  ((await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12'))).items as Array<{ docType: string; status: string; debitNoteId: string | null; invoiceNo: string; itcAtRiskPaise: number }>)
    .filter((r) => r.docType === 'credit_note');

beforeAll(async () => {
  w = await billWorld();
  const b = await ok(await go(w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.contractorId, billNo: 'RCW-500', billDate: '2026-12-01', projectId: w.projectId, placeOfSupply: '23',
    lines: [{ description: 'Cement', hsnSac: '2523', accountId: w.A['5100'], qty: '200', unit: 'bag', ratePaise: 38_000, gstBps: 1800 }],
  }), 201);
  await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/purchase-bills/${b.id}/${a}`, {}));
  bill = await ok(await go(w.accountant, 'GET', `/api/purchase-bills/${b.id}`));
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('debit notes need the supplier credit note', () => {
  it('approve needs the supplier note', async () => {
    const id = await debitNote({}, false);
    await ok(await go(w.accountant, 'POST', `/api/debit-notes/${id}/submit`, {}));
    await ok(await go(w.manager, 'POST', `/api/debit-notes/${id}/verify`, {}));
    const res = await ok(await go(w.owner, 'POST', `/api/debit-notes/${id}/approve`, {}), 422);
    expect(res).toMatchObject({ code: 'SUPPLIER_NOTE_REQUIRED', message: ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED });
    await ok(await go(w.owner, 'POST', `/api/debit-notes/${id}/reject`, { comment: 'Add the supplier credit note' }));
    const patched = await ok(await go(w.accountant, 'PATCH', `/api/debit-notes/${id}`, { supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-15' }));
    expect(patched).toMatchObject({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-15' });
    for (const [a, u] of steps) await ok(await go(w[u], 'POST', `/api/debit-notes/${id}/${a}`, {}));
  });
});

describe('credit notes in the GSTR-2B reconciliation', () => {
  it('matching credit note', async () => {
    const out = await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b([{ no: 'CN/45', dt: '15-12-2026', txval: 7600, cgst: 684, sgst: 684 }]), fileName: 'dec.json' }), 201);
    expect(out.import).toMatchObject({ period: '2026-12', invoiceCount: 0, creditNoteCount: 1 });
    expect(out.warnings).toContain(GSTR2B_CDNR_UNVERIFIED);
    const rows = await creditRows();
    expect(rows).toEqual([expect.objectContaining({ status: 'matched', invoiceNo: 'CN/45', debitNoteId: expect.any(String), itcAtRiskPaise: 0 })]);
  });

  it('tax differs', async () => {
    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b([{ no: 'CN/45', dt: '15-12-2026', txval: 7600, cgst: 1184, sgst: 1184 }]) }), 201);
    const rows = await creditRows();
    expect(rows).toEqual([expect.objectContaining({ status: 'amount_mismatch', invoiceNo: 'CN/45', itcAtRiskPaise: 100_000 })]);
  });

  it('debit note not in 2B', async () => {
    const other = await debitNote({ supplierNoteNo: 'CN-46', supplierNoteDate: '2026-12-16' });
    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b([{ no: 'CN/45', dt: '15-12-2026', txval: 7600, cgst: 684, sgst: 684 }, { no: 'CN/99', dt: '20-12-2026', txval: 100, cgst: 9, sgst: 9 }]) }), 201);
    const rows = await creditRows();
    expect(rows.find((r) => r.debitNoteId === other)).toMatchObject({ status: 'missing_in_2b', invoiceNo: 'CN-46', itcAtRiskPaise: 0 });
    expect(rows.find((r) => r.invoiceNo === 'CN/99')).toMatchObject({ status: 'missing_in_books', itcAtRiskPaise: 1_800 });
    expect(rows.find((r) => r.invoiceNo === 'CN/45')).toMatchObject({ status: 'matched' });
    // An invoice-side row is never made for a credit note.
    const all = (await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12'))).items;
    expect(all.filter((r: { docType: string }) => r.docType === 'invoice').map((r: { invoiceNo: string }) => r.invoiceNo)).toEqual(['RCW-500']);
  });

  it('the month summary counts bills only, and keeps the credit-note count of the import', async () => {
    const r = (await ok(await go(w.accountant, 'GET', '/api/gst/summary?period=2026-12'))).reconciliation;
    expect(r.import).toMatchObject({ creditNoteCount: 2 });
    // Only RCW-500 is a bill; the three credit-note rows are left out of the bill counts.
    expect(r.total).toBe(1);
    expect(r.counts.matched + r.counts.missing_in_2b + r.counts.amount_mismatch).toBe(1);
    // The 2B credit note with no debit note still puts its credit at risk.
    expect(r.itcAtRiskPaise).toBeGreaterThanOrEqual(1_800);
  });
});

describe('migration 0059', () => {
  it('migration 0059 leaves existing records as invoices', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-0059-'));
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0059');
    writeFileSync(path, JSON.stringify(journal));
    const t = await createTestDb({ migrationsFolder: folder });
    try {
      const run = async (q: string) => t.db.execute(sql.raw(q));
      const user = (await run(`insert into users(name,phone,password_hash,role) values('Fictional','9800010059','x','owner') returning id`)).rows[0]!.id as string;
      const imp = (await run(`insert into gstr2b_imports(period,invoice_count,imported_by) values('2026-11',1,'${user}') returning id`)).rows[0]!.id as string;
      await run(`insert into gstr2b_records(import_id,period,ctin,invoice_no,invoice_no_norm,invoice_date,invoice_value_paise,taxable_paise,igst_paise,cgst_paise,sgst_paise,cess_paise,reverse_charge,itc_available)
        values('${imp}','2026-11','23ABCDE1234F1Z5','INV-1','INV1','2026-11-05',100,100,0,0,0,0,false,true)`);
      const migration = readFileSync(join(MIGRATIONS_DIR, '0059_gstr2b_credit_notes.sql'), 'utf8');
      for (let pass = 0; pass < 2; pass++) for (const statement of migration.split('--> statement-breakpoint')) await run(statement);
      expect((await run(`select doc_type from gstr2b_records`)).rows).toEqual([{ doc_type: 'invoice' }]);
      expect((await run(`select credit_note_count from gstr2b_imports`)).rows).toEqual([{ credit_note_count: 0 }]);
      await expect(run(`update gstr2b_records set doc_type = 'debit_note'`)).rejects.toThrow();
    } finally {
      await t.drop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
