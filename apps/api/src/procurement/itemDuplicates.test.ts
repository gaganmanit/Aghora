import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normaliseItemName } from '@aghora/shared';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
const create = (body: Record<string, unknown>) =>
  call(w.app, w.accountant, 'POST', '/api/items', { category: 'material', uom: 'bag', gstBps: 1800, ...body });

beforeAll(async () => {
  w = await billWorld();
  const first = await create({ code: 'CEM-PPC50', name: 'PPC Cement 50kg' });
  expect(first.statusCode, first.body).toBe(201);
});
afterAll(async () => {
  await w.ctx.close();
});

describe('an item that may already exist', () => {
  it('normalises case, spaces, punctuation, & and kgs', () => {
    expect(normaliseItemName('PPC cement, 50 kg')).toBe(normaliseItemName('PPC Cement 50kg'));
    expect(normaliseItemName('Nuts & Bolts (5 KGS)')).toBe(normaliseItemName('nuts and bolts 5kg'));
    expect(normaliseItemName('OPC Cement 50kg')).not.toBe(normaliseItemName('PPC Cement 50kg'));
  });

  it('PPC cement, 50 kg matches PPC Cement 50kg', async () => {
    const res = await create({ code: 'CEM-PPC-2', name: 'PPC cement, 50 kg' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ITEM_POSSIBLE_DUPLICATE');
    expect(res.json().details.matches).toEqual([expect.objectContaining({ code: 'CEM-PPC50', name: 'PPC Cement 50kg' })]);
  });

  it('confirm creates it', async () => {
    const res = await create({ code: 'CEM-PPC-2', name: 'PPC cement, 50 kg', confirmDuplicate: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).not.toHaveProperty('confirmDuplicate');
  });

  it('different item is fine', async () => {
    const res = await create({ code: 'CEM-OPC53', name: 'OPC 53 Cement 50kg' });
    expect(res.statusCode, res.body).toBe(201);
  });
});
