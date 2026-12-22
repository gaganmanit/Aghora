import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { createTestDb } from '../test/helpers.js';

let w: BillWorld;

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w.ctx.close();
});

/** Creates a bill with a photo and takes it through submit, verify and approve. */
async function postedBill(body: Record<string, unknown>) {
  const res = await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    partyId: w.contractorId,
    billDate: '2026-12-10',
    placeOfSupply: '23',
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id: string = res.json().id;
  const up = await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: id }, { filename: 'b.jpg', content: SAMPLE.jpeg });
  expect(up.statusCode, up.body).toBe(201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    const step = await call(w.app, user, 'POST', `/api/purchase-bills/${id}/${action}`);
    expect(step.statusCode, step.body).toBe(200);
  }
  return (await call(w.app, w.accountant, 'GET', `/api/purchase-bills/${id}`)).json();
}

describe('194J and 194I on purchase bills', () => {
  it('architect fee under 194J professional', async () => {
    const bill = await postedBill({
      billNo: 'ARCH-1',
      tdsSection: '194J-PROF',
      lines: [{ description: 'Architect fee, plans for P-1', hsnSac: '998311', accountId: w.A['5800'], qty: '1', unit: 'job', ratePaise: 5_000_000, gstBps: 1800 }],
    });
    expect(bill.tdsBps).toBe(1000);
    expect(bill.tdsPaise).toBe(500_000);
    const lines = await entryLines(w.db, bill.journalEntryId);
    expect(lines.find((l) => l.code === '2110')).toMatchObject({ credit: 5_400_000, partyId: w.contractorId });
    expect(lines.find((l) => l.code === '2140')).toMatchObject({ credit: 500_000, partyId: w.contractorId });
  });

  it('machine hire under 194I at 2%', async () => {
    const hire = (await systemAccount(w.db, '5400')).id;
    const bill = await postedBill({
      billNo: 'JCB-7',
      projectId: w.projectId,
      tdsSection: '194I-PM',
      lines: [{ description: 'JCB hire, 15 hours', hsnSac: '997313', accountId: hire, qty: '15', unit: 'hour', ratePaise: 300_000, gstBps: 1800 }],
    });
    expect(bill.tdsPaise).toBe(90_000);
    const lines = await entryLines(w.db, bill.journalEntryId);
    expect(lines.find((l) => l.code === '2140')).toMatchObject({ credit: 90_000 });
  });

  it('a work order still takes 194C only', async () => {
    const res = await call(w.app, w.accountant, 'POST', '/api/work-orders', { tdsSection: '194J-PROF' });
    expect(res.statusCode).toBe(400);
    expect(res.json().fields.tdsSection).toBeDefined();
  });
});

it('migration keeps an owner-changed 194C rate', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'aghora-tds-migration-'));
  let drop: (() => Promise<void>) | undefined;
  try {
    cpSync(MIGRATIONS_DIR, folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(path, 'utf8'));
    journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0047');
    writeFileSync(path, JSON.stringify(journal));
    const fixture = await createTestDb({ migrationsFolder: folder });
    drop = fixture.drop;
    await fixture.db.execute(sql`insert into settings(key, value) values ('tds.sections', '{"194C-IND":100,"194C-OTH":150}'::jsonb)`);
    for (let pass = 0; pass < 2; pass++) {
      await runMigrations(fixture.db);
      const [row] = (await fixture.db.execute<{ value: Record<string, number> }>(sql`select value from settings where key = 'tds.sections'`)).rows;
      expect(row!.value).toEqual({ '194C-IND': 100, '194C-OTH': 150, '194J-PROF': 1000, '194J-TECH': 200, '194I-PM': 200, '194I-LB': 1000 });
    }
  } finally {
    await drop?.();
    rmSync(folder, { recursive: true, force: true });
  }
});
