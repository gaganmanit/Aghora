import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';

let w: BillWorld;
const create = (body: Record<string, unknown>) => call(w.app, w.accountant, 'POST', '/api/parties', { type: 'vendor', ...body });

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w.ctx.close();
});

describe('a party that may already exist', () => {
  it('same GSTIN warns', async () => {
    const res = await create({ name: 'Ram Civil Works (new)', gstin: '23ABCDE1234F1Z5' });
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.code).toBe('PARTY_POSSIBLE_DUPLICATE');
    expect(body.details.matches[0]).toMatchObject({ id: w.contractorId, name: 'Ram Civil Works', gstin: '23ABCDE1234F1Z5' });
    // Pune Steel's GSTIN carries the same PAN (a branch in Maharashtra).
    expect(body.details.matches[1]).toMatchObject({ id: w.mhVendorId, gstin: '27ABCDE1234F1Z5' });
    expect(body.message).toBe(ERROR_MESSAGES.PARTY_POSSIBLE_DUPLICATE('Ram Civil Works, Pune Steel'));
  });

  it('confirm creates it', async () => {
    const res = await create({ name: 'Ram Civil Works (new)', gstin: '23ABCDE1234F1Z5', confirmDuplicate: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).not.toHaveProperty('confirmDuplicate');
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'parties'), eq(auditLog.entityId, res.json().id)));
    expect(audit!.after).toMatchObject({ confirmedDuplicate: true });
  });

  it('same PAN, different GSTIN warns', async () => {
    const first = await create({ name: 'Sharma Traders Bhopal', pan: 'AAKPS1234Q', gstin: '23AAKPS1234Q1Z1' });
    expect(first.statusCode, first.body).toBe(201);
    const branch = await create({ name: 'Sharma Traders Indore', gstin: '23AAKPS1234Q2Z0' });
    expect(branch.statusCode).toBe(409);
    expect(branch.json().details.matches.map((m: { id: string }) => m.id)).toEqual([first.json().id]);
    const byPan = await create({ name: 'Sharma Traders HUF', pan: 'AAKPS1234Q' });
    expect(byPan.statusCode).toBe(409);
  });

  it('a new GSTIN and PAN go through', async () => {
    const res = await create({ name: 'Verma Hardware', gstin: '23AAAPV9876C1Z3' });
    expect(res.statusCode, res.body).toBe(201);
  });
});
