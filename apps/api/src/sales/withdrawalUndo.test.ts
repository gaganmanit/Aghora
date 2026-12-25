import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { journalEntries } from '../db/schema/accounting.js';
import { auditLog } from '../db/schema/documents.js';
import { bookings, channelPartners, commissions, signedConstructionAgreements } from '../db/schema/sales.js';
import { createVoucher } from '../vouchers/service.js';
import { addDays } from './common.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { agreementPdfFixture, uploadSignedAgreement } from './agreementFixture.js';

// Pass 7, 2.1 (research B1): withdrawing the last signed copy undoes the execution.
let w: VoucherWorld;
let sequence = 0;
const today = todayIst();
beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { await w?.ctx.close(); });
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
async function ok(res: Awaited<ReturnType<typeof go>>, status = 200) { expect(res.statusCode, res.body).toBe(status); return res.json(); }
async function fail(res: Awaited<ReturnType<typeof go>>, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status); expect(res.json().code).toBe(code);
}

/** A turnkey booking with a channel partner, executed on one signed copy. Accepted on 15 Dec, booked on 16 Dec. */
async function executed() {
  const n = ++sequence;
  const [partner] = await w.db.insert(channelPartners).values({
    name: 'Fictional partner ' + n, phone: '98000500' + String(n).padStart(2, '0'), pan: 'ABCDE1234F', commissionBps: 100,
    status: 'posted', kycVerifiedAt: new Date(), kycVerifiedBy: w.manager.id, createdBy: w.accountant.id,
  }).returning();
  const lead = await ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional undo client ' + n, phone: '98260001' + String(n).padStart(2, '0'), source: 'referral', location: 'Bhopal' }), 201);
  const q = await ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: '2026-12-10', validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
  }), 201);
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const accepted = await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
  await w.db.execute(sql`update quotations set outcome_at = '2026-12-15T06:00:00Z' where id = ${q.id}`);
  const b = await ok(await go(w.owner, 'POST', `/api/leads/${accepted.leadId}/convert`, {
    quotationId: q.id, tier: 'premium', client: { partyId: w.clientId }, channelPartnerId: partner!.id,
    project: { code: 'UNDO-' + n, name: 'Fictional undo house', siteAddress: 'Bhopal', stateCode: '23' }, bookingDate: '2026-12-16',
  }), 201);
  const fields = (clientSignedOn = today, aghoraSignedOn = today) => ({
    clientSigner: 'Fictional Client', aghoraSigner: 'Fictional Partner', clientSignedOn, aghoraSignedOn,
    clientConfirmed: 'true', aghoraConfirmed: 'true', quotationId: q.id, quotationVersion: String(accepted.version),
    agreementRevision: String(b.agreementRevision ?? 0), tier: b.tier, taxablePaise: String(b.agreementValuePaise),
  });
  const booked = await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields(), agreementPdfFixture('Wrong copy ' + n)));
  expect(booked.stage).toBe('booked');
  return { b: booked, fields, n };
}
const commissionOf = async (bookingId: string) => (await w.db.select().from(commissions).where(eq(commissions.bookingId, bookingId)))[0]!;
const approve = (id: string) => go(w.manager, 'POST', `/api/commissions/${id}/approve`, { date: today });
const pay = (id: string) => go(w.accountant, 'POST', `/api/commissions/${id}/pay`, { date: today, cashBankAccountId: w.A['1110'] });
async function postVoucher(voucherId: string) {
  await ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: voucherId }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    await ok(await go(actor, 'POST', `/api/vouchers/${voucherId}/${action}`, {}));
  }
}
const withdraw = (id: string) => go(w.owner, 'POST', `/api/bookings/${id}/signed-agreement/withdraw`, { reason: 'Uploaded the unsigned draft by mistake' });
const withdrawalAudit = async (bookingId: string) => (await w.db.select().from(auditLog)
  .where(and(eq(auditLog.entity, 'bookings'), eq(auditLog.entityId, bookingId), eq(auditLog.action, 'withdraw_signed_copy'))))[0];

it('withdrawing the only copy returns the booking to waiting', async () => {
  const { b } = await executed();
  expect((await commissionOf(b.id)).status).toBe('eligible');
  const after = await ok(await withdraw(b.id));
  expect(after).toMatchObject({ stage: 'pre_booking', agreementDate: null, holdUntil: null, signedAgreement: null });
  expect(after.commission.status).toBe('accrued');
  expect((await commissionOf(b.id)).status).toBe('accrued');
  expect(after.warnings).toEqual([]);
});

