import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { endSetup } from '../test/endSetup.js';

// Pass 9, 4.8 (research AN1, U4): a default dashboard per role, so nobody lands on a design they cannot use.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const effective = async (user: Signed) => (await ok(await go(user, 'GET', '/api/dashboard/design'))).effective as string;

beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 4.13: past Getting started, so the role and company defaults apply.
  await endSetup(w);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a default dashboard per role', () => {
  it('company default the role cannot use falls back', async () => {
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/default', { designId: 'month-close' }));
    expect(await effective(w.supervisor)).toBe('classic');
    expect(await effective(w.accountant)).toBe('month-close');
  });

  it('supervisor gets the role default', async () => {
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/default', { designId: 'supplier-review' }));
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/role-default', { role: 'supervisor', designId: 'site-day' }));
    expect(await effective(w.supervisor)).toBe('site-day');
    expect(await effective(w.manager)).toBe('supplier-review');
    const [audit] = await w.db.select().from(auditLog).where(eq(auditLog.entityId, 'dashboard.role_defaults'));
    expect(audit!.after).toEqual({ value: { supervisor: 'site-day' } });
    // Only the owner sets role defaults.
    expect((await go(w.manager, 'PUT', '/api/dashboard/design/role-default', { role: 'supervisor', designId: 'classic' })).statusCode).toBe(403);
  });

  it('a design not for the role is refused', async () => {
    const res = await go(w.owner, 'PUT', '/api/dashboard/design/role-default', { role: 'supervisor', designId: 'month-close' });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('DESIGN_NOT_FOR_ROLE');
    // A supervisor cannot choose it for themselves either.
    const own = await go(w.supervisor, 'PUT', '/api/dashboard/design', { designId: 'collections' });
    expect(own.statusCode).toBe(422);
    expect(own.json().code).toBe('DESIGN_NOT_FOR_ROLE');
    expect(await effective(w.supervisor)).toBe('site-day');
  });

  it('own choice still wins', async () => {
    await ok(await go(w.supervisor, 'PUT', '/api/dashboard/design', { designId: 'site-quality-handover' }));
    expect(await effective(w.supervisor)).toBe('site-quality-handover');
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/role-default', { role: 'manager', designId: 'month-close' }));
    await ok(await go(w.manager, 'PUT', '/api/dashboard/design', { designId: 'project-performance' }));
    expect(await effective(w.manager)).toBe('project-performance');
    // Clearing the role default goes back to the company default.
    await ok(await go(w.owner, 'PUT', '/api/dashboard/design/role-default', { role: 'supervisor', designId: null }));
    await ok(await go(w.supervisor, 'PUT', '/api/dashboard/design', { designId: null }));
    expect(await effective(w.supervisor)).toBe('classic');
  });
});
