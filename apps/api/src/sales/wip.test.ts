import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WIP_NOTE } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { projects } from '../db/schema/masters.js';
import { bookings, bookingStages, units } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { wipWorksheet } from './wip.js';

// Pass 10, 2.5 (research AN1): work in progress at 31 March.
let w: BillWorld;
let A: Record<string, string>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(JSON.parse(res.body).code).toBe(code);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);

/** A booked turnkey booking of ₹40,00,000 on its own project: Slab ₹20,00,000 and Handover ₹20,00,000, at 18% GST. */
async function booking(kind: 'turnkey' | 'unit' = 'turnkey') {
  const code = 'WIP-' + randomUUID().slice(0, 6);
  const [p] = await w.db.insert(projects).values({ code, name: 'Fictional villa', type: kind === 'turnkey' ? 'turnkey' : 'development', siteAddress: 'Bhopal', stateCode: '23' }).returning();
  const unitId =
    kind === 'unit' ? (await w.db.insert(units).values({ projectId: p!.id, unitNo: 'V-1', unitType: 'Villa', areaSqft: '1500', ratePaise: 266_667, createdBy: w.owner.id }).returning())[0]!.id : null;
  const [b] = await w.db
    .insert(bookings)
    .values({
      bookingNo: 'BK/WIP/' + randomUUID().slice(0, 8),
      kind,
      unitId,
      projectId: p!.id,
      clientPartyId: w.gstClientId,
      bookingDate: '2026-12-01',
      agreementDate: '2026-12-01',
      agreementValuePaise: 400_000_000,
      gstBps: 1800,
      stage: 'booked',
      createdBy: w.accountant.id,
    })
    .returning();
  const stages = await w.db
    .insert(bookingStages)
    .values([
      { bookingId: b!.id, lineNo: 1, name: 'Slab', bps: 5000, amountPaise: 200_000_000 },
      { bookingId: b!.id, lineNo: 2, name: 'Handover', bps: 5000, amountPaise: 200_000_000 },
    ])
    .returning();
  return { id: b!.id, projectId: p!.id, projectCode: code, slabId: stages[0]!.id };
}
/** A posted cost on the project (Dr 5100). */
async function cost(projectId: string, date: string, paise: number) {
  await w.db.transaction((tx) =>
    postEntry(
      tx,
      { date, narration: 'Materials (fictional)', sourceType: 'journal_voucher', sourceId: randomUUID(), prefix: 'JV', lines: [{ accountId: A['5100']!, projectId, debitPaise: paise }, { accountId: A['2110']!, partyId: w.contractorId, creditPaise: paise }] },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}
async function demandAndPost(bookingId: string, stageId: string) {
  const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: '2026-12-20', earlyReason: 'Fictional slab done' }), 201);
  ok(await go(w.accountant, 'POST', `/api/sales-invoices/${invoiceId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/sales-invoices/${invoiceId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/sales-invoices/${invoiceId}/approve`, {}));
}
let b: Awaited<ReturnType<typeof booking>>;

