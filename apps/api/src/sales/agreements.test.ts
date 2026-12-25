import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { constructionAgreements } from '../db/schema/sales.js';
import { auditLog } from '../db/schema/documents.js';
import { defaultAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { addDays } from './common.js';
import { uploadSignedAgreement } from './agreementFixture.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';

let w: VoucherWorld;
const today = todayIst();
beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => { await w?.ctx.close(); });
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => call(w.app, user, method, url, body);
async function ok(res: Awaited<ReturnType<typeof go>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
async function newQuote() {
  const lead = await ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Agreement Test Client', phone: '9826000077', source: 'referral', location: 'Bhopal' }), 201);
  return ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId: lead.id, quoteDate: today, validUntil: addDays(today, 30),
    floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Handover', bps: 9000 }],
  }), 201);
}

describe('negotiated construction agreements', () => {
  it('starts an editable negotiation against a saved draft and restricts office data', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.accountant, 'GET', url));
    expect(a).toMatchObject({ revision: 0, editable: true, stale: false, draft: null, savedAt: null, savedBy: null, history: [] });
    expect(a.basis).toMatch(/^[a-f0-9]{64}$/);
    expect((await go(w.supervisor, 'GET', url)).statusCode).toBe(403);
    expect((await go(w.supervisor, 'PUT', url, { basis: a.basis, revision: 0, draft: defaultAgreement('smart') })).statusCode).toBe(403);
  });

  it('binds a negotiation to the operator who reviewed it without persisting the operator check in the terms', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const { basis, revision } = await ok(await go(w.owner, 'GET', url));
    const draft = defaultAgreement('premium');
    draft.segments.push({ title: 'Selected finish', text: 'Use the approved stone sample.' });
    const save = { basis, revision, draft, expectedOperatorId: w.owner.id };
    const audits = () => w.db.select().from(auditLog).where(eq(auditLog.entity, 'construction_agreements'));
    const before = await audits();
    const mismatch = await go(w.manager, 'PUT', url, save);
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().code).toBe('AGREEMENT_OPERATOR_CHANGED');
    expect((await go(w.owner, 'PUT', url, { ...save, expectedOperatorId: 'unknown' })).statusCode).toBe(400);
    expect(await audits()).toHaveLength(before.length);
    expect(await ok(await go(w.manager, 'GET', url))).toMatchObject({ revision: 0, draft: null, history: [] });
    const saved = await ok(await go(w.owner, 'PUT', url, save));
    expect(saved).toMatchObject({ revision: 1, draft });
    expect(saved.draft).not.toHaveProperty('expectedOperatorId');
    expect(saved.quoteSnapshot).not.toHaveProperty('expectedOperatorId');
    expect(await audits()).toHaveLength(before.length + 1);
  });

  it('saves upgrades as the excess over their allowance, preserves revisions and audits the actor', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.accountant, 'GET', url));
    const draft = defaultAgreement('smart');
    draft.items = [{ kind: 'upgrade', description: 'Granite kitchen worktop', qty: '10.5', unit: 'sq ft', ratePaise: 25000, allowancePaise: 15000 }];
    draft.segments.push({ title: 'Home automation', text: 'The client will select the listed controls before wiring.' });
    const saved = await ok(await go(w.manager, 'PUT', url, { basis: a.basis, revision: 0, draft }));
    expect(saved).toMatchObject({ revision: 1, stale: false, draft, savedBy: 'manager' });
    expect(saved.history[0]).toMatchObject({ revision: 1, taxablePaise: 155000000 + 105000, tier: 'smart' });
    expect(saved.quoteSnapshot.lead).toMatchObject({ name: 'Agreement Test Client', phone: '9826000077' });
    expect(saved.quoteSnapshot).not.toHaveProperty('notes');
    expect(saved.quoteSnapshot).not.toHaveProperty('history');
    const newer = structuredClone(draft);
    newer.segments[0]!.text = 'The parties agreed a revised project scope.';
    const next = await ok(await go(w.owner, 'PUT', url, { basis: saved.basis, revision: 1, draft: newer }));
    expect(next.revision).toBe(2);
    expect(next.history).toHaveLength(2);
    const index = await ok(await go(w.manager, 'GET', '/api/agreements'));
    expect(index).toEqual(expect.arrayContaining([expect.objectContaining({ quotationId: q.id, revision: 2, taxablePaise: 155105000, tier: 'smart' })]));
    expect(index.find((entry: { quotationId: string }) => entry.quotationId === q.id)).not.toHaveProperty('draft');
    expect((await go(w.supervisor, 'GET', '/api/agreements')).statusCode).toBe(403);
    const old = await ok(await go(w.manager, 'GET', `${url}?revision=1`));
    expect(old).toMatchObject({ revision: 1, editable: false, draft });
    const events = await w.db.select().from(auditLog).where(eq(auditLog.entity, 'construction_agreements'));
    expect(events.some(e => e.actorId === w.manager.id && (e.after as { revision: number }).revision === 1)).toBe(true);
    const [row] = await w.db.select().from(constructionAgreements).where(eq(constructionAgreements.quotationId, q.id));
    await expect(w.db.update(constructionAgreements).set({ taxablePaise: 1 }).where(eq(constructionAgreements.id, row!.id))).rejects.toThrow();
    await expect(w.db.delete(constructionAgreements).where(eq(constructionAgreements.id, row!.id))).rejects.toThrow();
    await expect(w.db.execute(sql`truncate construction_agreements`)).rejects.toThrow();
  });

  it('rejects outdated concurrent saves and invalid totals without losing the current agreement', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.owner, 'GET', url));
    const body = { basis: a.basis, revision: 0, draft: defaultAgreement('premium') };
    const results = await Promise.all([go(w.owner, 'PUT', url, body), go(w.manager, 'PUT', url, body)]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(r => r.statusCode === 409)!.json().code).toBe('AGREEMENT_CONFLICT');
    const draft = defaultAgreement('premium');
    draft.items = [{ kind: 'credit', description: 'Omit all works', qty: '1', unit: 'lot', ratePaise: 170000000, allowancePaise: 0 }];
    const bad = await go(w.owner, 'PUT', url, { ...body, revision: 1, draft });
    expect(bad.statusCode, bad.body).toBe(422);
    expect((await ok(await go(w.owner, 'GET', url))).revision).toBe(1);
  });

  it('requires review after quotation edits and keeps the historic quotation snapshot', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.owner, 'GET', url));
    const draft = defaultAgreement('smart');
    await ok(await go(w.owner, 'PUT', url, { basis: a.basis, revision: 0, draft }));
    await ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { floors: [{ name: 'Ground floor', areaSqft: '1100' }] }));
    const stale = await ok(await go(w.owner, 'GET', url));
    expect(stale.stale).toBe(true);
    expect(stale.basis).not.toBe(a.basis);
    expect(stale.quoteSnapshot.builtUpSqft).toBe('1000.000');
    const refused = await go(w.owner, 'PUT', url, { basis: a.basis, revision: 1, draft });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe('AGREEMENT_STALE');
    const saved = await ok(await go(w.owner, 'PUT', url, { basis: stale.basis, revision: 1, draft }));
    expect(saved).toMatchObject({ revision: 2, stale: false });
    expect(saved.quoteSnapshot.builtUpSqft).toBe('1100.000');
    expect((await ok(await go(w.owner, 'GET', `${url}?revision=1`))).quoteSnapshot.builtUpSqft).toBe('1000.000');
  });

  it('carries the latest accepted negotiation into the booking and keeps owner approval rules', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.owner, 'GET', url));
    const draft = defaultAgreement('premium');
    draft.items = [{ kind: 'service', description: 'Landscape design', qty: '1', unit: 'lot', ratePaise: 500000, allowancePaise: 0 }];
    const saved = await ok(await go(w.owner, 'PUT', url, { basis: a.basis, revision: 0, draft }));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
    expect((await ok(await go(w.owner, 'GET', url))).stale).toBe(false);
    const convertUrl = `/api/leads/${q.leadId}/convert`;
    const body = {
      quotationId: q.id, tier: 'premium', client: { partyId: w.clientId },
      project: { code: 'NEGOTIATED-1', name: 'Negotiated project', siteAddress: 'Bhopal', stateCode: '23' },
      bookingDate: today, agreementDate: today,
    };
    const missing = await go(w.owner, 'POST', convertUrl, body);
    expect(missing.statusCode, missing.body).toBe(409);
    expect(missing.json().code).toBe('AGREEMENT_CONFLICT');
    const wrong = await go(w.owner, 'POST', convertUrl, { ...body, agreementRevision: saved.revision, agreementValuePaise: 1 });
    expect(wrong.statusCode, wrong.body).toBe(422);
    const manager = await go(w.manager, 'POST', convertUrl, { ...body, agreementRevision: saved.revision });
    expect(manager.statusCode, manager.body).toBe(403);
    expect(manager.json().code).toBe('OWNER_APPROVAL_REQUIRED');
    const ownerWithoutCopy = await go(w.owner, 'POST', convertUrl, { ...body, agreementRevision: saved.revision });
    expect(ownerWithoutCopy.statusCode, ownerWithoutCopy.body).toBe(422);
    expect(ownerWithoutCopy.json().code).toBe('SIGNED_COPY_REQUIRED');
    const prebooking = await ok(await go(w.owner, 'POST', convertUrl, { ...body, agreementDate: null, agreementRevision: saved.revision }), 201);
    expect(prebooking).toMatchObject({stage:'pre_booking',agreementDate:null});
    const booking = await ok(await uploadSignedAgreement(w.app, w.owner, prebooking.id, {
      clientSigner:'Agreement Test Client', aghoraSigner:'Aghora Test Partner', clientSignedOn:today, aghoraSignedOn:today,
      clientConfirmed:'true', aghoraConfirmed:'true', quotationId:q.id, quotationVersion:String(q.version),
      agreementRevision:String(saved.revision), tier:'premium', taxablePaise:String(prebooking.agreementValuePaise),
    }));
    expect(booking).toMatchObject({ stage: 'booked', agreementValuePaise: 170500000, tier: 'premium' });
    expect(booking.stages.reduce((sum: number, s: { amountPaise: number }) => sum + s.amountPaise, 0)).toBe(170500000);
    expect((await ok(await go(w.owner, 'GET', url))).editable).toBe(false);
    expect((await go(w.owner, 'PUT', url, { basis: saved.basis, revision: 1, draft })).statusCode).toBe(409);
    await ok(await go(w.owner, 'POST', `/api/bookings/${booking.id}/cancel`, { reason: 'Fixture cancellation' }));
    expect((await ok(await go(w.owner, 'GET', url))).editable).toBe(false);
    expect((await go(w.owner, 'PUT', url, { basis: saved.basis, revision: 1, draft })).statusCode).toBe(409);
  });

  it('requires the accepted package and closes declined or superseded negotiations', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.owner, 'GET', url));
    await ok(await go(w.owner, 'PUT', url, { basis: a.basis, revision: 0, draft: defaultAgreement('smart') }));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
    const accepted = await ok(await go(w.owner, 'GET', url));
    expect(accepted).toMatchObject({ stale: true, editable: true, currentQuote: { acceptedTier: 'premium', status: 'posted' } });
    const wrong = await go(w.owner, 'PUT', url, { basis: accepted.basis, revision: 1, draft: defaultAgreement('smart') });
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.json().code).toBe('AGREEMENT_TIER');
    const right = await ok(await go(w.owner, 'PUT', url, { basis: accepted.basis, revision: 1, draft: defaultAgreement('premium') }));
    expect(right).toMatchObject({ revision: 2, stale: false });

    const other = await newQuote();
    const otherUrl = `/api/quotations/${other.id}/agreement`;
    const before = await ok(await go(w.owner, 'GET', otherUrl));
    await ok(await go(w.owner, 'PUT', otherUrl, { basis: before.basis, revision: 0, draft: defaultAgreement('smart') }));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${other.id}/submit`, {}));
    await ok(await go(w.owner, 'POST', `/api/quotations/${other.id}/approve`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${other.id}/revise`, {}), 201);
    expect((await ok(await go(w.owner, 'GET', otherUrl))).editable).toBe(false);
    expect((await go(w.owner, 'PUT', otherUrl, { basis: before.basis, revision: 1, draft: defaultAgreement('smart') })).statusCode).toBe(409);
  });

  it('rejects booking from a stale negotiation and a withdrawn accepted quotation', async () => {
    const q = await newQuote();
    const url = `/api/quotations/${q.id}/agreement`;
    const a = await ok(await go(w.owner, 'GET', url));
    await ok(await go(w.owner, 'PUT', url, { basis: a.basis, revision: 0, draft: defaultAgreement('smart') }));
    await ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { siteLocation: 'Updated site, Bhopal' }));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'smart' }));
    const body = { quotationId: q.id, tier: 'smart', agreementRevision: 1, client: { partyId: w.clientId }, project: { code: 'STALE-1', name: 'Stale test', siteAddress: 'Bhopal', stateCode: '23' }, bookingDate: today };
    const stale = await go(w.owner, 'POST', `/api/leads/${q.leadId}/convert`, body);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('AGREEMENT_STALE');
    await ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/cancel`, { comment: 'Client withdrew approval' }));
    const withdrawn = await go(w.owner, 'POST', `/api/leads/${q.leadId}/convert`, body);
    expect(withdrawn.statusCode, withdrawn.body).toBe(422);
    expect(withdrawn.json().code).toBe('QUOTE_NOT_ACCEPTED');
    expect((await ok(await go(w.owner, 'GET', url))).editable).toBe(false);
  });

});
