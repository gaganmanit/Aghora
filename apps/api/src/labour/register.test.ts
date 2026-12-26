import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { labourRegister } from './register.js';

/** Pass 10, 3.7 (research L1): the register of wages and attendance, one row per labourer. */
let w: BillWorld;
let ramesh: string;
let sheets: string[] = [];
const go = (user: Signed, method: 'GET' | 'POST', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const days = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
async function postedSheet(from: string, to: string) {
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from, to }), 201);
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}
async function entry(date: string, sourceType: string, lines: Array<{ code: string; partyId?: string; projectId?: string; debitPaise?: number; creditPaise?: number }>) {
  await w.db.transaction(async (tx) => {
    const resolved = [];
    for (const l of lines) resolved.push({ accountId: (await systemAccount(tx, l.code)).id, partyId: l.partyId, projectId: l.projectId, debitPaise: l.debitPaise, creditPaise: l.creditPaise });
    return postEntry(tx, { date, narration: `Fictional ${sourceType}`, sourceType, sourceId: randomUUID(), prefix: 'JV', lines: resolved }, { id: w.owner.id, role: 'owner' });
  });
}

beforeAll(async () => {
  w = await billWorld();
  [{ id: ramesh }] = (await w.db.insert(parties).values({ type: 'labour', name: 'Ramesh (fictional)', dailyRatePaise: 80_000 }).returning({ id: parties.id })) as [{ id: string }];
  for (const date of [...days('2026-01-01', 12), ...days('2026-01-16', 13), ...days('2026-02-02', 5)]) {
    await w.db.insert(attendance).values({ projectId: w.projectId, partyId: ramesh, date, status: 'P', markedBy: w.supervisor.id });
  }
  sheets = [(await postedSheet('2026-01-01', '2026-01-15')).id, (await postedSheet('2026-01-16', '2026-01-31')).id];
  // An advance of ₹500, kharchi of ₹200 from the site's cash, and ₹10,000 paid, all in January.
  await entry('2026-01-10', 'voucher', [{ code: '1150', partyId: ramesh, debitPaise: 50_000 }, { code: '1110', creditPaise: 50_000 }]);
  await entry('2026-01-12', 'site_cash', [{ code: '1150', partyId: ramesh, projectId: w.projectId, debitPaise: 20_000 }, { code: '1160', projectId: w.projectId, creditPaise: 20_000 }]);
  await entry('2026-01-20', 'voucher', [{ code: '2120', partyId: ramesh, debitPaise: 1_000_000 }, { code: '1110', creditPaise: 1_000_000 }]);
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('labour register', () => {
  it('two January sheets make one row', async () => {
    const r = await labourRegister(w.db, { from: '2026-01-01', to: '2026-01-31' });
    expect(r.rows).toHaveLength(1);
    const sheetTotal = r.rows[0]!.earnedPaise;
    expect(r.rows[0]).toMatchObject({
      partyId: ramesh, name: 'Ramesh (fictional)', days: '25', otHours: '0', earnedPaise: 2_000_000,
      advancesPaise: 50_000, kharchiPaise: 20_000, paidPaise: 1_000_000, balancePaise: 2_000_000 - 1_000_000 - 70_000, sites: ['P-1'],
    });
    const totals = await Promise.all(sheets.map(async (id) => ok(await go(w.accountant, 'GET', `/api/wage-sheets/${id}`)).totalPaise as number));
    expect(totals[0]! + totals[1]!).toBe(sheetTotal);
    const csv = await go(w.accountant, 'GET', '/api/labour/register?from=2026-01-01&to=2026-01-31&format=csv');
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('Ramesh (fictional)');
    expect(csv.body).toContain('20000.00');
  });

  it('cancelled sheet is left out', async () => {
    const feb = await postedSheet('2026-02-01', '2026-02-07');
    expect((await labourRegister(w.db, { from: '2026-02-01', to: '2026-02-28' })).rows[0]).toMatchObject({ days: '5', earnedPaise: 400_000 });
    ok(await go(w.owner, 'POST', `/api/wage-sheets/${feb.id}/cancel`, { comment: 'Wrong week (fictional)' }));
    const r = await labourRegister(w.db, { from: '2026-02-01', to: '2026-02-28', projectId: w.projectId });
    expect(r.rows).toEqual([]);
    const jan = ok(await go(w.manager, 'GET', `/api/labour/register?from=2026-01-01&to=2026-02-28&projectId=${w.projectId}`));
    expect(jan.rows[0]).toMatchObject({ days: '25', earnedPaise: 2_000_000 });
  });

  it('supervisor cannot read it', async () => {
    expect((await go(w.supervisor, 'GET', '/api/labour/register?from=2026-01-01&to=2026-01-31')).statusCode).toBe(403);
  });
});
