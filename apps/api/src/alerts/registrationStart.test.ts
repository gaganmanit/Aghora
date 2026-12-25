import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { escalationTickets } from '../db/schema/alerts.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { setSetting } from '../masters/settings.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';
import { trackingStarts } from './statutoryDue.js';

// Pass 11, 4.10 (research A4): tax dates are watched from the registration dates, not only from the upgrade.
let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
interface Due {
  kind: string;
  period: string;
  dueOn: string | null;
  filed: unknown;
  notRecorded?: boolean;
  amountPaise?: number | null;
}
const NOW = new Date('2026-12-25T06:00:00Z');

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});
beforeEach(async () => {
  await w.db.delete(complianceFilings);
  await setSetting(w.db, 'compliance.start_period', '2026-12');
  await setSetting(w.db, 'company.gst_registered_on', null);
  await setSetting(w.db, 'company.tan_allotted_on', null);
});

describe('tax dates from the registration dates', () => {
  it('registered on 10 October lists October and November as not recorded', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/company.gst_registered_on', { value: '2026-10-10' }));
    expect(await trackingStarts(w.db, '2026-12-25')).toEqual({ gst: '2026-10', tds: '2026-12', other: '2026-12' });
    const due: Due[] = ok(await go(w.accountant, 'GET', '/api/compliance/due'));
    for (const kind of ['gstr1', 'gstr3b'])
      for (const period of ['2026-10', '2026-11']) {
        const item = due.find((d) => d.kind === kind && d.period === period);
        expect(item, `${kind} ${period}`).toMatchObject({ filed: null, notRecorded: true });
        expect(item!.amountPaise ?? null).toBeNull();
      }
    // TDS has no TAN date: it starts at the upgrade month as before.
    expect(due.filter((d) => d.kind.startsWith('tds'))).toEqual([]);
    expect(JSON.stringify(due)).not.toContain('₹');

    // The tickets are raised for those months too: a nil return still has to be filed.
    await evaluateEscalations(w.db, NOW);
    const tickets = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'statutory_due'), eq(escalationTickets.status, 'open')));
    expect(tickets.map((t) => t.entityId)).toEqual(expect.arrayContaining(['gstr1:2026-10', 'gstr3b:2026-10', 'gstr1:2026-11', 'gstr3b:2026-11']));
  });

  it('recording a filing clears the month', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/company.gst_registered_on', { value: '2026-10-10' }));
    ok(await go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period: '2026-10', filedOn: '2026-11-18', reference: 'filed outside the ERP AA231026' }), 201);
    const due: Due[] = ok(await go(w.accountant, 'GET', '/api/compliance/due'));
    const oct = due.find((d) => d.kind === 'gstr3b' && d.period === '2026-10')!;
    expect(oct.filed).toMatchObject({ reference: 'filed outside the ERP AA231026' });
    expect(oct.notRecorded).toBeUndefined();
    expect(due.find((d) => d.kind === 'gstr1' && d.period === '2026-10')).toMatchObject({ notRecorded: true });
  });

  it('the TAN date starts the TDS dates', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/company.tan_allotted_on', { value: '2026-11-05' }));
    expect(await trackingStarts(w.db, '2026-12-25')).toEqual({ gst: '2026-12', tds: '2026-11', other: '2026-12' });
    const due: Due[] = ok(await go(w.accountant, 'GET', '/api/compliance/due'));
    expect(due.find((d) => d.kind === 'tds_deposit' && d.period === '2026-11')).toMatchObject({ filed: null, notRecorded: true, dueOn: '2026-12-07' });
    expect(due.find((d) => d.kind === 'tds_deposit' && d.period === '2026-10')).toBeUndefined();
    // GST has no registration date: nothing before the upgrade month.
    expect(due.filter((d) => d.kind === 'gstr1' || d.kind === 'gstr3b')).toEqual([]);
  });

  it('a date after the upgrade month changes nothing, and a missing setting leaves the start as today', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/company.gst_registered_on', { value: '2027-01-02' }));
    expect(await trackingStarts(w.db, '2026-12-25')).toEqual({ gst: '2026-12', tds: '2026-12', other: '2026-12' });
    await setSetting(w.db, 'compliance.start_period', null);
    expect(await trackingStarts(w.db, '2026-12-25')).toEqual({ gst: '2026-12', tds: '2026-12', other: '2026-12' });
    const bad = await go(w.owner, 'PUT', '/api/settings/company.tan_allotted_on', { value: '2026-13-01' });
    expect(bad.statusCode).toBe(400);
  });

  it('a supervisor cannot set the dates', async () => {
    const res = await go(w.supervisor, 'PUT', '/api/settings/company.gst_registered_on', { value: '2026-10-10' });
    expect(res.statusCode).toBe(403);
  });
});
