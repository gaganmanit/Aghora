import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { voucherWorld, call, type VoucherWorld } from '../test/fixtures.js';
import { maskAudit } from './mask.js';

/** Pass 11, 4.9 (research D4): who changed this? Owner and accountant only, secrets hidden. */
let w: VoucherWorld;

beforeAll(async () => {
  w = await voucherWorld();
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

type Row = { id: number; at: string; actorName: string | null; action: string; entity: string; entityId: string | null; before: unknown; after: unknown };
const audit = async (query: string) => {
  const res = await call(w.app, w.owner, 'GET', `/api/audit?${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { rows: Row[]; nextCursor: number | null };
};

describe('the audit log', () => {
  it('renaming a vendor shows the old and new names', async () => {
    const res = await call(w.app, w.accountant, 'PATCH', `/api/parties/${w.vendorId}`, { name: 'Shree Cement Traders (fictional)' });
    expect(res.statusCode, res.body).toBe(200);
    const page = await audit(`entity=parties&entityId=${w.vendorId}`);
    const row = page.rows[0]!;
    expect(row.action).toBe('update');
    expect(row.actorName).toBe('accountant');
    expect((row.before as { name: string }).name).toBe('Shree Cement');
    expect((row.after as { name: string }).name).toBe('Shree Cement Traders (fictional)');
    // The person filter finds it too, and the accountant may read it.
    const mine = await call(w.app, w.accountant, 'GET', `/api/audit?actorId=${w.accountant.id}&entity=parties`);
    expect(mine.statusCode).toBe(200);
    expect(mine.json().rows.some((r: Row) => r.entityId === w.vendorId)).toBe(true);
  });

  it('a bank number shows its last four only', async () => {
    const res = await call(w.app, w.owner, 'PATCH', `/api/parties/${w.vendorId}`, { bank: { accountName: 'Shree Cement', accountNo: '123456789012', ifsc: 'SBIN0001234' } });
    expect(res.statusCode, res.body).toBe(200);
    const page = await audit(`entity=parties&entityId=${w.vendorId}`);
    const text = JSON.stringify(page.rows[0]);
    expect(text).not.toContain('123456789012');
    expect((page.rows[0]!.after as { bank: { accountNo: string } }).bank.accountNo).toBe('••9012');
  });

  it('a password reset shows no password', async () => {
    const u = await w.newUser('9800000070', 'supervisor');
    await call(w.app, w.owner, 'PATCH', `/api/users/${u.id}`, { password: 'reset-pass-999' });
    const page = await audit(`entity=users&entityId=${u.id}`);
    const text = JSON.stringify(page.rows);
    expect(text).not.toContain('reset-pass-999');
    expect(text).not.toMatch(/\$argon2/);
    expect(page.rows.some((r) => (r.after as { passwordChanged?: boolean }).passwordChanged === true)).toBe(true);
  });

  it('pages newest first, 50 at a time, within dates', async () => {
    const first = await audit('');
    expect(first.rows.length).toBeLessThanOrEqual(50);
    for (let i = 1; i < first.rows.length; i++) expect(first.rows[i - 1]!.id).toBeGreaterThan(first.rows[i]!.id);
    if (first.nextCursor !== null) {
      const next = await audit(`cursor=${first.nextCursor}`);
      expect(next.rows[0]!.id).toBeLessThan(first.rows.at(-1)!.id);
    }
    expect((await audit('from=2000-01-01&to=2000-01-02')).rows).toEqual([]);
  });

  it('a supervisor gets 403', async () => {
    expect((await call(w.app, w.supervisor, 'GET', '/api/audit')).statusCode).toBe(403);
  });

  it('a manager gets 403', async () => {
    expect((await call(w.app, w.manager, 'GET', '/api/audit')).statusCode).toBe(403);
  });

  it('maskAudit hides secrets at any depth', () => {
    expect(
      maskAudit({ password: 'x', passwordHash: 'h', totpSecret: 's', refreshToken: 't', clientSecret: 'c', passwordChanged: true, list: [{ account_no: '00112233' }], short: { accountNo: '12' } }),
    ).toEqual({ password: 'hidden', passwordHash: 'hidden', totpSecret: 'hidden', refreshToken: 'hidden', clientSecret: 'hidden', passwordChanged: true, list: [{ account_no: '••2233' }], short: { accountNo: '••12' } });
  });
});
