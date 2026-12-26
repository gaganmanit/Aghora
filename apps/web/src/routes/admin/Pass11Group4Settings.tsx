import { useMe } from '../../auth';
import { BackupStatus } from './BackupStatus';
import { ExportAll } from './ExportAll';

const dateOrNull = {
  toDraft: (v: unknown) => String(v ?? ''),
  toValue: (d: unknown) => String(d).trim() || null,
};

/**
 * Pass 11, Group 4: settings fields. The restore drill date is kept by the backup card; the
 * registration dates (4.10) sit in the Company section.
 */
export const PASS11_GROUP4_SETTING_DEFS = {
  'backup.restore_drill_on': { label: 'Last restore drill', ...dateOrNull },
  // 4.10 (research A4): return due dates are tracked from the registration month when it is earlier.
  'company.gst_registered_on': {
    label: 'GST registration date',
    hint: 'YYYY-MM-DD, from the registration certificate. GST returns are tracked from this month. Filing frequency and registration: CA to confirm.',
    ...dateOrNull,
  },
  'company.tan_allotted_on': {
    label: 'TAN allotment date',
    hint: 'YYYY-MM-DD, from the TAN letter. TDS deposits and statements are tracked from this month. Filing frequency and registration: CA to confirm.',
    ...dateOrNull,
  },
  // 4.13: written by Getting started's Not needed (owner); not shown as a field.
  'setup.not_needed': { label: 'Getting started: steps not needed', toDraft: (v: unknown) => JSON.stringify(v ?? {}), toValue: (d: unknown) => JSON.parse(String(d) || '{}') as unknown },
} as const;

/** Pass 11, Group 4's settings cards: the backup and the owner's own copy, for the owner only. */
export function Pass11Group4Settings() {
  const me = useMe().data;
  if (me?.role !== 'owner') return null;
  return (
    <>
      <BackupStatus />
      <ExportAll />
    </>
  );
}
