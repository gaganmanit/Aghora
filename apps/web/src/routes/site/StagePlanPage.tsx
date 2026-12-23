import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { CircleCheck, CircleDashed, TriangleAlert } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Card, cn, Field, formatDateShort, LoadingState, PageHeader } from '../../components/ui';
import { SiteSelect } from './parts';
import { DPR_PATH } from './types';

/** GET /api/projects/:id/stage-plan: work-order milestones by due date. No money. */
export interface StagePlan {
  project: { id: string; code: string; name: string };
  today: string;
  rows: Array<{ workOrderId: string; workOrderNo: string | null; contractorName: string; name: string; dueDate: string | null; achievedOn: string | null; daysLate: number | null }>;
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** "Done 5 Dec, 4 days late", "Done 5 Dec", "7 days late" or "Due 15 Feb". */
function stageState(r: StagePlan['rows'][number]): { text: string; tone: 'green' | 'red' | 'amber' | 'slate'; done: boolean } {
  if (r.achievedOn) return { text: `Done ${formatDateShort(r.achievedOn)}${r.daysLate ? `, ${days(r.daysLate)} late` : ''}`, tone: r.daysLate ? 'amber' : 'green', done: true };
  if (r.daysLate) return { text: `${days(r.daysLate)} late`, tone: 'red', done: false };
  return { text: r.dueDate ? `Due ${formatDateShort(r.dueDate)}` : 'No due date', tone: 'slate', done: false };
}

/**
 * Pass 8, 3.8 /stage-plan: every stage (work-order milestone) of a site with its due date, when it
 * was done and how late. A stage past its due date also opens an escalation ticket. Built for a
 * phone first: one card per stage, no table.
 */
export function StagePlanPage() {
  const search = useSearch({ strict: false }) as { projectId?: string };
  const navigate = useNavigate();
  const projectId = search.projectId ?? '';
  const setProject = (id: string) => void navigate({ to: '/stage-plan', search: id ? { projectId: id } : {}, replace: true });
  const q = useQuery({ queryKey: ['stage-plan', projectId], queryFn: () => api<StagePlan>(`/api/projects/${projectId}/stage-plan`), enabled: !!projectId });
  const late = q.data?.rows.filter((r) => !r.achievedOn && r.daysLate).length ?? 0;
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={DPR_PATH}>Daily reports</BackLink>}
        title="Stage plan"
        description="Each stage from the site's work orders, with its due date and how late it is."
      />
      <div className="mb-4 max-w-sm">
        <Field label="Site">
          <SiteSelect value={projectId} onChange={setProject} />
        </Field>
      </div>
      <ErrorBanner error={q.error} />
      {q.isPending && !!projectId && <LoadingState />}
      {q.data && (
        <Card
          title={`${q.data.project.code} ${q.data.project.name}`}
          description={late ? `${late} ${late === 1 ? 'stage is' : 'stages are'} past the due date.` : 'No stage is past its due date.'}
          bodyClassName="p-0"
        >
          {q.data.rows.length === 0 ? (
            <p className="px-4 py-6 text-sm text-slate-500 md:px-5">No work order on this site has stages yet.</p>
          ) : (
            <ul aria-label="Stages" className="divide-y divide-slate-100">
              {q.data.rows.map((r, i) => {
                const st = stageState(r);
                const Icon = st.done ? CircleCheck : st.tone === 'red' ? TriangleAlert : CircleDashed;
                return (
                  <li key={`${r.workOrderId}-${i}`} className="flex items-start gap-3 px-4 py-3 md:px-5">
                    <Icon className={cn('mt-0.5 size-5 shrink-0', st.done ? 'text-emerald-600' : st.tone === 'red' ? 'text-red-600' : 'text-slate-400')} aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                        <p className="font-medium text-slate-900">{r.name}</p>
                        <Badge tone={st.tone} size="sm" className="shrink-0">
                          {st.text}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-label break-words text-slate-500">{`${r.contractorName} · ${r.workOrderNo ?? 'Work order'}`}</p>
                      {(r.achievedOn || r.daysLate) && r.dueDate ? <p className="text-label text-slate-500">{`Was due ${formatDateShort(r.dueDate)}`}</p> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
