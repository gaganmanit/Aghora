import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { quoteTiers } from '../db/schema/sales.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 2.2: the rate card checked by the owner. */

let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const tiers = async (user: Signed = w.accountant) => ok(await go(user, 'GET', '/api/quote-tiers')) as Array<{ tier: string; checkedBy: string | null; checkedAt: string | null; specs: unknown[]; ratePaise: number; tagline: string | null }>;
const unchecked = async () => (await tiers()).filter((t) => !t.checkedAt).map((t) => t.tier);

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('the rate card checked by the owner (Pass 11, 2.2)', () => {
  it('a fresh install has nothing checked', async () => {
    expect(await unchecked()).toEqual(['essential', 'smart', 'premium']);
  });

  it('a manager cannot check', async () => {
    const res = await go(w.manager, 'POST', '/api/quote-tiers/smart/checked', {});
    expect(res.statusCode).toBe(403);
    expect((await go(w.supervisor, 'POST', '/api/quote-tiers/smart/checked', {})).statusCode).toBe(403);
    expect(await unchecked()).toEqual(['essential', 'smart', 'premium']);
  });

  it('after the owner checks all three, none is unchecked', async () => {
    for (const tier of ['essential', 'smart', 'premium']) {
      const t = ok(await go(w.owner, 'POST', `/api/quote-tiers/${tier}/checked`, {}));
      expect(t).toMatchObject({ tier, checkedBy: w.owner.id });
      expect(t.checkedAt).not.toBeNull();
    }
    expect(await unchecked()).toEqual([]);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'quote_tiers'), eq(auditLog.action, 'checked')));
    expect(audits.map((a) => a.entityId).sort()).toEqual(['essential', 'premium', 'smart']);
  });

  it("an owner's edit keeps it checked", async () => {
    const [before] = await w.db.select().from(quoteTiers).where(eq(quoteTiers.tier, 'smart'));
    const t = (await tiers(w.owner)).find((x) => x.tier === 'smart')!;
    const edited = ok(await go(w.owner, 'PUT', '/api/quote-tiers/smart', { ratePaise: t.ratePaise, tagline: t.tagline, specs: [...t.specs, { label: 'Lift', value: 'Provision only (fictional)' }] }));
    expect(edited.checkedBy).toBe(w.owner.id);
    expect(new Date(edited.checkedAt).getTime()).toBeGreaterThanOrEqual(before!.checkedAt!.getTime());
    expect(await unchecked()).toEqual([]);
  });

  it("anyone else's edit clears the check", async () => {
    // Only the owner holds rates.manage today; the rule is kept for when that changes.
    const { clearsCheck } = await import('./tiers.js');
    expect(clearsCheck('owner')).toBe(false);
    expect(clearsCheck('manager')).toBe(true);
  });
});
