import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HardHat, ListChecks, Pencil, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  DataTable,
  Drawer,
  EmptyState,
  Field,
  FootCell,
  formatDate,
  IconButton,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  toast,
  type Column,
} from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { LabourTabs } from '../labour/LabourTabs';
import type { Project } from '../masters/types';
import { tasksKey, type ProjectTask, type TaskCosts } from './types';

const LAST_PROJECT_KEY = 'aghora.attendance.project';
const taskState = (task: Pick<ProjectTask, 'name' | 'code' | 'active'>) => ({ name: task.name, code: task.code, active: task.active });
const sameTaskState = (a: Pick<ProjectTask, 'name' | 'code' | 'active'>, b: Pick<ProjectTask, 'name' | 'code' | 'active'>) => a.name === b.name && a.code === b.code && a.active === b.active;
type TaskDraft = { projectId: string; projectLabel: string; actorId: string; task?: ProjectTask };
const monthStart = (d: string) => `${d.slice(0, 8)}01`;

/**
 * A site's task list (what attendance is tagged to, e.g. "Block A slab shuttering") with the
 * labour days booked on each; the office also sees direct-labour cost by task for a period.
 */
export function TasksPage() {
  const me = useMe().data;
  const projects = useProjects();
  const rows = projects.data ?? [];
  const [chosen, setChosen] = useState(() => localStorage.getItem(LAST_PROJECT_KEY) ?? '');
  const projectId = rows.some((p) => p.id === chosen) ? chosen : (rows[0]?.id ?? '');
  const tasks = useQuery({
    queryKey: tasksKey(projectId),
    refetchOnWindowFocus: 'always',
    queryFn: () => api<ProjectTask[]>(`/api/projects/${projectId}/tasks`),
    enabled: !!projectId,
  });
  const office = !!me && me.role !== 'supervisor';
  const canManage = !!me && can(me.role, 'tasks.manage');
  const [editing, setEditing] = useState<TaskDraft | null>(null);
  const openTask = (task?: ProjectTask) => {
    const project = rows.find((p) => p.id === projectId);
    if (!project || !me || !canManage) return;
    setChosen(projectId);
    setEditing({ projectId, projectLabel: projectLabel(project), actorId: me.id, task });
  };

  const columns: Column<ProjectTask>[] = [
    {
      header: 'Task',
      cell: (t) => (
        <div className="min-w-52">
          <p className="font-medium text-slate-900">{t.name}</p>
          {t.code && <p className="text-label text-slate-500 tabular-nums">{t.code}</p>}
        </div>
      ),
    },
    {
      header: 'Labour days',
      numeric: true,
      cell: (t) => (
        <span className="font-medium tabular-nums">
          {Number(t.labourDays).toLocaleString('en-IN', {
            maximumFractionDigits: 1,
          })}
        </span>
      ),
    },
    {
      header: 'Last worked',
      cell: (t) => <span className="whitespace-nowrap text-slate-600 tabular-nums">{t.lastWorked ? formatDate(t.lastWorked) : '—'}</span>,
    },
    {
      header: 'Status',
      cell: (t) => <StatusBadge status={t.active ? 'active' : 'inactive'} size="sm" />,
    },
    ...(canManage
      ? [
          {
            header: '',
            width: '56px',
            cell: (t: ProjectTask) => <IconButton icon={Pencil} label={`Edit ${t.name}`} onClick={() => openTask(t)} />,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4 md:space-y-5">
      <PageHeader
        title="Labour"
        description="Tasks on each site that attendance is booked to, and what each costs."
        tabs={<LabourTabs className="mb-0" />}
        flush
        actions={
          canManage &&
          projectId && (
            <Button icon={Plus} onClick={() => openTask()}>
              New task
            </Button>
          )
        }
      />
      <Card bodyClassName="p-3 md:p-4">
        <Field label="Site">
          <Select
            className="min-h-12 text-base font-medium md:min-h-10 md:text-[15px]"
            value={projectId}
            onChange={(e) => {
              localStorage.setItem(LAST_PROJECT_KEY, e.target.value);
              setChosen(e.target.value);
            }}
          >
            {rows.map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p)}
              </option>
            ))}
          </Select>
        </Field>
      </Card>
      <ErrorBanner error={projects.error ?? tasks.error} />
      {!projects.isPending && rows.length === 0 && <EmptyState bordered icon={HardHat} title="No project is assigned to you yet." />}
      {projectId && (
        <DataTable
          label="Tasks"
          columns={columns}
          rows={tasks.error ? [] : tasks.data ?? []}
          rowKey={(t) => t.id}
          loading={tasks.isPending}
          empty={{
            icon: ListChecks,
            title: tasks.error ? 'Task list unavailable' : 'No tasks on this site yet',
            description: tasks.error ? 'Retry when the connection returns.' : 'Add the jobs labour is put on, so attendance can be booked to them.',
          }}
          mobileCard={(t) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[15px] font-medium text-slate-900">{t.name}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {Number(t.labourDays).toLocaleString('en-IN', {
                    maximumFractionDigits: 1,
                  })}{' '}
                  labour days
                  {t.lastWorked ? ` · last ${formatDate(t.lastWorked)}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!t.active && <StatusBadge status="inactive" size="sm" />}
                {canManage && <IconButton icon={Pencil} label={`Edit ${t.name}`} onClick={() => openTask(t)} />}
              </div>
            </div>
          )}
        />
      )}
      {office && projectId && <CostByTask projectId={projectId} />}
      {editing && (
        <TaskDrawer
          key={`${editing.projectId}:${editing.task?.id ?? 'new'}`}
          context={editing}
          selectedProjectId={projectId}
          projectReadError={projects.error}
          projectFetching={projects.isFetching}
          onUseOriginal={setChosen}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function CostByTask({ projectId }: { projectId: string }) {
  const today = todayIst();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = useQuery({
    queryKey: ['task-costs', projectId, from, to],
    refetchOnWindowFocus: 'always',
    queryFn: () => api<TaskCosts>(`/api/projects/${projectId}/task-costs?from=${from}&to=${to}`),
    enabled: ok,
  });
  type Row = TaskCosts['tasks'][number];
  const columns: Column<Row>[] = [
    {
      header: 'Task',
      cell: (t) => <span className={t.taskId ? 'font-medium text-slate-900' : 'text-slate-500 italic'}>{t.taskName}</span>,
    },
    { header: 'Labourers', numeric: true, cell: (t) => t.labourers },
    {
      header: 'Days',
      numeric: true,
      cell: (t) => Number(t.days).toLocaleString('en-IN', { maximumFractionDigits: 1 }),
    },
    {
      header: 'OT hours',
      numeric: true,
      hideOnSmall: true,
      cell: (t) => Number(t.otHours).toLocaleString('en-IN', { maximumFractionDigits: 1 }),
    },
    {
      header: 'Wages',
      numeric: true,
      cell: (t) => <span className="font-semibold text-slate-900">{formatINR(t.costPaise)}</span>,
    },
  ];
  return (
    <Card
      flush
      title="Direct labour cost by task"
      description="Days and wages at each labourer's rate (the wage sheet's where the day is on one)."
      actions={
        <div className="flex items-center gap-2">
          <Input type="date" aria-label="From" className="w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <span className="text-slate-400">to</span>
          <Input type="date" aria-label="To" className="w-40" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
        </div>
      }
    >
      <ErrorBanner error={q.error} />
      <DataTable
        bare
        label="Labour cost by task"
        columns={columns}
        rows={q.error ? [] : q.data?.tasks ?? []}
        rowKey={(t) => t.taskId ?? 'none'}
        loading={ok && q.isPending}
        empty={{ icon: ListChecks, title: q.error ? 'Labour costs unavailable' : 'No attendance in this period' }}
        foot={
          !q.error && q.data && q.data.tasks.length > 0 ? (
            <tr>
              <FootCell colSpan={4}>Total</FootCell>
              <FootCell numeric>{formatINR(q.data.totalPaise)}</FootCell>
            </tr>
          ) : undefined
        }
        mobileCard={(t) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[15px] font-medium text-slate-900">{t.taskName}</p>
              <p className="text-label text-slate-500 tabular-nums">
                {t.labourers} people · {t.days} days
              </p>
            </div>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(t.costPaise)}</span>
          </div>
        )}
      />
    </Card>
  );
}

function TaskDrawer({
  context,
  selectedProjectId,
  projectReadError,
  projectFetching,
  onUseOriginal,
  onClose,
}: {
  context: TaskDraft;
  selectedProjectId: string;
  projectReadError: unknown;
  projectFetching: boolean;
  onUseOriginal: (projectId: string) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [opening] = useState(context);
  const { projectId, task } = opening;
  const [name, setName] = useState(task?.name ?? '');
  const [code, setCode] = useState(task?.code ?? '');
  const [active, setActive] = useState(task?.active ?? true);
  const [basis, setBasis] = useState(task ? taskState(task) : null);
  const [contentReview, setContentReview] = useState(false);
  const [tried, setTried] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const busy = useRef(false);
  const eligible = (projects: Project[] | undefined, actor: SessionUser | undefined) =>
    !!actor &&
    actor.id === opening.actorId &&
    can(actor.role, 'tasks.manage') &&
    (actor.role !== 'supervisor' || actor.projectIds.includes(projectId)) &&
    !!projects?.some((p) => p.id === projectId && (!!task || p.status === 'active')) &&
    (!task || task.projectId === projectId);
  const eligibleOriginal = () => {
    const state = qc.getQueryState<Project[]>(['projects']);
    return !state?.error && state?.fetchStatus === 'idle' && eligible(state.data, qc.getQueryData<SessionUser>(['me']));
  };
  const contextProblem =
    !!projectReadError || selectedProjectId !== projectId || !eligible(qc.getQueryData<Project[]>(['projects']), qc.getQueryData<SessionUser>(['me']));
  useEffect(() => {
    if (contextProblem) setNeedsReview(true);
  }, [contextProblem]);
  const check = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const actorBefore = qc.getQueryData<SessionUser>(['me'])?.id;
      await qc.cancelQueries({ queryKey: ['projects'], exact: true });
      const [projects, actor] = await Promise.all([api<Project[]>('/api/projects'), api<SessionUser>('/api/me')]);
      if (qc.getQueryData<SessionUser>(['me'])?.id !== actorBefore) throw new Error('The signed-in operator changed during this check. Check again.');
      return { projects, actor, allowed: eligible(projects, actor) };
    },
    onMutate: () => {
      setNeedsReview(true);
    },
    onSuccess: (result) => {
      qc.setQueryData(['projects'], result.projects);
      qc.setQueryData(['me'], result.actor);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const taskRead = useQuery({
    queryKey: tasksKey(projectId), enabled: false,
    queryFn: () => api<ProjectTask[]>(`/api/projects/${projectId}/tasks`),
  });
  const currentTask = taskRead.data?.find(row => row.id === task?.id && row.projectId === projectId);
  const contentProblem = !!task && (!!taskRead.error || !!basis && !!currentTask && !sameTaskState(basis, currentTask) || !!taskRead.data && !currentTask);
  const reviewEpoch = useRef(0);
  useEffect(() => { if (contextProblem) reviewEpoch.current++; }, [contextProblem]);
  const reviewSaved = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async () => {
      const epoch = reviewEpoch.current;
      const actorBefore = qc.getQueryData<SessionUser>(['me'])?.id;
      const rows = await api<ProjectTask[]>(`/api/projects/${projectId}/tasks`);
      const actor = await api<SessionUser>('/api/me');
      if (qc.getQueryData<SessionUser>(['me'])?.id !== actorBefore) throw new ApiError(409, 'TASK_CONTEXT_CHANGED', 'Check the original site and operator before reviewing this task.');
      qc.setQueryData(['me'], actor);
      if (epoch !== reviewEpoch.current || !eligible(qc.getQueryData<Project[]>(['projects']), actor) || !eligibleOriginal()) throw new ApiError(409, 'TASK_CONTEXT_CHANGED', 'Check the original site and operator before reviewing this task.');
      const saved = rows.find(row => row.id === task?.id && row.projectId === projectId);
      if (!saved) throw new Error('The saved task is unavailable.');
      qc.setQueryData(tasksKey(projectId), rows);
      return saved;
    },
    onMutate: () => setContentReview(true),
    onSettled: () => { busy.current = false; },
  });
  useEffect(() => {
    if (task && contextProblem && reviewSaved.isSuccess) {
      // A comparison read in a former account/site context must not reappear on restoration.
      reviewSaved.reset();
      setContentReview(true);
    }
  }, [task, contextProblem, reviewSaved.isSuccess, reviewSaved.reset]);
  const taskBlocked = contentReview || contentProblem;
  const blocked = needsReview || contextProblem || projectFetching || check.isPending;
  const reviewed = !blocked && eligibleOriginal() && reviewSaved.isSuccess && currentTask && sameTaskState(reviewSaved.data, currentTask) && !taskRead.error;
  const adopt = (keepEdits: boolean) => {
    if (!reviewed || !basis || !eligibleOriginal() || blocked || busy.current) return;
    const saved = reviewSaved.data;
    if (!saved) return;
    setName(keepEdits && name.trim() !== basis.name ? name : saved.name);
    setCode(keepEdits && code.trim().toUpperCase() !== (basis.code ?? '') ? code : saved.code ?? '');
    // A saved closure must never be undone by an untouched or pre-review checkbox.
    setActive(saved.active);
    setBasis(taskState(saved)); setContentReview(false); reviewSaved.reset(); save.reset();
    setTimeout(() => nameInput.current?.focus(), 0);
  };
  const codeOk = !code.trim() || /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(code.trim());
  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!eligibleOriginal() || selectedProjectId !== projectId || needsReview || taskBlocked) throw new Error('Check the original site before saving this task.');
      const body = { name: name.trim(), code: code.trim() || null, active, expectedOperatorId: opening.actorId };
      const saved = task
        ? await api<ProjectTask>(`/api/projects/${projectId}/tasks/${task.id}`, { method: 'PATCH', body: { ...body, expected: basis } })
        : await api<ProjectTask>(`/api/projects/${projectId}/tasks`, { method: 'POST', body });
      if (saved.projectId !== projectId || (task && saved.id !== task.id)) throw new Error('The saved task could not be confirmed. Your entries are kept.');
      return saved;
    },
    onError: (error) => {
      if (error instanceof ApiError && [403, 404].includes(error.status)) setNeedsReview(true);
      if (error instanceof ApiError && error.code === 'TASK_CHANGED') { setContentReview(true); reviewSaved.reset(); }
      if (error instanceof ApiError && error.code === 'TASK_OPERATOR_CHANGED') {
        // The transport may already have another account's tokens while /me is
        // still cached. Keep the draft and retire any former comparison proof.
        reviewEpoch.current++; setNeedsReview(true); reviewSaved.reset();
        if (task) setContentReview(true);
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: tasksKey(projectId) });
      toast.success(task ? 'Task saved' : 'Task added');
      onClose();
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const go = () => {
    setTried(true);
    if (busy.current || blocked || taskBlocked || !eligibleOriginal() || !name.trim() || !codeOk) return;
    busy.current = true;
    save.mutate();
  };
  const close = () => {
    if (!busy.current) onClose();
  };
  const notice = useRef<HTMLElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!blocked && !taskBlocked) return;
    const timer = setTimeout(() => {
      notice.current?.focus({ preventScroll: true });
      notice.current?.scrollIntoView?.({ block: 'nearest' });
    }, 0);
    return () => clearTimeout(timer);
  }, [blocked, taskBlocked, check.status, reviewSaved.status]);
  return (
    <Drawer
      title={task ? 'Edit task' : 'New task'}
      description={opening.projectLabel}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" disabled={save.isPending || check.isPending || reviewSaved.isPending} onClick={close}>
            Cancel
          </Button>
          <Button disabled={blocked || taskBlocked} loading={save.isPending} onClick={go}>
            {task ? 'Save' : 'Add task'}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        {blocked && (
          <section ref={notice} tabIndex={-1} aria-label="Task site review" className="scroll-mt-20 space-y-3 outline-none">
            <Callout
              tone="warning"
              title={
                check.isError
                  ? 'Could not check original site'
                  : check.isSuccess && !check.data.allowed
                    ? 'Original site is unavailable'
                    : 'Original site needs review'
              }
            >
              Your entries are kept for {opening.projectLabel}. Check the original site and operator before saving.
            </Callout>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={save.isPending}
                loading={check.isPending}
                onClick={() => {
                  if (!busy.current) {
                    busy.current = true;
                    check.mutate();
                  }
                }}
              >
                Check original site
              </Button>
              {check.isSuccess && check.data.allowed && eligibleOriginal() && (
                <Button
                  onClick={() => {
                    if (busy.current || !eligibleOriginal()) return;
                    onUseOriginal(projectId);
                    setNeedsReview(false);
                    check.reset();
                    save.reset();
                    setTimeout(() => nameInput.current?.focus(), 0);
                  }}
                >
                  Continue on original site
                </Button>
              )}
            </div>
            <ErrorBanner error={check.error} />
          </section>
        )}
        {taskBlocked && <section ref={!blocked ? notice : undefined} tabIndex={-1} aria-label="Task content review" className="scroll-mt-20 space-y-3 outline-none [overflow-wrap:anywhere]">
          <Callout tone="warning" title={reviewSaved.isError ? 'Could not check saved task' : 'Task changed while editing'}>
            {reviewed
              ? 'Choose which changes to keep. Review the task status before saving.'
              : 'Your entries are kept. Check the saved task before saving again.'}
          </Callout>
          <Button variant="secondary" disabled={save.isPending || check.isPending} loading={reviewSaved.isPending} onClick={() => {
            if (!busy.current) { busy.current = true; reviewSaved.mutate(); }
          }}>Check saved task</Button>
          <ErrorBanner error={reviewSaved.error} />
          {reviewed && <>
            <dl className="grid gap-3 sm:grid-cols-2">
              {[{ label: 'Saved', ...taskState(reviewSaved.data) }, { label: 'Your entries', name, code, active }].map(copy => <div key={copy.label} className="min-w-0 rounded-lg border border-slate-200 p-3">
                <dt className="font-semibold">{copy.label}</dt><dd className="mt-1 whitespace-pre-wrap">{copy.name}</dd><dd>{copy.code || 'No code'}</dd><dd>{copy.active ? 'Active' : 'Closed'}</dd>
              </div>)}
            </dl>
            <p className="text-sm text-slate-600">“Keep my edits” applies your name and code changes to the saved task. Its saved status stays the same.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={blocked} onClick={() => adopt(false)}>Use saved task</Button>
              <Button disabled={blocked} onClick={() => adopt(true)}>Keep my edits</Button>
            </div>
          </>}
        </section>}
        {!(taskBlocked && save.error instanceof ApiError && save.error.code === 'TASK_CHANGED') && <ErrorBanner error={save.error} />}
        <fieldset disabled={save.isPending || check.isPending || reviewSaved.isPending} className="space-y-4">
          <Field label="Name" error={tried && !name.trim() ? 'Name the task' : undefined}>
            <Input
              ref={nameInput}
              inputSize="lg"
              autoFocus
              value={name}
              maxLength={150}
              placeholder="e.g. Block A 2nd floor slab shuttering"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field
            label="Code (optional)"
            hint="Letters, digits and dashes, e.g. A-SLAB2"
            error={tried && !codeOk ? 'Letters, digits and dashes, up to 20' : undefined}
          >
            <Input inputSize="lg" className="uppercase" value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} />
          </Field>
          {task && <Checkbox label="Active (offered when marking attendance)" checked={active} onChange={(e) => setActive(e.target.checked)} />}
        </fieldset>
      </form>
    </Drawer>
  );
}
