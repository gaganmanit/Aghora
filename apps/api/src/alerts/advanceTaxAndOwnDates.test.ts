import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { escalationTickets } from '../db/schema/alerts.js';
import { complianceOwnDates } from '../db/schema/compliance.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { evaluateEscalations } from './escalations.js';
import { complianceDue } from './statutoryDue.js';

// Pass 10, 4.7 (research D1): advance tax from the CA's estimate, and the firm's own dates.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const advance = async (quarter: string, month: string) => (await complianceDue(w.db, month, month)).find((d) => d.kind === 'advance_tax' && d.period === quarter);

beforeAll(async () => {
  w = await billWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('advance tax and own dates', () => {
  it('no amount until the estimate is typed', async () => {
    expect(await advance('2026-Q3', '2026-12')).toMatchObject({ dueOn: '2026-12-15', amountPaise: null, note: "Enter the CA's estimate in Settings", filed: null });
  });

  it('seventy-five per cent by 15 December', async () => {
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/tax.advance_tax_estimate', { value: { fy: '26-27', paise: 20_000_000 } }));
    expect(await advance('2026-Q3', '2026-12')).toMatchObject({ amountPaise: 15_000_000 });
    expect((await advance('2026-Q3', '2026-12'))?.note).toBeUndefined();
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/tax.advance_tax_estimate', { value: { fy: '26-27', paise: 500_000 } }));
    expect(await advance('2026-Q3', '2026-12')).toMatchObject({ amountPaise: null, note: 'Not needed below ₹10,000' });
    ok(await call(w.app, w.accountant, 'POST', '/api/compliance/filings', { kind: 'advance_tax', period: '2026-Q3', filedOn: '2026-12-14', reference: 'CIN0099887' }), 201);
    expect((await advance('2026-Q3', '2026-12'))?.filed).toMatchObject({ reference: 'CIN0099887' });
    expect((await call(w.app, w.accountant, 'PUT', '/api/settings/tax.advance_tax_estimate', { value: { fy: '26-27', paise: 1 } })).statusCode).toBe(403);
  });

  it('a typed audit date escalates like a statutory due', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/compliance/own-dates', { title: 'Tax audit report', dueOn: '2027-09-30' })).statusCode).toBe(403);
    const d = ok(await call(w.app, w.accountant, 'POST', '/api/compliance/own-dates', { title: 'Tax audit report', dueOn: '2027-09-30', note: 'CA to send the date' }), 201);
    const tickets = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'statutory_due'), eq(escalationTickets.entityType, 'compliance_own_date'), eq(escalationTickets.status, 'open')));
    await evaluateEscalations(w.db, new Date('2027-09-30T12:00:00+05:30'));
    expect(await tickets()).toHaveLength(0);
    await evaluateEscalations(w.db, new Date('2027-10-01T09:00:00+05:30'));
    const [t] = await tickets();
    expect(t).toMatchObject({ entityId: d.id, projectId: null, link: '/escalations#own-dates', title: 'Tax audit report due 30 Sep 2027, not marked done' });
    expect(t!.since.toISOString()).toBe(new Date('2027-10-01T00:00:00+05:30').toISOString());
    const list = ok(await call(w.app, w.accountant, 'GET', '/api/compliance/own-dates'));
    expect(list).toEqual([expect.objectContaining({ id: d.id, title: 'Tax audit report', dueOn: '2027-09-30', doneOn: null })]);
  });

  it('done needs a note', async () => {
    const [d] = await w.db.select().from(complianceOwnDates);
    const bad = await call(w.app, w.accountant, 'POST', `/api/compliance/own-dates/${d!.id}/done`, { doneOn: '2026-12-20' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ code: 'OWN_DATE_NEEDS_NOTE', message: ERROR_MESSAGES.OWN_DATE_NEEDS_NOTE });
    const done = ok(await call(w.app, w.accountant, 'POST', `/api/compliance/own-dates/${d!.id}/done`, { doneOn: '2026-12-20', note: 'Filed by the CA, acknowledgement in Documents' }));
    expect(done).toMatchObject({ doneOn: '2026-12-20', doneNote: 'Filed by the CA, acknowledgement in Documents' });
    await evaluateEscalations(w.db, new Date('2027-10-02T09:00:00+05:30'));
    const open = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityType, 'compliance_own_date'), eq(escalationTickets.status, 'open')));
    expect(open).toHaveLength(0);
  });

  it('migration 0111 runs twice', async () => {
    const migration = readFileSync(join(MIGRATIONS_DIR, '0111_tds_certificates_and_own_dates.sql'), 'utf8');
    for (let i = 0; i < 2; i++) {
      await w.db.transaction(async (tx) => {
        for (const s of migration.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
      });
    }
    const bad = await w.db.execute(sql`insert into compliance_filings (kind, period, filed_on, reference, filed_by) values ('gst9', '2026-Q3', '2026-12-01', 'X-123', ${w.owner.id})`).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(Error);
    expect(await w.db.select().from(complianceOwnDates)).toHaveLength(1);
  });
});

describe('advance tax on the escalation list', () => {
  it('escalates only once the estimate gives an amount', async () => {
    const ticket = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, 'advance_tax:2026-Q4'), eq(escalationTickets.status, 'open')));
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/compliance.start_period', { value: '2027-03' }));
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/tax.advance_tax_estimate', { value: null }));
    await evaluateEscalations(w.db, new Date('2027-03-13T09:00:00+05:30'));
    expect(await ticket()).toHaveLength(0);
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/tax.advance_tax_estimate', { value: { fy: '26-27', paise: 20_000_000 } }));
    await evaluateEscalations(w.db, new Date('2027-03-13T10:00:00+05:30'));
    const [t] = await ticket();
    expect(t?.title).toBe('Advance tax for Jan to Mar 2027 (Q4) due 15 Mar 2027, not marked paid');
  });
});
