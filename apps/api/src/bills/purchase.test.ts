import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { journalEntries } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;

beforeAll(async () => {
  w = await billWorld();
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) =>
  call(w.app, user, method, url, payload);

/** The brief's example: 10 bags of cement at ₹350 + 18% GST from an MP contractor, TDS 194C-OTH. */
const cementBill = (over: Record<string, unknown> = {}) => ({
  partyId: w.contractorId,
  billNo: 'INV-12',
  billDate: '2026-12-11',
  projectId: w.projectId,
  placeOfSupply: '23',
  tdsSection: '194C-OTH',
  lines: [
    { description: 'Cement OPC 53', hsnSac: '2523', accountId: w.A['5100'], qty: '10', unit: 'bag', ratePaise: 35_000, gstBps: 1800 },
  ],
  ...over,
});

async function create(body: Record<string, unknown>, user: Signed = w.accountant) {
  const res = await go(user, 'POST', '/api/purchase-bills', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function attachPhoto(id: string, user: Signed = w.accountant) {
  const res = await upload(w.app, user, { docType: 'purchase_bill', docId: id }, { filename: 'bill.jpg', content: SAMPLE.jpeg });
  expect(res.statusCode, res.body).toBe(201);
}

const act = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) =>
  go(user, 'POST', `/api/purchase-bills/${id}/${action}`, body);

/** Attaches a photo and takes the bill through submit, verify and approve; returns the posted bill. */
async function post(id: string) {
  await attachPhoto(id);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const res = await act(user, id, action);
    expect(res.statusCode, res.body).toBe(200);
  }
  return (await go(w.accountant, 'GET', `/api/purchase-bills/${id}`)).json();
}

function expectBalanced(lines: Array<{ debit: number; credit: number }>) {
  const sum = (k: 'debit' | 'credit') => lines.reduce((s, l) => s + l[k], 0);
  expect(sum('debit')).toBe(sum('credit'));
}

async function failCreate(body: Record<string, unknown>, status: number, code: string) {
  const res = await go(w.accountant, 'POST', '/api/purchase-bills', body);
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}

describe('settings', () => {
  it('seeds tds.sections with 194C, 194J and 194I rates', async () => {
    expect(await getSetting(w.db, 'tds.sections')).toEqual({ '194C-IND': 100, '194C-OTH': 200, '194J-PROF': 1000, '194J-TECH': 200, '194I-PM': 200, '194I-LB': 1000 });
    const bad = await go(w.owner, 'PUT', '/api/settings/tds.sections', { value: { '194C-IND': -1, '194C-OTH': 200 } });
    expect(bad.statusCode).toBe(400);
    const ok = await go(w.owner, 'PUT', '/api/settings/tds.sections', { value: { '194C-IND': 100, '194C-OTH': 200 } });
    expect(ok.statusCode, ok.body).toBe(200);
  });
});

describe('purchase bill posting', () => {
  it("posts the brief's cement bill as PB/26-27/00001 with exactly these journal lines", async () => {
    const draft = await create(cementBill());
    expect(draft).toMatchObject({
      status: 'draft',
      docNo: null,
      billNo: 'INV-12',
      fy: '26-27',
      interState: false,
      taxablePaise: 350_000,
      cgstPaise: 31_500,
      sgstPaise: 31_500,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 413_000,
      tdsSection: '194C-OTH',
      tdsBps: 200,
      tdsPaise: 7_000,
      payablePaise: 406_000,
    });
    expect(draft.lines[0]).toMatchObject({ qty: '10.000', ratePaise: 35_000, taxablePaise: 350_000, cgstPaise: 31_500, itcEligible: true });

    const posted = await post(draft.id);
    expect(posted).toMatchObject({ status: 'posted', docNo: 'PB/26-27/00001' });
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, posted.journalEntryId));
    expect(entry).toMatchObject({ entryNo: 'PB/26-27/00001', date: '2026-12-11', sourceType: 'purchase_bill', sourceId: draft.id });

    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines).toEqual([
      { code: '1170', debit: 31_500, credit: 0, partyId: null, projectId: null },
      { code: '1171', debit: 31_500, credit: 0, partyId: null, projectId: null },
      { code: '2110', debit: 0, credit: 406_000, partyId: w.contractorId, projectId: null },
      { code: '2140', debit: 0, credit: 7_000, partyId: w.contractorId, projectId: null },
      { code: '5100', debit: 350_000, credit: 0, partyId: null, projectId: w.projectId },
    ]);
    expectBalanced(lines);
  });

  it('a supplier in another state is charged IGST, claimed in 1172', async () => {
    const draft = await create(cementBill({ partyId: w.mhVendorId, billNo: 'PS/881', tdsSection: null }));
    expect(draft).toMatchObject({ interState: true, cgstPaise: 0, sgstPaise: 0, igstPaise: 63_000, totalPaise: 413_000, tdsPaise: 0, payablePaise: 413_000 });
    const posted = await post(draft.id);
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines).toEqual([
      { code: '1172', debit: 63_000, credit: 0, partyId: null, projectId: null },
      { code: '2110', debit: 0, credit: 413_000, partyId: w.mhVendorId, projectId: null },
      { code: '5100', debit: 350_000, credit: 0, partyId: null, projectId: w.projectId },
    ]);
  });

  it('tax without input credit (itcEligible false) is added to the line expense', async () => {
    const body = cementBill({ billNo: 'NOITC-1', tdsSection: '194C-IND' });
    (body.lines as Array<Record<string, unknown>>)[0]!.itcEligible = false;
    const posted = await post((await create(body)).id);
    const lines = await entryLines(w.db, posted.journalEntryId);
    expect(lines).toEqual([
      { code: '2110', debit: 0, credit: 409_500, partyId: w.contractorId, projectId: null },
      { code: '2140', debit: 0, credit: 3_500, partyId: w.contractorId, projectId: null },
      { code: '5100', debit: 413_000, credit: 0, partyId: null, projectId: w.projectId },
    ]);
  });

  it('rounds the total to the rupee through 5900 Round Off, on either side', async () => {
    // ₹100.50 + 9% + 9% (₹9.05 each) = ₹118.60 -> ₹119.00: round off +40 paise.
    const up = await create(
      cementBill({ billNo: 'RND-UP', tdsSection: null, lines: [{ description: 'Binding wire', accountId: w.A['5100'], qty: '1', unit: 'kg', ratePaise: 10_050, gstBps: 1800 }] }),
    );
    expect(up).toMatchObject({ taxablePaise: 10_050, cgstPaise: 905, sgstPaise: 905, roundOffPaise: 40, totalPaise: 11_900, payablePaise: 11_900 });
    const upLines = await entryLines(w.db, (await post(up.id)).journalEntryId);
    expect(upLines).toContainEqual({ code: '5900', debit: 40, credit: 0, partyId: null, projectId: null });
    expectBalanced(upLines);

    // ₹100.10 + ₹9.01 + ₹9.01 = ₹118.12 -> ₹118.00: round off -12 paise.
    const down = await create(
      cementBill({ billNo: 'RND-DOWN', lines: [{ description: 'Nails', accountId: w.A['5100'], qty: '1', unit: 'kg', ratePaise: 10_010, gstBps: 1800 }] }),
    );
    expect(down).toMatchObject({ roundOffPaise: -12, totalPaise: 11_800, tdsPaise: 200, payablePaise: 11_600 });
    const downLines = await entryLines(w.db, (await post(down.id)).journalEntryId);
    expect(downLines).toContainEqual({ code: '5900', debit: 0, credit: 12, partyId: null, projectId: null });
    expectBalanced(downLines);
  });

  it('a fixed-asset line (under 1200) is allowed; a line project overrides the bill project', async () => {
    const draft = await create(
      cementBill({
        billNo: 'MIX-1',
        tdsSection: null,
        lines: [
          { description: 'Mixer machine', accountId: w.A['1210'], qty: '1', unit: 'nos', ratePaise: 5_000_000, gstBps: 1800 },
          { description: 'Sand', accountId: w.A['5100'], projectId: w.otherProjectId, qty: '2.5', unit: 'cum', ratePaise: 200_000, gstBps: 500 },
        ],
      }),
    );
    const lines = await entryLines(w.db, (await post(draft.id)).journalEntryId);
    expect(lines).toContainEqual({ code: '1210', debit: 5_000_000, credit: 0, partyId: null, projectId: w.projectId });
    expect(lines).toContainEqual({ code: '5100', debit: 500_000, credit: 0, partyId: null, projectId: w.otherProjectId });
    expectBalanced(lines);
  });
});

