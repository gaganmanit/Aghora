import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { MIGRATIONS_DIR } from '../db/migrate.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { projects } from '../db/schema/masters.js';
import { addDays } from '../sales/common.js';
import { call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';

// Pass 8, 2.6: a land payment (JV tranche) escalates from seven days before it falls due.
let w: VoucherWorld;
let devProjectId: string;
const today = todayIst();

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db
    .insert(projects)
    .values({ code: 'JV-ESC', name: 'Fictional land project', type: 'development', siteAddress: 'Fictional road', stateCode: '23' })
    .returning({ id: projects.id });
  devProjectId = p!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const tickets = (trancheId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'jv_tranche_due'), eq(escalationTickets.entityId, trancheId)));
/** Morning (IST) of a date. */
const morningOf = (date: string) => new Date(`${date}T10:00:00+05:30`);

async function agreement(tranche: Record<string, unknown>, status = 'active') {
  return ok(
    await go(w.manager, 'POST', '/api/jv', {
      name: 'Fictional parcel', village: 'Fictional village', tehsil: 'Huzur', district: 'Bhopal', khasraNos: '12/1',
      areaSqft: '43560', shareModel: 'area', ownerShareBps: 4000, depositPaise: 10_000_000, advancePaise: 0,
      agreementDate: addDays(today, -30), status, projectId: devProjectId,
      landowners: [{ name: 'Fictional Meena', shareBps: 10000 }],
      tranches: [{ name: 'Deposit on signing', kind: 'deposit', amountPaise: 10_000_000, ...tranche }],
    }),
    201,
  ) as Promise<{ id: string; tranches: { id: string }[] }>;
}

async function postVoucher(id: string) {
  const up = await upload(w.app, w.accountant, { docType: 'voucher', docId: id }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  expect(up.statusCode, up.body).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    await ok(await go(user, 'POST', `/api/vouchers/${id}/${action}`, {}));
  }
}

describe('Land payment due', () => {
  let jv: { id: string; tranches: { id: string }[] };

  it('seven days before due opens a ticket', async () => {
    jv = await agreement({ dueDate: '2027-01-05' });
    const t = jv.tranches[0]!;
    await evaluateEscalations(w.db, morningOf('2026-12-28'));
    expect(await tickets(t.id)).toEqual([]);
    await evaluateEscalations(w.db, morningOf('2026-12-29'));
    expect(await tickets(t.id)).toEqual([
      expect.objectContaining({ status: 'open', level: 1, projectId: null, entityType: 'jv_tranche', link: `/jv/${jv.id}`, title: expect.stringContaining('Land payment due') }),
    ]);
    const [ticket] = await tickets(t.id);
    expect(ticket!.title).toContain('5 Jan 2027');
  });

  it('supervisor sees no ticket', async () => {
    const t = jv.tranches[0]!;
    const visible = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, t.id), ticketVisibility(w.supervisor.id)));
    expect(visible).toEqual([]);
  });

  it('full payment resolves', async () => {
    const t = jv.tranches[0]!;
    const half = await ok(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 5_000_000 }), 201);
    await postVoucher(half.voucherId);
    await evaluateEscalations(w.db, morningOf('2026-12-30'));
    expect(await tickets(t.id)).toEqual([expect.objectContaining({ status: 'open' })]);
    const rest = await ok(await go(w.accountant, 'POST', `/api/jv/tranches/${t.id}/pay`, { date: today, cashBankAccountId: w.A['1110'], amountPaise: 5_000_000 }), 201);
    await postVoucher(rest.voucherId);
    await evaluateEscalations(w.db, morningOf('2026-12-31'));
    expect(await tickets(t.id)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });

  it('blocked tranche not listed', async () => {
    const gated = await agreement({ dueDate: '2027-01-05', requires: ['title_search'] });
    const talks = await agreement({ dueDate: '2027-01-05' }, 'negotiation');
    const undated = await agreement({});
    await evaluateEscalations(w.db, morningOf('2027-01-02'));
    for (const a of [gated, talks, undated]) expect(await tickets(a.tranches[0]!.id)).toEqual([]);
  });

  it('ships one rule', async () => {
    const rules = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'jv_tranche_due'));
    expect(rules.map((r) => [r.name, r.level1Hours, r.level2Hours, r.level3Hours, r.level1Role, r.level2Role, r.level3Role, r.active])).toEqual([
      ['Land payment due', 0, 72, 168, 'accountant', 'owner', 'owner', true],
    ]);
  });

  it('migration 0066 does not duplicate the rule', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aghora-0066-'));
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0066');
    writeFileSync(path, JSON.stringify(journal));
    const t = await createTestDb({ migrationsFolder: folder });
    try {
      await t.db.execute(sql`insert into escalation_rules(name,source,level1_hours,level2_hours,level3_hours,level1_role,level2_role,level3_role)
        values ('Fictional own rule','jv_tranche_due',2,4,8,'owner','owner','owner')`);
      const migration = readFileSync(join(MIGRATIONS_DIR, '0066_jv_tranche_rule.sql'), 'utf8');
      for (let pass = 0; pass < 2; pass++) for (const statement of migration.split('--> statement-breakpoint')) await t.db.execute(sql.raw(statement));
      const rows = (await t.db.execute(sql`select name, level1_hours from escalation_rules where source = 'jv_tranche_due'`)).rows;
      expect(rows).toEqual([{ name: 'Fictional own rule', level1_hours: 2 }]);
    } finally {
      await t.drop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
