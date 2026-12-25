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
