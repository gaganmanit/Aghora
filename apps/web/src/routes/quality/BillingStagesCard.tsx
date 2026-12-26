import { normalizeMilestone } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, IconButton, Input, Skeleton } from '../../components/ui';
import { useMilestones } from './MilestoneField';

interface Stages {
  stages: Array<{ key: string; name: string }>;
}

const stagesKey = (projectId: string) => ['quality', 'billing-stages', projectId];

/**
 * The stages of one site that need a passed inspection before they are marked done or billed.
 * Owners and managers tick them; everyone else sees the list. Off until a stage is ticked.
 */
export function BillingStagesCard({ projectId }: { projectId: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const titleId = useId();
  const listId = useId();
  const [name, setName] = useState('');
  const editor = me?.role === 'owner' || me?.role === 'manager';
  const stages = useQuery({ queryKey: stagesKey(projectId), queryFn: () => api<Stages>(`/api/projects/${projectId}/quality-billing-stages`) });
  const suggestions = useMilestones(editor ? projectId : '');
  const save = useMutation({
    mutationFn: (names: string[]) => api<Stages>(`/api/projects/${projectId}/quality-billing-stages`, { method: 'PUT', body: { names } }),
    onSuccess: (saved) => {
      qc.setQueryData(stagesKey(projectId), saved);
      setName('');
    },
  });
  const list = stages.data?.stages ?? [];
  const add = () => {
    const wanted = name.trim();
    if (!wanted || save.isPending) return;
    if (list.some((s) => s.key === normalizeMilestone(wanted))) {
      setName('');
      return;
    }
    save.mutate([...list.map((s) => s.name), wanted]);
  };

  return (
    <Card
      aria-labelledby={titleId}
      titleId={titleId}
      title="Stages that need a pass"
      description="Marking these stages done, or approving a running bill for them, waits for a signed-off passing inspection of that contractor's work or of the whole site."
      className="mb-5"
    >
      <div className="space-y-3">
        {stages.isPending ? (
          <Skeleton className="h-7 w-48" />
        ) : stages.isError ? (
          <ErrorBanner error={stages.error} />
        ) : list.length === 0 ? (
          <p className="text-sm text-slate-500">No stage needs a pass yet. Billing works as before.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Stages that need a pass">
            {list.map((s) => (
              <li key={s.key}>
                <Badge tone="blue">
                  <span>{s.name}</span>
                  {editor && <IconButton icon={X} size="sm" label={`Remove ${s.name}`} className="-mr-1 size-5" disabled={save.isPending} onClick={() => save.mutate(list.filter((x) => x.key !== s.key).map((x) => x.name))} />}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {editor && (
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input aria-label="Stage name" placeholder="e.g. Plinth beam, Roof slab, Waterproofing" maxLength={100} list={listId} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className="sm:w-80" />
            <datalist id={listId}>
              {(suggestions.data ?? []).map((m) => (
                <option key={m.milestone} value={m.milestone} />
              ))}
            </datalist>
            <Button type="submit" variant="secondary" icon={Plus} loading={save.isPending} disabled={!name.trim()}>
              Add stage
            </Button>
          </form>
        )}
        <ErrorBanner error={save.error} />
      </div>
    </Card>
  );
}
