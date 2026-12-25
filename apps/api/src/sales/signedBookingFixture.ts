import { expect } from 'vitest';
import { defaultAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { call, type BillWorld } from '../test/fixtures.js';
import { uploadSignedAgreement } from './agreementFixture.js';
import { addDays } from './common.js';

let sequence = 0;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/**
 * Pass 11, 2.4: the turnkey booking of `signedBooking` as conversion leaves it, before the signed
 * copy is recorded (a pre-booking on a new project).
 */
export async function convertedBooking(w: BillWorld) {
  const today = todayIst();
  const n = ++sequence;
  const lead = ok(await call(w.app, w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma (fictional)', phone: '9826000071', source: 'referral', location: 'Bhopal' }), 201);
  const q = ok(
    await call(w.app, w.accountant, 'POST', '/api/quotations', {
      leadId: lead.id,
      quoteDate: today,
      validUntil: addDays(today, 30),
      floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [
        { tier: 'essential', ratePaise: 145000 },
        { tier: 'smart', ratePaise: 155000 },
        { tier: 'premium', ratePaise: 170000 },
      ],
      stages: [
        { name: 'Advance', bps: 1000 },
        { name: 'Handover', bps: 9000 },
      ],
    }),
    201,
  );
  const state = ok(await call(w.app, w.owner, 'GET', `/api/quotations/${q.id}/agreement`));
  const draft = defaultAgreement('premium');
  draft.details.startDate = '2027-01-15';
  draft.details.completionDate = '2027-06-30';
  draft.details.number = 'AGR-FIX-' + n;
  ok(await call(w.app, w.owner, 'PUT', `/api/quotations/${q.id}/agreement`, { revision: 0, basis: state.basis, draft }));
  ok(await call(w.app, w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await call(w.app, w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const accepted = ok(await call(w.app, w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
  const projectCode = 'SIGNED-' + n;
  const b = ok(
    await call(w.app, w.owner, 'POST', `/api/leads/${accepted.leadId}/convert`, {
      quotationId: q.id,
      tier: 'premium',
      agreementRevision: 1,
      client: { partyId: w.gstClientId },
      project: { code: projectCode, name: 'Fictional villa', siteAddress: 'Bhopal', stateCode: '23' },
      bookingDate: today,
    }),
    201,
  );
  return { b, q, accepted, projectCode };
}

/**
 * Pass 10, Group 2 tests: a booked turnkey booking for the GST client of a bill world, from a
 * quotation of 1,000 sq ft (Premium, ₹1,700 a sq ft: ₹17,00,000 before GST at 18%; Advance 10%,
 * Handover 90%) whose agreement revision 1 promises 2027-01-15 to 2027-06-30, signed by both sides.
 */
export async function signedBooking(w: BillWorld) {
  const today = todayIst();
  const { b, q, accepted, projectCode } = await convertedBooking(w);
  const booked = ok(
    await uploadSignedAgreement(w.app, w.owner, b.id, {
      clientSigner: 'Mrs A. Sharma (fictional)',
      aghoraSigner: 'Fictional Partner',
      clientSignedOn: today,
      aghoraSignedOn: today,
      clientConfirmed: 'true',
      aghoraConfirmed: 'true',
      quotationId: q.id,
      quotationVersion: String(accepted.version),
      agreementRevision: '1',
      tier: 'premium',
      taxablePaise: String(b.agreementValuePaise),
    }),
  );
  expect(booked.stage).toBe('booked');
  return { id: booked.id as string, bookingNo: booked.bookingNo as string, projectId: booked.projectId as string, projectCode, quotationId: q.id as string };
}
