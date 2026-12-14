import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { openBills } from '../analytics/outstanding.js';
import { purchaseBills } from '../db/schema/bills.js';
import { users } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
const today = todayIst(),
  path = '/api/dashboard/supplier-review';
const day = (offset: number) => new Date(Date.parse(today + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const read = (r: Awaited<ReturnType<typeof call>>, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
beforeAll(async () => {
  w = await billWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});
const get = (actor: Signed = w.accountant, suffix = '') => call(w.app, actor, 'GET', path + suffix);
async function supplier(creditDays: number | null = 0, type: 'vendor' | 'contractor' = 'vendor') {
  const [party] = await w.db
    .insert(parties)
    .values({ type, name: 'Fictional review supplier ' + randomUUID(), stateCode: '23', creditDays })
    .returning();
  return party!;
}
async function bill(partyId: string, offset = 0, amount = 1000, projectId: string | null = w.projectId, createdAt?: Date, posted = true) {
  let b = read(
    await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
      partyId,
      projectId,
      billDate: day(offset),
      billNo: 'FICTIONAL-' + randomUUID(),
      placeOfSupply: '23',
      lines: [{ description: 'Fictional review charge', accountId: w.A['5800'], qty: '1', unit: 'lot', ratePaise: amount, gstBps: 0 }],
    }),
    201,
  );
  if (createdAt) await w.db.update(purchaseBills).set({ createdAt }).where(eq(purchaseBills.id, b.id));
  if (!posted) return b;
  read(
    await upload(
      w.app,
      w.accountant,
      { docType: 'purchase_bill', docId: b.id },
      { filename: 'fictional.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' },
    ),
    201,
  );
  for (const [actor, action] of [
    [w.accountant, 'submit'],
    [w.manager, 'verify'],
    [w.owner, 'approve'],
  ] as const)
    b = read(await call(w.app, actor, 'POST', '/api/purchase-bills/' + b.id + '/' + action, {}));
  return b;
}
function settlement(partyId: string, amount: number, offset = 0) {
  return w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        date: day(offset),
        prefix: 'PV',
        sourceType: 'supplier_review_fixture',
        sourceId: randomUUID(),
        narration: 'Fictional supplier settlement or credit',
        lines: [
          { accountId: w.A['2110']!, partyId, debitPaise: amount },
          { accountId: w.A['1110']!, creditPaise: amount },
        ],
      },
      w.owner,
    ),
  );
}
const forParty = (body: any, partyId: string) => body.bills.filter((b: any) => b.partyId === partyId);

