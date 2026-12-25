import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalisePartyName, phoneTail } from '@aghora/shared';
import { call, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { partyDuplicates } from './parties.js';

/** Pass 11, 1.8: the same vendor twice without a GSTIN, by name or by phone, within one type. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const add = (body: Record<string, unknown>) => call(w.app, w.accountant, 'POST', '/api/parties', body);

beforeAll(async () => {
  w = await voucherWorld();
  ok(await add({ type: 'vendor', name: 'Ram Traders' }), 201);
  ok(await add({ type: 'vendor', name: 'Fictional Gupta Hardware', phone: '9800000001' }), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('party duplicates by name and phone', () => {
  it('normalises names and phones', () => {
    expect(normalisePartyName('  Ram   Traders. ')).toBe('ram traders');
    expect(normalisePartyName('Ram-Traders (Bhopal)')).toBe('ram traders bhopal');
    expect(phoneTail('+91 98000 00001')).toBe('9800000001');
    expect(phoneTail('12345')).toBeNull();
    expect(phoneTail(null)).toBeNull();
  });

  it("'ram  traders' after 'Ram Traders' warns", async () => {
    const r = ok(await add({ type: 'vendor', name: 'ram  traders' }), 409);
    expect(r.code).toBe('PARTY_POSSIBLE_DUPLICATE');
    expect(r.message).toBe('Ram Traders has the same name or phone. Check it is not the same party before you create another.');
  });

  it('the same phone with +91 warns', async () => {
    const r = ok(await add({ type: 'vendor', name: 'Fictional New Name Supplies', phone: '+919800000001' }), 409);
    expect(r.code).toBe('PARTY_POSSIBLE_DUPLICATE');
    expect(r.message).toContain('Fictional Gupta Hardware');
  });

  it('confirming creates it', async () => {
    const r = ok(await add({ type: 'vendor', name: 'ram  traders', confirmDuplicate: true }), 201);
    expect(r.name).toBe('ram  traders');
  });

  it('a client of the same name is not a vendor duplicate', async () => {
    ok(await add({ type: 'client', name: 'Ram Traders' }), 201);
    const matches = await partyDuplicates(w.db, { type: 'contractor', name: 'Ram Traders' });
    expect(matches).toEqual([]);
  });
});
