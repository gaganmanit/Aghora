import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w.ctx.close();
});

it('keeps same-day balances in recorded order, with the original before a simultaneous reversal in the ledger and CSV', async () => {
  const [worker] = await w.db.insert(parties).values({ type: 'labour', name: 'Ledger fixture' }).returning({ id: parties.id });
  const expense = (await systemAccount(w.db, '5200')).id;
  const payable = (await systemAccount(w.db, '2120')).id;
  const day = '2026-12-10';
  const actor = { id: w.owner.id, role: w.owner.role };
  const wage = (date: string, amount: number) => ({
    sourceType: 'wage_sheet',
    sourceId: randomUUID(),
    prefix: 'WS',
    date,
    narration: 'Wages',
    lines: [
      { accountId: expense, projectId: w.projectId, debitPaise: amount },
      { accountId: payable, partyId: worker!.id, creditPaise: amount },
    ],
  });
  const sheet = await w.db.transaction((tx) => postEntry(tx, wage(day, 140000), actor));
  const payment = await w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        sourceType: 'payment_voucher',
        sourceId: randomUUID(),
        prefix: 'PV',
        date: day,
        narration: 'Local payment',
        lines: [
          { accountId: payable, partyId: worker!.id, debitPaise: 50000 },
          { accountId: w.A['1110']!, creditPaise: 50000 },
        ],
      },
      actor,
    ),
  );
  // Both entries get the same transaction timestamp. REV sorts ahead of WS alphabetically.
  const [second, reversal] = await w.db.transaction(async (tx) => {
    const entry = await postEntry(tx, wage(day, 30000), actor);
    return [entry, await reverseEntry(tx, entry.entryId, { date: day, reason: 'Fixture correction' }, actor)] as const;
  });
  // A later recording for an earlier accounting date must remain first.
  const earlier = await w.db.transaction((tx) => postEntry(tx, wage('2026-12-09', 10000), actor));
  const url = `/api/reports/ledger?accountId=${payable}&partyId=${worker!.id}&from=2026-12-09&to=${day}`;
  const result = await call(w.app, w.accountant, 'GET', url);
  expect(result.statusCode, result.body).toBe(200);
  const rows = result.json().rows;
  const order = [earlier, sheet, payment, second, reversal].map((row) => row.entryNo);
  expect(rows.map((row: { entryNo: string }) => row.entryNo)).toEqual(order);
  expect(rows.map((row: { balancePaise: number }) => row.balancePaise)).toEqual([-10000, -150000, -100000, -130000, -100000]);
  const csv = await call(w.app, w.accountant, 'GET', url + '&format=csv');
  expect(csv.statusCode).toBe(200);
  const lines = csv.body.trim().split('\r\n').slice(2, -1);
  expect(lines.map((line) => line.split(',')[1])).toEqual(order);
  expect(lines.map((line) => line.split(',').at(-1))).toEqual(['-100.00', '-1500.00', '-1000.00', '-1300.00', '-1000.00']);
});

it('keeps a reversal after its source if the reversing transaction started earlier', async () => {
  const [worker] = await w.db.insert(parties).values({ type: 'labour', name: 'Overlapping ledger fixture' }).returning({ id: parties.id });
  const expense = (await systemAccount(w.db, '5200')).id;
  const payable = (await systemAccount(w.db, '2120')).id;
  const date = '2026-12-11';
  const actor = { id: w.owner.id, role: w.owner.role };
  const [original, reversal] = await w.db.transaction(async (tx) => {
    // PostgreSQL now() reflects transaction start, even after another session has committed.
    await tx.execute(sql`select now()`);
    const entry = await w.db.transaction((other) =>
      postEntry(
        other,
        {
          date,
          narration: 'Original',
          sourceId: randomUUID(),
          sourceType: 'wage_sheet',
          prefix: 'WS',
          lines: [
            { accountId: expense, projectId: w.projectId, debitPaise: 50000 },
            { accountId: payable, partyId: worker!.id, creditPaise: 50000 },
          ],
        },
        actor,
      ),
    );
    return [entry, await reverseEntry(tx, entry.entryId, { date, reason: 'Fixture adjustment' }, actor)] as const;
  });
  const response = await call(
    w.app,
    w.accountant,
    'GET',
    `/api/reports/ledger?accountId=${payable}&partyId=${worker!.id}&from=${date}&to=${date}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().rows).toMatchObject([
    { entryNo: original.entryNo, balancePaise: -50000 },
    { entryNo: reversal.entryNo, balancePaise: 0 },
  ]);
});
