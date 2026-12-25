import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';

/** Pass 11, 1.3: the firm's TAN on the TDS register and quarter, and its PAN checked against its GSTIN. */
let w: BillWorld;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

async function postedBill(body: Record<string, unknown>) {
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', { placeOfSupply: '23', ...body }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const)
    ok(await call(w.app, user, 'POST', `/api/purchase-bills/${bill.id}/${action}`));
}

beforeAll(async () => {
  w = await billWorld();
  await postedBill({
    partyId: w.contractorId,
    billNo: 'T-1',
    billDate: '2026-11-10',
    projectId: w.projectId,
    tdsSection: '194C-OTH',
    lines: [{ description: 'Brickwork', accountId: w.A['5100'], qty: '1', unit: 'job', ratePaise: 10_000_000, gstBps: 0 }],
  });
});
afterAll(async () => {
  await w.ctx.close();
});

describe('TAN on TDS', () => {
  it('with no TAN the column is there and empty', async () => {
    const csv = await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27&format=csv');
    const rows = csv.body.trim().split('\r\n');
    expect(rows[0]!.startsWith('tan,')).toBe(true);
    expect(rows[1]!.startsWith(',2026-11,')).toBe(true);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27')).tan).toBeNull();
  });

  it('the TDS register CSV carries the TAN', async () => {
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.tan', { value: 'bpla12345c' }));
    const csv = await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27&format=csv');
    const rows = csv.body.trim().split('\r\n');
    expect(rows[0]).toBe('tan,Month,Section,Deducted,Deposited,Short,Due on,Status');
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows.slice(1)) expect(row.startsWith('BPLA12345C,')).toBe(true);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-register?fy=26-27')).tan).toBe('BPLA12345C');
  });

  it('the TDS quarter CSV carries the TAN on every row', async () => {
    const csv = await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=26-27&quarter=3&format=csv');
    const lines = csv.body.trim().split('\r\n').filter((l) => l);
    expect(lines[0]).toBe('tan,section,deductee,pan,date,amount_credited,tds,rate_pct,document');
    expect(lines).toContain('tan,month,deposited,challan_date,challan');
    for (const line of lines.filter((l) => !l.startsWith('tan,'))) expect(line.startsWith('BPLA12345C,')).toBe(true);
    expect(ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=26-27&quarter=3')).tan).toBe('BPLA12345C');
  });

  it('an invalid TAN is refused', async () => {
    expect(ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.tan', { value: 'ABC1234567' }), 400).code).toBe('VALIDATION');
  });
});

describe('company PAN against the GSTIN', () => {
  it('a PAN that is not the GSTIN\'s is refused, whichever is saved second', async () => {
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.gstin', { value: '23AAAFA1234B1Z9' }));
    const wrong = ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.pan', { value: 'AAAFB1234B' }), 422);
    expect(wrong).toMatchObject({ code: 'GSTIN_PAN_MISMATCH', message: 'The PAN in this GSTIN is AAAFA1234B. Correct the PAN or the GSTIN.' });
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.pan', { value: 'aaafa1234b' }));
    expect(ok(await call(w.app, w.owner, 'GET', '/api/settings/company.pan')).value).toBe('AAAFA1234B');
    expect(ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.gstin', { value: '23AAAFB1234B1Z9' }), 422).code).toBe('GSTIN_PAN_MISMATCH');
    expect(ok(await call(w.app, w.owner, 'GET', '/api/settings/company.gstin')).value).toBe('23AAAFA1234B1Z9');
    // Clearing either one is always allowed.
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.gstin', { value: null }));
    ok(await call(w.app, w.owner, 'PUT', '/api/settings/company.pan', { value: 'AAAFB1234B' }));
  });

  it('only the owner saves them, and the change is audited', async () => {
    expect((await call(w.app, w.accountant, 'PUT', '/api/settings/company.pan', { value: 'AAAFA1234B' })).statusCode).toBe(403);
    const audit = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity='settings' and entity_id='company.pan'`);
    expect(audit.rows[0]!.n).toBeGreaterThan(0);
  });
});
