import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const contact = { name: 'Fictional project', phone: '9898000991', source: 'walk_in', path: 'turnkey', budgetPaise: 320_000_000 };
type Lead = { id: string; updatedAt: string };
async function create() {
  const r = await call(w.app, w.accountant, 'POST', '/api/leads', contact);
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Lead;
}
const headers = (lead: Lead) => ({ 'if-match': JSON.stringify(lead.updatedAt), 'x-expected-operator-id': w.accountant.id });
const write = (lead: Lead, payload: Record<string, unknown>, h: Record<string, string> = headers(lead)) =>
  w.app.inject({
    url: '/api/leads/' + lead.id + (payload.stage ? '/stage' : ''),
    method: payload.stage ? 'POST' : 'PATCH',
    payload,
    headers: { authorization: 'Bearer ' + w.accountant.token, ...h },
  });
const read = async (lead: Lead) => (await call(w.app, w.accountant, 'GET', '/api/leads/' + lead.id)).json();
const audits = async (lead: Lead) =>
  (await w.db.execute(sql`select count(*)::int n from audit_log where entity_id = ${lead.id}`)).rows[0]?.n;

it('rejects the stale full form without restoring an old contact, owner or budget or auditing an edit', async () => {
  const lead = await create();
  const first = await write(lead, { phone: '9898000992', assignedTo: w.manager.id, budgetPaise: 450_000_000 });
  expect(first.statusCode, first.body).toBe(200);
  const n = await audits(lead);
  const second = await write(lead, { ...contact, notes: 'Older notes', assignedTo: w.accountant.id });
  expect(second.statusCode).toBe(409);
  expect(second.json().code).toBe('LEAD_CHANGED');
  expect(await read(lead)).toMatchObject({ phone: '9898000992', assignedTo: w.manager.id, budgetPaise: 450_000_000, notes: null });
  expect(await audits(lead)).toBe(n);
});

it('serialises simultaneous edits and rejects the loser at the row lock', async () => {
  const lead = await create();
  const responses = await Promise.all(['One', 'Two'].map((notes) => write(lead, { notes })));
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(await read(lead)).toMatchObject({ notes: responses.find((r) => r.statusCode === 200)!.json().notes });
});

it('blocks a stale reopen and permits deliberate review of a lost lead', async () => {
  const lead = await create();
  const lost = await write(lead, { stage: 'lost', reasonCode: 'other', reason: 'Fictional project deferred' });
  expect(lost.statusCode).toBe(200);
  const n = await audits(lead);
  const reopen = await write(lead, { stage: 'contacted' });
  expect(reopen.statusCode).toBe(409);
  expect(await read(lead)).toEqual(lost.json());
  expect(await audits(lead)).toBe(n);
  expect((await write(lost.json(), { stage: 'contacted' })).statusCode).toBe(200);
});

it('advances the lead revision even when the previous value was ahead of the app clock', async () => {
  const lead = await create();
  await w.db.execute(sql`update leads set updated_at=clock_timestamp()+interval '5 minutes' where id=${lead.id}`);
  const ahead = await read(lead);
  const patch = await write(ahead, { notes: 'Agreed to meet' });
  expect(Date.parse(patch.json().updatedAt)).toBeGreaterThan(Date.parse(ahead.updatedAt));
  const stage = await write(patch.json(), { stage: 'contacted' });
  expect(Date.parse(stage.json().updatedAt)).toBeGreaterThan(Date.parse(patch.json().updatedAt));
});

it.each([{ notes: 'A new note' }, { stage: 'lost', reasonCode: 'other', reason: 'Client called' }])(
  'rejects an account change before writing %o',
  async (body) => {
    const lead = await create();
    const r = await write(lead, body, { ...headers(lead), 'x-expected-operator-id': w.manager.id });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('LEAD_OPERATOR_CHANGED');
    expect(await read(lead)).toEqual(lead);
  },
);

it('checks the original operator on a new enquiry before allocating a lead', async () => {
  const r = await w.app.inject({
    url: '/api/leads',
    method: 'POST',
    payload: contact,
    headers: { authorization: 'Bearer ' + w.accountant.token, 'x-expected-operator-id': randomUUID() },
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().code).toBe('LEAD_OPERATOR_CHANGED');
});

it('rejects malformed and incomplete preconditions but keeps earlier clients working', async () => {
  const lead = await create();
  const invalid: Record<string, string>[] = [
    { 'if-match': JSON.stringify(lead.updatedAt) },
    { 'x-expected-operator-id': w.accountant.id },
    { ...headers(lead), 'if-match': lead.updatedAt },
    { ...headers(lead), 'if-match': '"bad"' },
    { ...headers(lead), 'x-expected-operator-id': 'malformed' },
  ];
  for (const h of invalid) {
    expect((await write(lead, { notes: 'No write' }, h)).statusCode).toBe(400);
  }
  expect(await read(lead)).toEqual(lead);
  expect((await write(lead, { notes: 'Previous release' }, {})).statusCode).toBe(200);
});
