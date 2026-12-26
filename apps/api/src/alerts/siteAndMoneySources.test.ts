import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { dailyReports } from '../db/schema/site.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';
import { evaluateEscalations } from './escalations.js';

let w: BillWorld;
let labourId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const post = (user: Signed, path: string, body: object = {}) => call(w.app, user, 'POST', path, body);
const open = (source: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.status, 'open')));
const all = (source: string, entityId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.entityId, entityId)));

beforeAll(async () => {
  w = await billWorld();
  [{ id: labourId }] = await w.db.insert(parties).values({ type: 'labour', name: 'Fictional mason' }).returning({ id: parties.id }) as [{ id: string }];
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

describe('No daily report by 7 pm', () => {
  const entity = () => `${w.projectId}:2026-12-22`;

  it('no report by 19:00 IST opens a ticket', async () => {
    await w.db.insert(attendance).values({ projectId: w.projectId, partyId: labourId, date: '2026-12-22', status: 'P', markedBy: w.supervisor.id });
    await evaluateEscalations(w.db, new Date('2026-12-22T13:29:00Z'));
    expect(await open('dpr_missing')).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-12-22T13:31:00Z'));
    expect(await open('dpr_missing')).toEqual([
      expect.objectContaining({ entityId: entity(), level: 1, projectId: w.projectId, title: 'No daily report by 7 pm: P-1 Verma House, 22 Dec 2026' }),
    ]);
  });

  it('submitting the report resolves it', async () => {
    await w.db.insert(dailyReports).values({ projectId: w.projectId, reportDate: '2026-12-22', weather: 'clear', status: 'submitted', docNo: 'DPR/TEST/1', submittedAt: new Date(), createdBy: w.supervisor.id });
    await evaluateEscalations(w.db, new Date('2026-12-22T14:00:00Z'));
    expect(await all('dpr_missing', entity())).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });

  it('no attendance and no open work order means no ticket', async () => {
    await evaluateEscalations(w.db, new Date('2026-12-22T15:00:00Z'));
    expect((await open('dpr_missing')).filter((t) => t.projectId === w.otherProjectId)).toEqual([]);
  });

  it('a draft report does not count as sent', async () => {
    const [p] = await w.db.insert(projects).values({ code: 'P-DRAFT', name: 'Fictional draft site', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
    await w.db.insert(attendance).values({ projectId: p!.id, partyId: (await w.db.insert(parties).values({ type: 'labour', name: 'Fictional helper' }).returning({ id: parties.id }))[0]!.id, date: '2026-12-22', status: 'H', markedBy: w.owner.id });
    await w.db.insert(dailyReports).values({ projectId: p!.id, reportDate: '2026-12-22', weather: 'clear', createdBy: w.owner.id });
    await evaluateEscalations(w.db, new Date('2026-12-22T15:00:00Z'));
    expect(await all('dpr_missing', `${p!.id}:2026-12-22`)).toEqual([expect.objectContaining({ status: 'open' })]);
  });
});

describe('Client demand past due', () => {
  it('demand due 10 Dec unpaid opens a ticket; full receipt resolves it', async () => {
    const [dev] = await w.db.insert(projects).values({ code: 'DEV-1', name: 'Fictional towers', type: 'development', reraNo: 'P-BPL-26-0099', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
    const unit = ok(await post(w.owner, '/api/units', { projectId: dev!.id, unitNo: 'DUE-1', unitType: '2BHK', areaSqft: '1000', ratePaise: 10_000 }), 201);
    const b = ok(await post(w.accountant, '/api/bookings', {
      unitId: unit.id, client: { partyId: w.clientId }, bookingDate: '2026-12-01', agreementValuePaise: 10_000_000, gstBps: 500, stages: [{ name: 'Plinth', bps: 10000 }],
    }), 201);
    const { invoiceId } = ok(await post(w.accountant, `/api/bookings/${b.id}/stages/${b.stages[0].id}/demand`, { invoiceDate: '2026-12-01', dueDate: '2026-12-10', earlyReason: 'Fictional booking stage' }), 201);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await post(user, `/api/sales-invoices/${invoiceId}/${action}`));

    await evaluateEscalations(w.db, new Date('2026-12-10T12:00:00Z'));
    expect(await all('demand_overdue', invoiceId)).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-12-22T05:00:00Z'));
    const [ticket] = await all('demand_overdue', invoiceId);
    expect(ticket).toMatchObject({ status: 'open', entityType: 'sales_invoice', projectId: dev!.id, link: `/bookings/${b.id}`, title: expect.stringContaining('Client demand past due') });
    expect(ticket!.title).toContain('₹1,05,000');

    const pay = ok(await post(w.accountant, `/api/bookings/${b.id}/receipts`, { kind: 'payment', date: '2026-12-15', cashBankAccountId: w.A['1110'], amountPaise: 10_500_000 }), 201);
    ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: pay.voucherId }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await post(user, `/api/vouchers/${pay.voucherId}/${action}`));
    await evaluateEscalations(w.db, new Date('2026-12-22T06:00:00Z'));
    expect(await all('demand_overdue', invoiceId)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });
});

describe('Default rules', () => {
  it('ships one active rule per new source', async () => {
    const rules = await w.db.select().from(escalationRules);
    const pick = (source: string) => rules.filter((r) => r.source === source).map((r) => [r.level1Hours, r.level2Hours, r.level3Hours, r.level1Role, r.level2Role, r.level3Role, r.active]);
    expect(pick('snag_overdue')).toEqual([[0, 24, 72, 'manager', 'manager', 'owner', true]]);
    expect(pick('qa_failure_open')).toEqual([[48, 96, 168, 'manager', 'manager', 'owner', true]]);
    expect(pick('dpr_missing')).toEqual([[0, 12, 24, 'manager', 'manager', 'owner', true]]);
    expect(pick('demand_overdue')).toEqual([[0, 72, 168, 'accountant', 'manager', 'owner', true]]);
  });

  it('migration 0041 does not duplicate an existing rule', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-rules-migration-'));
    let drop: (() => Promise<void>) | undefined;
    try {
      cpSync(MIGRATIONS_DIR, folder, { recursive: true });
      const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
      journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 41);
      writeFileSync(path, JSON.stringify(journal));
      const fixture = await createTestDb({ migrationsFolder: folder }); drop = fixture.drop;
      await fixture.db.execute(sql`insert into escalation_rules(name,source,level1_hours,level2_hours,level3_hours,level1_role,level2_role,level3_role)
        values('Owner rule for silent sites','dpr_missing',2,4,6,'owner','owner','owner')`);
      for (let pass = 0; pass < 2; pass++) await runMigrations(fixture.db);
      const rows = (await fixture.db.execute<{ source: string; n: number; name: string }>(sql`select source, count(*)::int as n, min(name) as name from escalation_rules
        where source in ('snag_overdue','qa_failure_open','dpr_missing','demand_overdue') group by source order by source`)).rows;
      expect(rows).toEqual([
        { source: 'demand_overdue', n: 1, name: 'Client demand past due' },
        { source: 'dpr_missing', n: 1, name: 'Owner rule for silent sites' },
        { source: 'qa_failure_open', n: 1, name: 'Failed inspection not re-inspected' },
        { source: 'snag_overdue', n: 1, name: 'Snag past due date' },
      ]);
    } finally { await drop?.(); rmSync(folder, { recursive: true, force: true }); }
  });
});
