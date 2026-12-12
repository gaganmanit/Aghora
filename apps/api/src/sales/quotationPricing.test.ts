import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { settings } from '../db/schema/masters.js';
import { quotations, quoteTiers } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { addDays } from './common.js';

let w: BillWorld;
let leadId: string;
let originalTiers: typeof quoteTiers.$inferSelect[];
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const result = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const basis = (gstBps: number, tiers: Array<{ tier: string; label: string; tagline: string | null; ratePaise?: number; listRatePaise?: number; specs: unknown[] }>) => ({
  gstBps, tiers: tiers.map(t => ({ tier: t.tier, label: t.label, tagline: t.tagline, listRatePaise: t.listRatePaise ?? t.ratePaise, specs: t.specs })),
});
const input = () => ({ leadId, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '2200' }], tiers: originalTiers.map(t => ({ tier: t.tier, ratePaise: t.ratePaise })), stages: DEFAULT_PAYMENT_STAGES, notes: 'Keep these original notes' });
const make = async () => result(await go(w.accountant, 'POST', '/api/quotations', input()), 201);
const get = async (id: string) => result(await go(w.accountant, 'GET', `/api/quotations/${id}`));
const auditCount = async (id: string) => (await w.db.select({ id: auditLog.id }).from(auditLog).where(eq(auditLog.entityId, id))).length;
async function changeGst() { result(await go(w.owner, 'PUT', '/api/settings/sales.gst_bps', { value: 1200 })); }
async function changeSmart(patch: object) {
  const smart = originalTiers.find(t => t.tier === 'smart')!;
  result(await go(w.owner, 'PUT', '/api/quote-tiers/smart', { ratePaise: smart.ratePaise, tagline: smart.tagline, specs: smart.specs, ...patch }));
}
beforeAll(async () => {
  w = await billWorld();
  originalTiers = await w.db.select().from(quoteTiers);
  leadId = result(await go(w.accountant, 'POST', '/api/leads', { name: 'Fictional pricing review customer', phone: '9899000012', source: 'walk_in' }), 201).id;
});
afterAll(async () => { await w?.ctx.close(); });
beforeEach(async () => {
  await w.db.update(settings).set({ value: 1800 }).where(eq(settings.key, 'sales.gst_bps'));
  for (const tier of originalTiers) await w.db.update(quoteTiers).set({ ratePaise: tier.ratePaise, tagline: tier.tagline, specs: tier.specs }).where(eq(quoteTiers.tier, tier.tier));
});

