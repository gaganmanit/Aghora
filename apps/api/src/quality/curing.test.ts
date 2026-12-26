import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { and, eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { call, voucherWorld, type VoucherWorld, type Signed } from '../test/fixtures.js';

/** Pass 13, 1.5: curing and props-out dates after a pour, from the engineer's days in Settings. */
let w: VoucherWorld;
const go = (u: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const pour = async (castOn: string, element: string, cementKind: string | null) =>
  ok(await go(w.supervisor, 'POST', '/api/cube-samples', { projectId: w.projectId, castOn, element, grade: 'M20', volumeCum: '8', samples: 2, cementKind }), 201);
const curing = async (u: Signed = w.supervisor) => ok(await go(u, 'GET', `/api/pours/curing?projectId=${w.projectId}`));
const open = (entityId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'curing_due'), eq(escalationTickets.entityId, entityId), eq(escalationTickets.status, 'open')));

beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('curing after a pour', () => {
  it('no setting: no dates and the ask', async () => {
    const p = await pour('2026-12-10', 'Roof slab S1', 'ppc');
    expect(p).toMatchObject({ cementKind: 'ppc', curingUntil: null, propsOutAfter: null });
    const page = await curing();
    expect(page).toMatchObject({ daysSet: false, ask: ERROR_MESSAGES.CURING_NOT_SET });
  });

  it('a PPC slab poured 2 January with 10 and 14 days reads 12 and 16 January', async () => {
    ok(await go(w.owner, 'PUT', '/api/settings/quality.curing_days', { value: { opc: 7, ppc: 10, psc: 10, other: null } }));
    ok(await go(w.owner, 'PUT', '/api/settings/quality.props_out_days', { value: { slab: 14, beam: 14, column: 1, other: null } }));
    const p = await pour('2026-01-02', 'Second floor slab S2', 'ppc');
    expect(p).toMatchObject({ curingUntil: '2026-01-12', propsOutAfter: '2026-01-16' });
    // The earlier pour, saved before the days were set, takes them now that they are.
    const page = await curing();
    expect(page.daysSet).toBe(true);
    expect(page.pours.find((r: { element: string }) => r.element === 'Roof slab S1')).toMatchObject({ curingUntil: '2026-12-20', propsOutAfter: '2026-12-24', curingDone: true });
  });

  it('a missed day raises one curing_due item that a tick resolves', async () => {
    const p = await pour('2026-12-20', 'Column C7', 'opc');
    expect(p).toMatchObject({ curingUntil: '2026-12-27', propsOutAfter: '2026-12-21' });
    // On 23 December, yesterday (22nd) has no tick.
    await evaluateEscalations(w.db, new Date('2026-12-23T06:00:00Z'));
    await evaluateEscalations(w.db, new Date('2026-12-23T07:00:00Z'));
    const items = await open(`${p.id}:2026-12-22`);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ projectId: w.projectId });
    expect(items[0]!.title).toContain('Column C7');
    const page = await curing();
    expect(page.pours.find((r: { id: string }) => r.id === p.id).missed).toContain('2026-12-22');
    ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/curing`, { date: '2026-12-22' }), 201);
    await evaluateEscalations(w.db, new Date('2026-12-23T08:00:00Z'));
    expect(await open(`${p.id}:2026-12-22`)).toHaveLength(0);
    // Ticking the same day again is harmless.
    ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/curing`, { date: '2026-12-22' }), 200);
  });

  it('a tick in the future is refused', async () => {
    const [p] = (await curing()).pours.filter((r: { element: string }) => r.element === 'Column C7');
    const res = ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/curing`, { date: '2026-12-27' }), 422);
    expect(res).toMatchObject({ code: 'CURING_DAY_OUTSIDE', message: ERROR_MESSAGES.CURING_DAY_OUTSIDE });
    // The pour day itself and a day past the curing date are outside too.
    expect(ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/curing`, { date: '2026-12-20' }), 422).code).toBe('CURING_DAY_OUTSIDE');
  });

  it("props out early needs the engineer's name", async () => {
    const p = await pour('2026-12-24', 'Beam B3', 'opc');
    expect(p.propsOutAfter).toBe('2027-01-07');
    const res = ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/props-out`, { date: '2026-12-26' }), 422);
    expect(res).toMatchObject({ code: 'PROPS_OUT_ENGINEER', message: ERROR_MESSAGES.PROPS_OUT_ENGINEER('7 Jan 2027') });
    const done = ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/props-out`, { date: '2026-12-26', engineerName: 'Er. Fictional Rao', reason: 'Fictional early striking with back props' }));
    expect(done).toMatchObject({ propsOutOn: '2026-12-26', propsOutEngineer: 'Er. Fictional Rao' });
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, p.id), eq(auditLog.action, 'props_out')));
    expect(audit).toHaveLength(1);
    // On or after the date, no name is needed; but only once.
    expect(ok(await go(w.supervisor, 'POST', `/api/pours/${p.id}/props-out`, { date: '2026-12-26' }), 409).code).toBe('PROPS_OUT_RECORDED');
  });

  it("another site's supervisor cannot tick", async () => {
    const [p] = (await curing()).pours.filter((r: { element: string }) => r.element === 'Column C7');
    const other = await w.newUser('9700001501', 'supervisor', []);
    expect((await go(other, 'POST', `/api/pours/${p.id}/curing`, { date: '2026-12-21' })).statusCode).toBe(404);
  });

  it('0164 runs twice with one rule', async () => {
    const file = readFileSync(new URL('../db/migrations/0164_pour_curing.sql', import.meta.url), 'utf8');
    for (let i = 0; i < 2; i++) for (const stmt of file.split('--> statement-breakpoint')) if (stmt.trim()) await w.db.execute(sql.raw(stmt));
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from escalation_rules where source = 'curing_due'`);
    expect(rows.rows[0]!.n).toBe(1);
    // The days the owner set are kept.
    const set = await w.db.execute<{ value: { ppc: number } }>(sql`select value from settings where key = 'quality.curing_days'`);
    expect(set.rows[0]!.value.ppc).toBe(10);
  });
});
