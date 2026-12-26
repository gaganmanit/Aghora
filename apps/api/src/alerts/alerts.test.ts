import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { escalationTickets, notifications } from '../db/schema/alerts.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { evaluateEscalations, levelFor, raiseEscalation, registerEscalationSource, resolveEscalation } from './escalations.js';

let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const HOUR = 3_600_000;
const later = (hours: number) => new Date(Date.now() + hours * HOUR);

async function draft(narration: string, amount = 2_500_000) {
  const v = await ok(
    await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'payment',
      date: '2026-12-10',
      narration,
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: amount },
        { accountId: w.A['1110'], creditPaise: amount },
      ],
    }),
    201,
  );
  await attachReceipt(w, v.id);
  return v.id as string;
}
const inbox = async (user: Signed) => (await ok(await go(user, 'GET', '/api/notifications'))) as { items: Array<{ id: string; kind: string; title: string; body: string | null; link: string; severity: string; readAt: string | null }>; unreadCount: number; hasMore: boolean };

beforeAll(async () => {
  w = await voucherWorld();
});

afterAll(async () => {
  await w.ctx.close();
});

describe('notifications from the approval workflow', () => {
  let id: string;

  it('tells the managers when a voucher is submitted, not the maker or the owner', async () => {
    id = await draft('Cement advance to Shree Cement');
    await ok(await go(w.accountant, 'POST', `/api/vouchers/${id}/submit`));
    for (const m of [w.manager, w.manager2]) {
      const { items, unreadCount } = await inbox(m);
      expect(unreadCount).toBe(1);
      expect(items[0]).toMatchObject({ kind: 'approval_request', title: 'Voucher waiting for you to verify', body: 'Cement advance to Shree Cement · ₹25,000', link: `/vouchers/${id}` });
    }
    expect((await inbox(w.owner)).items).toEqual([]);
    expect((await inbox(w.accountant)).items).toEqual([]);
  });

  it('after verification asks the owner to approve and tells the maker; approval tells the maker again', async () => {
    await ok(await go(w.manager, 'POST', `/api/vouchers/${id}/verify`));
    expect((await inbox(w.owner)).items[0]).toMatchObject({ kind: 'approval_request', title: 'Voucher waiting for you to approve' });
    expect((await inbox(w.accountant)).items[0]).toMatchObject({ kind: 'approval_decision', title: 'Your voucher was verified', body: 'By manager' });
    await ok(await go(w.owner, 'POST', `/api/vouchers/${id}/approve`, { comment: 'Paid by cheque' }));
    const { items, unreadCount } = await inbox(w.accountant);
    expect(unreadCount).toBe(2);
    expect(items[0]).toMatchObject({ kind: 'approval_decision', severity: 'success', title: expect.stringMatching(/^Your voucher was approved \(PV\/26-27\/\d+\)$/), body: 'By Owner · “Paid by cheque”' });
  });

  it('tells the maker when a document is sent back', async () => {
    const other = await draft('Steel advance');
    await ok(await go(w.accountant, 'POST', `/api/vouchers/${other}/submit`));
    await ok(await go(w.manager, 'POST', `/api/vouchers/${other}/reject`, { comment: 'Wrong vendor' }));
    expect((await inbox(w.accountant)).items[0]).toMatchObject({ title: 'Your voucher was sent back', severity: 'warning', body: 'By manager · “Wrong vendor”' });
  });

  it('marks one or all read, only the caller’s own; counts and pages', async () => {
    const before = await inbox(w.accountant);
    const first = before.items[0]!;
    expect((await go(w.manager, 'POST', `/api/notifications/${first.id}/read`)).statusCode).toBe(404);
    const read = await ok(await go(w.accountant, 'POST', `/api/notifications/${first.id}/read`));
    expect(read.unreadCount).toBe(before.unreadCount - 1);
    expect(await ok(await go(w.accountant, 'GET', '/api/notifications/unread-count'))).toEqual({ count: before.unreadCount - 1 });
    const unread = await ok(await go(w.accountant, 'GET', '/api/notifications?filter=unread'));
    expect(unread.items.some((n: { id: string }) => n.id === first.id)).toBe(false);
    const page = await ok(await go(w.accountant, 'GET', '/api/notifications?limit=1'));
    expect(page).toMatchObject({ hasMore: true });
    expect(page.items).toHaveLength(1);
    expect(await ok(await go(w.accountant, 'POST', '/api/notifications/read-all'))).toEqual({ marked: before.unreadCount - 1, unreadCount: 0 });
    expect((await ok(await go(w.accountant, 'GET', '/api/notifications/unread-count'))).count).toBe(0);
    expect((await w.app.inject({ method: 'GET', url: '/api/notifications/unread-count' })).statusCode).toBe(401);
  });
});

