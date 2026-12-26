import { describe, expect, it } from 'vitest';
import { remainingQuantity } from './parts';

describe('Remaining quantity on an indent line', () => {
  it('accepts combined orders larger than a single order line', () => {
    expect(remainingQuantity('99999999999.999', '120000000000.000')).toBe('0');
    expect(remainingQuantity('99999999999.999', '99999999999.998')).toBe('0.001');
  });

  it('keeps the original precision and size limits on the request itself', () => {
    expect(() => remainingQuantity('100000000000', '0.000')).toThrow(RangeError);
    expect(() => remainingQuantity('10', '0.0001')).toThrow(RangeError);
  });
});
