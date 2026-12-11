import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { journalEntries } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, COMPANY_GSTIN, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;

beforeAll(async () => {
  w = await billWorld();
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  call(w.app, user, method, url, payload);

/** Running bill 1 to the client: ₹10,00,000 of construction services at 18%, in MP. */
const runningBill = (over: Record<string, unknown> = {}) => ({
  partyId: w.gstClientId,
  projectId: w.projectId,
  invoiceDate: '2026-12-11',
  placeOfSupply: '23',
  lines: [{ description: 'Running bill 1: RCC work up to plinth', taxablePaise: 100_000_000, gstBps: 1800 }],
  ...over,
});

async function create(body: Record<string, unknown>, user: Signed = w.accountant) {
  const res = await go(user, 'POST', '/api/sales-invoices', body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const act = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) =>
  go(user, 'POST', `/api/sales-invoices/${id}/${action}`, body);

/** Submit (no attachment needed), verify, approve; returns the posted invoice. */
async function post(id: string) {
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const res = await act(user, id, action);
    expect(res.statusCode, res.body).toBe(200);
  }
  return (await go(w.accountant, 'GET', `/api/sales-invoices/${id}`)).json();
}

async function failCreate(body: Record<string, unknown>, status: number, code: string) {
  const res = await go(w.accountant, 'POST', '/api/sales-invoices', body);
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}

describe('sales invoice posting', () => {
  it('₹10,00,000 at 18% in-state posts as SI/26-27/00001: Dr 1130 ₹11,80,000', async () => {
    const draft = await create(runningBill());
    expect(draft).toMatchObject({
      status: 'draft',
      docNo: null,
      interState: false,
      taxablePaise: 100_000_000,
      cgstPaise: 9_000_000,
      sgstPaise: 9_000_000,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 118_000_000,
    });
    expect(draft.lines[0]).toMatchObject({ sac: '9954', taxablePaise: 100_000_000, cgstPaise: 9_000_000 });

    const posted = await post(draft.id);
    expect(posted).toMatchObject({ status: 'posted', docNo: 'SI/26-27/00001' });
    const [entry] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, posted.journalEntryId));
    expect(entry).toMatchObject({ entryNo: 'SI/26-27/00001', sourceType: 'sales_invoice', sourceId: draft.id, date: '2026-12-11' });
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1130', debit: 118_000_000, credit: 0, partyId: w.gstClientId, projectId: null },
      { code: '2130', debit: 0, credit: 9_000_000, partyId: null, projectId: null },
      { code: '2131', debit: 0, credit: 9_000_000, partyId: null, projectId: null },
      { code: '4100', debit: 0, credit: 100_000_000, partyId: null, projectId: w.projectId },
    ]);
  });

  it('cancelling SI/26-27/00001 keeps the invoice series gapless: reversal REV/26-27/00001, next invoice SI/26-27/00002', async () => {
    const [first] = await w.db.select().from(journalEntries).where(eq(journalEntries.entryNo, 'SI/26-27/00001'));
    const cancel = await act(w.owner, first!.sourceId!, 'cancel', { comment: 'raised on the wrong client', date: '2026-12-11' });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(cancel.json()).toMatchObject({ status: 'cancelled', docNo: 'SI/26-27/00001' });
    const [reversal] = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, first!.id));
    expect(reversal).toMatchObject({
      entryNo: 'REV/26-27/00001',
      sourceType: 'sales_invoice',
      sourceId: first!.sourceId,
      narration: 'Reversal of SI/26-27/00001: raised on the wrong client',
    });

    const next = await post((await create(runningBill())).id);
    expect(next.docNo).toBe('SI/26-27/00002');
  });

  it('a place of supply in another state is IGST (2132)', async () => {
    const draft = await create(runningBill({ placeOfSupply: '27', lines: [{ description: 'Design fee', sac: '998311', taxablePaise: 5_000_000, gstBps: 1800 }] }));
    expect(draft).toMatchObject({ interState: true, igstPaise: 900_000, cgstPaise: 0, totalPaise: 5_900_000 });
    expect(draft.lines[0].sac).toBe('998311');
    const posted = await post(draft.id);
    expect(posted.docNo).toBe('SI/26-27/00003');
    expect(await entryLines(w.db, posted.journalEntryId)).toEqual([
      { code: '1130', debit: 5_900_000, credit: 0, partyId: w.gstClientId, projectId: null },
      { code: '2132', debit: 0, credit: 900_000, partyId: null, projectId: null },
      { code: '4100', debit: 0, credit: 5_000_000, partyId: null, projectId: w.projectId },
    ]);
  });

  it('rounds to the rupee through 5900 (credit when rounded up)', async () => {
    // ₹100.50 + ₹9.05 + ₹9.05 = ₹118.60 -> ₹119.00.
    const draft = await create(runningBill({ lines: [{ description: 'Extra item', taxablePaise: 10_050, gstBps: 1800 }] }));
    expect(draft).toMatchObject({ roundOffPaise: 40, totalPaise: 11_900 });
    const lines = await entryLines(w.db, (await post(draft.id)).journalEntryId);
    expect(lines).toContainEqual({ code: '5900', debit: 0, credit: 40, partyId: null, projectId: null });
    expect(lines).toContainEqual({ code: '1130', debit: 11_900, credit: 0, partyId: w.gstClientId, projectId: null });
  });

  it('posting snapshots the recipient; later party master changes do not alter the invoice', async () => {
    await w.db.update(parties).set({ address: '12 Arera Colony, Bhopal' }).where(eq(parties.id, w.gstClientId));
    const draft = await create(runningBill());
    expect(draft).toMatchObject({ recipientName: null, recipientGstin: null, recipientStateCode: null, recipientAddress: null });
    const posted = await post(draft.id);
    const snap = {
      recipientName: 'Verma Developers',
      recipientGstin: '23AAACV1234K1Z2',
      recipientStateCode: '23',
      recipientAddress: '12 Arera Colony, Bhopal',
    };
    expect(posted).toMatchObject(snap);
    await w.db
      .update(parties)
      .set({ name: 'Verma Group', gstin: '27AAACV1234K1Z2', stateCode: '27', address: 'Mumbai' })
      .where(eq(parties.id, w.gstClientId));
    const again = (await go(w.accountant, 'GET', `/api/sales-invoices/${draft.id}`)).json();
    expect(again).toMatchObject(snap);
    await w.db
      .update(parties)
      .set({ name: 'Verma Developers', gstin: '23AAACV1234K1Z2', stateCode: '23', address: null })
      .where(eq(parties.id, w.gstClientId));
  });

  it('owner cancels a posted invoice: the entry is reversed', async () => {
    const posted = await post((await create(runningBill({ lines: [{ description: 'Wrong', taxablePaise: 1_000_000, gstBps: 1800 }] }))).id);
    const res = await act(w.owner, posted.id, 'cancel', { comment: 'wrong client', date: '2026-12-12' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('cancelled');
    const [reversal] = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, posted.journalEntryId));
    expect(reversal!.entryNo).toMatch(/^REV\/26-27\/\d{5}$/);
  });
});

