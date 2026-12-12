import { useQuery } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useDeferredValue, useId, type ComponentProps } from 'react';
import { api } from '../../api';
import { Callout, Input } from '../../components/ui';
import type { QualityGate } from './types';

/** Milestones named on a project's inspections (for suggestions), each with whether quality holds it. */
export function useMilestones(projectId: string) {
  return useQuery({
    queryKey: ['quality', 'milestones', projectId],
    queryFn: () => api<Array<{ milestone: string; blocked: boolean }>>(`/api/quality/milestones?projectId=${projectId}`),
    enabled: !!projectId,
  });
}

/** The quality gate of a project's billing milestone: blocked while a failed inspection holds it. */
export function useQualityGate(projectId: string | undefined, milestone: string | null | undefined) {
  const m = useDeferredValue(milestone?.trim() ?? '');
  return useQuery({
    queryKey: ['quality', 'gate', projectId, m],
    queryFn: () => api<QualityGate>(`/api/quality/gate?projectId=${projectId}&milestone=${encodeURIComponent(m)}`),
    enabled: !!projectId && !!m,
  });
}

/** Milestone input of a client invoice: suggests the project's inspected milestones. */
export function MilestoneInput({ projectId, ...rest }: { projectId: string } & ComponentProps<typeof Input>) {
  const listId = useId();
  const milestones = useMilestones(projectId);
  return (
    <>
      <Input list={listId} maxLength={100} placeholder="e.g. Plinth, Slab 2 (optional)" autoComplete="off" {...rest} />
      <datalist id={listId}>
        {(milestones.data ?? []).map((m) => (
          <option key={m.milestone} value={m.milestone}>
            {m.blocked ? 'Held by quality' : 'Cleared'}
          </option>
        ))}
      </datalist>
    </>
  );
}

/** Warns that the invoice cannot be approved while quality holds its milestone. */
export function QualityGateCallout({ projectId, milestone, className }: { projectId: string | undefined; milestone: string | null | undefined; className?: string }) {
  const gate = useQualityGate(projectId, milestone);
  if (!gate.data?.blocked) return null;
  return (
    <Callout tone="danger" icon={ShieldAlert} className={className} title={`Quality holds milestone “${gate.data.milestone}”`}>
      <p>This invoice cannot be approved until a passing re-inspection is signed off (Quality › Inspections).</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
        {gate.data.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </Callout>
  );
}
