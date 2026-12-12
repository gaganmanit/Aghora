import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HardHat, ListChecks, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Checkbox, DataTable, Drawer, EmptyState, Field, FootCell, formatDate, IconButton, Input, PageHeader, Select, StatusBadge, toast, type Column } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { LabourTabs } from '../labour/LabourTabs';
import { tasksKey, type ProjectTask, type TaskCosts } from './types';

const LAST_PROJECT_KEY = 'aghora.attendance.project';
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
    queryFn: () => api<ProjectTask[]>(`/api/projects/${projectId}/tasks`),
    enabled: !!projectId,
  });
  const office = !!me && me.role !== 'supervisor';
  const canManage = !!me && can(me.role, 'tasks.manage');
  const [editing, setEditing] = useState<ProjectTask | 'new' | null>(null);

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
            cell: (t: ProjectTask) => <IconButton icon={Pencil} label={`Edit ${t.name}`} onClick={() => setEditing(t)} />,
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
            <Button icon={Plus} onClick={() => setEditing('new')}>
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
          rows={tasks.data ?? []}
          rowKey={(t) => t.id}
          loading={tasks.isPending}
          empty={{
            icon: ListChecks,
            title: 'No tasks on this site yet',
            description: 'Add the jobs labour is put on, so attendance can be booked to them.',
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
                {canManage && <IconButton icon={Pencil} label={`Edit ${t.name}`} onClick={() => setEditing(t)} />}
              </div>
            </div>
          )}
        />
      )}
      {office && projectId && <CostByTask projectId={projectId} />}
      {editing && projectId && <TaskDrawer projectId={projectId} task={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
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
        rows={q.data?.tasks ?? []}
        rowKey={(t) => t.taskId ?? 'none'}
        loading={ok && q.isPending}
        empty={{ icon: ListChecks, title: 'No attendance in this period' }}
        foot={
          q.data && q.data.tasks.length > 0 ? (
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

function TaskDrawer({ projectId, task, onClose }: { projectId: string; task?: ProjectTask; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(task?.name ?? '');
  const [code, setCode] = useState(task?.code ?? '');
  const [active, setActive] = useState(task?.active ?? true);
  const [tried, setTried] = useState(false);
  const codeOk = !code.trim() || /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(code.trim());
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), code: code.trim() || null, active };
      return task
        ? api<ProjectTask>(`/api/projects/${projectId}/tasks/${task.id}`, {
            method: 'PATCH',
            body,
          })
        : api<ProjectTask>(`/api/projects/${projectId}/tasks`, {
            method: 'POST',
            body,
          });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: tasksKey(projectId) });
      toast.success(task ? 'Task saved' : 'Task added');
      onClose();
    },
  });
  const go = () => {
    setTried(true);
    if (!name.trim() || !codeOk) return;
    save.mutate();
  };
  return (
    <Drawer
      title={task ? 'Edit task' : 'New task'}
      description="Attendance on this site can be booked to it."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={go}>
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
        <ErrorBanner error={save.error} />
        <Field label="Name" error={tried && !name.trim() ? 'Name the task' : undefined}>
          <Input inputSize="lg" autoFocus value={name} maxLength={150} placeholder="e.g. Block A 2nd floor slab shuttering" onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Code (optional)" hint="Letters, digits and dashes, e.g. A-SLAB2" error={tried && !codeOk ? 'Letters, digits and dashes, up to 20' : undefined}>
          <Input inputSize="lg" className="uppercase" value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} />
        </Field>
        {task && <Checkbox label="Active (offered when marking attendance)" checked={active} onChange={(e) => setActive(e.target.checked)} />}
      </form>
    </Drawer>
  );
}
