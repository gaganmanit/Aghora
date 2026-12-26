import { expect, it } from 'vitest';
import { assetDateMinimum, type AssetEvent } from './schemas/inventory';

const acquired = '2026-09-01';
const event = (event: AssetEvent, date: string) => ({ event, date });
const history = [
  event('verify', '2026-09-08'), event('transfer', '2026-09-04'),
  event('condition', '2026-09-11'), event('custody', '2026-09-06'),
  event('write_off', '2026-09-10'), event('transfer', '2026-09-02'),
];
it.each([
  ['custody', '2026-09-06'], ['condition', '2026-09-11'],
  ['transfer', '2026-09-10'], ['writeoff', '2026-09-04'],
] as const)('bounds %s by acquisition and its relevant history in any order', (action, earliest) => {
  expect(assetDateMinimum(acquired, [], action)).toBe(acquired);
  expect(assetDateMinimum(acquired, history, action)).toBe(earliest);
  expect(assetDateMinimum(acquired, [...history].reverse(), action)).toBe(earliest);
  expect(assetDateMinimum('2026-10-01', history, action)).toBe('2026-10-01');
});
it('protects a recorded inspection when moving or reporting a condition', () => {
  for (const action of ['transfer', 'condition'] as const)
    expect(assetDateMinimum(acquired, history.slice(0, 2), action)).toBe('2026-09-08');
});
