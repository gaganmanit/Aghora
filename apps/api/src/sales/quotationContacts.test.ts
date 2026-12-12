import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { settings } from '../db/schema/masters.js';
import { leadActivities, leads, quotations, quoteTiers } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { addDays } from './common.js';

let w: BillWorld;
let leadId: string;
let tiers: typeof quoteTiers.$inferSelect[];
const today = todayIst();
const client = { name: 'Fictional issued customer', phone: '9899000071', email: 'original@example.com', location: 'Original fictional site' };
const company = { companyName: 'Fictional original contractor', companyAddress: 'Original fictional office', companyGstin: '23ABCDE1234F1Z5' };
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const result = (response: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(response.statusCode, response.body).toBe(status);
  return response.json();
};
const input = () => ({ leadId, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }], tiers: tiers.map(t => ({ tier: t.tier, ratePaise: t.ratePaise })), stages: DEFAULT_PAYMENT_STAGES });
const make = async () => result(await go(w.accountant, 'POST', '/api/quotations', input()), 201);
const get = async (id: string) => result(await go(w.accountant, 'GET', `/api/quotations/${id}`));
async function approve(id: string) {
  result(await go(w.accountant, 'POST', `/api/quotations/${id}/submit`, {}));
  return result(await go(w.owner, 'POST', `/api/quotations/${id}/approve`, {}));
}
async function setCompany(value: typeof company) {
  for (const [key, item] of [['company.name', value.companyName], ['company.address', value.companyAddress], ['company.gstin', value.companyGstin]])
    result(await go(w.owner, 'PUT', '/api/settings/' + key, { value: item }));
}
beforeAll(async () => {
  w = await billWorld();
  tiers = await w.db.select().from(quoteTiers);
});
afterAll(async () => { await w?.ctx.close(); });
beforeEach(async () => {
  await setCompany(company);
  leadId = result(await go(w.accountant, 'POST', '/api/leads', { ...client, source: 'walk_in', path: 'turnkey' }), 201).id;
});