describe('escalation matrix', () => {
  let pending: string;

  it('ships default rules the owner can read and change; others cannot change them', async () => {
    const rules = await ok(await go(w.manager, 'GET', '/api/escalations/rules'));
    expect(rules.map((r: { source: string }) => r.source).sort()).toEqual(['after_job_follow_up', 'approval_pending', 'bank_unreconciled', 'cheque_to_deposit', 'choice_due', 'completion_near', 'cube_below_grade', 'cube_test_due', 'curing_due', 'demand_not_raised', 'demand_overdue', 'dlp_ending', 'dlp_ticket_overdue', 'document_expiry', 'dpr_missing', 'gst_mismatch', 'headcount_reached', 'hire_overdue', 'indent_not_ordered', 'itc_180_days', 'jv_tranche_due', 'msme_year_end', 'promise_to_pay_due', 'qa_failure_open', 'retention_due', 'snag_overdue', 'stage_late', 'statutory_due', 'wages_unpaid', 'works_final_account_due', 'works_measured_not_billed']);
    const sources = await ok(await go(w.accountant, 'GET', '/api/escalations/sources'));
    expect(sources.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(['approval_pending', 'document_expiry', 'gst_mismatch', 'bank_unreconciled']));
    const rule = { name: 'Big payments', source: 'approval_pending', condition: 'voucher', level1Hours: 4, level2Hours: 8, level3Hours: 12, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner' };
    expect((await go(w.manager, 'POST', '/api/escalations/rules', rule)).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', '/api/escalations/rules')).statusCode).toBe(403);
    expect((await go(w.owner, 'POST', '/api/escalations/rules', { ...rule, level2Hours: 2 })).json().code).toBe('VALIDATION');
    expect((await go(w.owner, 'POST', '/api/escalations/rules', { ...rule, source: 'nope' })).json().code).toBe('UNKNOWN_SOURCE');
    const created = await ok(await go(w.owner, 'POST', '/api/escalations/rules', rule), 201);
    expect(created).toMatchObject({ active: true, openTickets: 0, condition: 'voucher' });
    // Turned off again so the default approval rule alone drives the next test.
    await ok(await go(w.owner, 'PUT', `/api/escalations/rules/${created.id}`, { ...rule, active: false }));
  });

  it('opens a ticket past level 1, raises it through levels 2 and 3, and resolves it when acted on', async () => {
    pending = await draft('Shuttering hire, Verma House');
    await ok(await go(w.accountant, 'POST', `/api/vouchers/${pending}/submit`));
    expect((await evaluateEscalations(w.db, later(1))).opened).toBe(0);

    const l1 = await evaluateEscalations(w.db, later(25));
    expect(l1).toMatchObject({ opened: 1, escalated: 0 });
    const [ticket] = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.entityId, pending), eq(escalationTickets.status, 'open')));
    expect(ticket).toMatchObject({ level: 1, entityType: 'voucher', link: `/vouchers/${pending}` });
    const acc = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.accountant.id), eq(notifications.kind, 'escalation')));
    expect(acc).toEqual([expect.objectContaining({ title: 'Escalation level 1: Voucher awaiting verification: Shuttering hire, Verma House', severity: 'warning' })]);

    expect((await evaluateEscalations(w.db, later(26))).escalated).toBe(0);
    expect((await evaluateEscalations(w.db, later(50))).escalated).toBe(1);
    expect((await evaluateEscalations(w.db, later(73))).escalated).toBe(1);
    const owner = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.owner.id), eq(notifications.kind, 'escalation')));
    expect(owner).toEqual([expect.objectContaining({ title: expect.stringContaining('Escalation level 3'), severity: 'critical' })]);

    const tickets = await ok(await go(w.manager, 'GET', '/api/escalations/tickets'));
    expect(tickets[0]).toMatchObject({ level: 3, ruleName: expect.any(String), status: 'open' });
    expect((await ok(await go(w.manager, 'POST', `/api/escalations/tickets/${tickets[0].id}/acknowledge`))).acknowledgedBy).toBe(w.manager.id);

    await ok(await go(w.manager, 'POST', `/api/vouchers/${pending}/verify`));
    await ok(await go(w.owner, 'POST', `/api/vouchers/${pending}/approve`));
    expect((await evaluateEscalations(w.db, later(74))).resolved).toBe(1);
    expect(await ok(await go(w.manager, 'GET', '/api/escalations/tickets'))).toEqual([]);
    const all = await ok(await go(w.manager, 'GET', '/api/escalations/tickets?status=all'));
    expect(all[0]).toMatchObject({ status: 'resolved', resolution: 'Cleared: no longer pending' });
  });

  it('runs on request for office roles', async () => {
    const r = await ok(await go(w.accountant, 'POST', '/api/escalations/evaluate'));
    // Pass 13, 1.5: curing_due is the 28th rule; Group 2 adds promise_to_pay_due (2.4),
    // cheque_to_deposit (2.5) and after_job_follow_up (2.6).
    expect(r).toMatchObject({ rules: 31, opened: 0 });
    expect((await go(w.supervisor, 'POST', '/api/escalations/evaluate')).statusCode).toBe(403);
  });

  it('lets other modules plug in a source, or raise and clear a one-off escalation', async () => {
    const pendingItems = [{ entityType: 'test_item', entityId: w.projectId, title: 'Cube test overdue', link: '/quality', projectId: w.projectId, since: new Date(Date.now() - 10 * HOUR) }];
    registerEscalationSource('test_quality', { label: 'Quality test overdue', list: async () => pendingItems });
    await ok(
      await go(w.owner, 'POST', '/api/escalations/rules', { name: 'Cube tests', source: 'test_quality', level1Hours: 2, level2Hours: 48, level3Hours: 96, level1Role: 'supervisor', level2Role: 'manager', level3Role: 'owner' }),
      201,
    );
    const r = await evaluateEscalations(w.db);
    expect(r.opened).toBe(1);
    // Level 1 goes to supervisors on that project only.
    const sup = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.supervisor.id), eq(notifications.kind, 'escalation')));
    expect(sup).toHaveLength(1);
    pendingItems.length = 0;
    expect((await evaluateEscalations(w.db)).resolved).toBe(1);

    const id = await raiseEscalation(w.db, { source: 'manual', entityType: 'site_incident', entityId: w.vendorId, title: 'Crane breakdown', level: 2, roles: ['owner'] });
    expect(await raiseEscalation(w.db, { source: 'manual', entityType: 'site_incident', entityId: w.vendorId, title: 'Crane breakdown', level: 1, roles: ['owner'] })).toBe(id);
    expect(await resolveEscalation(w.db, 'site_incident', w.vendorId, 'Repaired')).toBe(1);
  });

  it('computes the level from the age', () => {
    const rule = { level1Hours: 24, level2Hours: 48, level3Hours: 72 };
    expect([0, 23.9, 24, 47, 48, 100].map((h) => levelFor(rule, h))).toEqual([0, 0, 1, 1, 2, 3]);
  });
});
