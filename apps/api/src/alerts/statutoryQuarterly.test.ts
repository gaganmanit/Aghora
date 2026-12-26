import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';

// Pass 9, 4.5 (research D1): the quarterly TDS statement (26Q) and QRMP GST on the due list.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const ticket = (entityId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'statutory_due'), eq(escalationTickets.entityId, entityId)));

beforeAll(async () => {
  // The clock is 29 Jan 2027, 11:30 IST: the Q3 statement is due on the 31st.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-29T06:00:00Z') });
  w = await voucherWorld();
  await setSetting(w.db, 'compliance.start_period', '2026-12');
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

describe('quarterly due dates', () => {
  it('26Q ticket opens and a filing resolves it', async () => {
    const due = ok(await go(w.accountant, 'GET', '/api/compliance/due?from=2026-12&to=2026-12'));
    expect(due).toContainEqual({ kind: 'tds_return', period: '2026-Q3', dueOn: '2027-01-31', filed: null });

    await evaluateEscalations(w.db, new Date('2027-01-29T06:00:00Z'));
    const [open] = await ticket('tds_return:2026-Q3');
    expect(open).toMatchObject({ status: 'open', projectId: null, entityType: 'compliance_due' });
    expect(open!.title).toBe('TDS statement (26Q / 140) for Oct to Dec 2026 (Q3) due 31 Jan 2027, not marked filed');

    const filed = ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'tds_return', period: '2026-Q3', filedOn: '2027-01-29', reference: 'TOKEN-0012345' }), 201);
    expect(filed).toMatchObject({ kind: 'tds_return', period: '2026-Q3', reference: 'TOKEN-0012345' });
    const after = ok(await go(w.accountant, 'GET', '/api/compliance/due?from=2026-12&to=2026-12'));
    expect(after.find((d: { kind: string }) => d.kind === 'tds_return').filed).toMatchObject({ reference: 'TOKEN-0012345' });

    await evaluateEscalations(w.db, new Date('2027-01-29T07:00:00Z'));
    const [resolved] = await ticket('tds_return:2026-Q3');
    expect(resolved!.status).not.toBe('open');
  });

  it('QRMP from Settings: IFF in the first months, the quarter on the days entered', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/gst.filing_frequency', { value: 'quarterly' }));
    let due = ok(await go(w.accountant, 'GET', '/api/compliance/due?from=2026-12&to=2026-12'));
    expect(due).toContainEqual({ kind: 'gstr1', period: '2026-Q3', dueOn: null, note: 'Enter the quarterly days in Settings', filed: null });
    // A quarterly return with no day entered raises no ticket: there is no date to count from.
    await evaluateEscalations(w.db, new Date('2027-01-29T08:00:00Z'));
    expect(await ticket('gstr1:2026-Q3')).toEqual([]);

    ok(await go(w.owner, 'PUT', '/api/settings/gst.qrmp_days', { value: { gstr1: 13, gstr3b: 22 } }));
    due = ok(await go(w.accountant, 'GET', '/api/compliance/due?from=2026-12&to=2027-01'));
    expect(due).toContainEqual({ kind: 'gstr3b', period: '2026-Q3', dueOn: '2027-01-22', filed: null });
    expect(due).toContainEqual({ kind: 'iff', period: '2027-01', dueOn: '2027-02-13', filed: null });
    expect(due.some((d: { kind: string; period: string }) => d.kind === 'gstr1' && d.period === '2026-12')).toBe(false);
    ok(await go(w.owner, 'PUT', '/api/settings/gst.qrmp_days', { value: { gstr1: 40, gstr3b: 22 } }), 400);
  });

  it('the Month close tax dates follow the same list', async () => {
    const close = ok(await go(w.accountant, 'GET', '/api/dashboard/month-close?month=2026-12'));
    const kinds = close.taxDates.map((t: { kind: string; period: string }) => `${t.kind}:${t.period}`);
    expect(kinds).toEqual(expect.arrayContaining(['tds_deposit:2026-12', 'gstr1:2026-Q3', 'gstr3b:2026-Q3', 'tds_return:2026-Q3']));
  });
});
