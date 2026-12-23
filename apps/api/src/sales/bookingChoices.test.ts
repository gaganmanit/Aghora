import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { bookings } from '../db/schema/sales.js';
import { billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 9, 2.5 (research B3): the client's choices of tiles, fittings and paint, with the date the
// site needs each and the allowance in the tier; an upgrade becomes a client extra.
let w: BillWorld;
let bookingId: string;
let replyId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return JSON.parse(res.body); };
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
type Choice = { id: string; lineNo: number; name: string; spec: string | null; status: string; neededBy: string | null; allowanceRatePaise: number | null; allowanceUnit: string | null; qty: string | null; upgradePaise: number | null; extraId: string | null };
const choices = async (user: Signed = w.accountant) => ok(await go(user, 'GET', `/api/bookings/${bookingId}/choices`)) as Choice[];
const byName = async (name: string) => (await choices()).find((c) => c.name === name)!;
const tickets = (choiceId: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'choice_due'), eq(escalationTickets.entityId, choiceId)));

async function fileReply(title: string, meta: Record<string, string> = {}) {
  const body = multipart({ meta: JSON.stringify({ title, category: 'client', partyId: w.gstClientId, ...meta }) }, { filename: 'reply.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  return ok(await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload }), 201).id as string;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T05:00:00Z') });
  w = await billWorld();
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId, tier: 'essential',
    bookingDate: '2027-01-02', agreementDate: '2027-01-02', agreementValuePaise: 261_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
  replyId = await fileReply('Fictional client reply: Kajaria 2x2 at ₹60');
}, 60_000);
afterAll(async () => { vi.useRealTimers(); await w?.ctx.close(); });

