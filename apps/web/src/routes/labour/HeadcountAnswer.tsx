import { HEADCOUNT_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Users } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, Card, Field, Input, PageHeader, Skeleton, Textarea, formatDate, toast } from '../../components/ui';
import { todayIst } from '../../workflow';

interface Headcount {
  project: { id: string; code: string; name: string };
  watch: number;
  reachedOn: string | null;
  reachedCount: number | null;
  answer: { answer: string; answeredOn: string; answeredBy: string; reachedOn: string } | null;
}

/**
 * Pass 11, 3.6 (research L2): where the "ask your labour consultant about registration" ticket
 * leads. It shows the first day the site reached the headcount to watch, and the owner or manager
 * records what the consultant said and when; that closes the ticket for good.
 */
export function HeadcountAnswerPage({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const key = ['headcount', projectId] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api<Headcount>(`/api/projects/${projectId}/headcount`) });
  const [answer, setAnswer] = useState('');
  const [answeredOn, setAnsweredOn] = useState(todayIst());
  const save = useMutation({
    mutationFn: () => api(`/api/projects/${projectId}/headcount-answer`, { method: 'POST', body: { answer: answer.trim(), answeredOn } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: key });
      toast.success('Answer recorded. The reminder is closed.');
    },
  });
  const h = q.data;
  const canAnswer = me?.role === 'owner' || me?.role === 'manager';
  return (
    <div className="space-y-4 md:space-y-5">
      <BackLink to="/escalations">Escalations</BackLink>
      <PageHeader title="Headcount and registration" description={h ? `${h.project.code} · ${h.project.name}` : undefined} />
      <ErrorBanner error={q.error} />
      {!h ? (
        q.isPending && <Skeleton className="h-32" />
      ) : (
        <>
          <Card className="space-y-2 p-4">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <Users className="size-4 text-slate-500" aria-hidden="true" />
              {h.reachedOn ? `${h.reachedCount} workers on ${formatDate(h.reachedOn)}, the first day this site reached ${h.watch}.` : `This site has not had ${h.watch} workers on a day yet.`}
            </p>
            <p className="text-sm text-slate-600">{HEADCOUNT_NOTE}</p>
          </Card>
          {h.answer ? (
            <Callout tone="success" icon={ClipboardCheck} title={`Answered on ${formatDate(h.answer.answeredOn)}`}>
              <p className="whitespace-pre-line">{h.answer.answer}</p>
            </Callout>
          ) : h.reachedOn && canAnswer ? (
            <Card className="space-y-3 p-4">
              <p className="text-sm text-slate-700">Ask your labour consultant whether this site needs a registration, then record the answer here.</p>
              <ErrorBanner error={save.error} />
              <Field label="What the consultant said" required hint="At least 5 characters">
                <Textarea rows={3} maxLength={500} value={answer} onChange={(e) => setAnswer(e.target.value)} />
              </Field>
              <Field label="Answered on" required>
                <Input type="date" max={todayIst()} min={h.reachedOn} value={answeredOn} onChange={(e) => setAnsweredOn(e.target.value)} />
              </Field>
              <div className="flex justify-end">
                <Button className="w-full sm:w-auto" loading={save.isPending} disabled={answer.trim().length < 5 || !answeredOn} onClick={() => save.mutate()}>
                  Record the answer
                </Button>
              </div>
            </Card>
          ) : (
            h.reachedOn && <Callout tone="info">The owner or the manager records the consultant&apos;s answer.</Callout>
          )}
        </>
      )}
    </div>
  );
}
