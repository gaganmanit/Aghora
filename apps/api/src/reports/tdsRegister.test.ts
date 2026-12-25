import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { tdsRegister } from './tdsRegister.js';

let w: BillWorld;
let panVendor: string;

async function postedBill(body: Record<string, unknown>) {
  const res = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { placeOfSupply: '23', ...body });
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  const up = await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
  expect(up.statusCode, up.body).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const step = await call(w.app, user, 'POST', `/api/purchase-bills/${id}/${action}`);
    expect(step.statusCode, step.body).toBe(200);
  }
  return id;
}

const work = (ratePaise: number) => [{ description: 'Brickwork', accountId: w.A['5100'], qty: '1', unit: 'job', ratePaise, gstBps: 0 }];

/** TDS paid to the government: Dr 2140, Cr cash. */
async function deposit(date: string, paise: number) {
  return w.db.transaction((tx) =>
    postEntry(
      tx,
      {
        date,
        narration: 'TDS challan',
        sourceType: 'voucher',
        sourceId: crypto.randomUUID(),
        prefix: 'PV',
        lines: [
          { accountId: w.A['2140']!, debitPaise: paise },
          { accountId: w.A['1110']!, creditPaise: paise },
        ],
      },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}

/**
 * November: ₹2,000 under 194C-OTH (Ram Civil Works, no PAN) and ₹1,500 under 194C-IND (a
 * vendor with a PAN); ₹2,000 deposited on 5 December. March: ₹1,000 under 194C-OTH. A bill
 * posted and cancelled in November counts nowhere.
 */
beforeAll(async () => {
  w = await billWorld();
  const [v] = await w.db
    .insert(parties)
    .values({ type: 'contractor', name: 'Mohan Masonry', pan: 'ABCPM1234K', stateCode: '23' })
    .returning({ id: parties.id });
  panVendor = v!.id;
  await postedBill({ partyId: w.contractorId, billNo: 'N-1', billDate: '2026-11-10', projectId: w.projectId, tdsSection: '194C-OTH', lines: work(10_000_000) });
  await postedBill({ partyId: panVendor, billNo: 'N-2', billDate: '2026-11-20', projectId: w.projectId, tdsSection: '194C-IND', lines: work(15_000_000) });
  const gone = await postedBill({ partyId: panVendor, billNo: 'N-3', billDate: '2026-11-25', projectId: w.projectId, tdsSection: '194C-IND', lines: work(5_000_000) });
  const cancel = await call(w.app, w.owner, 'POST', `/api/purchase-bills/${gone}/cancel`, { comment: 'entered twice', date: '2026-12-02' });
  expect(cancel.statusCode, cancel.body).toBe(200);
  await deposit('2026-12-05', 200_000);
  await postedBill({ partyId: w.contractorId, billNo: 'M-1', billDate: '2027-03-15', projectId: w.projectId, tdsSection: '194C-OTH', lines: work(5_000_000) });
});
afterAll(async () => {
  await w.ctx.close();
});

const november = (r: Awaited<ReturnType<typeof tdsRegister>>) => r.months.filter((m) => m.month === '2026-11');

describe('TDS register', () => {
  it('short deposit is overdue after the 7th', async () => {
    const onTheDay = await tdsRegister(w.db, '26-27', '2026-12-07');
    const nov = november(onTheDay);
    expect(nov.map((m) => [m.section, m.deductedPaise])).toEqual([['194C-IND', 150_000], ['194C-OTH', 200_000]]);
    expect(nov.reduce((s, m) => s + m.deductedPaise, 0)).toBe(350_000);
    expect(nov.reduce((s, m) => s + m.depositedPaise, 0)).toBe(200_000);
    expect(nov.reduce((s, m) => s + m.shortPaise, 0)).toBe(150_000);
    for (const m of nov) expect(m.dueOn).toBe('2026-12-07');
    expect(nov.find((m) => m.shortPaise > 0)!.status).toBe('due');
    expect(nov.find((m) => m.shortPaise === 0)!.status).toBe('paid');

    const late = november(await tdsRegister(w.db, '26-27', '2026-12-08'));
    expect(late.find((m) => m.shortPaise > 0)!.status).toBe('overdue');
  });

  it('a cancelled challan payment reduces deposits and is not a deduction', async () => {
    // A second challan of ₹1,000 is paid on 6 December and cancelled the same day.
    const before = await tdsRegister(w.db, '26-27', '2026-12-08');
    const paid = await deposit('2026-12-06', 100_000);
    await w.db.transaction((tx) => reverseEntry(tx, paid.entryId, { date: '2026-12-06', reason: 'Challan entered twice' }, { id: w.owner.id, role: 'owner' }));
    const after = await tdsRegister(w.db, '26-27', '2026-12-08');
    expect(after.months.some((m) => m.section === 'Other')).toBe(false);
    expect(after.months).toEqual(before.months);
  });

  it('March TDS is due 30 April', async () => {
    const r = await tdsRegister(w.db, '26-27', '2027-04-30');
    const march = r.months.find((m) => m.month === '2027-03')!;
    expect(march).toMatchObject({ section: '194C-OTH', deductedPaise: 100_000, shortPaise: 100_000, dueOn: '2027-04-30', status: 'due' });
    expect((await tdsRegister(w.db, '26-27', '2027-05-01')).months.find((m) => m.month === '2027-03')!.status).toBe('overdue');
  });

  it('missing PAN is flagged', async () => {
    const r = await tdsRegister(w.db, '26-27', '2026-12-08');
    const noPan = r.parties.find((p) => p.partyId === w.contractorId && p.section === '194C-OTH')!;
    expect(noPan).toMatchObject({ name: 'Ram Civil Works', pan: null, deductedPaise: 300_000, note: 'PAN missing (higher TDS may apply)' });
    const withPan = r.parties.find((p) => p.partyId === panVendor)!;
    expect(withPan).toMatchObject({ pan: 'ABCPM1234K', section: '194C-IND', deductedPaise: 150_000, note: null });
  });

  it('another year shows nothing', async () => {
    const r = await tdsRegister(w.db, '25-26', '2026-12-08');
    expect(r).toMatchObject({ months: [], parties: [] });
  });

  it('route gives JSON and a guarded CSV', async () => {
    const json = await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27');
    expect(json.statusCode, json.body).toBe(200);
    expect(json.json().fy).toBe('26-27');
    const csv = await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27&format=csv');
    expect(csv.statusCode).toBe(200);
    const rows = csv.body.trim().split('\r\n');
    expect(rows[0]).toBe('tan,Month,Section,Deducted,Deposited,Short,Due on,Status');
    expect(rows).toContain(',2026-11,194C-OTH,2000.00,500.00,1500.00,2026-12-07,overdue');
    const bad = await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=2026');
    expect(bad.statusCode).toBe(400);
    const sup = await call(w.app, w.supervisor, 'GET', '/api/reports/tds-register?fy=26-27');
    expect(sup.statusCode).toBe(403);
  });
});