describe('Approved quotation contact details', () => {
  it('captures contacts only on approval and leaves operational lead details current', async () => {
    const q = await make();
    expect(q.documentContacts).toBeNull();
    expect(result(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {})).documentContacts).toBeNull();
    const approved = result(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.documentContacts).toEqual({ client, company });
    result(await go(w.accountant, 'PATCH', '/api/leads/' + leadId, { name: 'Fictional current customer', email: 'current@example.com', location: 'Current site' }));
    await setCompany({ ...company, companyName: 'Fictional current contractor', companyAddress: 'Current office' });
    const current = await get(q.id);
    expect(current).toMatchObject({ status: 'posted', docNo: approved.docNo, version: 1, tiers: approved.tiers, documentContacts: { client, company } });
    expect(current.lead).toMatchObject({ name: 'Fictional current customer', email: 'current@example.com', location: 'Current site' });
    const listing = result(await go(w.accountant, 'GET', '/api/quotations?leadId=' + leadId));
    expect(listing[0]).not.toHaveProperty('documentContacts');
  });
  it('preserves a missing customer email and location without using later entries', async () => {
    result(await go(w.accountant, 'PATCH', '/api/leads/' + leadId, { email: null, location: null }));
    const q = await make();
    const approved = await approve(q.id);
    expect(approved.documentContacts).toEqual({ client: { ...client, email: null, location: null }, company });
    result(await go(w.accountant, 'PATCH', '/api/leads/' + leadId, { email: 'later@example.com', location: 'Later site' }));
    expect((await get(q.id)).documentContacts).toEqual(approved.documentContacts);
  });

  it('captures the contacts present at approval after submission', async () => {
    const q = await make();
    result(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    result(await go(w.accountant, 'PATCH', '/api/leads/' + leadId, { name: 'Fictional reviewed customer' }));
    const approved = result(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.documentContacts).toEqual({ client: { ...client, name: 'Fictional reviewed customer' }, company });
  });
  it('starts a revision without the old contacts and captures a fresh set on its approval', async () => {
    const original = await make();
    await approve(original.id);
    result(await go(w.accountant, 'PATCH', '/api/leads/' + leadId, { name: 'Fictional revised customer' }));
    const changedCompany = { ...company, companyAddress: 'Revised fictional office' };
    await setCompany(changedCompany);
    const revision = result(await go(w.accountant, 'POST', `/api/quotations/${original.id}/revise`, {}), 201);
    expect(revision).toMatchObject({ version: 2, parentId: original.id, documentContacts: null });
    const approved = await approve(revision.id);
    expect(approved.documentContacts).toEqual({ client: { ...client, name: 'Fictional revised customer' }, company: changedCompany });
    expect((await get(original.id)).documentContacts).toEqual({ client, company });
  });
  it('leaves legacy versions without a snapshot and does not accept contacts from the client', async () => {
    const q = await make();
    await approve(q.id);
    // Models a quotation approved before this column existed. There is no reliable backfill.
    await w.db.execute(sql`update quotations set document_contacts = null where id = ${q.id}`);
    expect((await get(q.id)).documentContacts).toBeNull();
    const attempted = await go(w.accountant, 'POST', '/api/quotations', { ...input(), documentContacts: { client, company } });
    expect(attempted.statusCode).toBe(400);
    expect((await get(q.id)).documentContacts).toBeNull();
  });
  it.each(['lead', 'company'] as const)('waits for an in-flight %s edit and copies the committed contacts', async (kind) => {
    const q = await make();
    result(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    let unlock!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const editing = w.db.transaction(async tx => {
      if (kind === 'lead') await tx.update(leads).set({ name: 'Fictional concurrent customer' }).where(eq(leads.id, leadId));
      else {
        await tx.update(settings).set({ value: 'Fictional concurrent company' }).where(eq(settings.key, 'company.name'));
        await tx.update(settings).set({ value: 'Concurrent fictional office' }).where(eq(settings.key, 'company.address'));
      }
      locked();
      await release;
    });
    await ready;
    const approving = Promise.resolve(go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    try {
      const table = kind === 'lead' ? '%"leads"%' : '%"settings"%';
      const strength = kind === 'lead' ? '%for no key update%' : '%for share%';
      const deadline = Date.now() + 2_000;
      let waiting = false;
      while (Date.now() < deadline) {
        const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like ${table} and query like ${strength}) as waiting`);
        if (state.rows[0]!.waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'Approval waits for the contact edit to finish').toBe(true);
    } finally { unlock(); await editing; }
    const approved = result(await approving);
    expect(approved.documentContacts).toEqual(kind === 'lead'
      ? { client: { ...client, name: 'Fictional concurrent customer' }, company }
      : { client, company: { ...company, companyName: 'Fictional concurrent company', companyAddress: 'Concurrent fictional office' } });
  });

  it.each(['send', 'accept', 'revise'] as const)('finishes %s while a stale approval competes for the same lead and quotation', async action => {
    const q = await make();
    const approved = await approve(q.id);
    // A test-only trigger pauses the first request after it has locked its quotation.
    // The second request must wait in the same lock order instead of blocking that first request.
    await w.db.execute(sql`create function test_gate_quotation_activity() returns trigger language plpgsql as $$
      begin
        if NEW.kind = 'quote' and (NEW.body like '%sent to the client' or NEW.body like 'Client accepted%' or NEW.body like 'Revision v2%') then
          perform pg_advisory_xact_lock(731295);
        end if;
        return NEW;
      end $$`);
    await w.db.execute(sql`create trigger test_gate_quotation_activity before insert on lead_activities for each row execute function test_gate_quotation_activity()`);
    let unlock!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const gate = w.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(731295)`);
      locked();
      await release;
    });
    await ready;
    const first = Promise.resolve(go(w.accountant, 'POST', `/api/quotations/${q.id}/${action}`, action === 'accept' ? { tier: 'premium' } : {}));
    let duplicate: typeof first | undefined;
    const waitForLock = async (advisory: boolean) => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and (wait_event = 'advisory') = ${advisory}) as waiting`);
        if (state.rows[0]!.waiting) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('The request did not reach the expected database lock');
    };
    try {
      try {
        await waitForLock(true);
        duplicate = Promise.resolve(go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
        await waitForLock(false);
      } finally {
        unlock();
        await gate;
      }
      const response = await first;
      const stale = await duplicate;
      expect(response.statusCode, response.body).toBe(action === 'revise' ? 201 : 200);
      expect(stale?.statusCode, stale?.body).toBe(409);
      expect(stale?.json().code).toBe('INVALID_TRANSITION');
      expect((await get(q.id)).documentContacts).toEqual(approved.documentContacts);
      if (action === 'revise') {
        const revision = response.json();
        expect(revision).toMatchObject({ parentId: q.id, version: 2, status: 'draft', documentContacts: null });
        expect((await get(q.id)).versions).toHaveLength(2);
      }
    } finally {
      await Promise.allSettled([first, duplicate]);
      await w.db.execute(sql`drop trigger test_gate_quotation_activity on lead_activities`);
      await w.db.execute(sql`drop function test_gate_quotation_activity()`);
    }
  });

  it('lets a retained agreement reader finish its lead activity while send waits for the quotation', async () => {
    const q = await make();
    await approve(q.id);
    let resume!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    // Models the quote SHARE lock and lead foreign key used when signed-copy
    // recording appends its activity. This read must not wait behind the sender.
    const reading = w.db.transaction(async tx => {
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, q.id)).for('share');
      locked();
      await release;
      await tx.insert(leadActivities).values({ leadId, kind: 'booking', body: 'Fictional retained agreement activity', by: w.owner.id, refType: 'quotation', refId: q.id });
    });
    const readResult = reading.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }));
    await ready;
    const sending = Promise.resolve(go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    try {
      const deadline = Date.now() + 2_000;
      let waiting = false;
      while (Date.now() < deadline) {
        const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%"quotations"%' and query like '%for update%') as waiting`);
        if (state.rows[0]!.waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'Send reaches the retained quotation read').toBe(true);
    } finally { resume(); }
    const [reader, sent] = await Promise.all([readResult, sending]);
    expect(reader).toEqual({ ok: true });
    expect(sent.statusCode, sent.body).toBe(200);
    expect((await get(q.id)).documentContacts).toEqual({ client, company });
  });

  it('uses the same defaults as the document renderer when company settings are absent', async () => {
    await w.db.delete(settings).where(inArray(settings.key, ['company.name', 'company.address', 'company.gstin']));
    const q = await make();
    const approved = await approve(q.id);
    expect(approved.documentContacts).toEqual({ client, company: { companyName: 'Aghora Buildcon', companyAddress: '', companyGstin: null } });
    for (const [key, value] of [['company.name', company.companyName], ['company.address', company.companyAddress], ['company.gstin', company.companyGstin]])
      await w.db.insert(settings).values({ key: key!, value });
  });
});
