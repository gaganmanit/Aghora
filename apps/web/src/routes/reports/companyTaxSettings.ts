import { TAN_LABEL } from '@aghora/shared';

const upperOrNull = {
  toDraft: (v: unknown) => String(v ?? ''),
  toValue: (d: unknown) => String(d).trim().toUpperCase() || null,
};

/** Pass 11, 1.3: the firm's PAN and TAN, in the Company section of Settings. */
export const PASS11_GROUP1_SETTING_DEFS = {
  'company.pan': { label: 'Company PAN', hint: 'Must be the PAN inside the GSTIN. Printed on purchase orders.', ...upperOrNull },
  'company.tan': { label: TAN_LABEL, hint: 'Like BPLA12345C. Shown on the TDS register and the quarter working.', ...upperOrNull },
} as const;
