import { QA_STAGE_LABEL, TRADE_LABEL, type QaStage, type Trade } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HardHat, ListChecks, X } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, Checkbox, IconButton, Skeleton, type BadgeTone } from '../../components/ui';

/** Pass 11, 4.5 (research QA2): the checks planned for a site, in the order they are built. */
interface PlanRow {
  id: string;
  templateId: string;
  code: string;
  templateName: string;
  stage: QaStage;
  seq: number;
  stageName: string | null;
  inspectionId: string | null;
  state: 'not_started' | 'started' | 'pass' | 'fail';
  label: string;
}
interface Plan {
  projectId: string;
  rows: PlanRow[];
  suggested: Array<{ id: string; code: string; name: string; stage: QaStage }>;
}

export const planKey = (projectId: string) => ['quality', 'inspection-plan', projectId];
const TONE: Record<PlanRow['state'], BadgeTone> = { not_started: 'slate', started: 'blue', pass: 'green', fail: 'red' };

export function InspectionPlan({ projectId }: { projectId: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const titleId = useId();
  const editor = me?.role === 'owner' || me?.role === 'manager';
  const plan = useQuery({ queryKey: planKey(projectId), queryFn: () => api<Plan>(`/api/projects/${projectId}/inspection-plan`) });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const save = useMutation({
    mutationFn: (templateIds: string[]) => api<Plan>(`/api/projects/${projectId}/inspection-plan`, { method: 'PUT', body: { templateIds } }),
    onSuccess: (p) => {
      qc.setQueryData(planKey(projectId), p);
      setChosen(null);
    },
  });
  const remove = useMutation({
    mutationFn: (rowId: string) => api<Plan>(`/api/inspection-plan/${rowId}`, { method: 'DELETE' }),
    onSuccess: (p) => qc.setQueryData(planKey(projectId), p),
  });
  const rows = plan.data?.rows ?? [];
  const suggested = plan.data?.suggested ?? [];
  // Pass 12, 3.10: on a works site, the checklists of the job's trades, saved through the plan in one tap.
  const jobs = useQuery({
    queryKey: [...planKey(projectId), 'by-trade'],
    queryFn: () => api<{ trades: Trade[]; templates: Array<{ id: string; code: string; name: string; stage: QaStage; trade: Trade }> }>(`/api/projects/${projectId}/inspection-plan/suggested`),
    enabled: editor && !!plan.data && plan.data.rows.length === 0,
    retry: false,
  });
  const jobChecklists = jobs.data?.templates ?? [];
  const picked = chosen ?? new Set(suggested.map((s) => s.id));
  const toggle = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setChosen(n);
  };
  return (
    <Card aria-labelledby={titleId} titleId={titleId} title="Inspection plan" description="The checks this site needs, in the order they are built." className="mb-5">
      <div className="space-y-3">
        {plan.isPending ? (
          <Skeleton className="h-7 w-48" />
        ) : rows.length > 0 ? (
          <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200" aria-label="Planned checks">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="w-6 text-label text-slate-400 tabular-nums">{r.seq}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-900">{r.templateName}</span>
                  <span className="block truncate text-label text-slate-500">
                    {QA_STAGE_LABEL[r.stage]}
                    {r.stageName ? ` · ${r.stageName}` : ''}
                  </span>
                </span>
                <Badge tone={TONE[r.state]} size="sm">
                  {r.label}
                </Badge>
                {editor && !r.inspectionId && <IconButton icon={X} size="sm" label={`Remove ${r.templateName}`} disabled={remove.isPending} onClick={() => remove.mutate(r.id)} />}
              </li>
            ))}
          </ol>
        ) : editor ? (
          <fieldset>
            {jobChecklists.length > 0 && (
              <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                <p className="text-sm font-medium text-slate-900">{`This job's trades: ${jobs.data!.trades.map((t) => TRADE_LABEL[t]).join(', ')}`}</p>
                <p className="mt-0.5 text-label text-slate-600">{`Checklists: ${jobChecklists.map((t) => t.name).join(', ')}. None of them holds up the work.`}</p>
                <Button className="mt-2" size="sm" icon={HardHat} loading={save.isPending} onClick={() => save.mutate(jobChecklists.map((t) => t.id))}>
                  Use the job's checklists
                </Button>
              </div>
            )}
            <legend className="mb-2 text-sm font-semibold text-slate-900">Choose the checks for this project, in the order they are built</legend>
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {suggested.map((t) => (
                <Checkbox key={t.id} className="px-3.5 py-2.5" checked={picked.has(t.id)} onChange={() => toggle(t.id)} label={t.name} description={QA_STAGE_LABEL[t.stage]} />
              ))}
            </div>
            <Button className="mt-3" icon={ListChecks} loading={save.isPending} disabled={picked.size === 0} onClick={() => save.mutate(suggested.filter((s) => picked.has(s.id)).map((s) => s.id))}>
              Save the plan
            </Button>
          </fieldset>
        ) : (
          <p className="text-sm text-slate-500">No checks planned yet. The office chooses them.</p>
        )}
        <ErrorBanner error={plan.error ?? save.error ?? remove.error} />
      </div>
    </Card>
  );
}
