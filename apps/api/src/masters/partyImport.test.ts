import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { parties } from '../db/schema/masters.js';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

/** Pass 11, 1.7: parties in and out by CSV. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const HEADER = 'type,name,gstin,pan,phone,state_code,address,credit_days,msme_type';
const BAD_GSTIN = '23ABCDE1234F1Q';

/** Twenty fictional vendors; row 7 has a GSTIN one character short. */
const twenty = () =>
  [
    HEADER,
    ...Array.from({ length: 20 }, (_, i) => {
      const n = i + 1;
      if (n === 7) return `vendor,Fictional Vendor ${n},${BAD_GSTIN},,,,,,`;
      return `vendor,Fictional Vendor ${n},,,98000${String(10000 + n).padStart(5, '0')},,"Shop ${n}, Bhopal",${n % 3 === 0 ? 30 : ''},${n === 2 ? 'micro' : ''}`;
    }),
  ].join('\r\n');

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('party import', () => {
  it('twenty vendors with one bad GSTIN: 19 ready and one error', async () => {
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import/preview', { csv: twenty() }));
    expect(r.rows).toHaveLength(20);
    expect(r.rows.filter((x: { status: string }) => x.status === 'new')).toHaveLength(19);
    const bad = r.rows.find((x: { status: string }) => x.status === 'error');
    expect(bad.row).toBe(7);
    expect(bad.message).toContain(BAD_GSTIN);
    // The list with the bad row adds nobody.
    const refused = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv: twenty(), requestId: randomUUID() }), 422);
    expect(refused.code).toBe('IMPORT_HAS_ERRORS');
    expect(refused.details.rows.find((x: { row: number }) => x.row === 7).status).toBe('error');
    expect(await w.db.select().from(parties).where(eq(parties.name, 'Fictional Vendor 1'))).toHaveLength(0);
  });

  it('adds the corrected list, with the firm state and the cells as typed', async () => {
    const fixed = twenty().replace(BAD_GSTIN, '');
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv: fixed, requestId: randomUUID() }), 201);
    expect(r.added).toBe(20);
    const [v2] = await w.db.select().from(parties).where(eq(parties.name, 'Fictional Vendor 2'));
    expect(v2).toMatchObject({ type: 'vendor', stateCode: '23', phone: '9800010002', address: 'Shop 2, Bhopal', msmeType: 'micro', bank: null });
    const [v3] = await w.db.select().from(parties).where(eq(parties.name, 'Fictional Vendor 3'));
    expect(v3!.creditDays).toBe(30);
  });

  it('labour and partners are not taken from a list', async () => {
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import/preview', { csv: [HEADER, 'labour,Fictional Mason,,,,,,,', 'partner,Fictional Partner,,,,,,,'].join('\n') }));
    expect(r.rows[0]).toMatchObject({ status: 'error', message: 'Add labourers with the labour list (Labour > Add a gang).' });
    expect(r.rows[1].status).toBe('error');
  });

  it('a similar name is a possible duplicate, added only when ticked', async () => {
    const csv = [HEADER, 'vendor,fictional  vendor 1,,,,,,,'].join('\n');
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import/preview', { csv }));
    expect(r.rows[0].status).toBe('possible_duplicate');
    expect(ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv, requestId: randomUUID() }), 201).added).toBe(0);
    expect(ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv, createAnyway: [1], requestId: randomUUID() }), 201).added).toBe(1);
  });

  it('export then import adds nobody', async () => {
    await w.db.update(parties).set({ bank: { accountName: 'Fictional Vendor 4', accountNo: '000111222333', ifsc: 'HDFC0001234' } }).where(eq(parties.name, 'Fictional Vendor 4'));
    const res = await call(w.app, w.owner, 'GET', '/api/parties/export?type=vendor');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.body.trim().split('\r\n');
    expect(lines[0]).toBe(`${HEADER},bank_account_name,bank_account_no,bank_ifsc`);
    expect(lines.find((l) => l.startsWith('vendor,Fictional Vendor 4,'))).toMatch(/,Fictional Vendor 4,000111222333,HDFC0001234$/);
    const back = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv: res.body, requestId: randomUUID() }), 201);
    expect(back.added).toBe(0);
    expect(back.rows.every((r: { status: string }) => r.status === 'already_there')).toBe(true);
  });

  it('a manager cannot export', async () => {
    expect((await call(w.app, w.manager, 'GET', '/api/parties/export?type=vendor')).statusCode).toBe(403);
  });

  it('a supervisor cannot import', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/parties/import', { csv: twenty(), requestId: randomUUID() })).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', '/api/parties/import/preview', { csv: twenty() })).statusCode).toBe(403);
  });

  it('review M-1: phones with +91 come in, and an export with them goes back in', async () => {
    const csv = [HEADER, 'vendor,Fictional Tiles Mart,,,+919826000111,,,,', 'vendor,Fictional Sand Co,,,+91 98260 00112,,,,'].join('\r\n');
    const added = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv, requestId: randomUUID() }), 201);
    expect(added.added).toBe(2);
    const [tiles] = await w.db.select().from(parties).where(eq(parties.name, 'Fictional Tiles Mart'));
    expect(tiles!.phone).toBe('9826000111');
    // A phone saved with +91 is written with an apostrophe by the export, and read back without it.
    await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Steel House', phone: '+919826000113' });
    const res = await call(w.app, w.owner, 'GET', '/api/parties/export?type=vendor');
    expect(res.body).toContain("'+919826000113");
    const back = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import', { csv: res.body, requestId: randomUUID() }), 201);
    expect(back.added).toBe(0);
    expect(back.rows.every((r: { status: string }) => r.status === 'already_there')).toBe(true);
  });

  it('review M-1: a formula in the phone column is still refused', async () => {
    const csv = [HEADER, 'vendor,Fictional Formula Co,,,=HYPERLINK("x"),,,,'].join('\r\n');
    const r = ok(await call(w.app, w.accountant, 'POST', '/api/parties/import/preview', { csv }));
    expect(r.rows[0]).toMatchObject({ status: 'error', message: 'A cell starts like a spreadsheet formula (=, +, - or @). Remove that character.' });
  });

  it('review M-10: the parties are read once per list, not once per row', async () => {
    const reads: string[] = [];
    const query = pg.Client.prototype.query;
    pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
      if (/from "parties"/.test(text)) reads.push(text);
      return (query as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof query;
    try {
      ok(await call(w.app, w.accountant, 'POST', '/api/parties/import/preview', { csv: twenty() }));
    } finally {
      pg.Client.prototype.query = query;
    }
    expect(reads.length).toBeLessThanOrEqual(2);
  });
});
