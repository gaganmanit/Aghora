import type { ProjectSetup as Setup, ProjectSetupStep } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, Circle, ListChecks } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Card, cn, LoadingState } from '../../components/ui';

export const projectSetupKey = (projectId: string) => ['projects', 'setup', projectId] as const;

/** GET /api/projects/:id/setup (Pass 11, 2.4). */
export function useProjectSetup(projectId: string | null | undefined, enabled = true) {
  return useQuery({ queryKey: projectSetupKey(projectId ?? ''), queryFn: () => api<Setup>(`/api/projects/${projectId}/setup`), enabled: enabled && !!projectId });
}

/** "Set up: 2 of 5" (Pass 11, 2.4). */
export const setupText = (s: Pick<Setup, 'done' | 'total'>) => `Set up: ${s.done} of ${s.total}`;

function StepLink({ step }: { step: ProjectSetupStep }) {
  const to: string = step.link;
  return (
    <Link to={to} className="font-medium text-blue-700 hover:underline">
      {step.label}
    </Link>
  );
}

/**
 * Pass 11, 2.4: what a new project still needs, each read from the records: a supervisor, the
 * site's location, a budget, the signed agreement and the first site float. Each links to where it
 * is done. A supervisor is never sent the money steps.
 */
export function ProjectSetupList({ setup }: { setup: Setup }) {
  return (
    <ol aria-label="Project setup" className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
      {setup.steps.map((s) => (
        <li key={s.key} className="flex items-start gap-3 px-3.5 py-3 text-sm">
          {s.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden="true" /> : <Circle className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            {s.done ? <p className="font-medium text-slate-900">{s.label}</p> : <StepLink step={s} />}
            {s.detail && <p className="text-label text-slate-500">{s.detail}</p>}
          </div>
          <span className={cn('shrink-0 text-label font-medium', s.done ? 'text-emerald-700' : 'text-slate-500')}>{s.done ? 'Done' : 'To do'}</span>
        </li>
      ))}
    </ol>
  );
}

/** The setup list of a project with its "Set up: x of y" heading, loaded by id. */
export function ProjectSetupPanel({ projectId }: { projectId: string }) {
  const q = useProjectSetup(projectId);
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <LoadingState />;
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <ListChecks className="size-4 text-blue-600" aria-hidden="true" />
        {setupText(q.data)}
      </p>
      <ProjectSetupList setup={q.data} />
    </div>
  );
}

/** Pass 11, 2.4: on the booking page until every step is done. */
export function ProjectSetupCard({ projectId }: { projectId: string }) {
  const q = useProjectSetup(projectId);
  if (!q.data || q.data.done === q.data.total) return null;
  const to: string = `/projects/${projectId}/setup`;
  return (
    <Card
      title={setupText(q.data)}
      description="What the new project still needs. Each step ticks itself when it is done."
      actions={
        <Link to={to} className="text-sm font-medium text-blue-700 hover:underline">
          Open the list
        </Link>
      }
    >
      <ProjectSetupList setup={q.data} />
    </Card>
  );
}