describe('Quotation pricing review', () => {
  it('refuses a notes-only legacy save after GST changes without replacing stored amounts or audit', async () => {
    const q = await make(); const count = await auditCount(q.id);
    expect(q.tiers.find((t: {tier:string}) => t.tier === 'smart').totalPaise).toBe(402_380_000);
    await changeGst();
    expect(result(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Attempt from old tab' }), 409).code).toBe('QUOTE_PRICING_CHANGED');
    expect(await get(q.id)).toMatchObject({ notes: q.notes, gstBps: 1800, tiers: q.tiers, updatedAt: q.updatedAt });
    expect(await auditCount(q.id)).toBe(count);
  });
  it.each([
    ['GST', async () => changeGst()],
    ['list rate', async () => changeSmart({ ratePaise: 165_000 })],
    ['specification', async () => changeSmart({ specs: [{ label: 'Cement', value: 'Revised specification' }] })],
  ])('refuses unseen %s changes at submission and keeps the draft untouched', async (_kind, change) => {
    const q = await make(); const count = await auditCount(q.id); await change();
    expect(result(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}), 409).code).toBe('QUOTE_PRICING_CHANGED');
    expect(await get(q.id)).toMatchObject({ status: 'draft', gstBps: q.gstBps, tiers: q.tiers, notes: q.notes, updatedAt: q.updatedAt, history: [] });
    expect(await auditCount(q.id)).toBe(count);
  });
  it('refuses a stale new form and permits explicitly reviewed current pricing', async () => {
    const oldBasis = basis(1800, originalTiers); await changeGst();
    const before = await w.db.select({ id: quotations.id }).from(quotations);
    expect(result(await go(w.accountant, 'POST', '/api/quotations', { ...input(), pricingBasis: oldBasis }), 409).code).toBe('QUOTE_PRICING_CHANGED');
    expect(await w.db.select({ id: quotations.id }).from(quotations)).toHaveLength(before.length);
    const q = result(await go(w.accountant, 'POST', '/api/quotations', { ...input(), pricingBasis: basis(1200, originalTiers) }), 201);
    expect(q.tiers.find((t: {tier:string})=>t.tier === 'smart').totalPaise).toBe(381_920_000);
  });
  it('saves reviewed current pricing while preserving entered rates and scope, then submits', async () => {
    const q = await make(); await changeGst(); await changeSmart({ ratePaise: 165_000, specs: [{ label: 'Cement', value: 'Reviewed specification' }] });
    const current = result(await go(w.accountant, 'GET', '/api/quote-tiers'));
    const saved = result(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes: 'Reviewed new basis', pricingBasis: basis(1200, current), expectedUpdatedAt: q.updatedAt, floors: [{name:'Ground floor', areaSqft:'2200'}] }));
    expect(saved).toMatchObject({ gstBps: 1200, notes: 'Reviewed new basis', builtUpSqft: '2200.000', stages: q.stages });
    expect(saved.tiers.find((t: {tier:string})=>t.tier === 'smart')).toMatchObject({ ratePaise: 155_000, listRatePaise: 165_000, totalPaise: 381_920_000, specs: [{ label:'Cement', value:'Reviewed specification' }] });
    expect(result(await go(w.accountant,'POST',`/api/quotations/${q.id}/submit`,{}))).toMatchObject({status:'submitted',gstBps:1200});
  });
  it('refuses the second editor save from the same observed draft and preserves the first', async () => {
    const q = await make();
    const patches = ['First office note', 'Other office note'].map(notes => go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { notes, expectedUpdatedAt:q.updatedAt, pricingBasis:basis(q.gstBps,q.tiers) }));
    const results = await Promise.all(patches);
    expect(results.map(r=>r.statusCode).sort()).toEqual([200,409]);
    const winner = results.find(r=>r.statusCode===200)!.json(); const loser = results.find(r=>r.statusCode===409)!.json();
    expect(loser.code).toBe('QUOTE_DRAFT_CHANGED');
    expect(await get(q.id)).toMatchObject({ notes:winner.notes,updatedAt:winner.updatedAt });
    expect(winner.updatedAt).not.toBe(q.updatedAt);
  });
  it('waits for a concurrent master update and refuses the newly stale submission', async () => {
    const q = await make();
    let unlock!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const release = new Promise<void>(resolve => { unlock = resolve; });
    const changing = w.db.transaction(async tx => {
      await tx.update(quoteTiers).set({ ratePaise: 165_000 }).where(eq(quoteTiers.tier, 'smart'));
      await tx.update(settings).set({ value: 1200 }).where(eq(settings.key, 'sales.gst_bps'));
      locked();
      await release;
    });
    await ready;
    const submitting = Promise.resolve(go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    try {
      const until = Date.now() + 2_000;
      let waiting = false;
      while (Date.now() < until) {
        const state = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%quote_tiers%') as waiting`);
        if (state.rows[0]!.waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'Submission waits for the master change instead of approving an unseen basis').toBe(true);
    } finally { unlock(); await changing; }
    expect(result(await submitting, 409).code).toBe('QUOTE_PRICING_CHANGED');
    expect(await get(q.id)).toMatchObject({ status: 'draft', gstBps:1800, tiers:q.tiers });
  });
  it('a revision starts with current list prices and the original quoted rates', async () => {
    const q = await make(); result(await go(w.accountant,'POST',`/api/quotations/${q.id}/submit`,{})); result(await go(w.owner,'POST',`/api/quotations/${q.id}/approve`,{}));
    await changeSmart({ratePaise:165_000}); await changeGst();
    const revision = result(await go(w.accountant,'POST',`/api/quotations/${q.id}/revise`,{}),201);
    expect(revision).toMatchObject({version:2,gstBps:1200,parentId:q.id});
    expect(revision.tiers.find((t:{tier:string})=>t.tier==='smart')).toMatchObject({ratePaise:155_000,listRatePaise:165_000,totalPaise:381_920_000});
    expect((await get(q.id)).tiers).toEqual(q.tiers);
  });
});
