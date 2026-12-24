import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { auditLog } from './schema/documents.js';
import { vouchers } from './schema/vouchers.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { attachReceipt, billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';

/**
 * Re-review, the owner's ruling on advances paid the old way: 0093 links an advance paid by an
 * ordinary payment voucher to the contractor's one work order on the site with an agreed advance,
 * within that advance, and records each link; anything else stays for the office. It runs twice
 * without harm, and the pre-check's section 13 names the same payments beforehand.
 */
const PRECHECK = fileURLToPath(new URL('../../../../docs/reviews/pass-09/precheck.sql', import.meta.url));
const MIGRATION = readFileSync(join(MIGRATIONS_DIR, '0093_old_way_advances.sql'), 'utf8');

function section(file: string, id: string): string {
  const lines = file.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`\\echo '== ${id}.`));
  expect(start, `section ${id}`).toBeGreaterThan(-1);
  const end = lines.findIndex((l, i) => i > start && (l.startsWith('\\') || l.startsWith('rollback;')));
  return lines.slice(start + 1, end).join('\n');
}

let w: BillWorld;
const DATE = '2026-12-10';
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
async function issuedWithAdvance(contractorId: string, title: string, advancePaise: number) {
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId, title: `${title} rates`, validFrom: '2026-11-01',
    items: [{ description: `${title} labour`, uom: 'sqm', measureType: 'area', ratePaise: 30_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-12-01',
    retentionBps: 500, advancePaise, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '500' }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  return ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {})) as { id: string; docNo: string };
}
async function oldWayAdvance(contractorId: string, amountPaise: number, date = DATE) {
  const v = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date, narration: 'Fictional advance paid the old way', projectId: w.projectId,
    lines: [
      { accountId: w.A['1140'], partyId: contractorId, projectId: w.projectId, debitPaise: amountPaise },
      { accountId: w.A['1110'], creditPaise: amountPaise },
    ],
  }), 201);
  await attachReceipt(w, v.id);
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
  return ok(await call(w.app, w.accountant, 'GET', `/api/vouchers/${v.id}`)) as { id: string; docNo: string };
}
async function runMigration() {
  await w.db.transaction(async (tx) => {
    for (const s of MIGRATION.split('--> statement-breakpoint')) if (s.trim()) await tx.execute(sql.raw(s));
  });
}
const linkOf = async (id: string) => (await w.db.select({ kind: vouchers.payableKind, id: vouchers.payableId }).from(vouchers).where(eq(vouchers.id, id)))[0];
const migrationLinks = () => w.db.select().from(auditLog).where(and(eq(auditLog.action, 'link_work_order_advance'), sql`${auditLog.after}->>'by' = 'migration 0093'`));

let one: { id: string; docNo: string };
let first: { id: string; docNo: string };
let second: { id: string; docNo: string };
let twoOrders: { id: string; docNo: string };
let tooMuch: { id: string; docNo: string };
let noOrder: { id: string; docNo: string };

beforeAll(async () => {
  w = await billWorld();
  w.A['1140'] = (await systemAccount(w.db, '1140')).id;
  const a = await contractor(w, 'Verma Constructions (fictional)', 'ABCPV1234K');
  const b = await contractor(w, 'Gupta Builders (fictional)', 'ABCPG1234K');
  const c = await contractor(w, 'Mishra Masonry (fictional)', 'ABCPM1234K');
  const d = await contractor(w, 'Sharma Works (fictional)', 'ABCPS1234K');
  const rcc = await issuedWithAdvance(a, 'Fictional RCC frame', 5_000_000);
  one = rcc;
  await issuedWithAdvance(b, 'Fictional plaster', 3_000_000);
  await issuedWithAdvance(b, 'Fictional tiling', 2_000_000);
  await issuedWithAdvance(c, 'Fictional brickwork', 2_000_000);
  await issuedWithAdvance(d, 'Fictional painting', 0);
  first = await oldWayAdvance(a, 4_000_000, '2026-12-05');
  second = await oldWayAdvance(a, 2_000_000, '2026-12-09');
  twoOrders = await oldWayAdvance(b, 3_000_000);
  tooMuch = await oldWayAdvance(c, 3_000_000);
  noOrder = await oldWayAdvance(d, 1_000_000);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('migration 0093', () => {
  it('the pre-check names what it will link and what stays', async () => {
    const rows = (await w.db.execute<{ voucher: string; after_0093: string }>(sql.raw(section(readFileSync(PRECHECK, 'utf8'), '13')))).rows;
    expect(Object.fromEntries(rows.map((r) => [r.voucher, r.after_0093]))).toEqual({
      [first.docNo]: `links to ${one.docNo}`,
      [second.docNo]: 'stays unlinked: more than is left of the agreed advance, the office links it',
      [twoOrders.docNo]: 'stays unlinked: 2 work orders with an agreed advance, the office links it',
      [tooMuch.docNo]: 'stays unlinked: more than is left of the agreed advance, the office links it',
      [noOrder.docNo]: 'stays unlinked: no issued work order with an agreed advance',
    });
  });

  it('links the one payment it can tie to one order, records it, and runs again without harm', async () => {
    await runMigration();
    expect(await linkOf(first.id)).toEqual({ kind: 'work_order_advance', id: one.id });
    for (const v of [second, twoOrders, tooMuch, noOrder]) expect(await linkOf(v.id)).toEqual({ kind: null, id: null });
    const recorded = await migrationLinks();
    expect(recorded).toEqual([
      expect.objectContaining({
        entity: 'vouchers', entityId: first.id, actorId: null,
        before: { payableKind: null, payableId: null },
        after: { payableKind: 'work_order_advance', payableId: one.id, workOrderNo: one.docNo, amountPaise: 4_000_000, by: 'migration 0093' },
      }),
    ]);
    await runMigration();
    expect(await migrationLinks()).toHaveLength(1);
    expect(await linkOf(second.id)).toEqual({ kind: null, id: null });
    // The order now shows the ₹40,000 paid; the ₹20,000 left unlinked keeps Pay advance shut.
    const due = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${one.id}/advance-payable`));
    expect(due).toMatchObject({ paidPaise: 4_000_000, unlinkedPaise: 2_000_000 });
    expect(ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${one.id}/pay-advance`, { date: DATE, cashBankAccountId: w.A['1110'] }), 409).code).toBe('ADVANCE_UNLINKED');
  });
});
