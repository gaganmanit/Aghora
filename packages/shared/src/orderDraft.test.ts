import { expect, it } from 'vitest';
import { poPatchSchema } from './schemas/procurement';

const stamp = '2026-12-13T04:35:31.100Z';

it('preserves the reviewed purchase order version and explicit clearing of terms', () => {
  const patch = { expectedUpdatedAt: stamp, expectedDate: null, terms: null };
  expect(poPatchSchema.parse(patch)).toEqual(patch);
});

it.each([{ expectedUpdatedAt: stamp }, { expectedUpdatedAt: 'yesterday', notes: 'Update' }, { expectedUpdatedAt: null, notes: 'Update' }])(
  'requires an actual change and a valid version when supplied', patch => {
    expect(poPatchSchema.safeParse(patch).success).toBe(false);
  },
);

it('lets a versionless legacy edit reach the explicit conflict response', () => {
  expect(poPatchSchema.parse({ notes: 'Older browser' })).toEqual({ notes: 'Older browser' });
});
