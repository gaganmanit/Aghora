import { DOC_STATUSES, type DocStatus } from '@aghora/shared';
import { SegmentedTabs, Tabs } from './ui/Tabs';

const LABEL: Record<DocStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  verified: 'Verified',
  posted: 'Posted',
  cancelled: 'Cancelled',
};

/** "All / Draft / Submitted / …" underline tabs with a count on each, for document lists. */
export function DocStatusTabs({
  value,
  onChange,
  rows,
  label = 'Status',
  variant = 'underline',
}: {
  value: DocStatus | '';
  onChange: (s: DocStatus | '') => void;
  /** Every row (before the status filter) so each tab can show its count. */
  rows: readonly { status: DocStatus }[] | undefined;
  label?: string;
  /** `segmented` for a toolbar, under another tab strip. */
  variant?: 'underline' | 'segmented';
}) {
  const count = (s: DocStatus) => rows?.filter((r) => r.status === s).length;
  const tabs = [
    { id: '' as const, label: 'All', count: rows?.length },
    ...DOC_STATUSES.map((s) => ({ id: s, label: LABEL[s], count: count(s) })),
  ];
  if (variant === 'segmented') return <SegmentedTabs label={label} tabs={tabs as never} value={value} onChange={onChange} />;
  return <Tabs label={label} tabs={tabs as never} value={value} onChange={onChange} className="mb-4" />;
}

/** Case-insensitive match of `q` against any of the given texts. */
export function matches(q: string, ...texts: Array<string | null | undefined>): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return texts.some((t) => t?.toLowerCase().includes(needle));
}
