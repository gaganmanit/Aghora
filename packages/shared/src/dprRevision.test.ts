import { expect, it } from 'vitest';
import { dprPatchSchema } from './schemas/site';

const updatedAt = '2026-12-13T04:50:15.001Z';
it('accepts the reviewed revision with explicit empty sections and cleared text', () => {
  const patch = { expectedUpdatedAt: updatedAt, notes: null, work: [], materials: [], hindrances: [] };
  expect(dprPatchSchema.parse(patch)).toEqual(patch);
});
it.each([
  { expectedUpdatedAt: updatedAt },
  { expectedUpdatedAt: 'yesterday', notes: 'Changed' },
  { expectedUpdatedAt: null, notes: 'Changed' },
])('rejects a missing change or invalid revision', patch => {
  expect(dprPatchSchema.safeParse(patch).success).toBe(false);
});
it('accepts legacy field updates for an actionable API revision conflict', () => {
  expect(dprPatchSchema.parse({ notes: 'From older tab' })).toEqual({ notes: 'From older tab' });
});
it('keeps resolution status and parent identity out of field replacement', () => {
  expect(dprPatchSchema.safeParse({ expectedUpdatedAt: updatedAt, projectId: 'new project' }).success).toBe(false);
  expect(dprPatchSchema.safeParse({ expectedUpdatedAt: updatedAt, hindrances: [{ category: 'drawing', description: 'No forged resolution', status: 'resolved' }] }).success).toBe(false);
});
