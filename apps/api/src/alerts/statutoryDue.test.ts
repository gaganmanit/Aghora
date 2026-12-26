import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { dueDates } from '@aghora/shared';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';

// Pass 8, 4.6 (research D2): GSTR-1, GSTR-3B and TDS deposit due dates, and a record of each filing.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'statutory_due'), eq(escalationTickets.status, 'open')));

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'compliance.start_period', '2026-11');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('GST and TDS due dates', () => {
  it('the rule is in place: accountant, accountant, owner at 0, 48 and 72 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'statutory_due'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 48, level3Hours: 72, level1Role: 'accountant', level2Role: 'accountant', level3Role: 'owner', active: true });
  });

  it('due dates of a month', () => {
    expect(dueDates('2026-11')).toEqual([
      { kind: 'tds_deposit', period: '2026-11', dueOn: '2026-12-07' },
      { kind: 'gstr1', period: '2026-11', dueOn: '2026-12-11' },
      { kind: 'gstr3b', period: '2026-11', dueOn: '2026-12-20' },
    ]);
  });

  it('March TDS due 30 April', async () => {
    expect(dueDates('2027-03').find((d) => d.kind === 'tds_deposit')!.dueOn).toBe('2027-04-30');
    const list = ok(await go(w.accountant, 'GET', '/api/compliance/due?from=2027-03&to=2027-03'));
    expect(list.find((d: { kind: string }) => d.kind === 'tds_deposit')).toMatchObject({ dueOn: '2027-04-30', filed: null });
  });

  it('GSTR-3B three days before', async () => {
    await evaluateEscalations(w.db, new Date('2026-12-16T06:00:00Z'));
    expect((await open()).map((t) => t.entityId).sort()).toEqual(['gstr1:2026-11', 'tds_deposit:2026-11']);
    await evaluateEscalations(w.db, new Date('2026-12-17T06:00:00Z'));
    const tickets = await open();
    const gstr3b = tickets.find((t) => t.entityId === 'gstr3b:2026-11');
    expect(gstr3b).toMatchObject({ projectId: null, entityType: 'compliance_due' });
    expect(gstr3b!.title).toBe('GSTR-3B for Nov 2026 due 20 Dec 2026, not marked filed');
  });

  it('marking filed resolves', async () => {
    const filed = ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-18', reference: 'AA2311260012345' }), 201);
    expect(filed).toMatchObject({ kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-18', reference: 'AA2311260012345' });
    await evaluateEscalations(w.db, new Date('2026-12-18T06:00:00Z'));
    expect((await open()).map((t) => t.entityId)).not.toContain('gstr3b:2026-11');
    const list = ok(await go(w.manager, 'GET', '/api/compliance/due?from=2026-11&to=2026-11'));
    expect(list.find((d: { kind: string }) => d.kind === 'gstr3b')).toMatchObject({ dueOn: '2026-12-20', filed: { filedOn: '2026-12-18', reference: 'AA2311260012345', filedByName: 'accountant' } });
  });

  it('filed twice', async () => {
    const res = await go(w.owner, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-19', reference: 'AA2311260099999' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ALREADY_FILED');
  });

  it('only the accountant or owner records a filing; a short reference is refused', async () => {
    expect((await go(w.manager, 'POST', '/api/compliance/filings', { kind: 'gstr1', period: '2026-11', filedOn: '2026-12-10', reference: 'ARN-1' })).statusCode).toBe(403);
    expect((await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr1', period: '2026-11', filedOn: '2026-12-10', reference: 'ab' })).statusCode).toBe(400);
    expect((await go(w.supervisor, 'GET', '/api/compliance/due?from=2026-11&to=2026-11')).statusCode).toBe(403);
  });

  it('the owner corrects or removes a wrong ARN, with a reason and an audit row (M-14)', async () => {
    const url = '/api/compliance/filings/gstr3b/2026-11';
    expect((await call(w.app, w.accountant, 'PATCH', url, { filedOn: '2026-12-18', reference: 'AA2311260012346', reason: 'Typo in the ARN' })).statusCode).toBe(403);
    expect((await call(w.app, w.owner, 'PATCH', url, { filedOn: '2026-12-18', reference: 'AA2311260012346' })).statusCode).toBe(400);
    const fixed = ok(await call(w.app, w.owner, 'PATCH', url, { filedOn: '2026-12-18', reference: 'AA2311260012346', reason: 'Typo in the ARN' }));
    expect(fixed).toMatchObject({ kind: 'gstr3b', period: '2026-11', reference: 'AA2311260012346' });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'compliance_filings'), eq(auditLog.entityId, 'gstr3b:2026-11')));
    expect(audits.map((a) => a.action)).toEqual(['create', 'correct']);
    expect(audits[1]!.after).toMatchObject({ reference: 'AA2311260012346', reason: 'Typo in the ARN' });
    expect((await call(w.app, w.accountant, 'POST', `${url}/remove`, { reason: 'Marked for the wrong month' })).statusCode).toBe(403);
    expect((await call(w.app, w.owner, 'POST', `${url}/remove`, { reason: 'Marked for the wrong month' })).statusCode).toBe(200);
    expect((await call(w.app, w.owner, 'POST', `${url}/remove`, { reason: 'Again' })).statusCode).toBe(404);
    const list = ok(await go(w.manager, 'GET', '/api/compliance/due?from=2026-11&to=2026-11'));
    expect(list.find((d: { kind: string }) => d.kind === 'gstr3b').filed).toBeNull();
    // It can be marked filed again.
    ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-11', filedOn: '2026-12-18', reference: 'AA2311260012345' }), 201);
  });

  it('supervisor sees no ticket', async () => {
    const text = ok(await go(w.supervisor, 'GET', '/api/alerts/summary-text')).text as string;
    expect(text).not.toContain('Returns or deposits');
    const notes = ok(await go(w.supervisor, 'GET', '/api/notifications'));
    expect(JSON.stringify(notes)).not.toContain('GSTR');
    const owner = ok(await go(w.accountant, 'GET', '/api/alerts/summary-text')).text as string;
    expect(owner).toContain('Returns or deposits due: 2');
  });
});
