import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { addDays } from './common.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { agreementPdfFixture, uploadSignedAgreement } from './agreementFixture.js';

// Code check 14 Dec, M-8: a wrongly uploaded signed agreement PDF could never be corrected.
// An owner can now withdraw it with a reason. Nothing is updated or deleted: the withdrawal
// is its own append-only record, and a withdrawn copy no longer counts as the signed copy.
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
async function booked() {
  const lead = await ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional withdrawal client', phone: '9826000077', source: 'referral', location: 'Bhopal' }), 201);
  const q = await ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
  }), 201);
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const accepted = await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
  const b = await ok(await go(w.owner, 'POST', `/api/leads/${accepted.leadId}/convert`, {
    quotationId: q.id, tier: 'premium', client: { partyId: w.clientId },
    project: { code: 'WITHDRAW-' + ++sequence, name: 'Fictional withdrawal house', siteAddress: 'Bhopal', stateCode: '23' }, bookingDate: today,
  }), 201);
  const fields = {
    clientSigner: 'Fictional Client', aghoraSigner: 'Fictional Partner', clientSignedOn: today, aghoraSignedOn: today,
    clientConfirmed: 'true', aghoraConfirmed: 'true', quotationId: q.id, quotationVersion: String(accepted.version),
    agreementRevision: String(b.agreementRevision ?? 0), tier: b.tier, taxablePaise: String(b.agreementValuePaise),
  };
  const wrong = agreementPdfFixture('Wrong file uploaded ' + sequence);
  await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields, wrong));
  return { b, fields, wrong, q };
}
const withdraw = (actor: Signed, id: string, reason = 'Uploaded the unsigned draft by mistake') =>
  go(actor, 'POST', `/api/bookings/${id}/signed-agreement/withdraw`, { reason });

it('lets only an owner withdraw the signed copy, with a reason, and keeps the file and an audit record', async () => {
  const { b, wrong } = await booked();
  const digest = createHash('sha256').update(wrong).digest('hex');
  await fail(await withdraw(w.manager, b.id), 403, 'FORBIDDEN');
  await fail(await withdraw(w.accountant, b.id), 403, 'FORBIDDEN');
  await fail(await withdraw(w.owner, b.id, 'no'), 400, 'VALIDATION');
  const after = await ok(await withdraw(w.owner, b.id));
  // The last copy is gone, so the booking waits for the signed agreement again (Pass 7, 2.1).
  expect(after).toMatchObject({ stage: 'pre_booking', agreementDate: null });
  expect(after.signedAgreement).toBeNull();
  expect(after.withdrawnSignedAgreements).toEqual([expect.objectContaining({
    sha256: digest, reason: 'Uploaded the unsigned draft by mistake', withdrawnBy: w.owner.id,
  })]);
  await fail(await go(w.owner, 'GET', `/api/bookings/${b.id}/signed-agreement`), 404, 'FILE_NOT_FOUND');
  // Still append-only: the withdrawn copy and its withdrawal stay as they were.
  const [kept] = (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from signed_construction_agreements where booking_id=${b.id}`)).rows;
  expect(kept!.n).toBe(1);
  await expect(w.db.execute(sql`delete from signed_agreement_withdrawals where booking_id=${b.id}`)).rejects.toThrow();
  await expect(w.db.execute(sql`update signed_agreement_withdrawals set reason='Changed' where booking_id=${b.id}`)).rejects.toThrow();
  const audits = await w.db.select().from(auditLog)
    .where(and(eq(auditLog.entity, 'bookings'), eq(auditLog.entityId, b.id), eq(auditLog.action, 'withdraw_signed_copy')));
  expect(audits).toHaveLength(1);
  expect(audits[0]?.before).toMatchObject({ sha256: digest });
  expect(audits[0]?.after).toMatchObject({ reason: 'Uploaded the unsigned draft by mistake' });
  await fail(await withdraw(w.owner, b.id), 404, 'NO_SIGNED_COPY');
});

it('takes the correct copy after a withdrawal, once, and executes the booking again with it', async () => {
  const { b, fields, wrong, q } = await booked();
  const onFile = async () => (await ok(await go(w.owner, 'GET', `/api/quotations/${q.id}/agreement`))).signedCopyOnFile;
  const summary = async () => (await ok(await go(w.owner, 'GET', '/api/agreements'))).find((a: { quotationId: string }) => a.quotationId === q.id);
  expect(await onFile()).toBe(true);
  expect(await summary()).toMatchObject({ signedCopyOnFile: true });
  await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields), 409, 'INVALID_TRANSITION');
  await ok(await withdraw(w.owner, b.id));
  // A withdrawn copy no longer counts as the signed copy anywhere.
  expect(await onFile()).toBe(false);
  expect((await summary())?.signedCopyOnFile ?? false).toBe(false);
  await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields, wrong), 409, 'SIGNED_COPY_REUSED');
  const right = agreementPdfFixture('Correct signed copy ' + sequence);
  const replaced = await ok(await uploadSignedAgreement(w.app, w.owner, b.id, fields, right));
  expect(replaced).toMatchObject({ stage: 'booked', signedAgreement: { sha256: createHash('sha256').update(right).digest('hex') } });
  expect(replaced.withdrawnSignedAgreements).toHaveLength(1);
  expect(await onFile()).toBe(true);
  expect(await summary()).toMatchObject({ signedCopyOnFile: true });
  const downloaded = await go(w.accountant, 'GET', `/api/bookings/${b.id}/signed-agreement`);
  expect(downloaded.rawPayload.equals(right)).toBe(true);
  await fail(await uploadSignedAgreement(w.app, w.owner, b.id, fields), 409, 'INVALID_TRANSITION');
  // The corrected copy executes the booking through the normal path (Pass 7, 2.1).
  const executions = await w.db.select().from(auditLog)
    .where(and(eq(auditLog.entity, 'bookings'), eq(auditLog.entityId, b.id), eq(auditLog.action, 'agreement')));
  expect(executions).toHaveLength(2);
});

it('lets only one of two concurrent withdrawals through', async () => {
  const { b } = await booked();
  const results = await Promise.all([withdraw(w.owner, b.id), withdraw(w.owner, b.id)]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
  const [n] = (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from signed_agreement_withdrawals where booking_id=${b.id}`)).rows;
  expect(n!.n).toBe(1);
});
