import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultAgreement } from '@aghora/shared';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { uploadSignedAgreement } from './agreementFixture.js';
import { bookingDates } from './bookingDates.js';
import { addDays } from './common.js';

// Pass 10, 2.1 (research Q1): the promised and actual dates on the booking.
let w: BillWorld;
let bookingId: string;
let bookingNo: string;
let sequence = 0;
const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'completion_near'), eq(escalationTickets.status, 'open')));
const at = (date: string) => new Date(`${date}T06:00:00Z`);

/** A turnkey booking whose signed agreement (revision 1) promises 2027-01-15 to 2027-06-30. */
async function signedBooking() {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma (fictional)', phone: '9826000071', source: 'referral', location: 'Bhopal' }), 201);
  const q = ok(
    await go(w.accountant, 'POST', '/api/quotations', {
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
  const state = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}/agreement`));
  const draft = defaultAgreement('premium');
  draft.details.startDate = '2027-01-15';
  draft.details.completionDate = '2027-06-30';
  draft.details.number = 'AGR-FIX-' + ++sequence;
  ok(await go(w.owner, 'PUT', `/api/quotations/${q.id}/agreement`, { revision: 0, basis: state.basis, draft }));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  const accepted = ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
  const b = ok(
    await go(w.owner, 'POST', `/api/leads/${accepted.leadId}/convert`, {
      quotationId: q.id,
      tier: 'premium',
      agreementRevision: 1,
      client: { partyId: w.gstClientId },
      project: { code: 'DATES-' + sequence, name: 'Fictional villa', siteAddress: 'Bhopal', stateCode: '23' },
      bookingDate: today,
    }),
    201,
  );
  const signed = await uploadSignedAgreement(w.app, w.owner, b.id, {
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
  });
  const booked = ok(signed);
  expect(booked.stage).toBe('booked');
  return { id: booked.id as string, bookingNo: booked.bookingNo as string, projectCode: 'DATES-' + sequence };
}

beforeAll(async () => {
  w = await billWorld();
  const b = await signedBooking();
  bookingId = b.id;
  bookingNo = b.bookingNo;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('promised and actual dates on the booking', () => {
  it('dates come from the signed agreement', async () => {
    const d = await bookingDates(w.db, bookingId);
    expect(d).toMatchObject({
      agreementStartOn: '2027-01-15',
      agreementCompletionOn: '2027-06-30',
      revisedCompletionOn: null,
      revisedNote: null,
      watchedCompletionOn: '2027-06-30',
      actualStartOn: null,
      actualCompletionOn: null,
    });
    const detail = ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(detail.dates).toMatchObject({ watchedCompletionOn: '2027-06-30', agreementNo: expect.stringMatching(/^AGR-FIX-/) });
    const list = ok(await go(w.accountant, 'GET', '/api/bookings'));
    expect(list.find((r: { id: string }) => r.id === bookingId).watchedCompletionOn).toBe('2027-06-30');
  });

  it('the rule is in place: manager, then owner, at 0, 168 and 336 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'completion_near'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 168, level3Hours: 336, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('thirty days before, one ticket and no money', async () => {
    await evaluateEscalations(w.db, at('2027-05-30'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, at('2027-05-31'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'booking', entityId: bookingId });
    expect(tickets[0]!.projectId).not.toBeNull();
    expect(tickets[0]!.title).toBe(`Promised completion 30 Jun 2027: ${bookingNo}, DATES-1. Not recorded as finished.`);
    expect(tickets[0]!.title).not.toContain('₹');
    expect(tickets[0]!.since.toISOString()).toBe('2027-05-30T18:30:00.000Z');
  });

  it('revised date needs a note', async () => {
    fails(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/dates`, { revisedCompletionOn: '2027-07-31' }), 422, 'REVISED_DATE_NEEDS_NOTE');
    fails(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/dates`, { revisedCompletionOn: '2027-07-31', revisedNote: 'late' }), 422, 'REVISED_DATE_NEEDS_NOTE');
  });

  it('revised date moves the ticket', async () => {
    const d = ok(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/dates`, { revisedCompletionOn: '2027-07-31', revisedNote: 'Client added a terrace room (fictional)' }));
    expect(d).toMatchObject({ revisedCompletionOn: '2027-07-31', revisedNote: 'Client added a terrace room (fictional)', watchedCompletionOn: '2027-07-31', agreementCompletionOn: '2027-06-30' });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, bookingId), eq(auditLog.action, 'dates')));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.before).toMatchObject({ revisedCompletionOn: null });
    expect(audits[0]!.after).toMatchObject({ revisedCompletionOn: '2027-07-31' });
    await evaluateEscalations(w.db, at('2027-06-01'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, at('2027-07-01'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.title).toContain('Promised completion 31 Jul 2027');
  });

  it('actual completion resolves it', async () => {
    fails(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/dates`, { actualCompletionOn: addDays(today, 1) }), 422, 'DATE_IN_FUTURE');
    const d = ok(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/dates`, { actualStartOn: today, actualCompletionOn: today }));
    expect(d).toMatchObject({ actualStartOn: today, actualCompletionOn: today, revisedCompletionOn: '2027-07-31' });
    await evaluateEscalations(w.db, at('2027-07-02'));
    expect(await open()).toHaveLength(0);
  });

  it('supervisor cannot change the dates', async () => {
    fails(await go(w.supervisor, 'PUT', `/api/bookings/${bookingId}/dates`, { actualStartOn: today }), 403, 'FORBIDDEN');
  });
});
