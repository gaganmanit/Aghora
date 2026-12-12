import { Badge, type BadgeTone } from './Badge';

/** Every document and master status, with its colour and word. */
const STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  draft: { tone: 'slate', label: 'Draft' },
  submitted: { tone: 'amber', label: 'Submitted' },
  verified: { tone: 'blue', label: 'Verified' },
  posted: { tone: 'green', label: 'Posted' },
  approved: { tone: 'green', label: 'Approved' },
  paid: { tone: 'green', label: 'Paid' },
  rejected: { tone: 'red', label: 'Rejected' },
  cancelled: { tone: 'red', label: 'Cancelled' },
  active: { tone: 'green', label: 'Active' },
  closed: { tone: 'slate', label: 'Closed' },
  inactive: { tone: 'slate', label: 'Inactive' },
  // Purchase orders once issued, by receiving state.
  issued: { tone: 'violet', label: 'Issued' },
  partial: { tone: 'amber', label: 'Partly received' },
  received: { tone: 'green', label: 'Received' },
  short_closed: { tone: 'slate', label: 'Short-closed' },
  // Indents once approved, by ordering state.
  partly_ordered: { tone: 'amber', label: 'Partly ordered' },
  ordered: { tone: 'green', label: 'Ordered' },
  // Measurement sheets once verified, by billing state; daily reports once reviewed.
  verified_mb: { tone: 'blue', label: 'Verified' },
  in_billing: { tone: 'amber', label: 'On a bill' },
  billed: { tone: 'green', label: 'Billed' },
  reviewed: { tone: 'green', label: 'Reviewed' },
  // Milestones and blockers.
  pending: { tone: 'slate', label: 'Pending' },
  achieved: { tone: 'green', label: 'Achieved' },
  open: { tone: 'amber', label: 'Open' },
  resolved: { tone: 'green', label: 'Resolved' },
  // Snags, defect tickets and contractor recoveries (open: above).
  fixed: { tone: 'blue', label: 'Fixed, to check' },
  recovered: { tone: 'green', label: 'Recovered' },
  waived: { tone: 'slate', label: 'Waived' },
  // Quality inspections by outcome.
  pass: { tone: 'green', label: 'Passed' },
  fail: { tone: 'red', label: 'Failed' },
  // Site assets by condition.
  under_repair: { tone: 'amber', label: 'Under repair' },
  damaged: { tone: 'red', label: 'Damaged' },
  written_off: { tone: 'slate', label: 'Written off' },
  // Warranties.
  expiring: { tone: 'amber', label: 'Ending soon' },
  expired: { tone: 'red', label: 'Expired' },
  retired: { tone: 'slate', label: 'Retired' },
};

/** Soft status pill with a dot; the word is always shown (colour is never the only cue). */
export function StatusBadge({ status, size }: { status: string; size?: 'sm' | 'md' }) {
  const s = STATUS[status] ?? { tone: 'slate' as const, label: status ? status[0]!.toUpperCase() + status.slice(1) : '' };
  return (
    <Badge tone={s.tone} dot size={size}>
      {s.label}
    </Badge>
  );
}
