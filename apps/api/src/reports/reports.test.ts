import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { utilise } from './gst-summary.js';
import { toCsv } from './routes.js';

let w: BillWorld;
let ramesh: string;
/** 5500 Site Expenses (not in the shared account map). */
let siteExpenses: string;
/** Journal entry ids by name, to cross-check. */
const posted: Record<string, { id: string; entryNo: string }> = {};

const go = (user: Signed, url: string) => call(w.app, user, 'GET', url);
const post = (user: Signed, url: string, payload?: unknown) => call(w.app, user, 'POST', url, payload);

/** Submit, verify and approve a document at `base` (e.g. /api/vouchers/<id>); returns the posted document. */
async function approve(base: string) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const res = await post(user, `${base}/${action}`);
    expect(res.statusCode, res.body).toBe(200);
  }
  return (await go(w.accountant, base)).json();
}

async function bill(over: Record<string, unknown>, lines: Array<Record<string, unknown>>) {
  const res = await post(w.accountant, '/api/purchase-bills', {
    partyId: w.contractorId,
    billNo: 'X',
    billDate: '2026-12-08',
    projectId: w.projectId,
    placeOfSupply: '23',
    lines,
    ...over,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  const up = await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
  expect(up.statusCode, up.body).toBe(201);
  return approve(`/api/purchase-bills/${id}`);
}

const cement = (extra: Record<string, unknown> = {}) => ({
  description: 'Cement OPC 53',
  hsnSac: '2523',
  accountId: undefined as unknown as string,
  qty: '10',
  unit: 'bag',
  ratePaise: 35_000,
  gstBps: 1800,
  ...extra,
});

async function voucher(body: Record<string, unknown>) {
  const res = await post(w.accountant, '/api/vouchers', body);
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  await attachReceipt(w, id);
  return approve(`/api/vouchers/${id}`);
}

/**
 * The fixture month, December 2026, built through the real workflow:
 *  - sales invoice: ₹10,00,000 at 18% in-state (CGST 90,000.00 + SGST 90,000.00)
 *  - bill A (in-state, 5100): cement ₹3,500 + 18% (ITC) and tools ₹1,000 + 18% (no ITC)
 *  - bill B (inter-state, 5100): cement ₹3,500 + 18% IGST (ITC)
 *  - bill C: posted then cancelled (reversal on 2026-12-09), counts nowhere
 *  - wage sheet: Ramesh, 2 days at ₹700 = ₹1,400, project P-1
 *  - voucher 1 (November): ₹2,000 cash advance to the vendor
 *  - voucher 2 (December): ₹500 site expense on project P-2, narration with comma and quotes
 */
beforeAll(async () => {
  w = await billWorld();
  siteExpenses = (await systemAccount(w.db, '5500')).id;
  const cementLine = (extra: Record<string, unknown> = {}) => ({ ...cement(extra), accountId: w.A['5100'] });

  const sales = await post(w.accountant, '/api/sales-invoices', {
    partyId: w.gstClientId,
    projectId: w.projectId,
    invoiceDate: '2026-12-11',
    placeOfSupply: '23',
    lines: [{ description: 'Running bill 1', taxablePaise: 100_000_000, gstBps: 1800 }],
  });
  expect(sales.statusCode, sales.body).toBe(201);
  posted.sales = await approve(`/api/sales-invoices/${sales.json().id}`).then((d) => ({ id: d.journalEntryId, entryNo: d.docNo }));

  const a = await bill({ billNo: 'A-1', billDate: '2026-12-08' }, [
    cementLine(),
    cementLine({ description: 'Tools', qty: '1', ratePaise: 100_000, itcEligible: false }),
  ]);
  posted.billA = { id: a.journalEntryId, entryNo: a.docNo };
  const b = await bill({ billNo: 'B-1', billDate: '2026-12-09', partyId: w.mhVendorId }, [cementLine()]);
  posted.billB = { id: b.journalEntryId, entryNo: b.docNo };
  const c = await bill({ billNo: 'C-1', billDate: '2026-12-09' }, [cementLine()]);
  const cancel = await post(w.owner, `/api/purchase-bills/${c.id}/cancel`, { comment: 'entered twice', date: '2026-12-09' });
  expect(cancel.statusCode, cancel.body).toBe(200);

  const [r] = await w.db.insert(parties).values({ type: 'labour', name: 'Ramesh', dailyRatePaise: 70_000 }).returning({ id: parties.id });
  ramesh = r!.id;
  for (const date of ['2026-12-01', '2026-12-02']) {
    const res = await call(w.app, w.owner, 'PUT', `/api/projects/${w.projectId}/attendance/${date}`, {
      entries: [{ partyId: ramesh, status: 'P' }],
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  const sheet = await post(w.accountant, '/api/wage-sheets', { projectId: w.projectId, from: '2026-12-01', to: '2026-12-02' });
  expect(sheet.statusCode, sheet.body).toBe(201);
  const ws = await approve(`/api/wage-sheets/${sheet.json().id}`);
  posted.wages = { id: ws.journalEntryId, entryNo: ws.docNo };

  await voucher({
    type: 'payment',
    date: '2026-11-25',
    narration: 'Advance to vendor',
    lines: [
      { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 200_000 },
      { accountId: w.A['1110'], creditPaise: 200_000 },
    ],
  });
  await voucher({
    type: 'payment',
    date: '2026-12-10',
    narration: 'Sand, "fine" grade',
    lines: [
      { accountId: siteExpenses, projectId: w.otherProjectId, debitPaise: 50_000 },
      { accountId: w.A['1110'], creditPaise: 50_000 },
    ],
  });
});

afterAll(async () => {
  await w.ctx.close();
});

const RANGE = 'from=2026-12-01&to=2026-12-31';

describe('access and validation', () => {
  const urls = [
    `/api/reports/daybook?${RANGE}`,
    `/api/reports/trial-balance?to=2026-12-31`,
    `/api/reports/project-cost?${RANGE}`,
    `/api/reports/gst-summary?month=2026-12`,
    '/api/reports/invoice-reversals?month=2026-12',
    '/api/reports/invoice-reversals?month=2026-12&format=csv',
  ];

  it('needs sign-in and reports.view (supervisors are refused)', async () => {
    for (const url of urls) {
      expect((await w.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await go(w.supervisor, url)).statusCode).toBe(403);
      for (const u of [w.owner, w.manager, w.accountant]) expect((await go(u, url)).statusCode).toBe(200);
    }
  });

  it('bad or missing dates, ranges and months are 400 VALIDATION', async () => {
    const bad = [
      '/api/reports/daybook?from=2026-12-01',
      '/api/reports/daybook?from=2026-12-31&to=2026-12-01',
      '/api/reports/daybook?from=2026-02-30&to=2026-03-01',
      '/api/reports/daybook?from=2025-12-01&to=2026-12-31', // 396 days
      '/api/reports/daybook?from=2026-12-01&to=2026-12-31&format=xml',
      '/api/reports/trial-balance',
      '/api/reports/trial-balance?from=2026-12-31&to=2026-12-01',
      `/api/reports/ledger?${RANGE}`,
      `/api/reports/ledger?accountId=nope&${RANGE}`,
      `/api/reports/project-cost?projectId=nope&${RANGE}`,
      '/api/reports/project-cost?from=2026-12-01',
      '/api/reports/gst-summary',
      '/api/reports/gst-summary?month=2026-13',
      '/api/reports/gst-summary?month=2026-1',
      '/api/reports/invoice-reversals',
      '/api/reports/invoice-reversals?month=2026-00',
      '/api/reports/invoice-reversals?month=0000-01',
      '/api/reports/gst-summary?month=0000-12',
      '/api/reports/invoice-reversals?month=2026-11&format=xlsx',
    ];
    for (const url of bad) {
      const res = await go(w.accountant, url);
      expect(res.statusCode, url).toBe(400);
      expect(res.json().code, url).toBe('VALIDATION');
    }
    // Exactly 366 days is allowed for the day book.
    expect((await go(w.accountant, '/api/reports/daybook?from=2026-01-01&to=2026-12-31')).statusCode).toBe(200);
  });
});

describe('day book', () => {
  it('lists the month by date then entry number, each entry balanced, November excluded', async () => {
    const res = await go(w.accountant, `/api/reports/daybook?${RANGE}`);
    const { entries } = res.json();
    // sales, bill A, bill B, bill C + its reversal, wages (2 Dec), voucher (10 Dec).
    expect(entries).toHaveLength(7);
    const keys = entries.map((e: { date: string; entryNo: string }) => `${e.date} ${e.entryNo}`);
    expect(keys).toEqual([...keys].sort());
    expect(entries.every((e: { date: string }) => e.date >= '2026-12-01' && e.date <= '2026-12-31')).toBe(true);
    for (const e of entries) {
      const sum = (k: 'debitPaise' | 'creditPaise') => e.lines.reduce((s: number, l: Record<string, number>) => s + l[k]!, 0);
      expect(sum('debitPaise')).toBe(sum('creditPaise'));
    }
    const sales = entries.find((e: { entryNo: string }) => e.entryNo === posted.sales!.entryNo);
    expect(sales.lines).toContainEqual(
      expect.objectContaining({ accountCode: '1130', partyName: 'Verma Developers', debitPaise: 118_000_000, creditPaise: 0 }),
    );
    expect(sales.lines).toContainEqual(expect.objectContaining({ accountCode: '4100', projectCode: 'P-1', creditPaise: 100_000_000 }));
  });
});

describe('ledger', () => {
  const ledgerUrl = (account: string, extra = '', range = RANGE) => `/api/reports/ledger?accountId=${account}&${range}${extra}`;

  it('cash book: opening + movements = closing, balance debit positive', async () => {
    const res = await go(w.accountant, ledgerUrl(w.A['1110']!));
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.openingPaise).toBe(-200_000); // the November advance
    expect(body.rows).toEqual([
      expect.objectContaining({ date: '2026-12-10', narration: 'Sand, "fine" grade', debitPaise: 0, creditPaise: 50_000, balancePaise: -250_000 }),
    ]);
    expect(body.closingPaise).toBe(-250_000);

    const wide = (await go(w.accountant, ledgerUrl(w.A['1110']!, '', 'from=2026-11-01&to=2026-12-31'))).json();
    expect(wide.openingPaise).toBe(0);
    expect(wide.rows.map((r: { balancePaise: number }) => r.balancePaise)).toEqual([-200_000, -250_000]);
    const moved = wide.rows.reduce((s: number, r: { debitPaise: number; creditPaise: number }) => s + r.debitPaise - r.creditPaise, 0);
    expect(wide.openingPaise + moved).toBe(wide.closingPaise);
  });

  it('opening includes everything before `from`, inclusive range edges', async () => {
    const onDay = (await go(w.accountant, ledgerUrl(w.A['1110']!, '', 'from=2026-12-10&to=2026-12-10'))).json();
    expect(onDay.rows).toHaveLength(1);
    expect(onDay.openingPaise).toBe(-200_000);
    const after = (await go(w.accountant, ledgerUrl(w.A['1110']!, '', 'from=2026-12-11&to=2026-12-31'))).json();
    expect(after).toMatchObject({ openingPaise: -250_000, rows: [], closingPaise: -250_000 });
  });

  it('filters by party and project, for both opening and rows', async () => {
    const payable = (await go(w.accountant, ledgerUrl(w.A['2110']!, `&partyId=${w.mhVendorId}`))).json();
    expect(payable).toMatchObject({ openingPaise: 0, closingPaise: -413_000 });
    expect(payable.rows).toHaveLength(1);
    const advance = (await go(w.accountant, ledgerUrl(w.A['2110']!, `&partyId=${w.vendorId}`))).json();
    expect(advance).toMatchObject({ openingPaise: 200_000, rows: [], closingPaise: 200_000 });
    const byProject = (await go(w.accountant, ledgerUrl(w.A['5100']!, `&projectId=${w.otherProjectId}`))).json();
    expect(byProject).toMatchObject({ openingPaise: 0, rows: [], closingPaise: 0 });
  });

  it('unknown account is 404 ACCOUNT_NOT_FOUND', async () => {
    const res = await go(w.accountant, ledgerUrl('00000000-0000-4000-8000-000000000000'));
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('ACCOUNT_NOT_FOUND');
  });
});

describe('trial balance', () => {
  it('debit total equals credit total; only ledger accounts, one net column each', async () => {
    const res = await go(w.accountant, `/api/reports/trial-balance?${RANGE}`);
    expect(res.statusCode, res.body).toBe(200);
    const tb = res.json();
    expect(tb.totals.debitPaise).toBe(tb.totals.creditPaise);
    expect(tb.totals.debitPaise).toBeGreaterThan(0);
    const codes = tb.rows.map((r: { code: string }) => r.code);
    expect(codes).toEqual([...codes].sort());
    for (const r of tb.rows) {
      expect(r.debitPaise === 0 || r.creditPaise === 0, r.code).toBe(true);
      expect(r.debitPaise + r.creditPaise, r.code).toBeGreaterThan(0);
    }
    // Group headers and untouched accounts do not appear.
    for (const code of ['1000', '5000', '4200']) expect(codes).not.toContain(code);
    const row = (code: string) => tb.rows.find((r: { code: string }) => r.code === code);
    // Cash: November advance (opening) + December expense, net credit.
    expect(row('1110')).toMatchObject({ debitPaise: 0, creditPaise: 250_000 });
    expect(row('4100')).toMatchObject({ debitPaise: 0, creditPaise: 100_000_000 });
    expect(row('5200')).toMatchObject({ debitPaise: 140_000, creditPaise: 0 });
    // Bills A and B only: cancelled bill C and its reversal net to nothing.
    expect(row('5100')).toMatchObject({ debitPaise: 818_000, creditPaise: 0 });
  });

  it('with only `to`, from is the start of that financial year; opening carries earlier months', async () => {
    const fy = (await go(w.accountant, '/api/reports/trial-balance?to=2026-12-31')).json();
    expect(fy.from).toBe('2026-04-01');
    expect(fy.totals.debitPaise).toBe(fy.totals.creditPaise);
    const month = (await go(w.accountant, `/api/reports/trial-balance?${RANGE}`)).json();
    expect(fy.rows).toEqual(month.rows); // closing balances as at `to` are the same
    // A day with no postings still shows balances brought forward.
    const quiet = (await go(w.accountant, '/api/reports/trial-balance?from=2026-12-20&to=2026-12-20')).json();
    expect(quiet.rows).toEqual(month.rows);
    // Before anything was posted: empty and equal.
    const empty = (await go(w.accountant, '/api/reports/trial-balance?to=2026-04-30')).json();
    expect(empty).toMatchObject({ rows: [], totals: { debitPaise: 0, creditPaise: 0 } });
  });
});

describe('project cost', () => {
  it('cost by account, revenue, margin = revenue - costs, margin in basis points', async () => {
    const res = await go(w.accountant, `/api/reports/project-cost?${RANGE}&projectId=${w.projectId}`);
    expect(res.statusCode, res.body).toBe(200);
    const [p] = res.json().projects;
    // Bill A 5100: 350,000 + (100,000 + 18,000 tax without ITC); bill B 350,000; bill C reversed to nil; wages 140,000.
    expect(p.costs).toEqual([
      { code: '5100', name: 'Materials', paise: 818_000 },
      { code: '5200', name: 'Direct Labour Wages', paise: 140_000 },
    ]);
    expect(p).toMatchObject({
      projectCode: 'P-1',
      totalCostPaise: 958_000,
      revenuePaise: 100_000_000,
      marginPaise: 100_000_000 - 958_000,
      marginBps: 9904,
    });
  });

  it('a project with cost and no revenue has a negative margin and null marginBps; the filter narrows', async () => {
    const all = (await go(w.accountant, `/api/reports/project-cost?${RANGE}`)).json().projects;
    expect(all.map((p: { projectCode: string }) => p.projectCode)).toEqual(['P-1', 'P-2']);
    const p2 = all[1];
    expect(p2).toMatchObject({ totalCostPaise: 50_000, revenuePaise: 0, marginPaise: -50_000, marginBps: null });
    expect(p2.costs).toEqual([{ code: '5500', name: 'Site Expenses', paise: 50_000 }]);
    const one = (await go(w.accountant, `/api/reports/project-cost?${RANGE}&projectId=${w.otherProjectId}`)).json();
    expect(one.projects).toHaveLength(1);
    const none = (await go(w.accountant, '/api/reports/project-cost?from=2026-01-01&to=2026-01-31')).json();
    expect(none.projects).toEqual([]);
  });
});

describe('GST summary', () => {
  it('output - input per head with utilisation: IGST credit first, CGST and SGST never cross', async () => {
    const res = await go(w.accountant, '/api/reports/gst-summary?month=2026-12');
    expect(res.statusCode, res.body).toBe(200);
    const g = res.json();
    expect(g.month).toBe('2026-12');
    expect(g.output.rows).toEqual([
      { gstBps: 1800, head: 'cgst', taxablePaise: 100_000_000, taxPaise: 9_000_000 },
      { gstBps: 1800, head: 'sgst', taxablePaise: 100_000_000, taxPaise: 9_000_000 },
    ]);
    expect(g.output.totals).toEqual({ cgst: 9_000_000, sgst: 9_000_000, igst: 0 });
    // Input: bill A cement (in-state) and bill B cement (inter-state); the no-ITC tools line and cancelled bill C are out.
    expect(g.input.rows).toEqual([
      { gstBps: 1800, head: 'cgst', taxablePaise: 350_000, taxPaise: 31_500 },
      { gstBps: 1800, head: 'sgst', taxablePaise: 350_000, taxPaise: 31_500 },
      { gstBps: 1800, head: 'igst', taxablePaise: 350_000, taxPaise: 63_000 },
    ]);
    expect(g.input.totals).toEqual({ cgst: 31_500, sgst: 31_500, igst: 63_000 });
    // Review I-6 (Rule 88A): IGST credit is used first, here all against CGST, then each head's own.
    expect(g.utilisation).toEqual([
      { from: 'igst', to: 'cgst', paise: 63_000 },
      { from: 'cgst', to: 'cgst', paise: 31_500 },
      { from: 'sgst', to: 'sgst', paise: 31_500 },
    ]);
    expect(g.netPayable).toEqual({ cgst: 9_000_000 - 63_000 - 31_500, sgst: 9_000_000 - 31_500, igst: 0 });
    expect(g.carryForward).toEqual({ cgst: 0, sgst: 0, igst: 0 });
    // Net payable = output - input across heads.
    const total = (h: Record<string, number>) => h.cgst! + h.sgst! + h.igst!;
    expect(total(g.netPayable)).toBe(total(g.output.totals) - total(g.input.totals));
  });

  it('other months are empty, bills dated outside are not counted', async () => {
    const g = (await go(w.accountant, '/api/reports/gst-summary?month=2026-11')).json();
    expect(g).toMatchObject({
      output: { rows: [] },
      input: { rows: [] },
      utilisation: [],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
    });
  });

  it('utilise: orders, no CGST<->SGST crossing, carry forward', () => {
    expect(utilise({ cgst: 100, sgst: 0, igst: 50 }, { cgst: 0, sgst: 80, igst: 0 })).toEqual({
      utilisation: [{ from: 'sgst', to: 'igst', paise: 50 }],
      netPayable: { cgst: 100, sgst: 0, igst: 0 },
      carryForward: { cgst: 0, sgst: 30, igst: 0 },
    });
    // IGST credit goes IGST, then CGST, then SGST.
    expect(utilise({ cgst: 30, sgst: 40, igst: 20 }, { cgst: 0, sgst: 0, igst: 80 })).toEqual({
      utilisation: [
        { from: 'igst', to: 'igst', paise: 20 },
        { from: 'igst', to: 'cgst', paise: 30 },
        { from: 'igst', to: 'sgst', paise: 30 },
      ],
      netPayable: { cgst: 0, sgst: 10, igst: 0 },
      carryForward: { cgst: 0, sgst: 0, igst: 0 },
    });
    // CGST credit cannot pay SGST.
    expect(utilise({ cgst: 0, sgst: 100, igst: 0 }, { cgst: 40, sgst: 0, igst: 0 })).toEqual({
      utilisation: [],
      netPayable: { cgst: 0, sgst: 100, igst: 0 },
      carryForward: { cgst: 40, sgst: 0, igst: 0 },
    });
  });

  it('utilise (Rule 88A, review I-6): IGST credit is used in full before CGST or SGST credit', () => {
    // The reviewer's case: the portal uses the IGST credit and carries the CGST credit.
    expect(utilise({ cgst: 100, sgst: 0, igst: 0 }, { cgst: 100, sgst: 0, igst: 100 })).toEqual({
      utilisation: [{ from: 'igst', to: 'cgst', paise: 100 }],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
      carryForward: { cgst: 100, sgst: 0, igst: 0 },
    });
    // IGST goes first where the head's own credit falls short, so no cash is paid that credit could pay.
    expect(utilise({ cgst: 100, sgst: 100, igst: 0 }, { cgst: 100, sgst: 0, igst: 100 })).toEqual({
      utilisation: [
        { from: 'igst', to: 'sgst', paise: 100 },
        { from: 'cgst', to: 'cgst', paise: 100 },
      ],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
      carryForward: { cgst: 0, sgst: 0, igst: 0 },
    });
    // What is left of the IGST credit is split evenly, so the CGST and SGST carried stay level.
    expect(utilise({ cgst: 100, sgst: 100, igst: 0 }, { cgst: 100, sgst: 100, igst: 100 })).toEqual({
      utilisation: [
        { from: 'igst', to: 'cgst', paise: 50 },
        { from: 'igst', to: 'sgst', paise: 50 },
        { from: 'cgst', to: 'cgst', paise: 50 },
        { from: 'sgst', to: 'sgst', paise: 50 },
      ],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
      carryForward: { cgst: 50, sgst: 50, igst: 0 },
    });
  });

  it('utilise (review M-3): credit notes above the month\'s output are carried as credit, not a negative payable', () => {
    expect(utilise({ cgst: -300, sgst: -300, igst: 0 }, { cgst: 100, sgst: 100, igst: 0 })).toEqual({
      utilisation: [],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
      carryForward: { cgst: 400, sgst: 400, igst: 0 },
    });
  });

  it('utilise (Rule 88A): CGST and SGST credit cover IGST liability left after IGST credit', () => {
    expect(utilise({ cgst: 0, sgst: 0, igst: 100 }, { cgst: 40, sgst: 30, igst: 20 })).toEqual({
      utilisation: [
        { from: 'igst', to: 'igst', paise: 20 },
        { from: 'cgst', to: 'igst', paise: 40 },
        { from: 'sgst', to: 'igst', paise: 30 },
      ],
      netPayable: { cgst: 0, sgst: 0, igst: 10 },
      carryForward: { cgst: 0, sgst: 0, igst: 0 },
    });
  });

  it('utilise: debit-note tax above the month\'s input at a head is payable, not a negative carry forward (re-review N-3)', () => {
    expect(utilise({ cgst: 1000, sgst: 0, igst: 0 }, { cgst: -360, sgst: 0, igst: 0 })).toEqual({
      utilisation: [],
      netPayable: { cgst: 1360, sgst: 0, igst: 0 },
      carryForward: { cgst: 0, sgst: 0, igst: 0 },
    });
    // The reversed SGST is payable like any SGST liability, so IGST credit still covers it (Rule 88A).
    expect(utilise({ cgst: 0, sgst: 0, igst: 0 }, { cgst: 0, sgst: -200, igst: 500 })).toEqual({
      utilisation: [{ from: 'igst', to: 'sgst', paise: 200 }],
      netPayable: { cgst: 0, sgst: 0, igst: 0 },
      carryForward: { cgst: 0, sgst: 0, igst: 300 },
    });
  });
});

describe('CSV export', () => {
  const csv = async (url: string) => {
    const res = await go(w.accountant, `${url}&format=csv`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[\w.-]+\.csv"$/);
    return res.body.split('\r\n');
  };

  it('day book: exact header, rupees with two decimals, RFC 4180 quoting', async () => {
    const lines = await csv(`/api/reports/daybook?${RANGE}`);
    expect(lines[0]).toBe('Date,Entry No,Narration,Account Code,Account Name,Party,Project,Debit,Credit');
    expect(lines.find((l) => l.includes(',1130,'))).toMatch(new RegExp(`^2026-12-11,${posted.sales!.entryNo},.*,1130,.*,Verma Developers,,1180000\\.00,0\\.00$`));
    expect(lines.find((l) => l.includes(',4100,'))).toMatch(/,Construction Contract Revenue,,P-1,0\.00,1000000\.00$/);
    expect(lines.find((l) => l.includes('Sand'))).toContain('"Sand, ""fine"" grade"');
    expect(lines.at(-1)).toBe(''); // trailing CRLF
  });

  it('ledger, trial balance, project cost, GST summary', async () => {
    const cash = await csv(`/api/reports/ledger?accountId=${w.A['1110']}&${RANGE}`);
    expect(cash[0]).toBe('Date,Entry No,Narration,Debit,Credit,Balance');
    expect(cash[1]).toBe('2026-12-01,,Opening balance,,,-2000.00');
    expect(cash).toContain(`2026-12-10,${cash[2]!.split(',')[1]},"Sand, ""fine"" grade",0.00,500.00,-2500.00`);
    expect(cash[3]).toBe('2026-12-31,,Closing balance,,,-2500.00');

    const tb = await csv('/api/reports/trial-balance?to=2026-12-31');
    expect(tb[0]).toBe('Code,Name,Debit,Credit');
    expect(tb).toContain('1110,Cash in Hand,0.00,2500.00');
    expect(tb.at(-2)).toMatch(/^,Total,(\d+\.\d{2}),\1$/);

    const pc = await csv(`/api/reports/project-cost?${RANGE}&projectId=${w.projectId}`);
    expect(pc[0]).toBe('Project Code,Project Name,Type,Account Code,Account Name,Amount,Margin %');
    expect(pc).toContain('P-1,Verma House,cost,5100,Materials,8180.00,');
    expect(pc).toContain('P-1,Verma House,margin,,,990420.00,99.04');

    const gst = await csv('/api/reports/gst-summary?month=2026-12');
    expect(gst[0]).toBe('Section,Rate %,Head,Taxable,Tax');
    expect(gst).toContain('output,18,cgst,1000000.00,90000.00');
    expect(gst).toContain('input,18,igst,3500.00,630.00');
    expect(gst).toContain('utilisation,,igst>cgst,,630.00');
    expect(gst).toContain('net_payable,,cgst,,89055.00');
    expect(gst).toContain('carry_forward,,igst,,0.00');
  });

  // Code check 14 Dec, M-6: only the input-reversals export guarded spreadsheet formulas.
  it('guards every text cell against spreadsheet formulas and leaves signed amounts as numbers', async () => {
    expect(toCsv(['Narration', 'Party', 'Amount', 'Balance'], [
      ['=HYPERLINK("http://x")', '+91 contractor', '-2500.00', -5],
      ['@SUM(A1)', '  -1+2', '0.00', '12.50'],
      ['\tTabbed', 'Plain, quoted', '-0.05', 'note'],
    ])).toBe([
      'Narration,Party,Amount,Balance',
      `"'=HYPERLINK(""http://x"")",'+91 contractor,-2500.00,-5`,
      "'@SUM(A1),'  -1+2,0.00,12.50",
      `'\tTabbed,"Plain, quoted",-0.05,note`,
      '',
    ].join('\r\n'));
  });
});
