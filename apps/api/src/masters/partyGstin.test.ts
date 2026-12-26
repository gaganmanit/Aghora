import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 9, 1.8: the PAN agrees with the GSTIN, and the GSTIN's check character is checked. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
// Fictional PAN ABCDE1234F in Madhya Pradesh; 8 is the check character the first 14 call for.
const GOOD = '23ABCDE1234F1Z8';
const BAD_CHECK = '23ABCDE1234F1Z5';

beforeAll(async () => {
  w = await voucherWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('GSTIN and PAN', () => {
  it('PAN must match the GSTIN', async () => {
    const r = ok(await go(w.owner, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Mismatch Traders', gstin: GOOD, pan: 'ABCDE1234G' }), 422);
    expect(r).toMatchObject({ code: 'GSTIN_PAN_MISMATCH', message: 'The PAN in this GSTIN is ABCDE1234F. Correct the PAN or the GSTIN.' });
  });

  it('PAN is filled from the GSTIN', async () => {
    const p = ok(await go(w.owner, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Filled Traders', gstin: GOOD }), 201);
    expect(p).toMatchObject({ pan: 'ABCDE1234F', stateCode: '23' });
    expect(p.warnings ?? []).toEqual([]);
  });

  it('wrong check character warns and saves', async () => {
    const p = ok(await go(w.owner, 'POST', '/api/parties', { type: 'contractor', name: 'Fictional Check Builders', gstin: BAD_CHECK, confirmDuplicate: true }), 201);
    expect(p.warnings).toContain('GSTIN_CHECK_CHARACTER');
    expect(p.gstin).toBe(BAD_CHECK);
    const patched = ok(await go(w.owner, 'PATCH', `/api/parties/${p.id}`, { phone: '9826000111' }));
    expect(patched.warnings).toContain('GSTIN_CHECK_CHARACTER');
  });

  it('changing the GSTIN clears the check', async () => {
    const p = ok(await go(w.owner, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional Checked Traders', gstin: '23PQRST5678K1Z' + 'X', confirmDuplicate: true }), 201);
    ok(await go(w.supervisor, 'POST', `/api/parties/${p.id}/gstin-checked`, {}), 403);
    const checked = ok(await go(w.accountant, 'POST', `/api/parties/${p.id}/gstin-checked`, {}));
    expect(checked).toMatchObject({ gstinCheckedOn: todayIst(), gstinCheckedBy: w.accountant.id });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, p.id), eq(auditLog.action, 'gstin_checked')));
    expect(audits).toHaveLength(1);
    // Another field leaves the check alone.
    expect(ok(await go(w.owner, 'PATCH', `/api/parties/${p.id}`, { phone: '9826000222' }))).toMatchObject({ gstinCheckedOn: todayIst() });
    // A new GSTIN (and its PAN) needs a new check.
    const moved = ok(await go(w.owner, 'PATCH', `/api/parties/${p.id}`, { gstin: '27PQRST5678K1ZX', pan: 'PQRST5678K', stateCode: '27' }));
    expect(moved).toMatchObject({ gstin: '27PQRST5678K1ZX', gstinCheckedOn: null, gstinCheckedBy: null });
  });
});

// Review I-3: a party saved before the rule, with a PAN that is not the one in its GSTIN, can still
// be edited and deactivated; the rule applies only when the PAN or the GSTIN is being changed.
describe('a party saved before the PAN rule', () => {
  let id: string;
  beforeAll(async () => {
    const [row] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Legacy Traders', gstin: BAD_CHECK, pan: 'ABCDE1234G', stateCode: '23' }).returning({ id: parties.id });
    id = row!.id;
  });

  it('other fields can be edited, and the reply warns', async () => {
    const r = ok(await go(w.owner, 'PATCH', `/api/parties/${id}`, { phone: '9826000333' }));
    expect(r).toMatchObject({ phone: '9826000333', pan: 'ABCDE1234G' });
    expect(r.warnings).toContain('GSTIN_PAN_MISMATCH');
  });

  it('the form sending the same PAN and GSTIN back is an unrelated edit', async () => {
    ok(await go(w.accountant, 'PATCH', `/api/parties/${id}`, { gstin: BAD_CHECK.toLowerCase(), pan: 'abcde1234g', address: 'Fictional Road, Bhopal' }));
  });

  it('it can be deactivated', async () => {
    expect(ok(await go(w.owner, 'PATCH', `/api/parties/${id}`, { active: false }))).toMatchObject({ active: false });
  });

  it('changing the PAN or the GSTIN must make them agree', async () => {
    expect(ok(await go(w.owner, 'PATCH', `/api/parties/${id}`, { pan: 'ABCDE1234H' }), 422).code).toBe('GSTIN_PAN_MISMATCH');
    expect(ok(await go(w.owner, 'PATCH', `/api/parties/${id}`, { gstin: GOOD }), 422).code).toBe('GSTIN_PAN_MISMATCH');
    const fixed = ok(await go(w.owner, 'PATCH', `/api/parties/${id}`, { pan: 'ABCDE1234F' }));
    expect(fixed.pan).toBe('ABCDE1234F');
    expect(fixed.warnings).not.toContain('GSTIN_PAN_MISMATCH');
  });

  it('the list marks a mismatched party for the office', async () => {
    const [row] = await w.db.insert(parties).values({ type: 'vendor', name: 'Fictional Other Legacy', gstin: GOOD, pan: 'ZZZZZ9999Z', stateCode: '23' }).returning({ id: parties.id });
    const list = ok(await go(w.accountant, 'GET', '/api/parties?type=vendor'));
    expect(list.find((p: { id: string }) => p.id === row!.id).warnings).toContain('GSTIN_PAN_MISMATCH');
  });
});

