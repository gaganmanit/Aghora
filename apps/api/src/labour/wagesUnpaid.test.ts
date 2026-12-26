import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { wagePaymentDue } from './wages.js';

/** Pass 10, 3.8 (research L2): wages unpaid past the Code on Wages limits, and a labourer leaving. */
let w: BillWorld;
let sheet: { id: string; docNo: string };
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const open = () => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'wages_unpaid'), eq(escalationTickets.status, 'open')));
const at = (date: string) => new Date(`${date}T06:00:00Z`);

beforeAll(async () => {
  w = await billWorld();
  w.A['1110'] = (await systemAccount(w.db, '1110')).id;
  const labourer = async (name: string) => (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise: 70_000 }).returning({ id: parties.id }))[0]!.id;
  const people = [await labourer('Suresh (fictional)'), await labourer('Mahesh (fictional)')];
  for (const partyId of people) {
    for (const date of ['2026-11-02', '2026-11-03']) await w.db.insert(attendance).values({ projectId: w.projectId, partyId, date, status: 'P', markedBy: w.supervisor.id });
  }
  const s = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: '2026-11-01', to: '2026-11-30' }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${s.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${s.id}/verify`, {}));
  sheet = ok(await go(w.owner, 'POST', `/api/wage-sheets/${s.id}/approve`, {}));
  // The monthly sheet of the test is for January 2027: only its dates move.
  await w.db.execute(sql`update wage_sheets set from_date = '2027-01-01', to_date = '2027-01-31' where id = ${sheet.id}`);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('wages unpaid past their time limit', () => {
  it('the rule is in place: manager, then owner, at 0, 24 and 72 hours', async () => {
    const [rule] = await w.db.select().from(escalationRules).where(eq(escalationRules.source, 'wages_unpaid'));
    expect(rule).toMatchObject({ level1Hours: 0, level2Hours: 24, level3Hours: 72, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner', active: true });
  });

  it('weekly sheet is due two days after', () => {
    expect(wagePaymentDue({ fromDate: '2027-01-04', toDate: '2027-01-10' })).toBe('2027-01-12');
    expect(wagePaymentDue({ fromDate: '2027-01-01', toDate: '2027-01-16' })).toBe('2027-01-18');
    expect(wagePaymentDue({ fromDate: '2027-01-01', toDate: '2027-01-31' })).toBe('2027-02-07');
    expect(wagePaymentDue({ fromDate: '2027-12-01', toDate: '2027-12-31' })).toBe('2028-01-07');
  });

  it('monthly sheet unpaid on 8 February', async () => {
    await evaluateEscalations(w.db, at('2027-02-07'));
    expect(await open()).toHaveLength(0);
    await evaluateEscalations(w.db, at('2027-02-08'));
    const tickets = await open();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ entityType: 'wage_sheet', entityId: sheet.id, projectId: w.projectId, link: `/labour/wage-sheets/${sheet.id}` });
    expect(tickets[0]!.title).toBe(`Wages not paid by 7 Feb 2027: ${sheet.docNo}, P-1, 2 labourers`);
    expect(tickets[0]!.title).not.toContain('₹');
    expect(tickets[0]!.since.toISOString()).toBe('2027-02-07T18:30:00.000Z');
  });

  it('payment resolves it', async () => {
    const v = ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/pay`, { cashBankAccountId: w.A['1110'], setOffAdvances: false }), 201);
    await attachReceipt(w, v.id);
    ok(await go(w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/vouchers/${v.id}/verify`, {}));
    expect(ok(await go(w.owner, 'POST', `/api/vouchers/${v.id}/approve`, {})).status).toBe('posted');
    await evaluateEscalations(w.db, at('2027-02-09'));
    expect(await open()).toHaveLength(0);
  });

  it('leaving labourer owed two thousand', async () => {
    const [{ id: ramu }] = (await w.db.insert(parties).values({ type: 'labour', name: 'Ramu (fictional)', dailyRatePaise: 50_000 }).returning({ id: parties.id })) as [{ id: string }];
    await w.db.transaction(async (tx) =>
      postEntry(tx, {
        date: '2026-12-20', narration: 'Fictional wages', sourceType: 'test', sourceId: randomUUID(), prefix: 'JV',
        lines: [
          { accountId: (await systemAccount(tx, '5200')).id, projectId: w.projectId, debitPaise: 200_000 },
          { accountId: (await systemAccount(tx, '2120')).id, partyId: ramu, creditPaise: 200_000 },
        ],
      }, { id: w.owner.id, role: 'owner' }),
    );
    const refused = await go(w.accountant, 'PATCH', `/api/parties/${ramu}`, { active: false });
    expect(refused.statusCode, refused.body).toBe(409);
    const body = JSON.parse(refused.body) as { code: string; message: string };
    expect(body.code).toBe('LABOUR_BALANCE_DUE');
    expect(body.message).toBe('Ramu (fictional) is owed ₹2,000. Pay within two working days of leaving (Code on Wages 2019, section 17(2); CA to confirm).');
    expect(body.message).toContain('₹2,000');
    expect(body.message).toContain('two working days');
    const saved = ok(await go(w.accountant, 'PATCH', `/api/parties/${ramu}`, { active: false, confirmBalanceDue: true }));
    expect(saved.active).toBe(false);
    const [row] = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, ramu), eq(auditLog.action, 'update')));
    expect(row!.after).toMatchObject({ active: false, balanceDueOnLeavingPaise: 200_000 });
    // A labourer owed nothing leaves without a question.
    const [{ id: nil }] = (await w.db.insert(parties).values({ type: 'labour', name: 'Kishan (fictional)', dailyRatePaise: 50_000 }).returning({ id: parties.id })) as [{ id: string }];
    expect(ok(await go(w.accountant, 'PATCH', `/api/parties/${nil}`, { active: false })).active).toBe(false);
  });
});
