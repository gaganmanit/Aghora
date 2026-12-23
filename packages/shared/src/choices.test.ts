import { describe, expect, it } from 'vitest';
import { choiceUpgradePaise, DEFAULT_TIER_SPECS, specAllowance } from './sales';

// Pass 9, 2.5: the allowance printed in a tier's line, and what a choice costs over it.
describe('client choice allowance', () => {
  it('reads the allowance from each tier', () => {
    expect(specAllowance(DEFAULT_TIER_SPECS.essential.flooring)).toEqual({ ratePaise: 4500, unit: 'sq ft' });
    expect(specAllowance(DEFAULT_TIER_SPECS.premium.flooring)).toEqual({ ratePaise: 10000, unit: 'sq ft' });
    expect(specAllowance('Wall tiles, allowance ₹1,250.50 per box')).toEqual({ ratePaise: 125050, unit: 'box' });
    expect(specAllowance(DEFAULT_TIER_SPECS.essential.paint)).toBeNull();
    expect(specAllowance(null)).toBeNull();
  });

  it('upgrade is the rate over the allowance times the quantity', () => {
    expect(choiceUpgradePaise(4500, 6000, '1800')).toBe(2_700_000);
    expect(choiceUpgradePaise(4500, 6000, '0.5')).toBe(750);
    expect(choiceUpgradePaise(4500, 4000, '1800')).toBe(0);
    expect(choiceUpgradePaise(4500, null, '1800')).toBeNull();
    expect(choiceUpgradePaise(null, 6000, '1800')).toBeNull();
    expect(choiceUpgradePaise(4500, 6000, null)).toBeNull();
  });
});
