import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { accounts, journalEntries } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { raBills } from '../db/schema/contracts.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

const MONTHS = ['2026-11', '2026-12'] as const;
const HEAD = 'Month,Source,Bill,Bill ID,Project,Project ID,Posting date,Reversal date,Posting entry ID,Reversal entry ID,CGST,SGST,IGST\r\n';
const ok = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
async function world(run: (w: BillWorld) => Promise<void>) {
  const w = await billWorld();
  try { await run(w); } finally { await w.ctx.close(); }
}
const read = async (w: BillWorld, month: string) => {
  const r = await call(w.app, w.accountant, 'GET', '/api/reports/input-reversals?month=' + month);
  expect(r.statusCode, r.body).toBe(200);
  expect(r.headers['cache-control']).toBe('no-store');
  return ok(r);
};
async function supplier(w: BillWorld, over: Record<string, unknown> = {}) {
  const draft = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.contractorId, billNo: 'FICTIONAL-' + randomUUID(), billDate: '2026-11-18',
    projectId: w.projectId, placeOfSupply: '23', tdsSection: null,
    lines: [{ description: 'Fictional eligible cement', hsnSac: '2523', accountId: w.A['5100'], qty: '10', unit: 'bag', ratePaise: 35000, gstBps: 1800 }],
    ...over,
  }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: draft.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  for (const [actor, step] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    ok(await call(w.app, actor, 'POST', `/api/purchase-bills/${draft.id}/${step}`, {}));
  }
  return ok(await call(w.app, w.accountant, 'GET', '/api/purchase-bills/' + draft.id));
}
async function cancel(w: BillWorld, bill: { id: string }, date = '2026-12-05') {
  ok(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${bill.id}/cancel`, { date, comment: 'Fictional correction' }));
}
async function reversalId(w: BillWorld, original: string) {
  const rows = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, original));
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

it('exposes eligible mixed-line input movements and exact document, journal and project identity in both periods', async () => {
  await world(async (w) => {
    const bill = await supplier(w, { lines: [
      { description: 'Eligible cement', accountId: w.A['5100'], qty: '10', unit: 'bag', ratePaise: 35000, gstBps: 1800, itcEligible: true },
      { description: 'Ineligible fittings', accountId: w.A['5100'], qty: '1', unit: 'lot', ratePaise: 100000, gstBps: 1800, itcEligible: false },
    ] });
    ok(await call(w.app, w.owner, 'POST', '/api/periods/2026-11/lock'));
    await cancel(w, bill);
    const reversalEntryId = await reversalId(w, bill.journalEntryId);
    const [project] = await w.db.select().from(projects).where(eq(projects.id, w.projectId));
    for (const [month, sign] of [[MONTHS[0], 1], [MONTHS[1], -1]] as const) {
      const expected = { sourceType: 'purchase_bill', billId: bill.id, docNo: bill.docNo,
        projectId: w.projectId, projectName: project!.name, postingDate: '2026-11-18', reversalDate: '2026-12-05',
        postingEntryId: bill.journalEntryId, reversalEntryId, cgstPaise: sign * 31500, sgstPaise: sign * 31500, igstPaise: 0 };
      expect(await read(w, month)).toEqual({ month, inputReversals: [expected] });
      const summary = ok(await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=' + month));
      expect(summary.input.totals).toEqual({ cgst: 0, sgst: 0, igst: 0 });
      expect(summary.inputReversals).toEqual([expected]);
      expect(summary.invoiceReversals).toEqual([]);
      const csv = await call(w.app, w.manager, 'GET', `/api/reports/input-reversals?month=${month}&format=csv`);
      expect(csv.statusCode, csv.body).toBe(200);
      expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(csv.headers['content-disposition']).toBe(`attachment; filename="input-reversals-${month}.csv"`);
      expect(csv.headers['cache-control']).toBe('no-store');
      const amount = sign === 1 ? '315.00' : '-315.00';
      expect(csv.body).toBe(HEAD + `${month},purchase_bill,${bill.docNo},${bill.id},${project!.name},${w.projectId},2026-11-18,2026-12-05,${bill.journalEntryId},${reversalEntryId},${amount},${amount},0.00\r\n`);
      const oldCsv = await call(w.app, w.accountant, 'GET', `/api/reports/gst-summary?month=${month}&format=csv`);
      expect(oldCsv.body).toBe('Section,Rate %,Head,Taxable,Tax\r\n'
        + 'net_payable,,cgst,,0.00\r\nnet_payable,,sgst,,0.00\r\nnet_payable,,igst,,0.00\r\n'
        + 'carry_forward,,cgst,,0.00\r\ncarry_forward,,sgst,,0.00\r\ncarry_forward,,igst,,0.00\r\n');
    }
    expect(await read(w, '2027-01')).toEqual({ month: '2027-01', inputReversals: [] });
  });
});

it('uses canonical IGST keys after a visible account rename and excludes unrelated same-source journals', async () => {
  await world(async (w) => {
    await w.db.update(accounts).set({ code: '1198' }).where(eq(accounts.id, w.A['1172']!));
    await w.db.insert(accounts).values({ code: '1172', name: 'Fictional unrelated asset', kind: 'asset' });
    const bill = await supplier(w, { partyId: w.mhVendorId });
    await cancel(w, bill);
    await w.db.transaction(async (tx) => {
      const extra = await postEntry(tx, { date: '2026-11-20', prefix: 'JV', sourceType: 'purchase_bill', sourceId: bill.id,
        narration: 'Fictional unrelated journal', lines: [
          { accountId: w.A['1172']!, debitPaise: 500 }, { accountId: w.A['1110']!, creditPaise: 500 },
        ] }, w.owner);
      await reverseEntry(tx, extra.entryId, { date: '2026-12-06', reason: 'Fictional reversal' }, w.owner);
    });
    for (const [month, sign] of [[MONTHS[0], 1], [MONTHS[1], -1]] as const) {
      const report = await read(w, month);
      expect(report.inputReversals).toHaveLength(1);
      expect(report.inputReversals[0]).toMatchObject({ billId: bill.id, postingEntryId: bill.journalEntryId, cgstPaise: 0, sgstPaise: 0, igstPaise: sign * 63000 });
    }
  });
});

it('omits same-month cancellations and bills without input-tax movement, including a projectless bill', async () => {
  await world(async (w) => {
    const same = await supplier(w);
    await cancel(w, same, '2026-11-25');
    const noCredit = await supplier(w, { lines: [{ description: 'Tax as cost', accountId: w.A['5100'], qty: '1', unit: 'lot', ratePaise: 100000, gstBps: 1800, itcEligible: false }] });
    await cancel(w, noCredit);
    const [asset] = await w.db.insert(accounts).values({ code: '1288', name: 'Fictional office fixtures', kind: 'asset', parentId: w.A['1200']! }).returning();
    const zeroTax = await supplier(w, { projectId: null, lines: [{ description: 'Office purchase', accountId: asset!.id, qty: '1', unit: 'lot', ratePaise: 100000, gstBps: 0 }] });
    await cancel(w, zeroTax);
    await supplier(w);
    for (const month of MONTHS) expect((await read(w, month)).inputReversals).toEqual([]);
  });
});

it('keeps distinct reversed bills when supplier numbers are reused and preserves a null project', async () => {
  await world(async (w) => {
    const [expense] = await w.db.insert(accounts).values({ code: '1288', name: 'Fictional office fixtures', kind: 'asset', parentId: w.A['1200']! }).returning();
    const over = { billNo: 'REUSED-FICTIONAL', projectId: null, lines: [{ description: 'Fictional office expense', accountId: expense!.id, qty: '1', unit: 'lot', ratePaise: 10000, gstBps: 1800 }] };
    const a = await supplier(w, over);
    await cancel(w, a);
    const b = await supplier(w, { ...over, billDate: '2026-11-19' });
    await cancel(w, b, '2026-12-06');
    await supplier(w, { ...over, billDate: '2026-12-10' });
    const rows = (await read(w, '2026-12')).inputReversals;
    expect(rows.map((r: { billId: string }) => r.billId)).toEqual([a.id, b.id]);
    expect(new Set(rows.map((r: { postingEntryId: string }) => r.postingEntryId)).size).toBe(2);
    for (const row of rows) expect(row).toMatchObject({ projectId: null, projectName: null, cgstPaise: -900, sgstPaise: -900, igstPaise: 0 });
  });
});

it('does not invent a movement when cancellation is blocked by a locked reversal month', async () => {
  await world(async (w) => {
    const bill = await supplier(w);
    ok(await call(w.app, w.owner, 'POST', '/api/periods/2026-12/lock'));
    const denied = await call(w.app, w.owner, 'POST', `/api/purchase-bills/${bill.id}/cancel`, { date: '2026-12-05', comment: 'Fictional correction' });
    expect(denied.statusCode).toBe(422);
    expect(denied.json().code).toBe('PERIOD_LOCKED');
    for (const month of MONTHS) expect((await read(w, month)).inputReversals).toEqual([]);
  });
});

it('protects CSV project labels without modifying their JSON text or other report CSV formats', async () => {
  await world(async (w) => {
    const bill = await supplier(w);
    await cancel(w, bill);
    for (const name of ['=1+2', '+SUM(1,2)', '-1+2', '@SUM(1,2)', '  =1+2', '\t=1+2', '\r=1+2', 'Fictional, "quoted"\nsite']) {
      await w.db.update(projects).set({ name }).where(eq(projects.id, w.projectId));
      expect((await read(w, '2026-12')).inputReversals[0].projectName).toBe(name);
      const csv = await call(w.app, w.owner, 'GET', '/api/reports/input-reversals?month=2026-12&format=csv');
      const protectedName = name === 'Fictional, "quoted"\nsite' ? name : "'" + name;
      const escaped = /[",\r\n]/.test(protectedName) ? '"' + protectedName.replace(/"/g, '""') + '"' : protectedName;
      expect(csv.body).toContain(`,${escaped},${w.projectId},`);
    }
  });
});

it('requires reports.view and validates all month and format inputs for both JSON and CSV', async () => {
  await world(async (w) => {
    for (const suffix of ['', '&format=csv']) {
      const url = '/api/reports/input-reversals?month=2026-12' + suffix;
      expect((await w.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await call(w.app, w.supervisor, 'GET', url)).statusCode).toBe(403);
      for (const actor of [w.owner, w.manager, w.accountant]) {
        const allowed = await call(w.app, actor, 'GET', url);
        expect(allowed.statusCode, allowed.body).toBe(200);
      }
    }
    for (const query of ['', '?month=2026-00', '?month=2026-13', '?month=2026-1', '?month=0000-01', '?month=2026-12&format=xlsx', '?month=2026-12&extra=1']) {
      const r = await call(w.app, w.accountant, 'GET', '/api/reports/input-reversals' + query);
      expect(r.statusCode, r.body).toBe(400);
      expect(r.json().code).toBe('VALIDATION');
    }
  });
});

async function contractor(w: BillWorld, interState: boolean, eligible: boolean) {
  const today = todayIst();
  const d = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  d.setUTCDate(0);
  const date = d.toISOString().slice(0, 10);
  if (interState) await w.db.update(parties).set({ stateCode: '27', gstin: '27ABCDE1234F1Z5' }).where(eq(parties.id, w.contractorId));
  if (!eligible) await w.db.update(projects).set({ type: 'development' }).where(eq(projects.id, w.projectId));
  ok(await call(w.app, w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'sqft_rate', trades: 'Civil', defaultRetentionBps: 0, tdsSection: null }));
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', { contractorId: w.contractorId, title: 'Fictional input rates', validFrom: date,
    items: [{ description: 'Fictional plaster', uom: 'sqm', measureType: 'area', ratePaise: 100000, gstBps: 1800 }] }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', { contractorId: w.contractorId, projectId: w.projectId, rateCardId: card.id,
    contractModel: 'sqft_rate', title: 'Fictional input order', woDate: date, retentionBps: 0, items: [{ rateItemId: card.items[0].id, qty: '100' }] }), 201);
  const action = (actor: Signed, type: string, id: string, step: string, payload: Record<string, unknown> = {}) => call(w.app, actor, 'POST', `/api/${type}/${id}/${step}`, payload);
  for (const [actor, step] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await action(actor, 'work-orders', wo.id, step));
  const issued = ok(await call(w.app, w.accountant, 'GET', '/api/work-orders/' + wo.id));
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: date,
    lines: [{ woItemId: issued.items[0].id, location: 'Fictional wall', description: 'Fictional measured plaster', length: '5', height: '2' }] }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  ok(await action(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await action(w.manager, 'measurements', mb.id, 'approve'));
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: date, contractorBillNo: 'FICTIONAL-RA', advanceRecoveryPaise: 0, deductions: [] }), 201);
  for (const [actor, step] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await action(actor, 'ra-bills', bill.id, step));
  const [posted] = await w.db.select().from(raBills).where(eq(raBills.id, bill.id));
  ok(await call(w.app, w.owner, 'POST', '/api/periods/' + date.slice(0, 7) + '/lock'));
  ok(await action(w.owner, 'ra-bills', bill.id, 'cancel', { comment: 'Fictional input correction' }));
  return { bill: posted!, date, today };
}

it.each([[false, true], [true, true], [false, false]] as const)('reports actual contractor RA input movements for interstate=%s eligible=%s', async (interState, eligible) => {
  await world(async (w) => {
    const { bill, date, today } = await contractor(w, interState, eligible);
    const reversalEntryId = await reversalId(w, bill.journalEntryId!);
    for (const [month, sign] of [[date.slice(0, 7), 1], [today.slice(0, 7), -1]] as const) {
      const rows = (await read(w, month)).inputReversals;
      if (!eligible) { expect(rows).toEqual([]); continue; }
      expect(rows).toEqual([expect.objectContaining({ sourceType: 'ra_bill', billId: bill.id, docNo: bill.docNo,
        projectId: w.projectId, postingEntryId: bill.journalEntryId, reversalEntryId, postingDate: date, reversalDate: today,
        cgstPaise: interState ? 0 : sign * 90000, sgstPaise: interState ? 0 : sign * 90000, igstPaise: interState ? sign * 180000 : 0 })]);
      expect(ok(await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=' + month)).inputReversals).toEqual(rows);
    }
  });
});

function pausePurchaseSummary() {
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void, paused = false;
  const ready = new Promise<void>((r) => { reached = r; });
  const free = new Promise<void>((r) => { resume = r; });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const q = args[0] as string | { text?: string };
    const text = typeof q === 'string' ? q : q.text ?? '';
    if (!paused && text.startsWith('select') && text.includes('from "purchase_bill_lines"')) {
      paused = true; reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return { ready, release: () => { resume(); spy.mockRestore(); } };
}

it('keeps GST status totals and input reconciliation on one snapshot during a concurrent cancellation', async () => {
  await world(async (w) => {
    const bill = await supplier(w);
    const pause = pausePurchaseSummary();
    const reading = call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-11');
    try { await pause.ready; await cancel(w, bill); } finally { pause.release(); }
    const before = ok(await reading);
    expect(before.input.totals).toEqual({ cgst: 31500, sgst: 31500, igst: 0 });
    expect(before.inputReversals).toEqual([]);
    const after = ok(await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-11'));
    expect(after.input.totals).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    expect(after.inputReversals).toHaveLength(1);
  });
});
