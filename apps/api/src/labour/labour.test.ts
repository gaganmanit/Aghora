import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { fyOf } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { createWageSheet } from './wages.js';
import { parties, projects } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, entryLines, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
/** Labourers: Ramesh ₹700/day, Suresh ₹600/day, Mahesh ₹650/day. */
let ramesh: string;
let suresh: string;
let mahesh: string;

/** The site: Bhopal, 200 m geofence. */
const SITE = { lat: 23.2599, lng: 77.4126 };
/** About 1.1 km north of the site. */
const AWAY = { lat: 23.2699, lng: 77.4126 };

/** Today (IST) minus `n` days, as YYYY-MM-DD. */
function day(n: number): string {
  const d = new Date(`${todayIst()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  w = await billWorld();
  const labourer = async (name: string, dailyRatePaise: number | null) => {
    const [row] = await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise }).returning({ id: parties.id });
    return row!.id;
  };
  ramesh = await labourer('Ramesh', 70_000);
  suresh = await labourer('Suresh', 60_000);
  mahesh = await labourer('Mahesh', 65_000);
  for (const code of ['1150', '2120', '5200']) w.A[code] = (await systemAccount(w.db, code)).id;
  await w.db
    .update(projects)
    .set({ geofenceLat: SITE.lat, geofenceLng: SITE.lng, geofenceRadiusM: 200 })
    .where(eq(projects.id, w.projectId));
});

afterAll(async () => {
  await w.ctx.close();
});

const actor = (u: Signed) => ({ id: u.id, role: u.role });

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) =>
  call(w.app, user, method, url, payload);

const mark = (user: Signed, date: string, entries: unknown[], extra: Record<string, unknown> = {}, projectId = w.projectId) =>
  go(user, 'PUT', `/api/projects/${projectId}/attendance/${date}`, { entries, ...extra });

async function marked(user: Signed, date: string, entries: unknown[], extra: Record<string, unknown> = {}) {
  const res = await mark(user, date, entries, extra);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const grid = (user: Signed, from: string, to: string, projectId = w.projectId) =>
  go(user, 'GET', `/api/projects/${projectId}/attendance?from=${from}&to=${to}`);

const createSheet = (user: Signed, from: string, to: string, projectId = w.projectId) =>
  go(user, 'POST', '/api/wage-sheets', { projectId, from, to });

const act = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) =>
  go(user, 'POST', `/api/wage-sheets/${id}/${action}`, body);

const balance = async (partyId: string) => {
  const res = await go(w.accountant, 'GET', `/api/labour/${partyId}/balance`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

function expectCode(res: { statusCode: number; json(): { code: string }; body: string }, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}

/** Wage sheet of the brief's example, created in 'wage sheets' and posted later. */
let sheetId: string;

describe('attendance', () => {
  it('a supervisor marks three labourers P / H / A on their project, inside the geofence', async () => {
    const res = await marked(
      w.supervisor,
      day(1),
      [
        { partyId: ramesh, status: 'P', otHours: 2 },
        { partyId: suresh, status: 'H' },
        { partyId: mahesh, status: 'A' },
      ],
      SITE,
    );
    expect(res).toMatchObject({ projectId: w.projectId, date: day(1), outsideGeofence: [], distanceM: 0 });
    expect(res.entries).toEqual([
      { partyId: ramesh, status: 'P', otHours: '2.0', taskId: null, outsideGeofence: false },
      { partyId: suresh, status: 'H', otHours: '0.0', taskId: null, outsideGeofence: false },
      { partyId: mahesh, status: 'A', otHours: '0.0', taskId: null, outsideGeofence: false },
    ]);
    const rows = await w.db.select().from(attendance).where(eq(attendance.date, day(1)));
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.markedBy === w.supervisor.id && r.projectId === w.projectId && r.wageSheetId === null)).toBe(true);
  });

  it('re-marking the same day updates the rows (upsert)', async () => {
    await marked(w.supervisor, day(1), [{ partyId: suresh, status: 'P' }]);
    await marked(w.supervisor, day(1), [{ partyId: suresh, status: 'H' }], SITE);
    const rows = await w.db.select().from(attendance).where(and(eq(attendance.date, day(1)), eq(attendance.partyId, suresh)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'H', lat: SITE.lat, lng: SITE.lng });
  });

  it('a supervisor cannot mark or view another project (403); accountants cannot mark', async () => {
    expectCode(await mark(w.supervisor, day(1), [{ partyId: ramesh, status: 'P' }], {}, w.otherProjectId), 403, 'PROJECT_FORBIDDEN');
    expectCode(await grid(w.supervisor, day(7), day(0), w.otherProjectId), 403, 'PROJECT_FORBIDDEN');
    expectCode(await mark(w.accountant, day(1), [{ partyId: ramesh, status: 'P' }]), 403, 'FORBIDDEN');
  });

  it('a marking outside the geofence is saved, flagged and listed in the response', async () => {
    const res = await marked(
      w.supervisor,
      day(2),
      [
        { partyId: ramesh, status: 'P', otHours: '2' },
        { partyId: suresh, status: 'P' },
      ],
      AWAY,
    );
    expect(res.outsideGeofence).toEqual([ramesh, suresh]);
    expect(res.distanceM).toBeGreaterThan(1000);
    expect(res.distanceM).toBeLessThan(1200);
    expect(res.entries.every((e: { outsideGeofence: boolean }) => e.outsideGeofence)).toBe(true);
    const rows = await w.db.select().from(attendance).where(eq(attendance.date, day(2)));
    expect(rows.map((r) => r.outsideGeofence)).toEqual([true, true]);
  });

  it('without a position nothing is flagged', async () => {
    const res = await marked(w.supervisor, day(3), [{ partyId: ramesh, status: 'P' }]);
    expect(res).toMatchObject({ outsideGeofence: [], distanceM: null });
  });

  it('future dates are 422 FUTURE_DATE; over 7 days back needs a manager or the owner', async () => {
    expectCode(await mark(w.supervisor, day(-1), [{ partyId: ramesh, status: 'P' }]), 422, 'FUTURE_DATE');
    expectCode(await mark(w.manager, day(-1), [{ partyId: ramesh, status: 'P' }]), 422, 'FUTURE_DATE');
    expectCode(await mark(w.supervisor, day(8), [{ partyId: ramesh, status: 'P' }]), 403, 'BACKDATE_NOT_ALLOWED');
    await marked(w.supervisor, day(7), [{ partyId: ramesh, status: 'H' }]);
    await marked(w.manager, day(8), [{ partyId: ramesh, status: 'P' }]);
    await marked(w.owner, day(30), [{ partyId: mahesh, status: 'A' }]);
  });

  it('only active labour parties; one project per labourer per day', async () => {
    expectCode(await mark(w.supervisor, day(1), [{ partyId: w.vendorId, status: 'P' }]), 422, 'BAD_PARTY');
    expectCode(
      await mark(w.supervisor, day(1), [{ partyId: '00000000-0000-4000-8000-000000000000', status: 'P' }]),
      422,
      'UNKNOWN_REFERENCE',
    );
    // Pass 12, 3.4: a full day already on the first job: more than a day is refused.
    expectCode(await mark(w.manager, day(1), [{ partyId: ramesh, status: 'P' }], {}, w.otherProjectId), 409, 'ATTENDANCE_MORE_THAN_A_DAY');
    // A bad body is 400 (OT on an absent day).
    expectCode(await mark(w.supervisor, day(1), [{ partyId: ramesh, status: 'A', otHours: 1 }]), 400, 'VALIDATION');
  });

  it('the grid lists each labourer by day; the supervisor view has no money', async () => {
    const office = await grid(w.accountant, day(3), day(1));
    expect(office.statusCode, office.body).toBe(200);
    const body = office.json();
    expect(body).toMatchObject({ projectId: w.projectId, from: day(3), to: day(1) });
    expect(body.labourers.map((l: { name: string }) => l.name)).toEqual(['Mahesh', 'Ramesh', 'Suresh']);
    const r = body.labourers.find((l: { partyId: string }) => l.partyId === ramesh);
    expect(r.dailyRatePaise).toBe(70_000);
    expect(Object.keys(r.days).sort()).toEqual([day(3), day(2), day(1)].sort());
    expect(r.days[day(1)]).toMatchObject({ status: 'P', otHours: '2.0', outsideGeofence: false, locked: false, wageSheetId: null });
    expect(r.days[day(2)]).toMatchObject({ status: 'P', outsideGeofence: true });

    const sup = await grid(w.supervisor, day(3), day(1));
    expect(sup.statusCode, sup.body).toBe(200);
    const sr = sup.json().labourers.find((l: { partyId: string }) => l.partyId === ramesh);
    expect(sr).not.toHaveProperty('dailyRatePaise');
    expect(sr.days[day(1)]).not.toHaveProperty('wageSheetId');
    expect(sr.days[day(1)]).toMatchObject({ status: 'P', otHours: '2.0', locked: false });
    expect(JSON.stringify(sup.json())).not.toMatch(/paise/i);

    expectCode(await grid(w.accountant, day(1), day(3)), 400, 'VALIDATION');
  });

  it('markings of the same labourers in opposite orders, with a wage sheet, never deadlock (consistent lock order)', async () => {
    const d = day(40);
    const ids = [ramesh, suresh, mahesh];
    const entries = (order: string[]) => order.map((partyId) => ({ partyId, status: 'P' }));
    await marked(w.manager, d, entries(ids)); // rows exist, so the next markings lock them
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all([
        mark(w.manager, d, entries(ids)),
        mark(w.owner, d, entries([...ids].reverse())),
        mark(w.manager, d, entries([ids[1]!, ids[2]!, ids[0]!])),
        createSheet(w.accountant, d, d),
      ]);
      // Whoever loses the race is refused cleanly (409 locked / 422 nothing to pay); a deadlock would be a 500.
      for (const r of results) expect([200, 201, 409, 422], r.body).toContain(r.statusCode);
      if (results[3]!.statusCode === 201) {
        await act(w.accountant, results[3]!.json().id, 'discard');
        break;
      }
    }
  });
});

describe('wage sheets', () => {
  it("builds the brief's example: ₹700/day, 5P + 2H + 4 OT hours → ₹4,550.00 (rate snapshotted)", async () => {
    // Ramesh so far: P on days 1-3 (OT 2 + 2), H on day 7. Add P on days 4-5 and H on day 6.
    await marked(w.supervisor, day(4), [{ partyId: ramesh, status: 'P' }]);
    await marked(w.supervisor, day(5), [{ partyId: ramesh, status: 'P' }]);
    await marked(w.supervisor, day(6), [{ partyId: ramesh, status: 'H' }]);

    const res = await createSheet(w.accountant, day(7), day(1));
    expect(res.statusCode, res.body).toBe(201);
    const sheet = res.json();
    sheetId = sheet.id;
    expect(sheet).toMatchObject({
      projectId: w.projectId,
      fromDate: day(7),
      toDate: day(1),
      status: 'draft',
      docNo: null,
      hoursPerDay: '8',
      otMultiplier: '1',
      totalPaise: 455_000 + 90_000,
    });
    // Mahesh was only absent: no line.
    expect(sheet.lines).toEqual([
      {
        lineNo: 1,
        partyId: ramesh,
        partyName: 'Ramesh',
        presentDays: 5,
        halfDays: 2,
        days: '6.0',
        otHours: '4.0',
        dailyRatePaise: 70_000,
        otPaise: 35_000,
        amountPaise: 455_000,
        belowMinimum: null,
        setOffPaise: null,
        netPaidPaise: null,
      },
      {
        lineNo: 2,
        partyId: suresh,
        partyName: 'Suresh',
        presentDays: 1,
        halfDays: 1,
        days: '1.5',
        otHours: '0.0',
        dailyRatePaise: 60_000,
        otPaise: 0,
        amountPaise: 90_000,
        belowMinimum: null,
        setOffPaise: null,
        netPaidPaise: null,
      },
    ]);
    // Every row in the range is held by the sheet, absent days included; day 8 is outside it.
    const held = await w.db.select().from(attendance).where(eq(attendance.wageSheetId, sheetId));
    expect(held).toHaveLength(10);
    const [day8] = await w.db.select().from(attendance).where(and(eq(attendance.partyId, ramesh), eq(attendance.date, day(8))));
    expect(day8!.wageSheetId).toBeNull();

    // Changing the rate later does not change the sheet.
    await w.db.update(parties).set({ dailyRatePaise: 75_000 }).where(eq(parties.id, ramesh));
    const again = await go(w.accountant, 'GET', `/api/wage-sheets/${sheetId}`);
    expect(again.json().lines[0].dailyRatePaise).toBe(70_000);
    await w.db.update(parties).set({ dailyRatePaise: 70_000 }).where(eq(parties.id, ramesh));
  });

  it('attendance held by a draft sheet is not added to a second sheet, and cannot be edited', async () => {
    expectCode(await createSheet(w.accountant, day(7), day(1)), 422, 'NO_ATTENDANCE');
    // An overlapping range takes only the free row (day 8).
    const res = await createSheet(w.accountant, day(8), day(1));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().lines).toEqual([expect.objectContaining({ partyId: ramesh, presentDays: 1, halfDays: 0, amountPaise: 70_000 })]);
    const second = res.json().id;

    expectCode(await mark(w.supervisor, day(1), [{ partyId: ramesh, status: 'A' }]), 409, 'ATTENDANCE_LOCKED');
    expectCode(await mark(w.manager, day(8), [{ partyId: ramesh, status: 'H' }]), 409, 'ATTENDANCE_LOCKED');
    // The grid shows held rows as locked (to supervisors too, without the sheet id).
    const sup = await grid(w.supervisor, day(1), day(1));
    expect(sup.json().labourers.find((l: { partyId: string }) => l.partyId === ramesh).days[day(1)].locked).toBe(true);

    // Discarding the second sheet releases day 8.
    const discard = await act(w.accountant, second, 'discard');
    expect(discard.statusCode, discard.body).toBe(200);
    expect(discard.json()).toMatchObject({ status: 'cancelled', docNo: null });
    const free = await w.db.select().from(attendance).where(and(eq(attendance.date, day(8)), isNull(attendance.wageSheetId)));
    expect(free).toHaveLength(1);
  });

  it('a sheet being built holds its rows: a second sheet and a marking wait, then find them taken', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let built!: () => void;
    const builtSignal = new Promise<void>((r) => (built = r));
    const inFlight = w.db.transaction(async (tx) => {
      const sheet = await createWageSheet(tx, { projectId: w.projectId, from: day(8), to: day(8) }, actor(w.accountant));
      built();
      await gate; // hold the transaction (and the row locks) open
      return sheet;
    });
    await builtSignal;

    const finished: string[] = [];
    const second = createSheet(w.owner, day(8), day(8)).then((r) => (finished.push('sheet'), r));
    const marking = mark(w.manager, day(8), [{ partyId: ramesh, status: 'H' }]).then((r) => (finished.push('mark'), r));
    await new Promise((r) => setTimeout(r, 300));
    expect(finished).toEqual([]); // both blocked on the locked row

    release();
    const first = await inFlight;
    expectCode(await second, 422, 'NO_ATTENDANCE');
    expectCode(await marking, 409, 'ATTENDANCE_LOCKED');
    expect((await act(w.accountant, first.id, 'discard')).statusCode).toBe(200);
  });

  it('refusals: no attendance, future end, unknown project, labourer without a daily rate', async () => {
    expectCode(await createSheet(w.accountant, day(60), day(50)), 422, 'NO_ATTENDANCE');
    // Only an absent day in range: nothing to pay.
    expectCode(await createSheet(w.accountant, day(30), day(30)), 422, 'NO_ATTENDANCE');
    expectCode(await createSheet(w.accountant, day(1), day(-1)), 422, 'FUTURE_DATE');
    expectCode(await createSheet(w.accountant, day(2), day(1), '00000000-0000-4000-8000-000000000000'), 422, 'UNKNOWN_REFERENCE');
    expectCode(await createSheet(w.accountant, day(1), day(2)), 400, 'VALIDATION');

    const [naresh] = await w.db.insert(parties).values({ type: 'labour', name: 'Naresh' }).returning({ id: parties.id });
    await marked(w.manager, day(9), [{ partyId: naresh!.id, status: 'P' }]);
    expectCode(await createSheet(w.accountant, day(9), day(9)), 422, 'LABOUR_RATE_MISSING');
    // Nothing was held by the refused sheet.
    const [row] = await w.db.select().from(attendance).where(eq(attendance.partyId, naresh!.id));
    expect(row!.wageSheetId).toBeNull();
  });

  it('supervisors and managers cannot create wage sheets; supervisors cannot see them or balances', async () => {
    expectCode(await createSheet(w.supervisor, day(8), day(8)), 403, 'FORBIDDEN');
    expectCode(await go(w.supervisor, 'GET', '/api/wage-sheets'), 403, 'FORBIDDEN');
    expectCode(await go(w.supervisor, 'GET', `/api/wage-sheets/${sheetId}`), 403, 'FORBIDDEN');
    expectCode(await go(w.supervisor, 'GET', `/api/labour/${ramesh}/balance`), 403, 'FORBIDDEN');
    const list = await go(w.manager, 'GET', `/api/wage-sheets?projectId=${w.projectId}&status=draft`);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().map((s: { id: string }) => s.id)).toContain(sheetId);
  });

  it('posts through the workflow: WS number, Dr 5200 (project) total, Cr 2120 per labourer', async () => {
    expect((await act(w.accountant, sheetId, 'submit')).statusCode).toBe(200);
    const inbox = await go(w.manager, 'GET', '/api/approvals/inbox');
    expect(inbox.json()).toContainEqual(expect.objectContaining({ docType: 'wage_sheet', id: sheetId, amountPaise: 545_000 }));
    expect((await act(w.manager, sheetId, 'verify')).statusCode).toBe(200);
    const res = await act(w.owner, sheetId, 'approve');
    expect(res.statusCode, res.body).toBe(200);
    const posted = res.json();
    expect(posted).toMatchObject({ status: 'posted', docNo: `WS/${fyOf(day(1))}/00001` });

    const lines = (await entryLines(w.db, posted.journalEntryId)).sort((a, b) => a.code.localeCompare(b.code) || b.credit - a.credit);
    expect(lines).toEqual([
      { code: '2120', debit: 0, credit: 455_000, partyId: ramesh, projectId: null },
      { code: '2120', debit: 0, credit: 90_000, partyId: suresh, projectId: null },
      { code: '5200', debit: 545_000, credit: 0, partyId: null, projectId: w.projectId },
    ]);
  });

  it('editing attendance in a posted sheet is 409 ATTENDANCE_LOCKED', async () => {
    const res = await mark(w.owner, day(3), [{ partyId: ramesh, status: 'A' }]);
    expectCode(res, 409, 'ATTENDANCE_LOCKED');
    const [row] = await w.db.select().from(attendance).where(and(eq(attendance.partyId, ramesh), eq(attendance.date, day(3))));
    expect(row!.status).toBe('P');
  });
});

describe('labour balance (kharchi)', () => {
  /** A posted payment voucher from cash, debiting `code` for the labourer. */
  async function pay(partyId: string, code: '2120' | '1150', paise: number) {
    const res = await go(w.accountant, 'POST', '/api/vouchers', {
      type: 'payment',
      date: todayIst(),
      narration: code === '2120' ? 'Kharchi' : 'Advance',
      lines: [
        { accountId: w.A[code], partyId, debitPaise: paise },
        { accountId: w.A['1110'], creditPaise: paise },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    await attachReceipt(w, id);
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      const r = await go(user, 'POST', `/api/vouchers/${id}/${action}`, {});
      expect(r.statusCode, r.body).toBe(200);
    }
  }

  it('wages posted, nothing paid: the balance is ₹4,550.00', async () => {
    expect(await balance(ramesh)).toEqual({ wagesPostedPaise: 455_000, paidPaise: 0, advancesPaise: 0, balancePaise: 455_000 });
  });

  it('a kharchi payment of ₹1,000 reduces the balance to ₹3,550.00', async () => {
    await pay(ramesh, '2120', 100_000);
    expect(await balance(ramesh)).toEqual({ wagesPostedPaise: 455_000, paidPaise: 100_000, advancesPaise: 0, balancePaise: 355_000 });
    // Suresh is untouched.
    expect((await balance(suresh)).balancePaise).toBe(90_000);
  });

  it('an advance (1150) is netted off the balance', async () => {
    await pay(ramesh, '1150', 20_000);
    expect(await balance(ramesh)).toEqual({ wagesPostedPaise: 455_000, paidPaise: 100_000, advancesPaise: 20_000, balancePaise: 335_000 });
  });

  it('only for labour parties', async () => {
    expectCode(await go(w.accountant, 'GET', `/api/labour/${w.vendorId}/balance`), 422, 'BAD_PARTY');
    expectCode(await go(w.accountant, 'GET', '/api/labour/00000000-0000-4000-8000-000000000000/balance'), 404, 'PARTY_NOT_FOUND');
  });

  it('cancelling the posted sheet reverses the wages and releases its attendance', async () => {
    const res = await act(w.owner, sheetId, 'cancel', { comment: 'wrong period' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('cancelled');
    expect(await balance(ramesh)).toEqual({ wagesPostedPaise: 0, paidPaise: 100_000, advancesPaise: 20_000, balancePaise: -120_000 });
    const held = await w.db.select().from(attendance).where(eq(attendance.wageSheetId, sheetId));
    expect(held).toHaveLength(0);
    // The released attendance can be edited and billed again.
    await marked(w.owner, day(3), [{ partyId: ramesh, status: 'H' }]);
    const again = await createSheet(w.accountant, day(7), day(1));
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().lines[0]).toMatchObject({ partyId: ramesh, presentDays: 4, halfDays: 3 });
  });
});
