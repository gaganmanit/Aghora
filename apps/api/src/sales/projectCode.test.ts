import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { worksProjectName } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { userProjects } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, PAINT_TILES, refused } from '../works/billFixture.js';
import { addDays } from './common.js';

/** Pass 12, 2.6 (U2, U3, U5): converting a works job. Fictional names. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const next = async (base: string, user: Signed = w.accountant) => ok(await go(user, 'GET', `/api/project-codes/next?base=${encodeURIComponent(base)}`));
let phone = 9826040000;

/** A works quotation for Mrs A. Sharma (painting and tiles), accepted and ready to convert. */
async function accepted() {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma (fictional)', phone: String(++phone), source: 'referral', location: 'Kolar Road, Bhopal' }), 201);
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), siteLocation: 'Kolar Road, Bhopal', lines: PAINT_TILES, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }] }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, {}));
  return { lead, q };
}
const convert = (user: Signed, a: Awaited<ReturnType<typeof accepted>>, code: string, extra: Record<string, unknown> = {}) =>
  go(user, 'POST', `/api/leads/${a.lead.id}/convert`, {
    quotationId: a.q.id,
    client: { partyId: w.clientId },
    project: { code, name: worksProjectName('Mrs A. Sharma (fictional)', ['painting', 'flooring_tiling']), siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
    bookingDate: today,
    ...extra,
  });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('converting a works job (2.6)', () => {
  it('a second job for the same surname gets -2, a third -3', async () => {
    expect(await next('tk-sharma')).toMatchObject({ code: 'TK-SHARMA' });
    await w.db.insert(projects).values({ code: 'TK-SHARMA', name: 'Sharma Residence (fictional)', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    expect((await next('TK-SHARMA')).code).toBe('TK-SHARMA-2');
    await w.db.insert(projects).values({ code: 'TK-SHARMA-2', name: 'Sharma: painting (fictional)', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    expect((await next('TK-SHARMA')).code).toBe('TK-SHARMA-3');
    // A code that only starts the same is not a clash.
    expect((await next('TK-SHARM')).code).toBe('TK-SHARM');
    refused(await go(w.supervisor, 'GET', '/api/project-codes/next?base=TK-SHARMA'), 403, 'FORBIDDEN');
  });

  it('a taken code is refused and the message names the next free one', async () => {
    const a = await accepted();
    const res = refused(await convert(w.accountant, a, 'TK-SHARMA'), 409, 'DUPLICATE_CODE');
    expect(res.message).toBe('Project code TK-SHARMA is taken. TK-SHARMA-3 is free.');
    // Nothing was kept: the same quotation converts with the free code.
    const b = ok(await convert(w.accountant, a, 'TK-SHARMA-3'), 201);
    expect(b.project).toMatchObject({ code: 'TK-SHARMA-3', name: 'Sharma: painting, flooring' });
  });

  it('a works project is named from its trades', () => {
    expect(worksProjectName('Mrs A. Sharma', ['painting', 'flooring_tiling'])).toBe('Sharma: painting, flooring');
    expect(worksProjectName('Mrs A. Sharma (fictional)', ['painting', 'flooring_tiling'])).toBe('Sharma: painting, flooring');
    expect(worksProjectName('Mr R. Verma', ['rcc', 'brickwork', 'plaster', 'painting', 'electrical'])).toBe('Verma: RCC, brickwork, plaster and 2 more');
  });

  it('the owner assigns the supervisor at conversion', async () => {
    const a = await accepted();
    const b = ok(await convert(w.owner, a, 'TK-SHARMA-4', { supervisorUserId: w.supervisor.id }), 201);
    const rows = await w.db.select().from(userProjects).where(and(eq(userProjects.userId, w.supervisor.id), eq(userProjects.projectId, b.projectId)));
    expect(rows).toHaveLength(1);
    // The next conversion offers the same supervisor.
    expect(await next('TK-SHARMA')).toEqual({ code: 'TK-SHARMA-5', usualSupervisorId: w.supervisor.id });
    // Only an active supervisor can be assigned.
    refused(await convert(w.owner, await accepted(), 'TK-SHARMA-5', { supervisorUserId: w.accountant.id }), 422, 'UNKNOWN_REFERENCE');
  });

  it('a manager sending a supervisor gets 403', async () => {
    const a = await accepted();
    refused(await convert(w.manager, a, 'TK-SHARMA-6', { supervisorUserId: w.supervisor.id }), 403, 'FORBIDDEN');
    // Without one, the manager converts as before.
    ok(await convert(w.manager, a, 'TK-SHARMA-6'), 201);
  });
});
