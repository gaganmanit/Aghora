import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { grnCreateSchema, grnPatchSchema } from './schemas/procurement';

const create = {
  purchaseOrderId: randomUUID(), grnDate: '2026-12-13',
  lines: [{ poLineId: randomUUID(), receivedQty: '5' }],
};
it('accepts the creator request on a new delivery and preserves older clients', () => {
  const requestId = randomUUID();
  expect(grnCreateSchema.parse({ ...create, requestId })).toMatchObject({ requestId, lines: [{ rejectedQty: '0' }] });
  expect(grnCreateSchema.parse(create)).not.toHaveProperty('requestId');
});
it.each(['invalid', '', null])('rejects an invalid delivery request identity %s', requestId => {
  expect(grnCreateSchema.safeParse({ ...create, requestId }).success).toBe(false);
});
it('keeps the original creation identity immutable through PATCH', () => {
  expect(grnPatchSchema.safeParse({ requestId: randomUUID(), notes: 'Changed delivery' }).success).toBe(false);
  expect(grnPatchSchema.parse({ notes: 'Changed delivery' })).toEqual({ notes: 'Changed delivery' });
});
