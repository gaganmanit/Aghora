import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { postedBill, postedPayment } from '../bills/testing.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { indents } from '../db/schema/procurement.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { writeIndent } from '../test/indent.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

/**
 * Re-review deploy note 4: the pre-check counts, on a copy of live, what the first escalation run
 * will raise for the itc_180_days, stage_late and indent_not_ordered sources. Its section 12 is
 * run here as written in the file and compared with the tickets the evaluator then opens.
 */
const PRECHECK = fileURLToPath(new URL('../../../../docs/reviews/pass-08/precheck.sql', import.meta.url));

/** The SQL of a pre-check section, from its `\echo '== 12x.` line to the next psql line. */
function section(file: string, id: string): string {
  const lines = file.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && (l.startsWith('\\') || l.startsWith('rollback;')));
  return lines.slice(start + 1, end).join('\n');
}

let w: BillWorld;
const DAY_MS = 86_400_000;
const today = todayIst();
const daysAgo = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await billWorld();
  // Bills with input credit: past day 180, inside the 15-day warning, over 150 days only, recent,
  // and one old bill paid in full.
  await postedBill(w, w.mhVendorId, 'PC-200', daysAgo(200), 1_000_000, w.projectId, 1800);
  await postedBill(w, w.mhVendorId, 'PC-170', daysAgo(170), 1_000_000, w.projectId, 1800);
  await postedBill(w, w.mhVendorId, 'PC-160', daysAgo(160), 1_000_000, w.projectId, 1800);
  await postedBill(w, w.mhVendorId, 'PC-100', daysAgo(100), 1_000_000, w.projectId, 1800);
  await postedBill(w, w.contractorId, 'PC-PAID', daysAgo(200), 1_000_000, w.projectId, 1800);
  await postedPayment(w, w.contractorId, daysAgo(190), 1_180_000);

  // Stages: ten days late, three days late, not yet due, and one already achieved.
  const gupta = await contractor(w, 'Gupta Masonry', 'ABCPG1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Frame', {
    woDate: daysAgo(40),
    milestones: [
      { name: 'Plinth complete', dueDate: daysAgo(20) },
      { name: 'First floor slab', dueDate: daysAgo(10) },
      { name: 'Second floor slab', dueDate: daysAgo(3) },
      { name: 'Roof', dueDate: daysAgo(-5) },
    ],
  });
  const detail = ok(await call(w.app, w.owner, 'GET', `/api/work-orders/${wo.id}`));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${detail.milestones[0].id}/achieve`, { achievedOn: daysAgo(18) }));

  // Indents: needed five days ago, needed tomorrow, needed in ten days, and one needed five days
  // ago but fully ordered.
  await w.db.update(parties).set({ verificationStatus: 'verified', stateCode: '23' }).where(eq(parties.id, w.vendorId));
  const itemId = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'PRE-ESC', name: 'Fictional river sand', category: 'material', uom: 'cft', gstBps: 500 }), 201).id;
  ok(await call(w.app, w.accountant, 'POST', '/api/vendor-items', { vendorId: w.vendorId, itemId, ratePaise: 5_000, gstBps: 500, preferredRank: 1, validFrom: daysAgo(60) }), 201);
  const indent = async (requiredBy: string) => {
    const row = ok(await call(w.app, w.supervisor, 'POST', '/api/indents', { projectId: w.projectId, requiredBy: daysAgo(-20), lines: [{ itemId, qty: '100' }] }), 201);
    ok(await writeIndent(w, row));
    const approved = ok(await call(w.app, w.manager, 'POST', `/api/indents/${row.id}/approve`, {}));
    // The form asks for a date ahead; an indent already on live can be past it.
    await w.db.update(indents).set({ requiredBy }).where(eq(indents.id, row.id));
    return approved as { id: string; lines: Array<{ id: string }> };
  };
  await indent(daysAgo(5));
  await indent(daysAgo(-1));
  await indent(daysAgo(-10));
  const ordered = await indent(daysAgo(5));
  let po = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-orders', {
    projectId: w.projectId, vendorId: w.vendorId, poDate: today, lines: [{ itemId, qty: '100', ratePaise: 5_000, gstBps: 500, indentLineId: ordered.lines[0]!.id }],
  }), 201);
  for (const [actor, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    po = ok(await call(w.app, actor, 'POST', `/api/purchase-orders/${po.id}/${action}`, {}));
  }
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('pre-check section 12: the first escalation run', () => {
  it('counts what the first run raises, and how much reaches the owner', async () => {
    const file = readFileSync(PRECHECK, 'utf8');
    const run = async (id: string) => {
      const res = await w.db.transaction(async (tx) => {
        await tx.execute(sql`set transaction read only`);
        return tx.execute(sql.raw(section(file, id)));
      });
      return Object.fromEntries(Object.entries(res.rows[0] as Record<string, unknown>).map(([k, v]) => [k, Number(v)]));
    };
    const itc = await run('12a');
    const stages = await run('12b');
    const indentRows = await run('12c');

    expect(itc).toEqual({ over_150_days: 3, tickets_first_run: 2, reach_owner_first_run: 1, past_day_180: 1, over_150_days_open_paise: 3_540_000 });
    expect(stages).toEqual({ stage_late_candidates: 2, sites: 1, reach_owner_first_run: 1 });
    expect(indentRows).toEqual({ indent_not_ordered_candidates: 2, lines_short: 2, sites: 1, reach_owner_first_run: 1 });

    // The evaluator's first run opens exactly those tickets.
    await evaluateEscalations(w.db, new Date());
    const tickets = async (source: string) => {
      const rows = await w.db.select({ level: escalationTickets.level }).from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.status, 'open')));
      return { open: rows.length, owner: rows.filter((r) => r.level === 3).length };
    };
    expect(await tickets('itc_180_days')).toEqual({ open: itc.tickets_first_run, owner: itc.reach_owner_first_run });
    expect(await tickets('stage_late')).toEqual({ open: stages.stage_late_candidates, owner: stages.reach_owner_first_run });
    expect(await tickets('indent_not_ordered')).toEqual({ open: indentRows.indent_not_ordered_candidates, owner: indentRows.reach_owner_first_run });
  });

  it('section 12 only reads', () => {
    const file = readFileSync(PRECHECK, 'utf8');
    const body = ['12a', '12b', '12c'].map((id) => section(file, id)).join('\n').replace(/--.*$/gm, '').toLowerCase();
    expect(body).not.toMatch(/\b(insert|update|delete|truncate|create|alter|drop|grant|copy|lock|set|do)\b/);
    expect(file.trimEnd().endsWith('rollback;')).toBe(true);
  });
});