it('enforces reports authority and a today-only query with no report writes', async () => {
  expect((await w.app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
  expect((await get(w.supervisor)).statusCode).toBe(403);
  const before = await w.db.execute(
    sql`select (select count(*) from audit_log)::int as audit, (select count(*) from journal_entries)::int as entries`,
  );
  for (const actor of [w.owner, w.manager, w.accountant]) {
    const reply = await get(actor),
      body = read(reply);
    expect(body.asOf).toBe(today);
    expect(Object.keys(body).sort()).toEqual(['asOf', 'bills']);
    expect(reply.headers['cache-control']).toBe('no-store');
  }
  for (const suffix of ['?date=' + day(1), '?projectId=' + w.projectId, '?limit=1'])
    expect((await get(w.owner, suffix)).statusCode).toBe(400);
  expect(
    (await w.db.execute(sql`select (select count(*) from audit_log)::int as audit, (select count(*) from journal_entries)::int as entries`))
      .rows,
  ).toEqual(before.rows);
  await w.db.update(users).set({ active: false }).where(eq(users.id, w.accountant.id));
  try {
    expect((await get(w.accountant)).statusCode).toBe(401);
  } finally {
    await w.db.update(users).set({ active: true }).where(eq(users.id, w.accountant.id));
  }
});

it('returns only posted vendor purchase bills with current project names and a minimal stable shape', async () => {
  const vendor = await supplier(),
    contractor = await supplier();
  const b = await bill(vendor.id),
    draft = await bill(vendor.id, 0, 2000, w.projectId, undefined, false);
  await w.db.update(parties).set({ type: 'contractor' }).where(eq(parties.id, contractor.id));
  const excluded = await bill(contractor.id);
  const body = read(await get()),
    rows = forParty(body, vendor.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toEqual({
    id: b.id,
    docNo: b.billNo,
    partyId: vendor.id,
    partyName: vendor.name,
    projectId: w.projectId,
    projectName: 'Verma House',
    date: today,
    dueDate: today,
    outstandingPaise: 1000,
  });
  expect(body.bills.some((x: any) => x.id === draft.id || x.id === excluded.id)).toBe(false);
});

it('keeps future payments, future credits and future bills outside today while preserving forecast defaults', async () => {
  const vendor = await supplier();
  const current = await bill(vendor.id, -1, 1000),
    future = await bill(vendor.id, 3, 2000);
  await settlement(vendor.id, 600, 2);
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        date: day(2),
        prefix: 'JV',
        sourceType: 'supplier_review_fixture',
        sourceId: randomUUID(),
        narration: 'Fictional future supplier credit',
        lines: [
          { accountId: w.A['2110']!, partyId: vendor.id, debitPaise: 200 },
          { accountId: w.A['5800']!, creditPaise: 200 },
        ],
      },
      w.owner,
    ),
  );
  const body = read(await get());
  expect(forParty(body, vendor.id).map((b: any) => [b.id, b.outstandingPaise])).toEqual([[current.id, 1000]]);
  expect(body.bills.some((b: any) => b.id === future.id)).toBe(false);
  // Existing forecasts deliberately net known future settlements and include future obligations.
  const forecast = (await openBills(w.db)).filter((b) => b.partyId === vendor.id);
  expect(forecast.reduce((n, b) => n + b.outstandingPaise, 0)).toBe(2200);
  expect(forecast.some((b) => b.id === future.id)).toBe(true);
});

it('applies a current supplier credit and dates a payment reversal without using its future effect today', async () => {
  const vendor = await supplier();
  await bill(vendor.id);
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        date: today,
        prefix: 'JV',
        sourceType: 'supplier_review_fixture',
        sourceId: randomUUID(),
        narration: 'Fictional current supplier credit',
        lines: [
          { accountId: w.A['2110']!, partyId: vendor.id, debitPaise: 200 },
          { accountId: w.A['5800']!, creditPaise: 200 },
        ],
      },
      w.owner,
    ),
  );
  const paid = await settlement(vendor.id, 300);
  await w.db.transaction((tx) => reverseEntry(tx, paid.entryId, { date: day(1), reason: 'Fictional future payment reversal' }, w.owner));
  expect(forParty(read(await get()), vendor.id).map((b: any) => b.outstandingPaise)).toEqual([500]);
  expect(
    (await openBills(w.db, undefined, { asOf: day(1), vendorsOnly: true }))
      .filter((b) => b.partyId === vendor.id)
      .map((b) => b.outstandingPaise),
  ).toEqual([800]);
});

it('allocates partial supplier balances globally before project filtering and respects credit-day boundaries', async () => {
  const vendor = await supplier(2);
  const oldest = await bill(vendor.id, -3, 1000, w.otherProjectId),
    due = await bill(vendor.id, -2, 1000, w.projectId),
    upcoming = await bill(vendor.id, 0, 1000, null);
  await settlement(vendor.id, 1500);
  const rows = forParty(read(await get()), vendor.id);
  expect(rows.map((b: any) => [b.id, b.dueDate, b.outstandingPaise, b.projectName])).toEqual([
    [due.id, today, 500, 'Verma House'],
    [upcoming.id, day(2), 1000, null],
  ]);
  expect(rows.some((b: any) => b.id === oldest.id)).toBe(false);
  const project = await openBills(w.db, w.projectId, { asOf: today, vendorsOnly: true });
  expect(project.filter((b) => b.partyId === vendor.id).map((b) => [b.id, b.outstandingPaise])).toEqual([[due.id, 500]]);
});

