import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { users } from '../db/schema/identity.js';
import { bookings, worksOldInvoiceAcks } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, attachReceipt, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { daysAgo, ok, PAINT_ONLY, postedOpening, postInvoice, refused, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/**
 * Pass 13, Group 0: the two known gaps the Pass 12 third check carried over. Interior paint 1,000 sq ft
 * at ₹12 (₹12,000 + 18% GST), two stages of ₹6,000. Fictional names, rates and papers.
 *
 * T-1: an old invoice of the client in the opening's dues held signing for good, whatever its site or
 * date. Now only a row on the job's own site, in an opening that starts on or after the booking date,
 * can hold it, and the owner can check such a row once, with a reason, after which signing goes ahead.
 *
 * T-2: a credit agreed after signing whose draft note was discarded was stuck. Its note can now be
 * made again, or the credit withdrawn, and the account settles.
 */
const today = todayIst();
const PRECHECK = readFileSync(fileURLToPath(new URL('../../../../docs/reviews/pass-12/precheck.sql', import.meta.url)), 'utf8');

/** The statements of a pre-check section as psql runs it: from its `\echo '== id.` line to the next psql line. */
function section(id: string): string[] {
  const lines = PRECHECK.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('\\') || l.startsWith('rollback;')) break;
    body.push(l);
  }
  return body.join('\n').split(/;\s*\n/).map((q) => q.trim()).filter((q) => q && !q.startsWith('--'));
}