describe('purchase bill rules', () => {
  it('needs the bill photo before submit (ATTACHMENT_REQUIRED)', async () => {
    const draft = await create(cementBill({ billNo: 'NOPHOTO-1' }));
    const res = await act(w.accountant, draft.id, 'submit');
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('ATTACHMENT_REQUIRED');
  });

  it('duplicate bill numbers per supplier and FY are 409 DUPLICATE_BILL_NO, ignoring case and punctuation', async () => {
    const first = await create(cementBill({ billNo: 'DUP-77' }));
    await failCreate(cementBill({ billNo: 'dup 77' }), 409, 'DUPLICATE_BILL_NO');
    // Another supplier, or the next financial year, may use the same number.
    await create(cementBill({ billNo: 'dup 77', partyId: w.mhVendorId }));
    await create(cementBill({ billNo: 'DUP/77', billDate: '2027-04-05' }));
    // Renaming another bill to it is refused too.
    const other = await create(cementBill({ billNo: 'DUP-78' }));
    const patch = await go(w.accountant, 'PATCH', `/api/purchase-bills/${other.id}`, { billNo: 'Dup.77' });
    expect(patch.statusCode).toBe(409);
    expect(patch.json().code).toBe('DUPLICATE_BILL_NO');
    // Once the first bill is cancelled its number is free again.
    await post(first.id);
    const cancel = await act(w.owner, first.id, 'cancel', { comment: 'entered twice', date: '2026-12-11' });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(cancel.json().status).toBe('cancelled');
    await create(cementBill({ billNo: 'dup-77' }));
  });

  it('a discarded draft frees its bill number; only the creator or the owner may discard', async () => {
    const draft = await create(cementBill({ billNo: 'DISC-1' }));
    await failCreate(cementBill({ billNo: 'disc 1' }), 409, 'DUPLICATE_BILL_NO');
    const denied = await act(w.manager, draft.id, 'discard');
    expect(denied.statusCode).toBe(403);
    const res = await act(w.accountant, draft.id, 'discard', { comment: 'wrong supplier' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'cancelled', docNo: null, journalEntryId: null });
    expect(res.json().history.at(-1)).toMatchObject({ action: 'discard', fromStatus: 'draft', toStatus: 'cancelled' });
    await create(cementBill({ billNo: 'disc 1' }));
    // A discarded bill cannot be edited or submitted.
    const patch = await go(w.accountant, 'PATCH', `/api/purchase-bills/${draft.id}`, { notes: 'x' });
    expect(patch.json().code).toBe('NOT_EDITABLE');
    expect((await act(w.accountant, draft.id, 'submit')).json().code).toBe('INVALID_TRANSITION');
  });

  it('TDS above the payable amount is 422 TDS_EXCEEDS_PAYABLE at create, edit and submit', async () => {
    // 40 paise at 0% GST rounds to a ₹0 total; 2% TDS on 40 paise is 1 paisa → payable -1.
    const tiny = [{ description: 'Nails', accountId: w.A['5100'], qty: '1', unit: 'nos', ratePaise: 40, gstBps: 0 }];
    await failCreate(cementBill({ billNo: 'TDS-1', lines: tiny }), 422, 'TDS_EXCEEDS_PAYABLE');

    const ok = await create(cementBill({ billNo: 'TDS-2' }));
    const patch = await go(w.accountant, 'PATCH', `/api/purchase-bills/${ok.id}`, { lines: tiny });
    expect(patch.statusCode).toBe(422);
    expect(patch.json().code).toBe('TDS_EXCEEDS_PAYABLE');

    // At 1% the TDS on 40 paise rounds to 0; raising the rate before submit makes it 1 paisa.
    const zero = await create(cementBill({ billNo: 'TDS-3', tdsSection: '194C-IND', lines: tiny }));
    expect(zero).toMatchObject({ totalPaise: 0, tdsPaise: 0, payablePaise: 0 });
    await attachPhoto(zero.id);
    await go(w.owner, 'PUT', '/api/settings/tds.sections', { value: { '194C-IND': 200, '194C-OTH': 200 } });
    try {
      const submit = await act(w.accountant, zero.id, 'submit');
      expect(submit.statusCode).toBe(422);
      expect(submit.json().code).toBe('TDS_EXCEEDS_PAYABLE');
    } finally {
      await go(w.owner, 'PUT', '/api/settings/tds.sections', { value: { '194C-IND': 100, '194C-OTH': 200 } });
    }
  });

  it('the database refuses a duplicate even if the code check is bypassed', async () => {
    const [row] = await w.db.select().from(purchaseBills).where(eq(purchaseBills.billNo, 'INV-12'));
    const { id: _id, docNo: _docNo, journalEntryId: _je, ...copy } = row!;
    const err = await w.db
      .insert(purchaseBills)
      .values({ ...copy, status: 'draft', billNo: 'inv 12' })
      .catch((e: unknown) => e);
    expect(isUniqueViolation(err, 'purchase_bills_party_fy_bill_no_unique')).toBe(true);
  });

  it('reverse charge is 422 RCM_NOT_SUPPORTED', async () => {
    await failCreate(cementBill({ billNo: 'RCM-1', reverseCharge: true }), 422, 'RCM_NOT_SUPPORTED');
  });

  it('a GST rate outside setting gst.rates is 422 GST_RATE_NOT_ALLOWED', async () => {
    const body = cementBill({ billNo: 'RATE-1' });
    (body.lines as Array<Record<string, unknown>>)[0]!.gstBps = 1000;
    await failCreate(body, 422, 'GST_RATE_NOT_ALLOWED');
  });

  it('lines must use an expense or fixed-asset ledger (422 BAD_LINE_ACCOUNT)', async () => {
    for (const code of ['2110', '5000', '1200', '1170', '4100']) {
      const body = cementBill({ billNo: `ACC-${code}` });
      (body.lines as Array<Record<string, unknown>>)[0]!.accountId = w.A[code];
      await failCreate(body, 422, 'BAD_LINE_ACCOUNT');
    }
  });

  it('the supplier must be a vendor or contractor; GST needs its state', async () => {
    await failCreate(cementBill({ billNo: 'P-1', partyId: w.gstClientId }), 422, 'BAD_PARTY');
    // The fixture vendor has no GSTIN or state code.
    await failCreate(cementBill({ billNo: 'P-2', partyId: w.vendorId }), 422, 'PARTY_STATE_REQUIRED');
    const exempt = cementBill({ billNo: 'P-3', partyId: w.vendorId, tdsSection: null });
    (exempt.lines as Array<Record<string, unknown>>)[0]!.gstBps = 0;
    expect((await create(exempt)).interState).toBe(false);
  });

  it('a project-cost line needs a project from the line or the bill (422 PROJECT_REQUIRED)', async () => {
    await failCreate(cementBill({ billNo: 'NOPROJ-1', projectId: null }), 422, 'PROJECT_REQUIRED');
  });

  it('unknown project or party is 422 UNKNOWN_REFERENCE; a bad body is 400', async () => {
    await failCreate(cementBill({ billNo: 'U-1', projectId: '00000000-0000-4000-8000-000000000000' }), 422, 'UNKNOWN_REFERENCE');
    await failCreate(cementBill({ billNo: 'U-2', partyId: '00000000-0000-4000-8000-000000000000' }), 422, 'UNKNOWN_REFERENCE');
    await failCreate(cementBill({ billNo: 'U-3', lines: [] }), 400, 'VALIDATION');
    await failCreate(cementBill({ billNo: '--' }), 400, 'VALIDATION');
  });
});

