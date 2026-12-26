import { expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { accounts } from '../db/schema/accounting.js';
import { salesInvoices } from '../db/schema/bills.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { gstSummary } from './gst-summary.js';
import { invoiceReversals } from './invoiceReversals.js';

async function withWorld(run: (w: BillWorld) => Promise<void>) {
  const w = await billWorld();
  try { await run(w); } finally { await w.ctx.close(); }
}

async function invoice(w: BillWorld, date = '2026-11-18', placeOfSupply = '23', taxablePaise = 1_000_000, gstBps = 1800) {
  const created = await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
    partyId: w.gstClientId, projectId: w.projectId, invoiceDate: date, placeOfSupply,
    lines: [{ description: 'Fictional reconciliation fixture', taxablePaise, gstBps }],
  });
  expect(created.statusCode, created.body).toBe(201);
  const id: string = created.json().id;
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const response = await call(w.app, user, 'POST', `/api/sales-invoices/${id}/${action}`, {});
    expect(response.statusCode, response.body).toBe(200);
  }
  return (await call(w.app, w.accountant, 'GET', `/api/sales-invoices/${id}`)).json() as {
    id: string; docNo: string; journalEntryId: string;
  };
}

async function cancel(w: BillWorld, id: string, date: string) {
  const response = await call(w.app, w.owner, 'POST', `/api/sales-invoices/${id}/cancel`, {
    date, comment: 'Fictional correction for reconciliation',
  });
  expect(response.statusCode, response.body).toBe(200);
}

it('reports original credits and later cancellation debits without changing status-based summaries', async () => {
  await withWorld(async (w) => {
    const inv = await invoice(w);
    const lock = await call(w.app, w.owner, 'POST', '/api/periods/2026-11/lock');
    expect(lock.statusCode, lock.body).toBe(200);
    await cancel(w, inv.id, '2026-12-05');
    const common = { invoiceId: inv.id, docNo: inv.docNo, invoiceDate: '2026-11-18', reversalDate: '2026-12-05' };
    expect(await invoiceReversals(w.db, '2026-11')).toEqual([
      { ...common, cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: 0 },
    ]);
    expect(await w.db.transaction((tx) => invoiceReversals(tx, '2026-12'))).toEqual([
      { ...common, cgstPaise: -90_000, sgstPaise: -90_000, igstPaise: 0 },
    ]);
    expect(await invoiceReversals(w.db, '2027-01')).toEqual([]);
    expect((await gstSummary(w.db, '2026-11')).output.totals).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect((await gstSummary(w.db, '2026-12')).output.totals).toEqual({ cgst: 0, sgst: 0, igst: 0 });
  });
});

it('retains each reversed invoice once, including IGST and calendar-year boundaries', async () => {
  await withWorld(async (w) => {
    const a = await invoice(w, '2026-12-31', '27', 2_000_000);
    const b = await invoice(w, '2026-12-31', '23', 500_000);
    await cancel(w, a.id, '2027-01-01');
    await cancel(w, b.id, '2027-01-01');
    const original = await invoiceReversals(w.db, '2026-12');
    const reversal = await invoiceReversals(w.db, '2027-01');
    expect(original).toHaveLength(2);
    expect(reversal).toHaveLength(2);
    expect(new Set(reversal.map((r) => r.invoiceId)).size).toBe(2);
    expect(original).toEqual(expect.arrayContaining([
      { invoiceId: a.id, docNo: a.docNo, invoiceDate: '2026-12-31', reversalDate: '2027-01-01', cgstPaise: 0, sgstPaise: 0, igstPaise: 360_000 },
      { invoiceId: b.id, docNo: b.docNo, invoiceDate: '2026-12-31', reversalDate: '2027-01-01', cgstPaise: 45_000, sgstPaise: 45_000, igstPaise: 0 },
    ]));
    for (const row of original) {
      expect(reversal.find((r) => r.invoiceId === row.invoiceId)).toEqual({
        ...row, cgstPaise: -row.cgstPaise || 0, sgstPaise: -row.sgstPaise || 0, igstPaise: -row.igstPaise || 0,
      });
    }
  });
});

