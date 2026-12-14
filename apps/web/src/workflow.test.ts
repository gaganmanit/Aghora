import { describe, expect, it } from 'vitest';
import { showsAmount } from './workflow';

describe('showsAmount', () => {
  it('hides money on sign-offs that carry none, and hides a zero', () => {
    expect(showsAmount('jv_approval', 0)).toBe(false);
    expect(showsAmount('qa_inspection', 0)).toBe(false);
    expect(showsAmount('dpr', 0)).toBe(false);
    expect(showsAmount('stock_transfer', 0)).toBe(false);
    expect(showsAmount('ra_bill', 6_544_380)).toBe(true);
    expect(showsAmount('voucher', 1_850_000)).toBe(true);
  });
});
