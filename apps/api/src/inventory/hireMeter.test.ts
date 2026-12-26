import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { CONFLICT_MESSAGES, ERROR_MESSAGES } from '@aghora/shared';
import { postedBill } from '../test/bills.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/** Pass 13, 1.4: hire by the hour or by the trip, with the site's meter readings. */
let w: BillWorld;
let jcb: string;
let tipper: string;
const go = (u: Signed, method: 'GET' | 'POST', url: string, body?: unknown) => call(w.app, u, method, url, body);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const hireRow = async (id: string, u: Signed = w.accountant) => (ok(await go(u, 'GET', `/api/equipment-hires?projectId=${w.projectId}`)) as Array<Record<string, unknown>>).find((h) => h.id === id)!;
const hire = async (description: string, ratePaise: number, ratePer: string) =>
  ok(await go(w.accountant, 'POST', '/api/equipment-hires', { projectId: w.projectId, partyId: w.vendorId, description, qty: '1', ratePaise, ratePer, onHire: '2026-12-01' }), 201).id as string;
const reading = (hireId: string, body: Record<string, unknown>, u: Signed = w.supervisor) => go(u, 'POST', `/api/equipment-hires/${hireId}/meter`, body);

beforeAll(async () => {
  w = await billWorld();
  jcb = await hire('JCB 3DX by the hour', 110_000, 'hour');
  tipper = await hire('Tipper by the trip', 150_000, 'trip');
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('hire meter readings', () => {
  it('readings 1,204.5 and 1,210.0 give 5.5 hours', async () => {
    const log = ok(await reading(jcb, { date: '2026-12-02', meterStart: '1204.5', meterEnd: '1210.0', idleHours: '1.0', requestId: randomUUID() }), 201);
    expect(log).toMatchObject({ hireId: jcb, date: '2026-12-02', meterStart: '1204.5', meterEnd: '1210.0', hours: '5.5', trips: null, idleHours: '1.0', photosNeeded: 2, photoCount: 0 });
    // Photos go on the reading as on any site record.
    for (const name of ['start.jpg', 'end.jpg']) {
      expect((await upload(w.app, w.supervisor, { docType: 'hire_meter_log', docId: log.id }, { filename: name, content: SAMPLE.jpeg, contentType: 'image/jpeg' })).statusCode).toBe(201);
    }
    const listed = ok(await go(w.supervisor, 'GET', `/api/equipment-hires/${jcb}/meter`)) as Array<Record<string, unknown>>;
    expect(listed).toEqual([expect.objectContaining({ id: log.id, hours: '5.5', photoCount: 2 })]);
    // Idle hours are recorded but not taken off: 5.5 hours at ₹1,100 = ₹6,050.
    expect(await hireRow(jcb)).toMatchObject({ ratePer: 'hour', hoursRecorded: '5.5', chargePaise: 605_000 });
  });

  it('a bill for 7 hours shows 1.5 hours more', async () => {
    const bill = await postedBill(w, w.vendorId, 'JCB-H-1', '2026-12-03', 770_000);
    ok(await go(w.accountant, 'POST', `/api/equipment-hires/${jcb}/bills`, { purchaseBillId: bill, amountPaise: 770_000 }), 201);
    expect(await hireRow(jcb)).toMatchObject({ billedPaise: 770_000, differencePaise: 165_000, billCheck: '1.5 hours more than recorded (₹1,650)' });
  });

  it('end below start is refused', async () => {
    const res = ok(await reading(jcb, { date: '2026-12-03', meterStart: '1210.0', meterEnd: '1209.5' }), 422);
    expect(res).toMatchObject({ code: 'METER_END_BELOW_START', message: ERROR_MESSAGES.METER_END_BELOW_START });
    // A reading needs the meter or the trips, not both.
    expect(ok(await reading(jcb, { date: '2026-12-03', meterStart: '1', meterEnd: '2', trips: 2 }), 400).code).toBeTruthy();
  });

  it('a second reading the same day is refused', async () => {
    const res = ok(await reading(jcb, { date: '2026-12-02', meterStart: '1210.0', meterEnd: '1212.0', requestId: randomUUID() }), 409);
    expect(res).toMatchObject({ code: 'METER_DAY_RECORDED', message: CONFLICT_MESSAGES.METER_DAY_RECORDED });
    // The same send again is the first reading, not a second.
    const id = randomUUID();
    const first = ok(await reading(jcb, { date: '2026-12-04', meterStart: '1212.0', meterEnd: '1214.0', requestId: id }), 201);
    const again = ok(await reading(jcb, { date: '2026-12-04', meterStart: '1212.0', meterEnd: '1214.0', requestId: id }), 200);
    expect(again).toMatchObject({ id: first.id, replayed: true });
    // A reading cannot be dated in the future or before the hire began.
    expect(ok(await reading(jcb, { date: '2026-11-30', meterStart: '1', meterEnd: '2' }), 422).code).toBe('METER_DATE_OUTSIDE');
  });

  it('a trip hire counts trips', async () => {
    ok(await reading(tipper, { date: '2026-12-02', trips: 4 }), 201);
    ok(await reading(tipper, { date: '2026-12-03', trips: 3 }), 201);
    // A trip hire takes trips, not the meter.
    expect(ok(await reading(tipper, { date: '2026-12-04', meterStart: '1', meterEnd: '2' }), 422).code).toBe('METER_READING_KIND');
    expect(await hireRow(tipper)).toMatchObject({ tripsRecorded: 7, chargePaise: 1_050_000 });
  });

  it("the supervisor's body has no rate", async () => {
    const row = await hireRow(jcb, w.supervisor);
    // 5.5 hours on 2 December and 2 on 4 December.
    expect(row).toMatchObject({ hoursRecorded: '7.5' });
    expect(row).not.toHaveProperty('ratePaise');
    expect(row).not.toHaveProperty('billCheck');
    expect(JSON.stringify(row)).not.toMatch(/Paise|₹/);
    const logs = ok(await go(w.supervisor, 'GET', `/api/equipment-hires/${jcb}/meter`));
    expect(JSON.stringify(logs)).not.toMatch(/Paise|₹|rate/i);
    // Another site's supervisor cannot record or read.
    const other = await w.newUser('9700001301', 'supervisor', [w.otherProjectId]);
    expect((await reading(jcb, { date: '2026-12-05', trips: 1 }, other)).statusCode).toBe(403);
  });

  it('day and month hires charge as before', async () => {
    const day = await hire('Mixer by the day', 80_000, 'day');
    ok(await go(w.supervisor, 'POST', `/api/equipment-hires/${day}/off-hire`, { offHire: '2026-12-05' }));
    expect(await hireRow(day)).toMatchObject({ chargePaise: 400_000, hoursRecorded: null, tripsRecorded: null, billCheck: null });
    // A day hire takes no meter readings.
    expect(ok(await reading(day, { date: '2026-12-02', trips: 1 }), 422).code).toBe('METER_READING_KIND');
    const month = await hire('Shuttering by the month', 3_000_000, 'month');
    ok(await go(w.supervisor, 'POST', `/api/equipment-hires/${month}/off-hire`, { offHire: '2026-12-15' }));
    expect(await hireRow(month)).toMatchObject({ chargePaise: 1_500_000 });
  });

  it('0163 runs twice', async () => {
    const file = readFileSync(new URL('../db/migrations/0163_hire_meter.sql', import.meta.url), 'utf8');
    for (let i = 0; i < 2; i++) for (const stmt of file.split('--> statement-breakpoint')) if (stmt.trim()) await w.db.execute(sql.raw(stmt));
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from hire_meter_logs`);
    expect(rows.rows[0]!.n).toBe(4);
  });
});