it('excludes same-month reversals, unreversed posted invoices and unissued discarded drafts', async () => {
  await withWorld(async (w) => {
    const same = await invoice(w);
    await cancel(w, same.id, '2026-11-30');
    await invoice(w);
    const draft = await call(w.app, w.accountant, 'POST', '/api/sales-invoices', {
      partyId: w.gstClientId, projectId: w.projectId, invoiceDate: '2026-11-20', placeOfSupply: '23',
      lines: [{ description: 'Unissued', taxablePaise: 1_000_000, gstBps: 1800 }],
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const discarded = await call(w.app, w.accountant, 'POST', `/api/sales-invoices/${draft.json().id}/discard`, {});
    expect(discarded.statusCode, discarded.body).toBe(200);
    expect(await invoiceReversals(w.db, '2026-11')).toEqual([]);
    expect(await invoiceReversals(w.db, '2026-12')).toEqual([]);
  });
});

it('uses actual canonical tax journals and ignores other entries sharing the invoice source ID', async () => {
  await withWorld(async (w) => {
    // Visible account codes can differ from canonical system keys after a chart collision.
    await w.db.update(accounts).set({ code: '2198' }).where(eq(accounts.id, w.A['2130']!));
    const [unrelated] = await w.db.insert(accounts).values({ code: '2130', name: 'Fictional unrelated liability', kind: 'liability' }).returning();
    const inv = await invoice(w);
    await cancel(w, inv.id, '2026-12-05');
    // These journals name the same invoice but are not its original journal. Neither
    // their separate reversal nor their apparent tax-code line belongs in the result.
    await w.db.transaction(async (tx) => {
      const extra = await postEntry(tx, {
        date: '2026-11-19', sourceType: 'sales_invoice', sourceId: inv.id, prefix: 'JV',
        narration: 'Fictional unrelated source-ID collision',
        lines: [
          { accountId: w.A['1110']!, debitPaise: 400 },
          { accountId: w.A['2130']!, creditPaise: 100 },
          { accountId: unrelated!.id, creditPaise: 300 },
        ],
      }, w.owner);
      await reverseEntry(tx, extra.entryId, { date: '2026-12-06', reason: 'Fictional correction' }, w.owner);
    });
    const rows = await invoiceReversals(w.db, '2026-11');
    expect(rows).toEqual([
      { invoiceId: inv.id, docNo: inv.docNo, invoiceDate: '2026-11-18', reversalDate: '2026-12-05', cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: 0 },
    ]);
  });
});

it('does not adopt another invoice journal even when a header points to it', async () => {
  await withWorld(async (w) => {
    const a = await invoice(w);
    const b = await invoice(w);
    await cancel(w, a.id, '2026-12-05');
    const wrongSource = await w.db.transaction(async (tx) => {
      const extra = await postEntry(tx, {
        date: '2026-11-18', sourceType: 'sales_invoice', sourceId: a.id, prefix: 'JV',
        narration: 'Fictional mismatched invoice reference',
        lines: [{ accountId: w.A['1110']!, debitPaise: 100 }, { accountId: w.A['2130']!, creditPaise: 100 }],
      }, w.owner);
      await reverseEntry(tx, extra.entryId, { date: '2026-12-05', reason: 'Fictional correction' }, w.owner);
      return extra.entryId;
    });
    await w.db.update(salesInvoices).set({ journalEntryId: wrongSource }).where(eq(salesInvoices.id, b.id));
    expect((await invoiceReversals(w.db, '2026-12')).map((r) => r.invoiceId)).toEqual([a.id]);
  });
});

it('retains a real cross-month cancellation with zero GST as zero amounts', async () => {
  await withWorld(async (w) => {
    const inv = await invoice(w, '2026-11-18', '23', 1_000_000, 0);
    await cancel(w, inv.id, '2026-12-05');
    for (const month of ['2026-11', '2026-12']) {
      expect(await invoiceReversals(w.db, month)).toEqual([
        { invoiceId: inv.id, docNo: inv.docNo, invoiceDate: '2026-11-18', reversalDate: '2026-12-05', cgstPaise: 0, sgstPaise: 0, igstPaise: 0 },
      ]);
    }
  });
});

it('does not show a failed cancellation in a locked reversal month', async () => {
  await withWorld(async (w) => {
    const inv = await invoice(w);
    expect((await call(w.app, w.owner, 'POST', '/api/periods/2026-12/lock')).statusCode).toBe(200);
    const response = await call(w.app, w.owner, 'POST', `/api/sales-invoices/${inv.id}/cancel`, {
      date: '2026-12-05', comment: 'Fictional locked-period correction',
    });
    expect(response.json().code).toBe('PERIOD_LOCKED');
    expect(await invoiceReversals(w.db, '2026-11')).toEqual([]);
    expect(await invoiceReversals(w.db, '2026-12')).toEqual([]);
  });
});
