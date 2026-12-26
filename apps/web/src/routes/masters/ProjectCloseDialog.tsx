import { ERROR_MESSAGES, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight, Lock } from 'lucide-react';
import { useId, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, Field, Skeleton, Textarea, toast } from '../../components/ui';
import type { Project } from './types';

/** One thing still open at a project (GET /api/projects/:id/close-check, Pass 10, 3.6). */
export interface ProjectOpenItem {
  key: string;
  label: string;
  count: number;
  amountPaise?: number;
  link: string;
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/**
 * Pass 10, 3.6 (research R1, U7): Close on the projects list opens this dialog first; nothing acts
 * on the first tap. It lists what is still open, each linked to its screen. With nothing open,
 * Close project closes. With items open, only the owner may close, giving a reason of 10 to 300
 * characters; the manager and accountant clear the items first.
 */
export function ProjectCloseDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const me = useMe();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const check = useQuery({
    queryKey: ['projects', project.id, 'close-check'],
    queryFn: () => api<{ items: ProjectOpenItem[] }>(`/api/projects/${project.id}/close-check`),
  });
  const items = check.data?.items ?? [];
  const owner = me.data?.role === 'owner';
  const blocked = items.length > 0;
  const reasonShort = reason.trim().length < 10;
  const close = useMutation({
    mutationFn: () => api<Project>(`/api/projects/${project.id}/close`, { method: 'POST', body: blocked ? { reason: reason.trim() } : {} }),
    onSuccess: async () => {
      toast.success(`${project.name} closed`);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      onClose();
    },
    onError: () => check.refetch(),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (close.isPending || check.isPending || (blocked && reasonShort)) return;
    close.mutate();
  };
  const stillOpen = close.error instanceof ApiError && close.error.code === 'PROJECT_HAS_OPEN_ITEMS';
  const canClose = check.isSuccess && (!blocked || owner);
  return (
    <Dialog
      title={`Close ${project.name}?`}
      description={`${project.code}. A closed project takes no new entries. It can be reopened.`}
      icon={Lock}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {canClose ? 'Cancel' : 'Done'}
          </Button>
          {canClose && (
            <Button type="submit" form={formId} variant={blocked ? 'danger' : 'primary'} loading={close.isPending}>
              Close project
            </Button>
          )}
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-4">
        <ErrorBanner error={stillOpen ? null : close.error ?? check.error} />
        {check.isPending ? (
          <Skeleton className="h-20 w-full" />
        ) : !blocked ? (
          <Callout tone="success" title="Nothing is open">
            No stock, site cash, open orders, hires, unpaid wages, retention, snags or defect repair period.
          </Callout>
        ) : (
          <>
            <p className="text-sm font-medium text-slate-900">Still open at this project</p>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {items.map((i) => (
                <li key={i.key}>
                  <Link to={i.link} className="flex min-h-11 items-center gap-3 px-3.5 py-2.5 text-sm hover:bg-slate-50" onClick={onClose}>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-slate-900">{i.label}</span>
                      <span className="text-slate-500">{` · ${i.count}${i.amountPaise ? ` · ${rupees(i.amountPaise)}` : ''}`}</span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
            {owner ? (
              <Field label="Reason for closing with these open" error={tried && reasonShort ? ERROR_MESSAGES.PROJECT_CLOSE_REASON : undefined}>
                <Textarea rows={2} maxLength={300} value={reason} aria-invalid={tried && reasonShort} placeholder="e.g. Bags written off by the CA" onChange={(e) => setReason(e.target.value)} />
              </Field>
            ) : (
              <p className="text-sm text-slate-600">Clear these first. Only the owner can close a project with items still open.</p>
            )}
          </>
        )}
      </form>
    </Dialog>
  );
}