describe('client choices', () => {
  it("start copies the tier's lines once", async () => {
    ok(await go(w.supervisor, 'POST', `/api/bookings/${bookingId}/choices/start`, {}), 403);
    const started = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/choices/start`, {}), 201) as Choice[];
    expect(started.map((c) => c.name)).toEqual(['Flooring tiles', 'Sanitary and CP fittings', 'Electrical', 'Paint', 'Doors and windows']);
    expect(started.map((c) => c.lineNo)).toEqual([1, 2, 3, 4, 5]);
    expect(started[0]).toMatchObject({ spec: 'Vitrified tiles, allowance ₹45 per sq ft', status: 'open', allowanceRatePaise: 4500, allowanceUnit: 'sq ft', qty: null });
    expect(started[3]).toMatchObject({ spec: expect.stringContaining('tractor emulsion'), allowanceRatePaise: null });
    expect(ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/choices/start`, {}), 409).code).toBe('CHOICES_STARTED');
    expect(await choices()).toHaveLength(5);
    ok(await go(w.supervisor, 'GET', `/api/bookings/${bookingId}/choices`), 403);
  });

  it('an open choice is edited: needed by, allowance and quantity', async () => {
    const flooring = await byName('Flooring tiles');
    const saved = ok(await go(w.accountant, 'PUT', `/api/booking-choices/${flooring.id}`, { name: 'Flooring tiles', neededBy: '2027-02-10', allowanceRatePaise: 4500, allowanceUnit: 'sq ft', qty: '1800' })) as Choice;
    expect(saved).toMatchObject({ neededBy: '2027-02-10', qty: '1800.000', upgradePaise: null });
    expect(ok(await go(w.accountant, 'PUT', `/api/booking-choices/${flooring.id}`, { name: '', neededBy: null }), 400)).toBeTruthy();
  });

  it('a choice needs the filed reply', async () => {
    const flooring = await byName('Flooring tiles');
    const refused = ok(await go(w.accountant, 'POST', `/api/booking-choices/${flooring.id}/choose`, { choice: 'Kajaria 2x2 ft vitrified, ivory', chosenRatePaise: 6000, replyDocumentId: randomUUID() }), 422);
    expect(refused).toEqual({ code: 'CHOICE_NEEDS_REPLY', message: "File the client's WhatsApp reply in Documents first, then choose it here." });
    // A document of another party is not the client's reply.
    const other = await fileReply('Fictional vendor letter', { partyId: w.mhVendorId, category: 'vendor' });
    expect(ok(await go(w.accountant, 'POST', `/api/booking-choices/${flooring.id}/choose`, { choice: 'Kajaria', chosenRatePaise: 6000, replyDocumentId: other }), 422).code).toBe('CHOICE_NEEDS_REPLY');
    expect((await byName('Flooring tiles')).status).toBe('open');
  });

  it('upgrade over the allowance', async () => {
    const flooring = await byName('Flooring tiles');
    const chosen = ok(await go(w.accountant, 'POST', `/api/booking-choices/${flooring.id}/choose`, { choice: 'Kajaria 2x2 ft vitrified, ivory', chosenRatePaise: 6000, replyDocumentId: replyId })) as Choice;
    expect(chosen).toMatchObject({ status: 'chosen', upgradePaise: 2_700_000 });
    expect(ok(await go(w.accountant, 'PUT', `/api/booking-choices/${flooring.id}`, { name: 'Flooring', neededBy: null }), 409).code).toBe('CHOICE_NOT_OPEN');
    // Add the difference as a client extra: the extra form, filled in, links the choice on save.
    const extra = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Flooring tiles upgrade: Kajaria 2x2 ft vitrified, ivory', amountPaise: 2_700_000, choiceId: flooring.id }), 201);
    expect((await byName('Flooring tiles')).extraId).toBe(extra.id);
    expect(ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Flooring again', amountPaise: 2_700_000, choiceId: flooring.id }), 409).code).toBe('CHOICE_EXTRA_LINKED');
    const paint = await byName('Paint');
    expect(ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Paint upgrade', amountPaise: 100_000, choiceId: paint.id }), 409).code).toBe('CHOICE_NOT_CHOSEN');
  });

  it('a choice within the allowance has no upgrade', async () => {
    const sanitary = await byName('Sanitary and CP fittings');
    ok(await go(w.accountant, 'PUT', `/api/booking-choices/${sanitary.id}`, { name: 'Sanitary and CP fittings', neededBy: null, allowanceRatePaise: 2_500_000, allowanceUnit: 'set', qty: '2' }));
    const chosen = ok(await go(w.accountant, 'POST', `/api/booking-choices/${sanitary.id}/choose`, { choice: 'Hindware Italian set', chosenRatePaise: 2_000_000, replyDocumentId: replyId })) as Choice;
    expect(chosen.upgradePaise).toBe(0);
  });

  it('due choice escalates with the project and no money', async () => {
    const rules = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'choice_due'));
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ level1Role: 'manager', level2Role: 'owner', active: true });
    const paint = await byName('Paint');
    ok(await go(w.accountant, 'PUT', `/api/booking-choices/${paint.id}`, { name: 'Paint', neededBy: '2027-02-10', allowanceRatePaise: null, allowanceUnit: null, qty: null }));
    await evaluateEscalations(w.db, new Date('2027-02-04T05:00:00Z'));
    expect(await tickets(paint.id)).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2027-02-05T05:00:00Z'));
    const opened = await tickets(paint.id);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ status: 'open', projectId: w.projectId, title: 'Client choice needed by 10 Feb 2027: Paint', link: `/bookings/${bookingId}` });
    const seen = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, paint.id), ticketVisibility(w.supervisor.id)));
    expect(seen).toHaveLength(1);
    const summary = ok(await go(w.supervisor, 'GET', '/api/alerts/summary-text'));
    expect(summary.text).not.toBe('Nothing needs attention today.');
    expect(summary.text).not.toContain('₹');
    // Withdrawing it resolves the ticket.
    expect(ok(await go(w.accountant, 'POST', `/api/booking-choices/${paint.id}/withdraw`, { reason: 'x' }), 400)).toBeTruthy();
    expect((ok(await go(w.accountant, 'POST', `/api/booking-choices/${paint.id}/withdraw`, { reason: 'Client paints it himself' })) as Choice).status).toBe('withdrawn');
    await evaluateEscalations(w.db, new Date('2027-02-05T06:00:00Z'));
    expect((await tickets(paint.id))[0]!.status).toBe('resolved');
  });
});
