import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { projects } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { cashHeld, floatGiven } from './siteCash.js';

/** Pass 11, 3.7 (research R4, U11): the site's first cash, and saying when cash runs short. */
let w: BillWorld;
const A: Record<string, string> = {};
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const float = (requestId: string, amountPaise = 1_000_000) => ({ projectId: w.projectId, fromAccountId: A['1110'], amountPaise, date: '2026-12-20', requestId });

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1110', '1160', '5500']) A[code] = (await systemAccount(w.db, code)).id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('site float', () => {
  it('a new site says no cash given yet', async () => {
    const site = ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`));
    expect(site).toMatchObject({ cashHeldPaise: 0, cashShortPaise: 0, floatGiven: false });
  });

  it('a ₹500 spend at ₹0 saves and says cash short', async () => {
    const e = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId: w.projectId, date: '2026-12-19', kind: 'spend', accountId: A['5500'], amountPaise: 50_000, note: 'Diesel' }), 201);
    expect(e).toMatchObject({ status: 'draft', amountPaise: 50_000, cashShortPaise: 50_000 });
    const site = ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`));
    expect(site).toMatchObject({ cashHeldPaise: 0, cashShortPaise: 50_000 });
  });

  it('a supervisor cannot give a float', async () => {
    expect((await go(w.supervisor, 'POST', '/api/site-cash/float', float(randomUUID()))).statusCode).toBe(403);
  });

  it('a retry returns the first voucher', async () => {
    const requestId = randomUUID();
    const v = ok(await go(w.accountant, 'POST', '/api/site-cash/float', float(requestId)), 201);
    expect(v).toMatchObject({ type: 'contra', status: 'draft', narration: 'Site float for P-1', projectId: w.projectId });
    expect(v.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: A['1160'], projectId: w.projectId, debitPaise: 1_000_000 }),
        expect.objectContaining({ accountId: A['1110'], creditPaise: 1_000_000 }),
      ]),
    );
    const again = ok(await go(w.accountant, 'POST', '/api/site-cash/float', float(requestId)), 200);
    expect(again.id).toBe(v.id);
    const changed = await go(w.accountant, 'POST', '/api/site-cash/float', float(requestId, 900_000));
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toEqual({ code: 'SITE_FLOAT_REQUEST_CHANGED', message: CONFLICT_MESSAGES.SITE_FLOAT_REQUEST_CHANGED });
    // The site cash ledger itself cannot be where the float comes from.
    const self = await go(w.accountant, 'POST', '/api/site-cash/float', { ...float(randomUUID()), fromAccountId: A['1160'] });
    expect(self.statusCode).toBe(422);
    (globalThis as { floatId?: string }).floatId = v.id;
  });

  it('the float shows ₹10,000 at the site after posting', async () => {
    const id = (globalThis as { floatId?: string }).floatId!;
    await attachReceipt(w, id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${id}/verify`, {}));
    expect(ok(await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, {})).status).toBe('posted');
    expect(await cashHeld(w.db, w.projectId)).toBe(1_000_000);
    const site = ok(await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/site-cash`));
    // The ₹500 spend still waiting is within the float now.
    expect(site).toMatchObject({ cashHeldPaise: 1_000_000, cashShortPaise: 0, floatGiven: true });
  });

  it('review M-7: a float that was reversed is not a float given', async () => {
    const [site] = await w.db.insert(projects).values({ code: 'P-F7', name: 'Float reversed site (fictional)', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
    const entry = await w.db.transaction((tx) =>
      postEntry(tx, {
        date: '2026-12-20', prefix: 'CV', sourceType: 'imprest_fixture', sourceId: randomUUID(), narration: 'Float to the site (fictional)',
        lines: [{ accountId: A['1160']!, projectId: site!.id, debitPaise: 500_000 }, { accountId: A['1110']!, creditPaise: 500_000 }],
      }, w.owner),
    );
    expect(await floatGiven(w.db, site!.id)).toBe(true);
    await w.db.transaction((tx) => reverseEntry(tx, entry.entryId, { date: '2026-12-21', reason: 'Given to the wrong site' }, w.owner));
    expect(await floatGiven(w.db, site!.id)).toBe(false);
  });
});
