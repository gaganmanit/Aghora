import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { dlpTickets } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

// Pass 10, 4.4 (research QA1): a defect ticket past its date escalates like a snag past its date.
let w: BillWorld;
let ticketId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'dlp_ticket_overdue'), eq(escalationTickets.status, 'open')));
const ist = (date: string, time = '00:30') => new Date(`${date}T${time}:00+05:30`);

beforeAll(async () => {
  w = await billWorld();
  const h = ok(await call(w.app, w.manager, 'POST', '/api/handovers', { projectId: w.projectId, unit: 'Villa 7', handoverDate: todayIst(), receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: [] }), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
  const t = ok(
    await call(w.app, w.manager, 'POST', '/api/dlp-tickets', {
      projectId: w.projectId, handoverId: h.id, reportedOn: todayIst(), reportedBy: 'Mrs A. Sharma (fictional)',
      description: 'Damp patch on the bedroom wall behind the wardrobe, spreading after the rains (fictional)', category: 'waterproofing', severity: 'major', dueDate: '2027-03-08',
    }),
    201,
  );
  ticketId = t.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('defect ticket past its date', () => {
  it('the rule is in place: manager, then owner, at 0, 48 and 120 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'dlp_ticket_overdue'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 48, level3Hours: 120, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('due 8 March, escalates on 9 March', async () => {
    await evaluateEscalations(w.db, ist('2027-03-08', '23:30'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, ist('2027-03-09'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'dlp_ticket', entityId: ticketId, projectId: w.projectId, link: `/handover/tickets/${ticketId}` });
    expect(tickets[0]!.since.toISOString()).toBe(ist('2027-03-09', '00:00').toISOString());
  });

  it('names unit and defect and no money', async () => {
    const [t] = await open();
    const cut = 'Damp patch on the bedroom wall behind the wardrobe, spreading after the rains (fictional)'.slice(0, 59) + '…';
    expect(cut).toHaveLength(60);
    expect(t!.title).toMatch(/^Defect ticket past due date: DT\S+, P-1 Villa 7, /);
    expect(t!.title.endsWith(`, ${cut} (due 8 Mar 2027)`)).toBe(true);
    expect(t!.title.includes('₹')).toBe(false);
  });

  it('closing resolves it', async () => {
    await w.db.update(dlpTickets).set({ status: 'closed', closedAt: new Date() }).where(eq(dlpTickets.id, ticketId));
    await evaluateEscalations(w.db, ist('2027-03-10'));
    expect(await open()).toHaveLength(0);
  });
});
