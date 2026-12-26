import { SEVERITIES, type Severity } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList, ClipboardPen, Droplets, FileBadge, Handshake, ShieldCheck, Siren, FlaskConical } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { Badge, StatCard, TabLinks, type BadgeTone } from '../../components/ui';
import { HANDOVER_PATH, QUALITY_PATH, SNAGS_PATH, type QualitySummary } from './types';

export function QualityTabs() {
  return (
    <TabLinks
      label="Quality"
      links={[
        { to: QUALITY_PATH, label: 'Inspections', icon: ClipboardPen, exact: true },
        { to: `${QUALITY_PATH}/checklists`, label: 'Checklists', icon: ClipboardList },
        { to: `${QUALITY_PATH}/cubes`, label: 'Concrete cubes', icon: FlaskConical },
        // Pass 13, 1.5.
        { to: `${QUALITY_PATH}/curing`, label: 'Curing', icon: Droplets },
      ]}
    />
  );
}

export function HandoverTabs() {
  return (
    <TabLinks
      label="Handover and DLP"
      links={[
        { to: HANDOVER_PATH, label: 'Handovers', icon: Handshake, exact: true },
        { to: `${HANDOVER_PATH}/tickets`, label: 'DLP tickets', icon: Siren },
        { to: `${HANDOVER_PATH}/warranties`, label: 'Warranties', icon: ShieldCheck },
      ]}
    />
  );
}

export const qualitySummaryQuery = { queryKey: ['quality', 'summary'], queryFn: () => api<QualitySummary>('/api/quality/summary') };

/** Office figures over the quality screens. */
export function QualityFigures({ focus }: { focus: 'inspections' | 'snags' | 'handover' }) {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const s = useQuery({ ...qualitySummaryQuery, enabled: office });
  if (!office) return null;
  const d = s.data;
  const cards = {
    inspections: [
      <StatCard
        key="rate"
        label={`Pass rate, last ${d?.inspections.periodDays ?? 90} days`}
        loading={!d}
        value={d ? (d.inspections.passRatePct === null ? '—' : `${d.inspections.passRatePct}%`) : ''}
        sub={d && `${d.inspections.passed} of ${d.inspections.signedOff} signed off`}
        tone={d && (d.inspections.passRatePct ?? 100) < 80 ? 'amber' : 'green'}
      />,
      <StatCard key="fails" label="Failed, holding billing" loading={!d} value={d?.inspections.openFails ?? ''} sub="Need rework and a re-inspection" tone={d && d.inspections.openFails > 0 ? 'red' : 'slate'} />,
      <StatCard key="sign" label="Awaiting sign-off" loading={!d} value={d?.inspections.awaitingSignoff ?? ''} sub="Checked at site" tone="blue" />,
      <StatCard key="snags" label="Open snags" loading={!d} value={d?.snags.open ?? ''} sub={d && `${d.snags.critical} critical · ${d.snags.overdue} overdue`} tone={d && d.snags.critical > 0 ? 'red' : 'amber'} to={SNAGS_PATH} />,
    ],
    snags: [
      <StatCard key="open" label="Open snags" loading={!d} value={d?.snags.open ?? ''} sub={d && `${d.snags.overdue} past due`} tone={d && d.snags.overdue > 0 ? 'red' : 'amber'} />,
      <StatCard key="crit" label="Critical, not closed" loading={!d} value={d?.snags.critical ?? ''} sub="Block handover" tone={d && d.snags.critical > 0 ? 'red' : 'slate'} />,
      <StatCard key="check" label="Fixes to check" loading={!d} value={d?.fixesAwaitingCheck ?? ''} sub="Snags and DLP tickets" tone="blue" to="/approvals" />,
      <StatCard key="ho" label="Handovers awaiting issue" loading={!d} value={d?.handovers.awaitingIssue ?? ''} sub={d && `${d.handovers.issued} issued`} tone="violet" to={HANDOVER_PATH} />,
    ],
    handover: [
      <StatCard key="dlp" label="Units in DLP" loading={!d} value={d?.handovers.unitsInDlp ?? ''} sub={d && `${d.handovers.issued} handed over`} tone="blue" icon={FileBadge} />,
      <StatCard key="tk" label="Open DLP tickets" loading={!d} value={d?.dlpTickets.open ?? ''} sub={d && `${d.dlpTickets.overdue} past due · ${d.dlpTickets.awaitingCheck} to check`} tone={d && d.dlpTickets.overdue > 0 ? 'red' : 'amber'} to={`${HANDOVER_PATH}/tickets`} />,
      <StatCard key="iss" label="Awaiting issue" loading={!d} value={d?.handovers.awaitingIssue ?? ''} sub="Certificates to sign" tone="violet" />,
      <StatCard key="w" label="Warranties ending soon" loading={!d} value={d?.warranties.expiring ?? ''} sub={d && `Within ${d.warranties.alertDays} days`} tone={d && d.warranties.expiring > 0 ? 'amber' : 'slate'} to={`${HANDOVER_PATH}/warranties`} />,
    ],
  }[focus];
  return <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">{cards}</div>;
}

const SEVERITY_TONE: Record<Severity, BadgeTone> = { minor: 'slate', major: 'amber', critical: 'red' };
const SEVERITY_LABEL: Record<Severity, string> = { minor: 'Minor', major: 'Major', critical: 'Critical' };

export function SeverityBadge({ severity, size = 'sm' }: { severity: Severity; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={SEVERITY_TONE[severity]} size={size} dot>
      {SEVERITY_LABEL[severity]}
    </Badge>
  );
}

export const severityOptions = SEVERITIES.map((s) => ({ value: s, label: SEVERITY_LABEL[s] }));