it('withdrawing one of two copies keeps the booking executed', async () => {
  const { b, n } = await executed();
  // Older records can hold two active copies; keep the booking executed while one remains.
  const [first] = await w.db.select().from(signedConstructionAgreements).where(eq(signedConstructionAgreements.bookingId, b.id));
  const { id: _id, pdf: _pdf, sha256: _sha, recordedAt: _at, ...rest } = first!;
  const second = agreementPdfFixture('Second copy ' + n);
  await w.db.insert(signedConstructionAgreements).values({ ...rest, pdf: second, bytes: second.length, sha256: createHash('sha256').update(second).digest('hex') });
  const after = await ok(await withdraw(b.id));
  expect(after).toMatchObject({ stage: 'booked', agreementDate: b.agreementDate, notice: 'Another signed copy is still on record; the booking stays executed.' });
  expect((await commissionOf(b.id)).status).toBe('eligible');
});

it('payment voucher in progress refuses the withdrawal', async () => {
  const { b } = await executed();
  const c = await commissionOf(b.id);
  await ok(await approve(c.id));
  await ok(await pay(c.id), 201);
  const res = await withdraw(b.id);
  await fail(res, 409, 'COMMISSION_PAYMENT_PENDING');
  expect(res.json().message).toBe('A commission payment for this booking is in progress. Discard it first, then withdraw the copy.');
  const detail = await ok(await go(w.owner, 'GET', `/api/bookings/${b.id}`));
  expect(detail.stage).toBe('booked');
  expect(detail.signedAgreement).not.toBeNull();
  expect(detail.withdrawnSignedAgreements).toEqual([]);
});

it('approved commission is kept but cannot be paid', async () => {
  const { b } = await executed();
  const c = await commissionOf(b.id);
  const approved = await ok(await approve(c.id));
  await ok(await withdraw(b.id));
  expect((await commissionOf(b.id)).status).toBe('approved');
  expect(await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, approved.journalEntryId))).toEqual([]);
  const refused = await pay(c.id);
  await fail(refused, 409, 'SIGNED_COPY_REQUIRED');
  expect(refused.json().message).toBe('Record the corrected signed agreement before paying this commission.');
  // A draft payment voucher raised for it cannot go forward either.
  const [booking] = await w.db.select().from(bookings).where(eq(bookings.id, b.id));
  const [payee] = await w.db.select().from(channelPartners).where(eq(channelPartners.id, booking!.channelPartnerId!));
  const payable = (await systemAccount(w.db, '2400')).id;
  const draft = await w.db.transaction((tx) => createVoucher(tx, {
    type: 'payment', date: today, narration: 'Fictional commission payment', projectId: booking!.projectId,
    lines: [{ accountId: payable, partyId: payee!.partyId, debitPaise: c.netPaise }, { accountId: w.A['1110']!, creditPaise: c.netPaise }],
  }, { id: w.accountant.id, role: 'accountant' }, {}));
  await w.db.update(commissions).set({ voucherId: draft.id }).where(eq(commissions.id, c.id));
  await ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: draft.id }, { filename: 'fictional.jpg', content: SAMPLE.jpeg }), 201);
  await fail(await go(w.accountant, 'POST', `/api/vouchers/${draft.id}/submit`, {}), 409, 'SIGNED_COPY_REQUIRED');
});

it('paid commission stays paid and is flagged', async () => {
  const { b } = await executed();
  const c = await commissionOf(b.id);
  await ok(await approve(c.id));
  const { voucherId } = await ok(await pay(c.id), 201);
  await postVoucher(voucherId);
  const after = await ok(await withdraw(b.id));
  expect(after.stage).toBe('pre_booking');
  expect(after.commission.status).toBe('paid');
  expect(after.warnings).toEqual(['COMMISSION_ALREADY_PAID']);
  expect((await withdrawalAudit(b.id))?.after).toMatchObject({ commissionPaidBeforeWithdrawal: true });
});

it('corrected copy executes with its own date', async () => {
  const { b, fields, n } = await executed();
  const c = await commissionOf(b.id);
  await ok(await approve(c.id));
  await ok(await withdraw(b.id));
  const corrected = await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields('2026-12-18', '2026-12-19'), agreementPdfFixture('Corrected copy ' + n)));
  expect(corrected).toMatchObject({ stage: 'booked', agreementDate: '2026-12-19' });
  // The approved commission stays approved (makeEligible moves only accrued ones) and can be paid again.
  expect((await commissionOf(b.id)).status).toBe('approved');
  await ok(await pay(c.id), 201);

  // An accrued commission becomes eligible on the corrected copy.
  const other = await executed();
  await ok(await withdraw(other.b.id));
  expect((await commissionOf(other.b.id)).status).toBe('accrued');
  const again = await ok(await uploadSignedAgreement(w.app, w.owner, other.b.id, other.fields('2026-12-18', '2026-12-19'), agreementPdfFixture('Corrected copy ' + other.n)));
  expect(again).toMatchObject({ stage: 'booked', agreementDate: '2026-12-19' });
  expect((await commissionOf(other.b.id)).status).toBe('eligible');
});
