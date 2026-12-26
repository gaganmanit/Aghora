import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { inputBill, outputInvoice, postVoucher } from '../test/gst.js';

/**
 * Pass 10 re-review N-2: the set-off journal is dated the month's last day, or the first open day
 * after it when that month is locked, and no other day. Checked when it is made, submitted and
 * approved, so a month unlocked in between sends it back to the month's last day.
 */
let w: BillWorld;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const step = (user: Signed, id: string, action: string, body: Record<string, unknown> = {}) => go(user, 'POST', `/api/vouchers/${id}/${action}`, body);
const filed = (period: string, filedOn: string) => go(w.accountant, 'POST', '/api/compliance/filings', { kind: 'gstr3b', period, filedOn, reference: `AA23${period.replace('-', '')}0001X` });
/** Moves a draft voucher to `date`, keeping its lines. */
async function redate(id: string, date: string) {
  const v = await ok(await go(w.accountant, 'GET', `/api/vouchers/${id}`));
  const lines = v.lines.map((l: { accountId: string; debitPaise: number; creditPaise: number }) => ({ accountId: l.accountId, debitPaise: l.debitPaise, creditPaise: l.creditPaise }));
  await ok(await go(w.accountant, 'PATCH', `/api/vouchers/${id}`, { date, lines }));
}
const refusedAt = async (res: Awaited<ReturnType<typeof go>>, message: string) => {
  expect(res.statusCode, res.body).toBe(422);
  expect(res.json()).toMatchObject({ code: 'SET_OFF_DATE', message });
};

beforeAll(async () => {
  w = await billWorld();
  for (const m of ['2026-06', '2026-07']) {
    await outputInvoice(w, `${m}-10`, 250_000_000, 1200);
    await inputBill(w, `N2-${m}`, `${m}-12`, 100_000_000, 1800);
  }
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('review N-2: the set-off journal date', () => {
  it("the reviewer's probe: June is open, so only 30 Jun is accepted, not 15 Nov or 1 Jul", async () => {
    await ok(await filed('2026-06', '2026-07-20'), 201);
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-06' }), 201);
    expect(v.date).toBe('2026-06-30');
    const s = await ok(await go(w.accountant, 'GET', '/api/gst/summary?period=2026-06'));
    expect(s.setOff).toMatchObject({ journalDate: '2026-06-30', postingDate: '2026-06-30', monthLocked: false });

    const june = 'Date the set-off journal for Jun 2026 on 30 Jun 2026, the last day of the month.';
    await redate(v.id, '2026-11-15');
    await refusedAt(await step(w.accountant, v.id, 'submit'), june);
    await redate(v.id, '2026-07-01');
    await refusedAt(await step(w.accountant, v.id, 'submit'), june);
    await redate(v.id, '2026-06-30');
    await postVoucher(w, v.id);
    expect((await ok(await go(w.accountant, 'GET', `/api/vouchers/${v.id}`))).date).toBe('2026-06-30');
  });

  it('July locked: only 1 Aug, the first open day; unlocked before approval, it goes back to 31 Jul', async () => {
    await ok(await filed('2026-07', '2026-08-20'), 201);
    await ok(await go(w.owner, 'POST', '/api/periods/2026-07/lock'));
    const v = await ok(await go(w.accountant, 'POST', '/api/gst/set-off', { period: '2026-07' }), 201);
    expect(v.date).toBe('2026-08-01');
    const s = await ok(await go(w.accountant, 'GET', '/api/gst/summary?period=2026-07'));
    expect(s.setOff).toMatchObject({ journalDate: '2026-08-01', postingDate: '2026-08-01', monthLocked: true });

    const locked = 'Date the set-off journal for Jul 2026 on 1 Aug 2026, the first open day: Jul 2026 is locked. Its GST month stays Jul 2026.';
    await redate(v.id, '2026-08-05');
    await refusedAt(await step(w.accountant, v.id, 'submit'), locked);
    await redate(v.id, '2026-08-01');
    await ok(await step(w.accountant, v.id, 'submit'));
    await ok(await step(w.manager, v.id, 'verify'));

    // July unlocked while the journal waits: 1 Aug is no longer the date, so the approval is refused.
    await ok(await go(w.owner, 'POST', '/api/periods/2026-07/unlock', { reason: 'CA asked for a July correction' }));
    await refusedAt(await step(w.owner, v.id, 'approve'), 'Date the set-off journal for Jul 2026 on 31 Jul 2026, the last day of the month.');
    expect((await ok(await go(w.accountant, 'GET', '/api/gst/summary?period=2026-07'))).setOff).toMatchObject({ journalDate: '2026-08-01', postingDate: '2026-07-31', monthLocked: false });
    await ok(await step(w.owner, v.id, 'reject', { comment: 'July is open again' }));
    await redate(v.id, '2026-07-31');
    await postVoucher(w, v.id);
  });
});
