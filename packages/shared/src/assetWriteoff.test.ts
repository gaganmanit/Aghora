import { describe, expect, it } from 'vitest';
import { assetWriteoffCreateSchema, assetWriteoffPatchSchema } from './schemas/inventory';
const assetId = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const token = '33333333-3333-4333-8333-333333333333';
const input = { assetId, writeoffDate: '2026-12-13', qty: 1, reason: 'lost', note: 'Synthetic loss' };
describe('write-off transfer observations', () => {
  it('accepts optional UUID observations on creation and preserves legacy shape', () => {
    expect(assetWriteoffCreateSchema.parse({ ...input, expectedProjectId: projectId, expectedTransferId: token })).toMatchObject({ expectedProjectId: projectId, expectedTransferId: token });
    expect(assetWriteoffCreateSchema.parse(input)).toMatchObject(input);
  });
  it('rejects malformed or null observations', () => {
    for (const value of [null, '', 'not-a-uuid']) {
      expect(assetWriteoffCreateSchema.safeParse({ ...input, expectedProjectId: value }).success).toBe(false);
      expect(assetWriteoffCreateSchema.safeParse({ ...input, expectedTransferId: value }).success).toBe(false);
    }
  });
  it('does not allow an edit to rebind the original transfer evidence', () => {
    expect(assetWriteoffPatchSchema.safeParse({ expectedProjectId: projectId }).success).toBe(false);
    expect(assetWriteoffPatchSchema.safeParse({ expectedTransferId: token }).success).toBe(false);
    expect(assetWriteoffPatchSchema.parse({ note: 'Synthetic correction' })).toEqual({ note: 'Synthetic correction' });
  });
});
