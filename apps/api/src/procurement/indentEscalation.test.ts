import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';
import { writeIndent } from '../test/indent.js';

let w: BillWorld;
let itemId: string;
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const read = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const tickets = (indentId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'indent_not_ordered'), eq(escalationTickets.entityId, indentId)));

beforeAll(async () => {
  w = await billWorld();
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  itemId = read(await go(w.accountant, 'POST', '/api/items', { code: 'IND-ESC', name: 'Fictional river sand', category: 'material', uom: 'cft', gstBps: 500 }), 201).id;
  read(await go(w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 5_000, gstBps: 500, preferredRank: 1, validFrom: '2026-12-01' }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

async function approvedIndent(requiredBy: string, qty = '100') {
  const row = read(await go(w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy, lines: [{ itemId, qty }] }), 201);
  read(await writeIndent(w, row));
  return read(await go(w.manager, 'POST', `/api/indents/${row.id}/approve`, {}));
}

async function order(indentLineId: string, qty: string) {
  let po = read(await go(w.accountant, 'POST', '/api/purchase-orders', {
    projectId: w.projectId, vendorId: w.vendorId, poDate: '2026-12-20', lines: [{ itemId, qty, ratePaise: 5_000, gstBps: 500, indentLineId }],
  }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    po = read(await go(actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
  }
  return po;
}

describe('Indent not ordered by the required date', () => {
  let indent: { id: string; docNo: string; lines: Array<{ id: string }> };

  it('required tomorrow and not ordered opens a ticket', async () => {
    indent = await approvedIndent('2026-12-23');
    await evaluateEscalations(w.db, new Date('2026-12-21T05:00:00Z'));
    expect(await tickets(indent.id)).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-12-22T05:00:00Z'));
    expect(await tickets(indent.id)).toEqual([
      expect.objectContaining({ status: 'open', level: 1, projectId: w.projectId, entityType: 'indent', link: `/indents/${indent.id}`, title: expect.stringContaining('Indent not ordered by the required date') }),
    ]);
    const [t] = await tickets(indent.id);
    expect(t!.title).not.toContain('₹');
    // The site's supervisor sees it; it names no money.
    const visible = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, indent.id), ticketVisibility(w.supervisor.id)));
    expect(visible).toHaveLength(1);
  });

  it('part order keeps it open; full order resolves', async () => {
    await order(indent.lines[0]!.id, '60');
    await evaluateEscalations(w.db, new Date('2026-12-22T06:00:00Z'));
    expect(await tickets(indent.id)).toEqual([expect.objectContaining({ status: 'open' })]);
    await order(indent.lines[0]!.id, '40');
    await evaluateEscalations(w.db, new Date('2026-12-22T07:00:00Z'));
    expect(await tickets(indent.id)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });

  it('a draft indent or one needed later opens nothing', async () => {
    const later = await approvedIndent('2026-12-30');
    const draft = read(await go(w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: '2026-12-23', lines: [{ itemId, qty: '5' }] }), 201);
    await evaluateEscalations(w.db, new Date('2026-12-22T08:00:00Z'));
    expect(await tickets(later.id)).toEqual([]);
    expect(await tickets(draft.id)).toEqual([]);
  });

  it('ships one rule', async () => {
    const rules = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'indent_not_ordered'));
    expect(rules.map((r) => [r.level1Hours, r.level2Hours, r.level3Hours, r.level1Role, r.level2Role, r.level3Role, r.active])).toEqual([[0, 24, 72, 'manager', 'manager', 'owner', true]]);
  });

  it('migration 0061 does not duplicate rules', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-0061-'));
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0061');
    writeFileSync(path, JSON.stringify(journal));
    const t = await createTestDb({ migrationsFolder: folder });
    try {
      await t.db.execute(sql`insert into escalation_rules(name,source,level1_hours,level2_hours,level3_hours,level1_role,level2_role,level3_role)
        values ('Fictional own rule','indent_not_ordered',2,4,8,'owner','owner','owner')`);
      const migration = readFileSync(join(MIGRATIONS_DIR, '0061_pass08_money_escalation_rules.sql'), 'utf8');
      for (let pass = 0; pass < 2; pass++) for (const statement of migration.split('--> statement-breakpoint')) await t.db.execute(sql.raw(statement));
      const rows = (await t.db.execute(sql`select source, name, level1_hours from escalation_rules where source in ('indent_not_ordered', 'itc_180_days') order by source`)).rows;
      expect(rows).toEqual([
        { source: 'indent_not_ordered', name: 'Fictional own rule', level1_hours: 2 },
        { source: 'itc_180_days', name: 'Bill near 180 days unpaid', level1_hours: 0 },
      ]);
    } finally {
      await t.drop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