async function newWorld() {
  const v = await voucherWorld();
  await setSetting(v.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(v.db, 'cash.receipt_limit_paise', 100_000_000_000);
  return v;
}

function helpers(get: () => VoucherWorld) {
  const w = () => get();
  const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w().app, user, method, path, body);
  const signDoc = async (projectId: string) =>
    (await w().db.insert(dmsDocuments).values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w().manager.id }).returning({ id: dmsDocuments.id }))[0]!.id;
  return {
    go,
    account: async (bookingId: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}/works-final-account`)),
    sign: async (bookingId: string, projectId: string) => go(w().manager, 'POST', `/api/bookings/${bookingId}/works-final-account/sign`, { signedDocumentId: await signDoc(projectId), signedOn: today }),
    reopen: (bookingId: string) => go(w().owner, 'POST', `/api/bookings/${bookingId}/works-final-account/reopen`, { reason: 'Client found a wrong wall (fictional)' }),
    check: (bookingId: string, body: Record<string, unknown>, user: Signed = w().owner) => go(user, 'POST', `/api/bookings/${bookingId}/works-final-account/old-invoices/check`, body),
    detail: async (id: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${id}`)),
    credits: async (bookingId: string) => ok(await go(w().accountant, 'GET', `/api/bookings/${bookingId}/credits`)).credits as Array<{ id: string; state: string; noteAgain: boolean; countedBySignedAccount: boolean; creditNoteId: string | null }>,
    receive: async (bookingId: string, amountPaise: number) => {
      const { voucherId } = ok(await go(w().accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w().A['1110'], amountPaise }), 201);
      await attachReceipt(w(), voucherId);
      ok(await go(w().accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
      ok(await go(w().manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
      ok(await go(w().owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
    },
    /** Posts a document made by the manager: he submits, and the owner verifies and approves. */
    postManagers: async (path: 'sales-invoices' | 'sales-credit-notes', id: string) => {
      for (const [user, action] of [[w().manager, 'submit'], [w().owner, 'verify'], [w().owner, 'approve']] as const) ok(await go(user, 'POST', `/api/${path}/${id}/${action}`, {}));
    },
  };
}

async function clientReply(v: VoucherWorld) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional client reply YES', category: 'client', partyId: v.clientId }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await v.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${v.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

describe('T-1: an old client invoice in a posted opening', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  const asOf = daysAgo(40);
  let openingId: string;
  /** Adds a `party_dues` invoice row of the client to the posted opening (as it was entered before it posted). */
  const oldInvoice = async (projectId: string | null, docNo: string) => {
    const [n] = await w.db.select({ n: sql<number>`count(*)::int` }).from(openingBalanceRows).where(eq(openingBalanceRows.openingId, openingId));
    const [row] = await w.db
      .insert(openingBalanceRows)
      .values({ openingId, section: 'party_dues', lineNo: (n?.n ?? 0) + 1, partyId: w.clientId, projectId, debitPaise: 236_000, docNo, docDate: daysAgo(60), ref: { kind: 'invoice' } })
      .returning({ id: openingBalanceRows.id });
    return row!.id;
  };
  /** A works job booked on `bookedOn`, all measured. */
  const job = async (bookedOn = today) => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(bookings).set({ stage: 'booked', bookingDate: bookedOn, agreementDate: bookedOn }).where(eq(bookings.id, j.booking.id));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    return j;
  };

  beforeAll(async () => {
    w = await newWorld();
    await postedOpening(w, asOf);
    const [o] = await w.db.select({ id: openingBalances.id }).from(openingBalances).where(eq(openingBalances.status, 'posted'));
    openingId = o!.id;
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('O1: a job booked after the opening date signs, whatever old invoice of the client the opening holds', async () => {
    const j = await job(today);
    await oldInvoice(null, 'OLD-1');
    await oldInvoice(j.booking.projectId, 'OLD-2');
    const fa = await h.account(j.booking.id);
    expect(fa.oldInvoices).toEqual([]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(signed.status).toBe('signed');
  });

  it("a job booked before the opening: an old invoice on its own site holds signing until the owner checks it, once", async () => {
    const j = await job(daysAgo(60));
    const other = await job(daysAgo(60));
    await oldInvoice(null, 'B-6');
    const rowId = await oldInvoice(j.booking.projectId, 'B-7');
    await oldInvoice(other.booking.projectId, 'B-8');
    const bookingNo = (await h.detail(j.booking.id)).bookingNo as string;

    // Pre-check section 18 names only the row on the job's own site.
    const found = (await w.db.execute(sql.raw(section('18')[0]!))).rows as Array<Record<string, unknown>>;
    expect(found.filter((r) => r.booking_no === bookingNo).map((r) => [r.doc_no, Number(r.debit_paise), r.status])).toEqual([['B-7', 236_000, 'posted']]);

    const before = await h.account(j.booking.id);
    expect(before.oldInvoices).toEqual([{ openingRowId: rowId, docNo: 'B-7', docDate: daysAgo(60), amountPaise: 236_000, openingPosted: true, checked: null }]);
    const res = refused(await h.sign(j.booking.id, j.booking.projectId), 409, 'WORKS_FINAL_ACCOUNT_OLD_INVOICE');
    expect(res.message).toBe(ERROR_MESSAGES.WORKS_OLD_INVOICE_NOT_CHECKED('B-7'));
    expect(res.message).toBe(
      'The approved opening balances hold old invoice B-7 of this client for this site, from before the ERP. This job was booked before the opening date, so that invoice may have billed some of its work. The owner checks it on the final account and says why signing does not bill it again, then sign.',
    );

    // Only the owner checks, with a reason.
    refused(await h.check(j.booking.id, { openingRowIds: [rowId], reason: 'Boundary wall, a separate job (fictional)', requestId: randomUUID() }, w.manager), 403, 'FORBIDDEN');
    expect((await h.check(j.booking.id, { openingRowIds: [rowId], reason: 'No', requestId: randomUUID() })).statusCode).toBe(400);
    // Another site's row is not this job's to check.
    const [otherRow] = await w.db.select({ id: openingBalanceRows.id }).from(openingBalanceRows).where(eq(openingBalanceRows.docNo, 'B-8'));
    refused(await h.check(j.booking.id, { openingRowIds: [otherRow!.id], reason: 'Boundary wall, a separate job (fictional)', requestId: randomUUID() }), 422, 'WORKS_OLD_INVOICE_UNKNOWN');

    const requestId = randomUUID();
    const body = { openingRowIds: [rowId], reason: 'Boundary wall, a separate job (fictional)', requestId };
    const checked = ok(await h.check(j.booking.id, body));
    const [owner] = await w.db.select({ name: users.name }).from(users).where(eq(users.id, w.owner.id));
    expect(checked.oldInvoices).toEqual([
      { openingRowId: rowId, docNo: 'B-7', docDate: daysAgo(60), amountPaise: 236_000, openingPosted: true, checked: { reason: 'Boundary wall, a separate job (fictional)', byName: owner!.name, at: expect.any(String) } },
    ]);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.action, 'old_invoices_checked'), eq(auditLog.entityId, j.booking.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: w.owner.id, entity: 'bookings', after: { reason: 'Boundary wall, a separate job (fictional)', invoices: [{ openingRowId: rowId, docNo: 'B-7' }] } });

    // The same tap again returns the first; a second check of the same booking is refused.
    ok(await h.check(j.booking.id, body));
    const changed = refused(await h.check(j.booking.id, { ...body, reason: 'Something else (fictional)' }), 409, 'WORKS_OLD_INVOICE_REQUEST_CHANGED');
    expect(changed.message).toMatch(/already saved once with different details/);
    const twice = refused(await h.check(j.booking.id, { ...body, requestId: randomUUID() }), 409, 'WORKS_OLD_INVOICE_CHECKED');
    expect(twice.message).toBe('Old invoice B-7 is already checked for this job, and once is enough. Reload the page to see who checked it and why.');
    expect(await w.db.select().from(worksOldInvoiceAcks).where(eq(worksOldInvoiceAcks.bookingId, j.booking.id))).toHaveLength(1);

    // Checked, the account signs. The other job is still held by its own row.
    expect(ok(await h.sign(j.booking.id, j.booking.projectId)).status).toBe('signed');
    refused(await h.sign(other.booking.id, other.booking.projectId), 409, 'WORKS_FINAL_ACCOUNT_OLD_INVOICE');

    // Pre-check 18b shows the check after the deploy.
    const checks = (await w.db.execute(sql.raw(section('18b')[0]!))).rows as Array<Record<string, unknown>>;
    expect(checks.filter((r) => r.booking_no === bookingNo).map((r) => [r.doc_no, r.checked_by, r.reason])).toEqual([['B-7', owner!.name, 'Boundary wall, a separate job (fictional)']]);

    // Reopening keeps the check: the old invoice has not changed.
    ok(await h.reopen(j.booking.id));
    expect((await h.account(j.booking.id)).oldInvoices[0].checked).toMatchObject({ byName: owner!.name });
    expect(ok(await h.sign(j.booking.id, j.booking.projectId)).status).toBe('signed');
  });

  it('a check is refused once the account is signed', async () => {
    const k = await job(daysAgo(60));
    const kRow = await oldInvoice(k.booking.projectId, 'B-10');
    ok(await h.check(k.booking.id, { openingRowIds: [kRow], reason: 'Old gate job, paid since (fictional)', requestId: randomUUID() }));
    expect(ok(await h.sign(k.booking.id, k.booking.projectId)).status).toBe('signed');
    const late = await oldInvoice(k.booking.projectId, 'B-11');
    refused(await h.check(k.booking.id, { openingRowIds: [late], reason: 'Old gate job, paid since (fictional)', requestId: randomUUID() }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
  });
});

describe('T-2: a credit agreed after signing, its draft note discarded while the final bill is posted', () => {
  let w: VoucherWorld;
  const h = helpers(() => w);
  beforeAll(async () => {
    w = await newWorld();
  }, 120_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  /** C1: signed, final bill posted, a ₹1,000 credit agreed and its draft note discarded. */
  async function stuckCredit() {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(bookings).set({ stage: 'booked', agreementDate: today }).where(eq(bookings.id, j.booking.id));
    ok(await h.go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    const signed = ok(await h.sign(j.booking.id, j.booking.projectId));
    await h.postManagers('sales-invoices', signed.finalBill.salesInvoiceId);
    const c = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Skirting left out (fictional)', amountPaise: 100_000 }), 201);
    const agreed = ok(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/agree`, { agreedDocumentId: await clientReply(w) }));
    expect(agreed.creditNoteId).toEqual(expect.any(String));
    ok(await h.go(w.manager, 'POST', `/api/sales-credit-notes/${agreed.creditNoteId}/discard`, { comment: 'Wrong amount typed (fictional)' }));
    expect((await h.account(j.booking.id)).current.toBillPaise).toBe(-100_000);
    refused(await h.reopen(j.booking.id), 409, 'WORKS_FINAL_ACCOUNT_IN_USE');
    return { j, creditId: c.id as string };
  }

  it('its credit note can be made again; once posted and paid, the account is Settled', async () => {
    const { j, creditId } = await stuckCredit();
    expect((await h.credits(j.booking.id)).find((x) => x.id === creditId)).toMatchObject({ state: 'waiting', noteAgain: true, countedBySignedAccount: false });
    const again = ok(await h.go(w.manager, 'POST', `/api/booking-credits/${creditId}/credit-note`, {}));
    expect(again).toMatchObject({ state: 'credit_note', creditNoteStatus: 'draft' });
    await h.postManagers('sales-credit-notes', again.creditNoteId);
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_100_000, billedTaxablePaise: 1_100_000, toBillPaise: 0 });
    expect(fa.settled).toBe(false);
    await h.receive(j.booking.id, fa.current.balancePaise);
    const paid = await h.account(j.booking.id);
    expect(paid.current.balancePaise).toBe(0);
    expect(paid.settled).toBe(true);
  });

  it('or it can be withdrawn; once paid, the account is Settled', async () => {
    const { j, creditId } = await stuckCredit();
    const out = ok(await h.go(w.accountant, 'POST', `/api/booking-credits/${creditId}/withdraw`, { reason: 'Client agreed to keep the skirting (fictional)' }));
    expect(out).toMatchObject({ status: 'withdrawn', state: 'withdrawn' });
    const fa = await h.account(j.booking.id);
    expect(fa.current).toMatchObject({ beforeGstPaise: 1_200_000, billedTaxablePaise: 1_200_000, toBillPaise: 0 });
    await h.receive(j.booking.id, fa.current.balancePaise);
    expect((await h.account(j.booking.id)).settled).toBe(true);
  });

  it('a credit the signature counted keeps its refusals, also after a reopen and a new signature counts a later one', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(bookings).set({ stage: 'booked', agreementDate: today }).where(eq(bookings.id, j.booking.id));
    ok(await h.go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
    // Start of work demanded and approved, so a credit note has an invoice to go against.
    const start = ((await h.detail(j.booking.id)).stages as Array<{ id: string; name: string }>).find((x) => x.name === 'Start of work')!;
    ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${start.id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
    await postInvoice(w, ((await h.detail(j.booking.id)).stages as Array<{ id: string; invoiceId: string }>).find((x) => x.id === start.id)!.invoiceId);
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
    ok(await h.sign(j.booking.id, j.booking.projectId));
    // Agreed after the first signature, its note discarded while the final bill is still a draft.
    const c = ok(await h.go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Skirting left out (fictional)', amountPaise: 100_000 }), 201);
    const agreed = ok(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/agree`, { agreedDocumentId: await clientReply(w) }));
    ok(await h.go(w.manager, 'POST', `/api/sales-credit-notes/${agreed.creditNoteId}/discard`, { comment: 'Wrong amount typed (fictional)' }));
    expect((await h.credits(j.booking.id)).find((x) => x.id === c.id)).toMatchObject({ noteAgain: true, countedBySignedAccount: false });
    // Reopened and signed again, the new signature takes the credit off the final bill.
    ok(await h.reopen(j.booking.id));
    const again = ok(await h.sign(j.booking.id, j.booking.projectId));
    expect(again.finalBill).toMatchObject({ grossPaise: 1_200_000, taxablePaise: 500_000 });
    expect((await h.credits(j.booking.id)).find((x) => x.id === c.id)).toMatchObject({ state: 'waiting', noteAgain: false, countedBySignedAccount: true });
    const note = refused(await h.go(w.manager, 'POST', `/api/booking-credits/${c.id}/credit-note`, {}), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(note.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_NO_CREDIT_NOTE);
    const withdraw = refused(await h.go(w.accountant, 'POST', `/api/booking-credits/${c.id}/withdraw`, { reason: 'Client changed his mind (fictional)' }), 409, 'WORKS_FINAL_ACCOUNT_SIGNED');
    expect(withdraw.message).toBe(ERROR_MESSAGES.WORKS_SIGNED_CREDIT_FIXED);
  });
});
