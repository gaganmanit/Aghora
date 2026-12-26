import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { dlpTickets } from '../db/schema/quality.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor, issuedWorkOrder } from '../test/workOrders.js';

// Pass 10, 3.4 (research C2): retention falling due raises a ticket 15 days before.
let w: BillWorld;
let gupta: string;
let handoverId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'retention_due'), eq(escalationTickets.status, 'open')));
const at = (date: string) => new Date(`${date}T06:00:00Z`);

/** Retention on the main site for `partyId`: withheld (credit) or released (debit), as a bill or a release posts it. */
async function retention(partyId: string, amount: number, side: 'hold' | 'release') {
  const r = (await systemAccount(w.db, '2150')).id;
  await w.db.transaction((tx) =>
    postEntry(tx, {
      date: '2026-11-10', prefix: 'JV', sourceType: 'retention_fixture', sourceId: randomUUID(), narration: `Fictional retention ${side}`,
      lines: side === 'hold'
        ? [{ accountId: w.A['5100']!, projectId: w.projectId, debitPaise: amount }, { accountId: r, projectId: w.projectId, partyId, creditPaise: amount }]
        : [{ accountId: r, projectId: w.projectId, partyId, debitPaise: amount }, { accountId: w.A['1110']!, creditPaise: amount }],
    }, w.owner),
  );
}

beforeAll(async () => {
  w = await billWorld();
  gupta = await contractor(w, 'Gupta Masonry (fictional)', 'ABCPG1234K');
  const wo = await issuedWorkOrder(w, gupta, 'Fictional brickwork', { woDate: '2026-06-01' });
  ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Work complete (fictional)' }));
  await w.db.execute(sql`update work_orders set closed_at = '2026-10-01T06:00:00Z' where id = ${wo.id}`);
  await retention(gupta, 4_500_000, 'hold');
  // Handed over on 1 Apr 2026 with 24 months' defect liability: it ends on 31 Mar 2028.
  const h = ok(await call(w.app, w.manager, 'POST', '/api/handovers', {
    projectId: w.projectId, unit: 'Villa 1', handoverDate: '2026-04-01', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 24, checklist: [{ label: 'Keys', handed: true }],
  }), 201);
  ok(await call(w.app, w.manager, 'POST', `/api/handovers/${h.id}/submit`, {}));
  ok(await call(w.app, w.owner, 'POST', `/api/handovers/${h.id}/approve`, {}));
  handoverId = h.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('retention falling due', () => {
  it('the rule is in place: accountant, then owner, at 0, 72 and 168 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'retention_due'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 72, level3Hours: 168, level1Role: 'accountant', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('fifteen days before the due date', async () => {
    const row = ok(await call(w.app, w.accountant, 'GET', '/api/contracts/retention-held')).rows.find((r: { partyId: string }) => r.partyId === gupta);
    expect(row).toMatchObject({ dueOn: '2028-03-31', heldPaise: 4_500_000 });
    await evaluateEscalations(w.db, at('2028-03-15'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, at('2028-03-16'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'retention', entityId: `${gupta}:${w.projectId}`, projectId: null, link: '/retention-held' });
    expect(tickets[0]!.title).toBe('Retention falls due 31 Mar 2028: Gupta Masonry (fictional), P-1, ₹45,000');
    expect(tickets[0]!.since.toISOString()).toBe('2028-03-15T18:30:00.000Z');
  });

  it('names the defect ticket that holds it', async () => {
    await w.db.insert(dlpTickets).values({
      docNo: 'DLP/FICTIONAL/1', projectId: w.projectId, handoverId, reportedOn: '2026-12-01', reportedBy: 'Mrs A. Sharma (fictional)', description: 'Fictional seepage in the bathroom',
      category: 'civil', severity: 'minor', contractorId: gupta, dueDate: '2026-12-31', createdBy: w.owner.id,
    });
    await evaluateEscalations(w.db, at('2028-03-17'));
    const [t] = await open();
    expect(t!.title).toContain('held: 1 defect ticket');
  });

  it('supervisor sees no ticket', async () => {
    const seen = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'retention_due'), ticketVisibility(w.supervisor.id)));
    expect(seen).toHaveLength(0);
    const text = ok(await call(w.app, w.supervisor, 'GET', '/api/alerts/summary-text')).text as string;
    expect(text).not.toContain('₹');
  });

  it('release resolves it', async () => {
    await retention(gupta, 4_500_000, 'release');
    await evaluateEscalations(w.db, at('2028-03-18'));
    expect(await open()).toHaveLength(0);
  });
});
