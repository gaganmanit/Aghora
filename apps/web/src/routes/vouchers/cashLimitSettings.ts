import { CASH_LIMIT_NOTE } from '@aghora/shared';
import { Landmark } from 'lucide-react';

/** Pass 9, 1.2: the two cash limits in Settings, in rupees on screen and paise in the setting. */
const rupeesSetting = {
  toDraft: (v: unknown) => (typeof v === 'number' ? String(v / 100) : ''),
  toValue: (d: unknown) => Math.round(Number(String(d).replace(/,/g, '')) * 100),
};

export const CASH_LIMIT_DEFS = {
  'cash.payment_day_limit_paise': {
    label: 'Warn on cash paid to one person in a day above (₹)',
    hint: 'Section 40A(3) of the 1961 Act. The voucher still goes through.',
    ...rupeesSetting,
  },
  'cash.receipt_limit_paise': {
    label: 'Owner approves cash received from one person in a day of (₹) or more',
    hint: 'Section 269ST of the 1961 Act. The owner gives a reason.',
    ...rupeesSetting,
  },
} as const;

export const CASH_LIMIT_SECTION = {
  id: 'cash',
  title: 'Cash limits',
  description: CASH_LIMIT_NOTE,
  icon: Landmark,
  keys: ['cash.payment_day_limit_paise', 'cash.receipt_limit_paise'] as Array<keyof typeof CASH_LIMIT_DEFS>,
};
