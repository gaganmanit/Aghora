import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';
import { stagePlan } from './stagePlan.js';

/** Pass 8, 3.8: the stage plan from work-order milestones, late stages escalate, next stages for the client. */
let w: BillWorld;
let wo: { id: string; docNo: string };
let slab: { id: string };
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const tickets = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'stage_late'), eq(escalationTickets.entityId, slab.id)));

beforeAll(async () => {
  w = await billWorld();
  const gupta = await contractor(w, 'Gupta Masonry', 'ABCPG1234K');
  wo = await issuedWorkOrder(w, gupta, 'Frame', {
    woDate: '2026-11-15',
    milestones: [
      { name: 'Plinth complete', dueDate: '2026-12-01' },
      { name: 'First floor slab', dueDate: '2026-12-15' },
      { name: 'Second floor slab', dueDate: '2027-01-15' },
      { name: 'Roof', dueDate: '2027-02-15' },
      { name: 'Parapet', dueDate: null },
    ],
  });
  const detail = ok(await go(w.owner, 'GET', `/api/work-orders/${wo.id}`));
  slab = detail.milestones[1];
  // The plinth was done four days late.
  ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${detail.milestones[0].id}/achieve`, { achievedOn: '2026-12-05' }));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('stage plan', () => {
  it('pending stage 7 days late', async () => {
    const plan = await stagePlan(w.db, w.projectId, '2026-12-22');
    expect(plan.rows.map((r) => [r.name, r.dueDate, r.achievedOn, r.daysLate])).toEqual([
      ['Plinth complete', '2026-12-01', '2026-12-05', 4],
      ['First floor slab', '2026-12-15', null, 7],
      ['Second floor slab', '2027-01-15', null, null],
      ['Roof', '2027-02-15', null, null],
      ['Parapet', null, null, null],
    ]);
    expect(plan.rows[1]).toMatchObject({ workOrderNo: wo.docNo, contractorName: 'Gupta Masonry' });
    await evaluateEscalations(w.db, new Date('2026-12-15T05:00:00Z'));
    expect(await tickets()).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-12-22T05:00:00Z'));
    const [t] = await tickets();
    expect(t).toMatchObject({ status: 'open', projectId: w.projectId, title: expect.stringContaining('First floor slab') });
    expect(t!.title).not.toContain('₹');
  });

  it('supervisor of the site sees the ticket and the plan', async () => {
    const visible = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, slab.id), ticketVisibility(w.supervisor.id)));
    expect(visible).toHaveLength(1);
    const res = await go(w.supervisor, 'GET', `/api/projects/${w.projectId}/stage-plan`);
    expect(ok(res).rows).toHaveLength(5);
    expect(res.body).not.toMatch(/Paise|rate/i);
    expect((await go(w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/stage-plan`)).statusCode).toBe(403);
  });

  it('achieving resolves the ticket', async () => {
    ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${slab.id}/achieve`, { achievedOn: '2026-12-20' }));
    await evaluateEscalations(w.db, new Date('2026-12-22T06:00:00Z'));
    expect(await tickets()).toEqual([expect.objectContaining({ status: 'resolved' })]);
    expect((await stagePlan(w.db, w.projectId, '2026-12-22')).rows[1]).toMatchObject({ achievedOn: '2026-12-20', daysLate: 5 });
  });

  it('progress update lists next stages without money', async () => {
    const res = await go(w.manager, 'GET', `/api/projects/${w.projectId}/progress-update?from=2026-12-15&to=2026-12-21`);
    const body = ok(res);
    expect(body.nextStages).toEqual([
      { name: 'Second floor slab', plannedDate: '2027-01-15' },
      { name: 'Roof', plannedDate: '2027-02-15' },
      { name: 'Parapet', plannedDate: null },
    ]);
    expect(res.body).not.toMatch(/Paise|rate/i);
  });

  it('ships one rule', async () => {
    const rules = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'stage_late'));
    expect(rules.map((r) => [r.level1Hours, r.level2Hours, r.level3Hours, r.level1Role, r.level2Role, r.level3Role, r.active])).toEqual([[0, 72, 168, 'manager', 'manager', 'owner', true]]);
  });

  it('migration 0070 does not duplicate the rule', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-0070-'));
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'),
      journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0070');
    writeFileSync(path, JSON.stringify(journal));
    const t = await createTestDb({ migrationsFolder: folder });
    try {
      await t.db.execute(sql`insert into escalation_rules(name,source,level1_hours,level2_hours,level3_hours,level1_role,level2_role,level3_role)
        values ('Fictional own rule','stage_late',2,4,8,'owner','owner','owner')`);
      const migration = readFileSync(join(MIGRATIONS_DIR, '0070_stage_late_rule.sql'), 'utf8');
      for (let pass = 0; pass < 2; pass++) for (const statement of migration.split('--> statement-breakpoint')) await t.db.execute(sql.raw(statement));
      const rows = (await t.db.execute(sql`select source, name, level1_hours from escalation_rules where source = 'stage_late'`)).rows;
      expect(rows).toEqual([{ source: 'stage_late', name: 'Fictional own rule', level1_hours: 2 }]);
    } finally {
      await t.drop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
