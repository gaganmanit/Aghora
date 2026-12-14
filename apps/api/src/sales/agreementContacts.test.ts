import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { defaultAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { quotations, quoteTiers, constructionAgreements } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { assertNegotiatedBooking } from './agreements.js';
import { addDays } from './common.js';
let w: BillWorld;
const today = todayIst(),
  client = { name: 'Fictional approved agreement client', phone: '9899000031', email: null, location: null };
beforeAll(async () => {
  w = await billWorld();
}, 60000);
afterAll(async () => {
  await w?.ctx.close();
});
async function ok(reply: Awaited<ReturnType<typeof call>>, status = 200) {
  expect(reply.statusCode, reply.body).toBe(status);
  return reply.json();
}
async function quote(approved = true) {
  const lead = await ok(await call(w.app, w.accountant, 'POST', '/api/leads', { ...client, source: 'walk_in', path: 'turnkey' }), 201);
  const tiers = await w.db.select().from(quoteTiers);
  const q = await ok(
    await call(w.app, w.accountant, 'POST', '/api/quotations', {
      leadId: lead.id,
      quoteDate: today,
      validUntil: addDays(today, 30),
      floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: tiers.map((t) => ({ tier: t.tier, ratePaise: t.ratePaise })),
      stages: [
        { name: 'Advance', bps: 1000 },
        { name: 'Handover', bps: 9000 },
      ],
    }),
    201,
  );
  if (approved) {
    await ok(await call(w.app, w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    await ok(await call(w.app, w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    await ok(await call(w.app, w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
  }
  return q;
}
const get = (id: string) => call(w.app, w.owner, 'GET', `/api/quotations/${id}/agreement`).then((r) => ok(r));
async function save(id: string, state: { basis: string; revision: number }, draft = defaultAgreement('premium')) {
  return ok(
    await call(w.app, w.owner, 'PUT', `/api/quotations/${id}/agreement`, {
      basis: state.basis,
      revision: state.revision,
      draft,
      expectedOperatorId: w.owner.id,
    }),
  );
}
async function changeContact(q: { leadId: string }) {
  await ok(
    await call(w.app, w.accountant, 'PATCH', '/api/leads/' + q.leadId, {
      name: 'Fictional later CRM contact',
      phone: '9899000032',
      email: 'later@example.com',
      location: 'Later CRM location',
    }),
  );
}
it('keeps the approved exact client and explicit nulls in current agreement, basis and negotiated revisions after CRM edits', async () => {
  const q = await quote(),
    original = await get(q.id),
    draft = defaultAgreement('premium');
  draft.items = [
    { kind: 'upgrade', description: 'Fictional negotiated stone', qty: '2.5', unit: 'sq ft', ratePaise: 10000, allowancePaise: 4000 },
  ];
  const first = await save(q.id, original, draft);
  const before = await w.db.select().from(constructionAgreements).where(eq(constructionAgreements.quotationId, q.id));
  await changeContact(q);
  const issued = await ok(await call(w.app, w.owner, 'GET', '/api/quotations/' + q.id));
  expect(issued.lead.name).toBe('Fictional later CRM contact');
  expect(issued.documentContacts.client).toEqual(client);
  const current = await get(q.id);
  expect(current).toMatchObject({
    basis: first.basis,
    stale: false,
    revision: 1,
    currentQuote: { lead: { id: q.leadId, ...client } },
    quoteSnapshot: { lead: { id: q.leadId, ...client } },
  });
  draft.segments.push({ title: 'Fictional additional service', text: 'Use the separately agreed garden service.' });
  const second = await save(q.id, current, draft);
  expect(second.quoteSnapshot.lead).toEqual({ id: q.leadId, ...client });
  expect(second.revision).toBe(2);
  const historical = await ok(await call(w.app, w.owner, 'GET', `/api/quotations/${q.id}/agreement?revision=1`));
  expect(historical.quoteSnapshot).toEqual(first.quoteSnapshot);
  expect((await w.db.select().from(constructionAgreements).where(eq(constructionAgreements.id, before[0]!.id)))[0]).toEqual(before[0]);
});
it('keeps the reviewed negotiated booking value usable after an operational contact edit without changing money', async () => {
  const q = await quote(),
    state = await get(q.id),
    draft = defaultAgreement('premium');
  draft.items = [{ kind: 'service', description: 'Fictional roof service', qty: '1', unit: 'job', ratePaise: 120000, allowancePaise: 0 }];
  const saved = await save(q.id, state, draft);
  await changeContact(q);
  const value = await w.db.transaction(async (tx) => {
    await tx.select().from(quotations).where(eq(quotations.id, q.id)).for('update');
    return assertNegotiatedBooking(tx, q.id, {
      tier: 'premium',
      agreementRevision: saved.revision,
      agreementValuePaise: saved.history[0].taxablePaise,
    });
  });
  expect(value).toBe(saved.history[0].taxablePaise);
});
it.each(['draft', 'legacy'] as const)('uses current contacts explicitly for a %s quotation with no captured contacts', async (kind) => {
  const q = await quote(kind === 'legacy');
  if (kind === 'legacy') await w.db.update(quotations).set({ documentContacts: null }).where(eq(quotations.id, q.id));
  const first = await get(q.id);
  await save(q.id, first);
  await changeContact(q);
  const current = await get(q.id);
  expect(current.currentQuote.lead).toMatchObject({
    name: 'Fictional later CRM contact',
    email: 'later@example.com',
    location: 'Later CRM location',
  });
  expect(current.basis).not.toBe(first.basis);
  expect(current.stale).toBe(true);
  expect(current.quoteSnapshot.lead).toMatchObject(client);
});