it('settles the earlier-created same-day bill first and breaks identical timestamps by id', async () => {
  const vendor = await supplier();
  const earlier = await bill(vendor.id, 0, 1000, w.projectId, new Date(today + 'T00:00:00Z'));
  const later = await bill(vendor.id, 0, 1000, w.projectId, new Date(today + 'T00:00:01Z'));
  await settlement(vendor.id, 1200);
  expect(forParty(read(await get()), vendor.id).map((b: any) => [b.id, b.outstandingPaise])).toEqual([[later.id, 800]]);
  expect(earlier.id).not.toBe(later.id);
  const tied = await supplier(),
    stamp = new Date(today + 'T00:00:00Z');
  const bills = [
    await bill(tied.id, 0, 1000, w.projectId, stamp),
    await bill(tied.id, 0, 1000, w.otherProjectId, stamp),
    await bill(tied.id, 0, 1000, null, stamp),
  ].sort((a, b) => a.id.localeCompare(b.id));
  await settlement(tied.id, 1500);
  const rows = forParty(read(await get()), tied.id);
  expect(new Map(rows.map((b: any) => [b.id, b.outstandingPaise]))).toEqual(
    new Map([
      [bills[2]!.id, 1000],
      [bills[1]!.id, 500],
    ]),
  );
});

it('clamps supplier credit balances to zero and does not lose remaining records to pagination', async () => {
  const prepaid = await supplier(null);
  await bill(prepaid.id);
  await settlement(prepaid.id, 2000);
  expect(forParty(read(await get()), prepaid.id)).toEqual([]);
  const vendor = await supplier();
  const ids: string[] = [];
  for (let i = 0; i < 11; i++) ids.push((await bill(vendor.id)).id);
  const rows = forParty(read(await get()), vendor.id);
  expect(rows).toHaveLength(11);
  expect(rows.reduce((n: number, b: any) => n + b.outstandingPaise, 0)).toBe(11000);
  expect(rows.map((b: any) => b.id).sort()).toEqual(ids.sort());
});

it('keeps document allocation and control balances in one snapshot across a concurrent settlement', async () => {
  const vendor = await supplier();
  await bill(vendor.id, 0, 1000);
  const original = pg.Client.prototype.query;
  let reached!: () => void,
    resume!: () => void,
    armed = true;
  const ready = new Promise<void>((resolve) => {
      reached = resolve;
    }),
    free = new Promise<void>((resolve) => {
      resume = resolve;
    });
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const config = args[0] as string | { text?: string },
      text = typeof config === 'string' ? config : (config?.text ?? '');
    if (armed && text.startsWith('select') && text.includes('from "journal_lines"') && text.includes('sum(')) {
      armed = false;
      reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  const reading = get();
  try {
    await Promise.race([
      ready,
      new Promise((_, reject) => setTimeout(() => reject(Error('Report did not read its control balances')), 5000)),
    ]);
    await settlement(vendor.id, 600);
  } finally {
    resume();
    spy.mockRestore();
  }
  expect(forParty(read(await reading), vendor.id)[0].outstandingPaise).toBe(1000);
  expect(forParty(read(await get()), vendor.id)[0].outstandingPaise).toBe(400);
});

it('shows the current liability on a cancelled bill until its scheduled reversal date', async () => {
  const vendor = await supplier();
  const target = await bill(vendor.id, 0, 1000);
  read(
    await call(w.app, w.owner, 'POST', '/api/purchase-bills/' + target.id + '/cancel', {
      comment: 'Fictional tomorrow reversal',
      date: day(1),
    }),
  );
  const current = forParty(read(await get()), vendor.id);
  expect(current).toMatchObject([{ id: target.id, outstandingPaise: 1000, reversalDate: day(1) }]);
  expect((await openBills(w.db, undefined, { asOf: day(1), vendorsOnly: true })).filter((b) => b.partyId === vendor.id)).toEqual([]);
  expect((await openBills(w.db)).filter((b) => b.partyId === vendor.id)).toEqual([]);
});
