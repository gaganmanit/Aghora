import { AUTHORITY_STATUS_LABEL, JV_STATUS_LABEL, type AuthorityStatus, type DocStatus, type JvStatus, type TrancheState } from '@aghora/shared';
import { Badge, type BadgeTone } from '../../components/ui';

const JV_TONE: Record<JvStatus, BadgeTone> = { negotiation: 'amber', active: 'green', closed: 'slate', terminated: 'red' };
export function JvStatusBadge({ status, size }: { status: JvStatus; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={JV_TONE[status]} dot size={size}>
      {JV_STATUS_LABEL[status]}
    </Badge>
  );
}

const TRANCHE: Record<TrancheState, { tone: BadgeTone; label: string }> = {
  scheduled: { tone: 'slate', label: 'Scheduled' },
  due: { tone: 'amber', label: 'Due soon' },
  overdue: { tone: 'red', label: 'Overdue' },
  part_paid: { tone: 'blue', label: 'Part paid' },
  paid: { tone: 'green', label: 'Paid' },
};
export function TrancheBadge({ state, size }: { state: TrancheState; size?: 'sm' | 'md' }) {
  const t = TRANCHE[state];
  return (
    <Badge tone={t.tone} dot size={size}>
      {t.label}
    </Badge>
  );
}

const AUTH_TONE: Record<AuthorityStatus, BadgeTone> = { not_started: 'slate', applied: 'blue', granted: 'green', refused: 'red', not_required: 'slate' };
export function AuthorityBadge({ status, size }: { status: AuthorityStatus; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={AUTH_TONE[status]} size={size}>
      {AUTHORITY_STATUS_LABEL[status]}
    </Badge>
  );
}

/** Internal sign-off of a checklist item: draft → sent for sign-off → signed (posted). */
export function SignOffBadge({ status, size }: { status: DocStatus; size?: 'sm' | 'md' }) {
  const s: Record<string, { tone: BadgeTone; label: string }> = {
    draft: { tone: 'slate', label: 'Not signed' },
    submitted: { tone: 'amber', label: 'Awaiting sign-off' },
    verified: { tone: 'amber', label: 'Awaiting sign-off' },
    posted: { tone: 'violet', label: 'Signed off' },
    rejected: { tone: 'red', label: 'Sent back' },
    cancelled: { tone: 'red', label: 'Revoked' },
  };
  const x = s[status] ?? s.draft!;
  return (
    <Badge tone={x.tone} dot size={size}>
      {x.label}
    </Badge>
  );
}