beforeAll(async () => {
  w = await billWorld();
  A = { ...w.A } as Record<string, string>;
  for (const code of ['1196', '2180', '5100', '2110']) A[code] = (await systemAccount(w.db, code)).id;
  b = await booking();
  await cost(b.projectId, '2026-12-15', 180_000_000);
  await demandAndPost(b.id, b.slabId);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('work in progress at 31 March', () => {
  it('fifty-six and a quarter per cent', async () => {
    const s = await wipWorksheet(w.db, '26-27', b.id, 140_000_000);
    expect(s).toMatchObject({
      asOn: '2027-03-31',
      contractValuePaise: 400_000_000,
      costToDatePaise: 180_000_000,
      toFinishPaise: 140_000_000,
      percentBps: 5625,
      earnedPaise: 225_000_000,
      billedPaise: 200_000_000,
      differencePaise: 25_000_000,
      note: WIP_NOTE,
    });
    expect(WIP_NOTE).toBe('Percentage of completion (ICDS III). CA to confirm method and applicability.');
  });

  it('no estimate, no figure', async () => {
    const s = ok(await go(w.manager, 'GET', `/api/wip/26-27/${b.id}`));
    expect(s).toMatchObject({ costToDatePaise: 180_000_000, toFinishPaise: null, percentBps: null, earnedPaise: null, differencePaise: null, billedPaise: 200_000_000 });
  });

  it('journal and its reversal', async () => {
    const made = ok(await go(w.accountant, 'POST', `/api/wip/26-27/${b.id}/journal`, { toFinishPaise: 140_000_000 }), 201);
    expect(made.journal).toMatchObject({ toFinishPaise: 140_000_000, status: 'draft', reversalStatus: 'draft' });
    const main = ok(await go(w.accountant, 'GET', `/api/vouchers/${made.journal.voucherId}`));
    expect(main).toMatchObject({ type: 'journal', date: '2027-03-31', status: 'draft' });
    expect(main.lines.map((l: { accountId: string; projectId: string; debitPaise: number; creditPaise: number }) => [l.accountId, l.projectId, l.debitPaise, l.creditPaise])).toEqual([
      [A['1196'], b.projectId, 25_000_000, 0],
      [A['4100'], b.projectId, 0, 25_000_000],
    ]);
    const rev = ok(await go(w.accountant, 'GET', `/api/vouchers/${made.journal.reversalVoucherId}`));
    expect(rev).toMatchObject({ type: 'journal', date: '2027-04-01', status: 'draft' });
    expect(rev.lines.map((l: { accountId: string; projectId: string; debitPaise: number; creditPaise: number }) => [l.accountId, l.projectId, l.debitPaise, l.creditPaise])).toEqual([
      [A['4100'], b.projectId, 25_000_000, 0],
      [A['1196'], b.projectId, 0, 25_000_000],
    ]);
    // The lines stay as made.
    ok(await go(w.accountant, 'PATCH', `/api/vouchers/${made.journal.voucherId}`, { lines: [{ accountId: A['1196'], projectId: b.projectId, debitPaise: 30_000_000 }, { accountId: A['4100'], projectId: b.projectId, creditPaise: 30_000_000 }] }));
    fails(await go(w.accountant, 'POST', `/api/vouchers/${made.journal.voucherId}/submit`, {}), 422, 'WIP_JOURNAL_CHANGED');
    ok(await go(w.accountant, 'PATCH', `/api/vouchers/${made.journal.voucherId}`, { date: '2027-03-30', lines: [{ accountId: A['1196'], projectId: b.projectId, debitPaise: 25_000_000 }, { accountId: A['4100'], projectId: b.projectId, creditPaise: 25_000_000 }] }));
    fails(await go(w.accountant, 'POST', `/api/vouchers/${made.journal.voucherId}/submit`, {}), 422, 'WIP_JOURNAL_CHANGED');
    ok(await go(w.accountant, 'PATCH', `/api/vouchers/${made.journal.voucherId}`, { date: '2027-03-31' }));
    ok(await go(w.accountant, 'POST', `/api/vouchers/${made.journal.voucherId}/submit`, {}));
  });

  it('one pair a year', async () => {
    fails(await go(w.accountant, 'POST', `/api/wip/26-27/${b.id}/journal`, { toFinishPaise: 100_000_000 }), 409, 'WIP_JOURNAL_EXISTS');
    const s = ok(await go(w.manager, 'GET', `/api/wip/26-27/${b.id}`));
    expect(s.toFinishPaise).toBe(140_000_000);
  });

  it('billed ahead of the work credits 2180', async () => {
    const ahead = await booking();
    await cost(ahead.projectId, '2026-12-15', 40_000_000);
    await demandAndPost(ahead.id, ahead.slabId);
    // 4,00,000 of 4,00,000 + 36,00,000: 10% of 40,00,000 earned against 20,00,000 billed.
    const made = ok(await go(w.accountant, 'POST', `/api/wip/26-27/${ahead.id}/journal`, { toFinishPaise: 360_000_000 }), 201);
    expect(made).toMatchObject({ percentBps: 1000, earnedPaise: 40_000_000, differencePaise: -160_000_000 });
    const main = ok(await go(w.accountant, 'GET', `/api/vouchers/${made.journal.voucherId}`));
    expect(main.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => [l.accountId, l.debitPaise, l.creditPaise])).toEqual([
      [A['4100'], 160_000_000, 0],
      [A['2180'], 0, 160_000_000],
    ]);
  });

  it('development booking has none', async () => {
    const unit = await booking('unit');
    fails(await go(w.manager, 'GET', `/api/wip/26-27/${unit.id}`), 404, 'NOT_A_TURNKEY_BOOKING');
    fails(await go(w.accountant, 'POST', `/api/wip/26-27/${unit.id}/journal`, { toFinishPaise: 1 }), 404, 'NOT_A_TURNKEY_BOOKING');
  });

  it('supervisor cannot read it', async () => {
    fails(await go(w.supervisor, 'GET', `/api/wip/26-27/${b.id}`), 403, 'FORBIDDEN');
    fails(await go(w.manager, 'POST', `/api/wip/26-27/${b.id}/journal`, { toFinishPaise: 1 }), 403, 'FORBIDDEN');
  });
});
