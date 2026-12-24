import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { openHires } from './hires.js';

// Pass 10, 3.2 (research S2): an expected return date on a hire, and the hire left on.
let w: BillWorld;
let hireId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'hire_overdue'), eq(escalationTickets.status, 'open')));
const at = (date: string) => new Date(`${date}T06:00:00Z`);

beforeAll(async () => {
  w = await billWorld();
  const hire = ok(await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
    projectId: w.projectId, partyId: w.vendorId, description: 'Fictional slab shuttering', qty: '1', onHire: '2026-12-01', expectedOffHire: '2027-02-15',
  }), 201);
  hireId = hire.id;
  expect(hire.expectedOffHire).toBe('2027-02-15');
  // The office enters a rate, which the ticket and the list never carry.
  ok(await call(w.app, w.manager, 'PATCH', `/api/equipment-hires/${hireId}`, { ratePaise: 150_000, ratePer: 'day', reason: 'Rate from the hire slip' }));
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('hire past its return date', () => {
  it('the rule is in place: manager, then owner, at 0, 72 and 168 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'hire_overdue'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 72, level3Hours: 168, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('a return date before the hire began is refused', async () => {
    const res = await call(w.app, w.supervisor, 'POST', '/api/equipment-hires', {
      projectId: w.projectId, partyId: w.vendorId, description: 'Fictional mixer', onHire: '2026-12-01', expectedOffHire: '2026-11-30',
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('HIRE_EXPECTED_BEFORE_ON');
  });

  it('a day after the return date, one ticket', async () => {
    await evaluateEscalations(w.db, at('2027-02-15'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, at('2027-02-16'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'equipment_hire', entityId: hireId, projectId: w.projectId });
    expect(tickets[0]!.title).toBe('Hire past its return date: Fictional slab shuttering, P-1, 1 day over');
    expect(tickets[0]!.title).not.toContain('₹');
    expect(tickets[0]!.since.toISOString()).toBe('2027-02-15T18:30:00.000Z');
    await evaluateEscalations(w.db, at('2027-02-20'));
    expect((await open())[0]!.title).toContain('5 days over');
  });

  it('supervisor sees it for their site', async () => {
    const seen = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'hire_overdue'), ticketVisibility(w.supervisor.id)));
    expect(seen).toHaveLength(1);
    const text = ok(await call(w.app, w.supervisor, 'GET', '/api/alerts/summary-text')).text as string;
    expect(text).not.toContain('₹');
    expect(text).not.toBe('Nothing needs attention today.');
  });

  it('open hires list has no rate', async () => {
    const rows = await openHires(w.db, w.projectId, '2027-02-20');
    expect(rows).toEqual([{ id: hireId, description: 'Fictional slab shuttering', partyName: 'Shree Cement', qty: '1.000', onHire: '2026-12-01', expectedOffHire: '2027-02-15', daysOver: 5 }]);
    expect(JSON.stringify(rows)).not.toMatch(/rate|Paise/i);
  });

  it('moving the expected date resolves it', async () => {
    ok(await call(w.app, w.manager, 'PATCH', `/api/equipment-hires/${hireId}`, { expectedOffHire: '2027-03-31', reason: 'Second slab needs it (fictional)' }));
    await evaluateEscalations(w.db, at('2027-02-21'));
    expect(await open()).toHaveLength(0);
  });

  it('off hire resolves it', async () => {
    await evaluateEscalations(w.db, at('2027-04-02'));
    expect(await open()).toHaveLength(1);
    ok(await call(w.app, w.supervisor, 'POST', `/api/equipment-hires/${hireId}/off-hire`, { offHire: '2026-12-20' }));
    await evaluateEscalations(w.db, at('2027-04-03'));
    expect(await open()).toHaveLength(0);
    expect(await openHires(w.db, w.projectId, '2027-04-03')).toEqual([]);
  });
});