describe('sales invoice rules', () => {
  it('the party must be a client; a project is required; GST rates come from settings', async () => {
    await failCreate(runningBill({ partyId: w.contractorId }), 422, 'BAD_PARTY');
    await failCreate(runningBill({ projectId: undefined }), 400, 'VALIDATION');
    await failCreate(runningBill({ lines: [{ description: 'x', taxablePaise: 100, gstBps: 1000 }] }), 422, 'GST_RATE_NOT_ALLOWED');
    await failCreate(runningBill({ lines: [{ description: 'x', taxablePaise: 0, gstBps: 1800 }] }), 400, 'VALIDATION');
  });

  it('an invoice charging GST cannot be approved while the company GSTIN is not set', async () => {
    const draft = await create(runningBill());
    await expect(act(w.accountant, draft.id, 'submit')).resolves.toMatchObject({ statusCode: 200 });
    await expect(act(w.manager, draft.id, 'verify')).resolves.toMatchObject({ statusCode: 200 });
    // A 0% invoice charges no GST, so it may be posted by an unregistered firm.
    const nilRated = await create(runningBill({ lines: [{ description: 'Exempt item', taxablePaise: 50_000, gstBps: 0 }] }));
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify']] as const) {
      expect((await act(user, nilRated.id, action)).statusCode).toBe(200);
    }

    await setSetting(w.db, 'company.gstin', null);
    try {
      const refused = await act(w.owner, draft.id, 'approve');
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json()).toMatchObject({ code: 'COMPANY_GSTIN_MISSING' });
      expect(refused.json().message).toMatch(/GSTIN/);
      // Nothing was posted: the invoice still waits for approval, with no number.
      const still = (await go(w.accountant, 'GET', `/api/sales-invoices/${draft.id}`)).json();
      expect(still).toMatchObject({ status: 'verified', docNo: null, journalEntryId: null, recipientName: null });

      const nil = await act(w.owner, nilRated.id, 'approve');
      expect(nil.statusCode, nil.body).toBe(200);
      expect(nil.json()).toMatchObject({ status: 'posted' });
    } finally {
      await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
    }

    const allowed = await act(w.owner, draft.id, 'approve');
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json()).toMatchObject({ status: 'posted', docNo: expect.stringMatching(/^SI\/26-27\/\d{5}$/) });
  });

  it('the creator edits a draft and totals are recomputed', async () => {
    const draft = await create(runningBill());
    const res = await go(w.accountant, 'PATCH', `/api/sales-invoices/${draft.id}`, { placeOfSupply: '27' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ interState: true, igstPaise: 18_000_000, cgstPaise: 0, totalPaise: 118_000_000 });
    expect((await go(w.owner, 'PATCH', `/api/sales-invoices/${draft.id}`, { notes: 'x' })).statusCode).toBe(403);
  });

  it('a supervisor reads invoices on their projects only, without amounts; cannot create', async () => {
    const mine = await create(runningBill());
    const theirs = await create(runningBill({ projectId: w.otherProjectId }));
    const res = await go(w.supervisor, 'GET', `/api/sales-invoices/${mine.id}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ id: mine.id, projectId: w.projectId, placeOfSupply: '23' });
    expect(body.lines[0]).toMatchObject({ description: 'Running bill 1: RCC work up to plinth', sac: '9954', gstBps: 1800 });
    expect(JSON.stringify(body)).not.toMatch(/paise|total|roundOff|journalEntry/i);
    expect((await go(w.supervisor, 'GET', `/api/sales-invoices/${theirs.id}`)).statusCode).toBe(403);
    const list = (await go(w.supervisor, 'GET', '/api/sales-invoices')).json();
    expect(list.map((i: { id: string }) => i.id)).not.toContain(theirs.id);
    expect(JSON.stringify(list)).not.toMatch(/paise|total|roundOff|journalEntry/i);
    expect((await go(w.supervisor, 'POST', '/api/sales-invoices', runningBill())).statusCode).toBe(403);
    expect((await go(w.manager, 'POST', '/api/sales-invoices', runningBill())).statusCode).toBe(403);
  });

  it('lists invoices by status for the office', async () => {
    const list = await go(w.manager, 'GET', '/api/sales-invoices?status=posted');
    expect(list.statusCode).toBe(200);
    expect(list.json().length).toBeGreaterThan(0);
    expect(list.json().every((i: { status: string; totalPaise: number }) => i.status === 'posted' && i.totalPaise > 0)).toBe(true);
  });
});
