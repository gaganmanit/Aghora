import { ERROR_MESSAGES } from '@aghora/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { call, SAMPLE, upload, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { depreciationSheet } from './depreciation.js';
import { profitAndLoss } from './financialStatements.js';

// Pass 10, 1.7 (research A7): depreciation at the year end, at the CA's rates.
let w: VoucherWorld;
let plant: string;
let tools: string;
let additionLine: string;

async function post(date: string, narration: string, lines: PostLine[]) {
  const id = crypto.randomUUID();
  await w.db.transaction((tx) => postEntry(tx, { date, narration, sourceType: 'test', sourceId: id, prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }));
}
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await voucherWorld();
  plant = (await systemAccount(w.db, '1210')).id;
  tools = (await systemAccount(w.db, '1220')).id;
  // ₹1,00,000 of plant brought into 2026-27; ₹1,00,000 of tools bought on 1 December 2026.
  await post('2026-03-31', 'Mixer bought', [{ accountId: plant, debitPaise: 10_000_000 }, { accountId: w.A['1110']!, creditPaise: 10_000_000 }]);
  await post('2026-12-01', 'Shuttering bought', [{ accountId: tools, debitPaise: 10_000_000 }, { accountId: w.A['1110']!, creditPaise: 10_000_000 }]);
  const sheet = await depreciationSheet(w.db, '26-27', { rates: [], halfRate: [] });
  additionLine = sheet.rows.find((r) => r.accountId === tools)!.additions[0]!.lineId;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('depreciation', () => {
  it('fifteen per cent of the opening', async () => {
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] });
    const row = s.rows.find((r) => r.accountId === plant)!;
    expect(row).toMatchObject({ code: '1210', openingPaise: 10_000_000, salesPaise: 0, rateBps: 1500, depreciationPaise: 1_500_000 });
    // A ledger with no rate typed gives no figure.
    expect(s.rows.find((r) => r.accountId === tools)).toMatchObject({ rateBps: null, depreciationPaise: null });
    expect(s.totalPaise).toBe(1_500_000);
    expect(s.note).toBe('Rates, blocks and the half-year rule: CA to confirm.');
  });

  it('half rate on an addition', async () => {
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: tools, rateBps: 1500 }], halfRate: [additionLine] });
    const row = s.rows.find((r) => r.accountId === tools)!;
    expect(row.openingPaise).toBe(0);
    expect(row.additions).toEqual([{ lineId: additionLine, date: '2026-12-01', amountPaise: 10_000_000, halfRate: true }]);
    expect(row.depreciationPaise).toBe(750_000);
    const full = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: tools, rateBps: 1500 }], halfRate: [] });
    expect(full.rows.find((r) => r.accountId === tools)!.depreciationPaise).toBe(1_500_000);
  });

  it('supervisor cannot see it', async () => {
    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/depreciation?fy=26-27')).statusCode).toBe(403);
    expect((await call(w.app, w.supervisor, 'POST', '/api/reports/depreciation/26-27/journal', { rates: [], halfRate: [] })).statusCode).toBe(403);
    const preview = ok(await call(w.app, w.accountant, 'GET', `/api/reports/depreciation?fy=26-27&rates=${plant}:1500,${tools}:1500&half=${additionLine}`));
    expect(preview.totalPaise).toBe(2_250_000);
    expect(preview.journal).toBeNull();
  });

  it('working must be attached', async () => {
    const v = ok(await call(w.app, w.accountant, 'POST', '/api/reports/depreciation/26-27/journal', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] }), 201);
    expect(v).toMatchObject({ type: 'journal', date: '2027-03-31', status: 'draft' });
    const dep = (await systemAccount(w.db, '5970')).id;
    expect(v.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => [l.accountId, l.debitPaise, l.creditPaise])).toEqual([
      [dep, 1_500_000, 0],
      [plant, 0, 1_500_000],
    ]);
    const bare = await call(w.app, w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {});
    expect(bare.statusCode).toBe(422);
    expect(bare.json()).toMatchObject({ code: 'DEPRECIATION_WORKING_REQUIRED', message: ERROR_MESSAGES.DEPRECIATION_WORKING_REQUIRED });
    ok(await upload(w.app, w.accountant, { docType: 'voucher', docId: v.id }, { filename: 'working.pdf', content: SAMPLE.pdf, contentType: 'application/pdf' }), 201);

    // Its lines stay as made.
    const lines = (paise: number) => [{ accountId: dep, debitPaise: paise }, { accountId: plant, creditPaise: paise }];
    ok(await call(w.app, w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { lines: lines(2_000_000) }));
    const changed = await call(w.app, w.accountant, 'POST', `/api/vouchers/${v.id}/submit`, {});
    expect(changed.statusCode).toBe(422);
    expect(changed.json()).toMatchObject({ code: 'DEPRECIATION_CHANGED', message: ERROR_MESSAGES.DEPRECIATION_CHANGED });
    ok(await call(w.app, w.accountant, 'PATCH', `/api/vouchers/${v.id}`, { lines: lines(1_500_000) }));
    for (const [step, who] of [['submit', w.accountant], ['verify', w.manager], ['approve', w.owner]] as const) ok(await call(w.app, who, 'POST', `/api/vouchers/${v.id}/${step}`, {}));
  });

  it('one journal a year', async () => {
    const again = await call(w.app, w.owner, 'POST', '/api/reports/depreciation/26-27/journal', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'DEPRECIATION_EXISTS', message: ERROR_MESSAGES.DEPRECIATION_EXISTS });
    const preview = ok(await call(w.app, w.accountant, 'GET', '/api/reports/depreciation?fy=26-27'));
    expect(preview.journal).toMatchObject({ status: 'posted' });
  });

  it('it shows in the profit and loss', async () => {
    const pl = await profitAndLoss(w.db, '2026-04-01', '2027-03-31');
    const flat = pl.expenses.flatMap((g) => [g, ...((g as { children?: typeof pl.expenses }).children ?? [])]);
    expect(flat.find((g) => g.name === 'Depreciation')).toMatchObject({ amountPaise: 1_500_000 });
    // The sheet reads the year's own depreciation as no sale.
    const s = await depreciationSheet(w.db, '26-27', { rates: [{ accountId: plant, rateBps: 1500 }], halfRate: [] });
    expect(s.rows.find((r) => r.accountId === plant)).toMatchObject({ salesPaise: 0, depreciationPaise: 1_500_000 });
  });
});