describe('editing', () => {
  it('the creator edits a draft: lines are replaced and totals recomputed', async () => {
    const draft = await create(cementBill({ billNo: 'EDIT-1' }));
    const res = await go(w.accountant, 'PATCH', `/api/purchase-bills/${draft.id}`, {
      lines: [{ description: 'Cement PPC', accountId: w.A['5100'], qty: '20', unit: 'bag', ratePaise: 34_000, gstBps: 2800 }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ billNo: 'EDIT-1', taxablePaise: 680_000, cgstPaise: 95_200, sgstPaise: 95_200, totalPaise: 870_400, tdsPaise: 13_600 });
    expect(res.json().lines).toHaveLength(1);

    expect((await go(w.owner, 'PATCH', `/api/purchase-bills/${draft.id}`, { notes: 'x' })).statusCode).toBe(403);
    await attachPhoto(draft.id);
    expect((await act(w.accountant, draft.id, 'submit')).statusCode).toBe(200);
    const late = await go(w.accountant, 'PATCH', `/api/purchase-bills/${draft.id}`, { notes: 'x' });
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe('NOT_EDITABLE');
  });
});

describe('access', () => {
  it('managers and supervisors cannot create bills', async () => {
    expect((await go(w.manager, 'POST', '/api/purchase-bills', cementBill({ billNo: 'M-1' }))).statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', '/api/purchase-bills', cementBill({ billNo: 'S-1' }))).statusCode).toBe(403);
  });

  it('a supervisor reads bills on their projects only, with every money field removed', async () => {
    const mine = await create(cementBill({ billNo: 'SUP-1' }));
    const theirs = await create(cementBill({ billNo: 'SUP-2', projectId: w.otherProjectId }));
    await attachPhoto(mine.id);

    const res = await go(w.supervisor, 'GET', `/api/purchase-bills/${mine.id}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ id: mine.id, billNo: 'SUP-1', status: 'draft', projectId: w.projectId });
    expect(body.lines[0]).toMatchObject({ description: 'Cement OPC 53', qty: '10.000', unit: 'bag', gstBps: 1800 });
    expect(body.attachments).toBeUndefined();
    expect(moneyKeys(body)).toEqual([]);
    // The bill photo shows the amounts, so it stays out of reach too.
    const photoId = (await go(w.manager, 'GET', `/api/purchase-bills/${mine.id}`)).json().attachments[0].id;
    expect((await go(w.supervisor, 'GET', `/api/files/${photoId}`)).statusCode).toBe(403);

    expect((await go(w.supervisor, 'GET', `/api/purchase-bills/${theirs.id}`)).statusCode).toBe(403);

    const list = await go(w.supervisor, 'GET', '/api/purchase-bills');
    expect(list.statusCode).toBe(200);
    const ids = list.json().map((b: { id: string }) => b.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    expect(moneyKeys(list.json())).toEqual([]);

    // Others still see the amounts.
    expect((await go(w.manager, 'GET', `/api/purchase-bills/${mine.id}`)).json().totalPaise).toBe(413_000);
    expect((await go(w.supervisor, 'GET', '/api/approvals/inbox')).statusCode).toBe(403);
  });

  it('a supervisor cannot attach to a bill on their project; the owner can', async () => {
    const draft = await create(cementBill({ billNo: 'ATT-1' }));
    const sup = await upload(w.app, w.supervisor, { docType: 'purchase_bill', docId: draft.id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
    expect(sup.statusCode).toBe(403);
    await attachPhoto(draft.id, w.owner);
  });

  it('submitted bills show in the manager inbox with the bill total', async () => {
    const draft = await create(cementBill({ billNo: 'INBOX-1' }));
    await attachPhoto(draft.id);
    expect((await act(w.accountant, draft.id, 'submit')).statusCode).toBe(200);
    const inbox = (await go(w.manager, 'GET', '/api/approvals/inbox')).json();
    expect(inbox).toContainEqual(
      expect.objectContaining({ docType: 'purchase_bill', id: draft.id, amountPaise: 413_000, date: '2026-12-11' }),
    );
  });

  it('GET of an unknown bill is 404', async () => {
    const res = await go(w.accountant, 'GET', '/api/purchase-bills/00000000-0000-4000-8000-000000000000');
    expect(res.statusCode).toBe(404);
  });
});

/** Keys anywhere in `v` that carry money (amounts, rates, taxes, totals, TDS). */
function moneyKeys(v: unknown, path = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => moneyKeys(x, `${path}[${i}]`));
  if (v && typeof v === 'object') {
    return Object.entries(v).flatMap(([k, x]) => [
      ...(/paise|total|tds(Bps|Paise)|roundOff|payable|amount|journalEntry/i.test(k) ? [`${path}.${k}`] : []),
      ...moneyKeys(x, `${path}.${k}`),
    ]);
  }
  return [];
}
