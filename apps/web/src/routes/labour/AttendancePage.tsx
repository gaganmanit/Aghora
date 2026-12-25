import { currentPosition } from '../../geolocation';
import type { AttendanceStatus } from '@aghora/shared';
import { can, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { AttendanceReview } from './AttendanceReview';
import { asEntry, fromCell, matchesMark, useAttendanceDraft, type RowState } from './attendanceDraft';
import { api, ApiError, fetchMe, getTokens } from '../../api';
import { useMe } from '../../auth';
import { CalendarDays, CheckCheck, ChevronLeft, ChevronRight, HardHat, ListChecks, Lock, MapPinOff, Minus, Plus, UserPlus, Users } from 'lucide-react';
import { NewLabourerDialog } from './NewLabourer';
import { RateToSetPanel } from './SetRateDialog';
import { WeekView } from './WeekView';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Avatar, Button, Callout, Card, cn, EmptyState, IconButton, Input, SegmentedTabs, Select, Skeleton, StickyBar, formatDate } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import type { Party } from '../masters/types';
import { LabourTabs } from './LabourTabs';
import { PageHeader } from '../../components/ui/PageHeader';
import { LocationHelp } from './LocationHelp';
import type { AttendanceGrid, MarkResult } from './types';
import { useGroupPhotoWork } from '../site/GroupPhoto';
import { useSearchParam } from '../../components/charts';
import { dprContextKey, DPR_LISTS_KEY, DPR_SUMMARY_KEY, tasksKey, type DprDetail, type ProjectTask } from '../site/types';

const LAST_PROJECT_KEY = 'aghora.attendance.project';
const MAX_OT = 12;
const OT_STEP = 0.5;

const STATUS_BUTTONS: { status: AttendanceStatus; word: string; label: string; on: string }[] = [
  { status: 'P', word: 'present', label: 'Present', on: 'bg-emerald-600 text-white shadow-sm ring-emerald-700' },
  { status: 'H', word: 'half day', label: 'Half day', on: 'bg-amber-400 text-slate-950 shadow-sm ring-amber-500' },
  { status: 'A', word: 'absent', label: 'Absent', on: 'bg-red-600 text-white shadow-sm ring-red-700' },
];
const STATUS_OFF = 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50 hover:text-slate-900';

const WEEKDAY = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });

/** Daily attendance for a project: one big row per labourer, saved in one go. Never shows money. */
export function AttendancePage() {
  const me = useMe().data;
  // Office roles without attendance.mark (the accountant) see the grid but cannot change it.
  const canMark = !!me && can(me.role, 'attendance.mark');
  const today = todayIst();
  const projects = useProjects();
  const projectRows = projects.data ?? [];
  // A link (Site day's "Attendance") may name the site and day: ?projectId=&date=. A site the user
  // cannot see falls back below; a day after today is ignored.
  const linkedProject = useSearchParam('projectId');
  const linkedDate = useSearchParam('date');
  const [chosen, setChosen] = useState(() => linkedProject ?? localStorage.getItem(LAST_PROJECT_KEY) ?? '');
  const [date, setDate] = useState(() => (linkedDate && /^\d{4}-\d{2}-\d{2}$/.test(linkedDate) && linkedDate <= today ? linkedDate : today));
  const projectId = projectRows.some((p) => p.id === chosen) ? chosen : (projectRows[0]?.id ?? '');
  const draftKey = me && canMark && projectId ? `aghora.attendance.v1.${me.id}.${projectId}.${date}` : null;
  const operatorId = me?.id;
  const groupPhotos = useGroupPhotoWork({projectId,date,canMark});
  // Pass 9, 4.2: the day's marks, or this week's days per labourer.
  const [view, setView] = useState<'day' | 'week'>('day');
  return (
    <AttendanceDay
      key={draftKey ?? `view.${projectId}.${date}`}
      {...{ projects, projectId, date, today, setChosen, setDate, draftKey, operatorId, canMark, groupPhotos, view, setView }}
    />
  );
}

function AttendanceDay({
  projects,
  projectId,
  date,
  today,
  setChosen,
  setDate,
  draftKey,
  operatorId,
  canMark,
  groupPhotos,
  view,
  setView,
}: {
  projects: ReturnType<typeof useProjects>;
  projectId: string;
  date: string;
  today: string;
  setChosen: (projectId: string) => void;
  setDate: (day: string) => void;
  draftKey: string | null;
  operatorId?: string;
  canMark: boolean;
  groupPhotos: ReturnType<typeof useGroupPhotoWork>;
  view: 'day' | 'week';
  setView: (view: 'day' | 'week') => void;
}) {
  const qc = useQueryClient();
  const projectRows = projects.data ?? [];
  const { edits, setEdits, dirty, leaveIfSure, restored, canRecover } = useAttendanceDraft(draftKey);
  const [result, setResult] = useState<{ date: string; res: MarkResult } | null>(null);
  const [adding, setAdding] = useState(false);
  const [denial, setDenial] = useState<ApiError | null>(() => qc.getQueryData<ApiError>(['attendance-access', projectId, date]) ?? null);

  const labourers = useQuery({
    queryKey: ['parties', 'labour'],
    queryFn: () => api<Party[]>('/api/parties?type=labour'),
  });
  const gridKey = ['attendance', projectId, date] as const;
  const grid = useQuery({
    queryKey: gridKey,
    refetchOnWindowFocus: 'always',
    queryFn: async () => {
      const result = await api<AttendanceGrid>(`/api/projects/${projectId}/attendance?from=${date}&to=${date}`);
      qc.removeQueries({ queryKey: ['attendance-access', projectId, date], exact: true });
      setDenial(null);
      return result;
    },
    enabled: !!projectId && !denial,
    networkMode: 'always',
    retry: false,
  });

  const definitiveReadError = grid.error instanceof ApiError && [401, 403, 404].includes(grid.error.status) ? grid.error : null;
  const hideGrid = !!denial || !!definitiveReadError || (!grid.data && dirty);
  useEffect(() => {
    if (!definitiveReadError) return;
    setDenial(definitiveReadError);
    qc.setQueryData(['attendance-access', projectId, date], definitiveReadError);
    // Clearing the denied snapshot prevents a later failed read or a remount
    // from restoring its marks. The local edit buffer remains private.
    for (const queryKey of [
      ['attendance', projectId, date], tasksKey(projectId), ['attendance-day', projectId, date],
    ]) {
      qc.getQueryCache().find({ queryKey, exact: true })?.setState({
        data: undefined, dataUpdatedAt: 0, status: 'error', error: definitiveReadError, fetchStatus: 'idle',
      });
    }
  }, [definitiveReadError, projectId, date, qc]);

  const tasks = useQuery({
    queryKey: tasksKey(projectId),
    queryFn: () => api<ProjectTask[]>(`/api/projects/${projectId}/tasks`),
    enabled: !!projectId && !denial && !definitiveReadError,
  });
  const activeTasks = (tasks.data ?? []).filter((t) => t.active);
  const taskName = new Map((tasks.data ?? []).map((t) => [t.id, t.name]));

  const saved = useMemo(() => new Map((grid.data?.labourers ?? []).map((l) => [l.partyId, l.days[date]])), [grid.data, date]);
  const active = (labourers.data ?? []).filter((p) => p.active);
  // A labourer who is already marked here stays listed even if made inactive since.
  const rows = [
    ...active,
    ...(grid.data?.labourers ?? [])
      .filter((l) => !active.some((p) => p.id === l.partyId))
      .map((l) => ({ id: l.partyId, name: l.name, trade: null as string | null })),
  ];

  // Compare with the first mark the operator actually saw, even after a query refetch.
  const currentMark = (id: string) => fromCell(saved.get(id));
  const isLocked = (id: string) => saved.get(id)?.locked === true;
  const activeIds = new Set(active.map((r) => r.id));
  const unavailable = hideGrid || !grid.isSuccess || !labourers.isSuccess;
  const review = new Set(
    Object.keys(edits).filter((id) => {
      return isLocked(id) || !activeIds.has(id) || !matchesMark(edits[id]!.expected, currentMark(id));
    }),
  );
  const stateOf = (id: string) => (review.has(id) ? currentMark(id) : (edits[id]?.mark ?? currentMark(id)));
  const unlocked = rows.filter((r) => activeIds.has(r.id) && !isLocked(r.id) && !review.has(r.id));
  /** Review cards for marks someone else changed: their one explanation sits above the cards. */
  const changedOnServer = !unavailable && [...review].some((id) => !isLocked(id) && activeIds.has(id));
  const pending = unlocked.filter((r) => edits[r.id]);
  const changes = pending.length;
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const markedCount = rows.filter((r) => stateOf(r.id)).length;
  const count = (st: AttendanceStatus) => rows.filter((r) => stateOf(r.id)?.status === st).length;

  function stage(updates: [string, RowState][]) {
    setResult(null);
    setEdits((previous) => {
      const next = { ...previous };
      for (const [id, mark] of updates) {
        next[id] = { mark, expected: previous[id] ? previous[id].expected : currentMark(id) };
      }
      return next;
    });
  }
  // Pass 12, 3.5: Set work for all: the task of every row being marked now, and of rows marked after.
  // Rows already saved keep theirs unless the supervisor changes them.
  const [workForAll, setWorkForAll] = useState<string | null>(null);
  const withWork = (id: string, next: RowState): RowState => (next.status !== 'A' && !next.taskId && !currentMark(id) && workForAll ? { ...next, taskId: workForAll } : next);
  const edit = (id: string, next: RowState) => stage([[id, next.status === 'A' ? { status: 'A', ot: 0, taskId: null } : withWork(id, next)]]);
  const markAll = () => stage(unlocked.map(({ id }) => [id, withWork(id, { status: 'P', ot: stateOf(id)?.ot ?? 0, taskId: stateOf(id)?.taskId ?? null })]));
  const beingMarked = unlocked.filter((r) => {
    const s = edits[r.id]?.mark;
    return s && s.status !== 'A';
  });
  const setWork = (taskId: string | null) => {
    setWorkForAll(taskId);
    stage(beingMarked.map(({ id }) => [id, { ...edits[id]!.mark, taskId }]));
  };
  const leaveContext = () => {
    if (groupPhotos.working || !groupPhotos.confirmLeave() || !leaveIfSure()) return false;
    return groupPhotos.discard(false);
  };
  const changeDate = (next: string) => {
    if (next && next !== date && next <= today && leaveContext()) setDate(next);
  };
  const changeProject = (id: string) => {
    if (id === projectId || !leaveContext()) return;
    localStorage.setItem(LAST_PROJECT_KEY, id);
    setChosen(id);
  };

  const refreshAttendanceDependants = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['attendance', projectId] }),
    qc.invalidateQueries({ queryKey: dprContextKey(projectId, date) }),
    qc.invalidateQueries({ queryKey: DPR_LISTS_KEY }),
    qc.invalidateQueries({ queryKey: DPR_SUMMARY_KEY }),
    qc.invalidateQueries({ queryKey: tasksKey(projectId) }),
    qc.invalidateQueries({ queryKey: ['task-costs', projectId] }),
    qc.invalidateQueries({ predicate: query => {
      if (query.queryKey[0] !== 'doc' || query.queryKey[1] !== 'dpr') return false;
      const report = query.state.data as DprDetail | undefined;
      return report?.projectId === projectId && report.reportDate === date && report.status === 'draft';
    } }),
  ]);

  const save = useMutation({
    // A disconnected device must never queue a payroll change for silent submission.
    networkMode: 'always',
    retry: false,
    mutationFn: async (ids: string[]) => {
      const entries = ids.map((partyId) => {
        const { mark, expected } = edits[partyId]!;
        return { partyId, ...asEntry(mark), expected: expected ? asEntry(expected) : null };
      });
      // GPS can outlast a sign-in change in another tab. A token refresh for this
      // operator is fine, but never send these marks on behalf of another user.
      const session = getTokens()?.accessToken;
      const pos = await currentPosition();
      if (!operatorId || !session || (getTokens()?.accessToken !== session && (await fetchMe()).id !== operatorId)) {
        throw new ApiError(409, 'SESSION_CHANGED', CONFLICT_MESSAGES.SESSION_CHANGED);
      }
      return api<MarkResult>(`/api/projects/${projectId}/attendance/${date}`, {
        method: 'PUT',
        body: { entries, expectedOperatorId: operatorId, ...pos },
      });
    },
    onSuccess: async (res, ids) => {
      setEdits((previous) => {
        const next = { ...previous };
        for (const id of ids) delete next[id];
        return next;
      });
      setResult({ date, res });
      await refreshAttendanceDependants();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'SESSION_CHANGED') return;
      return refreshAttendanceDependants();
    },
  });
  // Pass 12, 3.4: the second job's marker takes a half-day share off; the first job's row goes back to H.
  const unshare = useMutation({
    mutationFn: (partyId: string) => api(`/api/projects/${projectId}/attendance/${date}/shares/${partyId}/remove`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setResult(null);
      await refreshAttendanceDependants();
    },
  });
  useBlocker({
    shouldBlockFn: () => save.isPending || !leaveContext(),
    enableBeforeUnload: dirty || groupPhotos.pending,
  });

  const sessionChanged = save.error instanceof ApiError && save.error.code === 'SESSION_CHANGED';
  function resolve(id: string, reapply: boolean) {
    setEdits((previous) => {
      const next = { ...previous };
      if (reapply) next[id] = { mark: previous[id]!.mark, expected: currentMark(id) };
      else delete next[id];
      return next;
    });
    save.reset();
    setResult(null);
  }
  const retry = () => {
    if (projectId) void grid.refetch();
    if (labourers.isError) void labourers.refetch();
    if (projects.isError) void projects.refetch();
  };
  const loadingRows = labourers.isPending || (!!projectId && grid.isPending);
  // Read all three flags so tracked query properties update after a remount.
  const checkingAttendance = [grid.isFetching, labourers.isFetching, projects.isFetching].some(Boolean);

  return (
    <div className="space-y-4 md:space-y-5">
      <PageHeader title="Labour" description="Daily attendance by site. Overtime in half hours." tabs={<LabourTabs className="mb-0" />} flush />
      {canMark && <LocationHelp />}

      <SegmentedTabs
        label="Attendance view"
        className="w-full sm:w-auto"
        tabs={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'This week' }]}
        value={view}
        onChange={(v) => {
          if (v === 'week' && (save.isPending || groupPhotos.working)) return;
          setView(v);
        }}
      />
      <Card bodyClassName="p-3 md:p-4">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end md:gap-4">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">Project</span>
            <Select
              className="min-h-12 text-base font-medium md:min-h-10 md:text-[15px]"
              value={projectId}
              disabled={save.isPending || groupPhotos.working}
              onChange={(e) => changeProject(e.target.value)}
            >
              {projectRows.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </label>
          {view === 'day' && <div>
            <div className="flex items-end gap-2">
              <IconButton
                icon={ChevronLeft}
                label="Previous day"
                variant="secondary"
                className="size-12 md:size-10"
                disabled={save.isPending || groupPhotos.working}
                onClick={() => changeDate(shiftDays(date, -1))}
              />
              <label className="block min-w-0 flex-1 md:w-48 md:flex-none">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">Date</span>
                <Input
                  type="date"
                  className="min-h-12 text-base tabular-nums md:min-h-10"
                  value={date}
                  max={today}
                  disabled={save.isPending || groupPhotos.working}
                  onChange={(e) => changeDate(e.target.value)}
                />
              </label>
              <IconButton
                icon={ChevronRight}
                label="Next day"
                variant="secondary"
                className="size-12 md:size-10"
                disabled={save.isPending || groupPhotos.working || date >= today}
                onClick={() => changeDate(shiftDays(date, 1))}
              />
            </div>
          </div>}
        </div>
        {view === 'day' && <p className="mt-2.5 flex items-center gap-1.5 text-label text-slate-500">
          <CalendarDays className="size-3.5" aria-hidden="true" />
          {WEEKDAY(date)}, {formatDate(date)}
          {date === today ? (
            <span className="ml-1 rounded-full bg-blue-50 px-2 py-px text-micro font-semibold text-blue-700">Today</span>
          ) : (
            <button
              type="button"
              className="ml-1 font-medium text-blue-700 hover:underline"
              disabled={save.isPending}
              onClick={() => changeDate(today)}
            >
              Go to today
            </button>
          )}
        </p>}
      </Card>
      {view === 'week' && projectId && <WeekView key={projectId} projectId={projectId} today={today} />}

      <RateToSetPanel />
      <ErrorBanner error={projects.error ?? labourers.error ?? grid.error ?? denial} />
      {(denial || grid.isError || labourers.isError || projects.isError) && (
        <Button variant="secondary" onClick={retry} disabled={checkingAttendance}>
          Retry attendance
        </Button>
      )}
      {projects.isSuccess && projectRows.length === 0 && (
        <EmptyState
          bordered
          icon={HardHat}
          title="No project is assigned to you yet."
          description="Ask the office to add you to a project to mark its attendance."
        />
      )}

      {view === 'day' && projectId && hideGrid && dirty && <Callout tone="info" title="Your unsaved marks are still here">
        Check access to this day before reviewing your edits.
      </Callout>}
      {view === 'day' && projectId && !hideGrid && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {!unavailable && <div className="grid min-w-0 flex-1 grid-cols-4 gap-1 sm:flex sm:flex-none sm:gap-2" aria-label="Summary">
              <SummaryChip tone="green" label="Present" value={count('P')} />
              <SummaryChip tone="amber" label="Half day" value={count('H')} />
              <SummaryChip tone="red" label="Absent" value={count('A')} />
              <SummaryChip tone="slate" label="Not marked" value={rows.length - markedCount} />
            </div>}
            <p className="sr-only" aria-live="polite">
              {!unavailable && `${markedCount} of ${rows.length} marked`}
            </p>
            {canMark && (
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                {activeTasks.length > 0 && (
                  <Select
                    aria-label="Set work for all"
                    wrapperClassName="sm:w-60"
                    className="min-h-11 md:min-h-10"
                    value={workForAll ?? ''}
                    disabled={sessionChanged || save.isPending || unavailable}
                    onChange={(e) => e.target.value && setWork(e.target.value === '-' ? null : e.target.value)}
                  >
                    <option value="">Set work for all…</option>
                    {activeTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                    <option value="-">No task</option>
                  </Select>
                )}
                <Button
                  variant="secondary"
                  icon={UserPlus}
                  className="w-full sm:w-auto"
                  disabled={sessionChanged || save.isPending || groupPhotos.working}
                  onClick={() => setAdding(true)}
                >
                  New labourer
                </Button>
                <Button
                  variant="secondary"
                  icon={CheckCheck}
                  className="w-full sm:w-auto"
                  disabled={sessionChanged || save.isPending || unlocked.length === 0 || unavailable}
                  onClick={markAll}
                >
                  Mark all present
                </Button>
              </div>
            )}
          </div>

          <ErrorBanner error={unshare.error} />
          <ErrorBanner error={save.error} shownBelow={changedOnServer ? ['ATTENDANCE_CHANGED'] : undefined} />
          {restored && (
            <Callout role="status" title="Unsaved attendance restored">
              <p>Review these edits before saving.</p>
              {pending.length > 0 && !unavailable && (
                <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto">
                  {pending.map(({ id, name }) => {
                    const mark = edits[id]!.mark;
                    const text = STATUS_BUTTONS.find((item) => item.status === mark.status)!.label;
                    return (
                      <li key={id}>
                        <button
                          type="button"
                          aria-label={`Review ${name}’s edit`}
                          className="py-1 text-left font-medium underline [overflow-wrap:anywhere]"
                          onClick={() => document.getElementById(`attendance-row-${id}`)?.scrollIntoView({ block: 'center' })}
                        >
                          {name} · {text} · OT {mark.ot.toFixed(1)} h{mark.taskId && ` · ${taskName.get(mark.taskId) ?? 'Task unavailable'}`}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <button
                type="button"
                className="mt-2 py-1 font-medium text-blue-800 underline"
                disabled={save.isPending}
                onClick={() => {
                  if (leaveIfSure()) {
                    setEdits({});
                    setResult(null);
                    save.reset();
                  }
                }}
              >
                Discard draft
              </button>
            </Callout>
          )}
          {dirty && !canRecover && (
            <Callout tone="warning" role="alert">
              Keep this page open until you save. This device could not store your edits for recovery.
            </Callout>
          )}
          {changedOnServer && <p className="recovery rounded-lg bg-amber-50 px-3.5 py-2.5 text-sm text-amber-950 ring-1 ring-amber-200">{CONFLICT_MESSAGES.ATTENDANCE_CHANGED}</p>}
          <div id="attendance-reviews" className="space-y-3 empty:hidden">
            {!unavailable &&
              [...review].map((id) => (
                <AttendanceReview
                  key={id}
                  name={names.get(id) ?? 'Unavailable worker'}
                  saved={currentMark(id)}
                  attempted={edits[id]!.mark}
                  taskNames={taskName}
                  locked={isLocked(id)}
                  unavailable={!activeIds.has(id)}
                  busy={save.isPending || sessionChanged}
                  keep={() => resolve(id, false)}
                  useEdit={() => resolve(id, true)}
                />
              ))}
          </div>
          {labourers.data && rows.length === 0 && (
            <EmptyState
              bordered
              icon={Users}
              title="No labourers on the list yet."
              description={canMark ? 'Add each labourer with New labourer. The office sets the daily rate.' : 'The site adds labourers from this screen, or the office under Masters → Parties → Labour.'}
              action={canMark ? <Button icon={UserPlus} className="min-h-12 md:min-h-10" onClick={() => setAdding(true)}>New labourer</Button> : undefined}
            />
          )}
          {adding && <NewLabourerDialog projectId={projectId} onClose={() => setAdding(false)} />}
          {(loadingRows || rows.length > 0) && (
            <Card flush>
              {loadingRows && rows.length === 0 ? (
                <ul className="divide-y divide-slate-100" aria-busy="true">
                  <li className="sr-only">Loading…</li>
                  {[0, 1, 2, 3].map((i) => (
                    <li key={i} className="flex items-center gap-3 px-4 py-4">
                      <Skeleton className="size-10 rounded-full" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-1/3" />
                        <Skeleton className="h-3 w-1/5" />
                      </div>
                      <Skeleton className="hidden h-11 w-48 rounded-lg sm:block" />
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {rows.map((r) => {
                    const s = stateOf(r.id);
                    const locked = isLocked(r.id);
                    const outside = saved.get(r.id)?.outsideGeofence;
                    const noLocation = saved.get(r.id)?.locationMissing;
                    const changed = !!edits[r.id] && !review.has(r.id);
                    const disabled = sessionChanged || save.isPending || unavailable || locked || review.has(r.id) || !activeIds.has(r.id);
                    return (
                      <li
                        key={r.id}
                        id={`attendance-row-${r.id}`}
                        className={cn(
                          'relative flex flex-col gap-3 px-4 py-3.5 md:flex-row md:items-center md:gap-5 md:px-5',
                          locked && 'bg-slate-50/80',
                          changed && 'bg-blue-50/40',
                        )}
                      >
                        {changed && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-blue-500" />}
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <Avatar name={r.name} size="lg" className={locked ? 'opacity-60' : undefined} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-base font-semibold text-slate-900">{r.name}</div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-slate-500">
                              {r.trade && <span>{r.trade}</span>}
                              {locked && !saved.get(r.id)?.paidOn && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/70 px-2 py-px text-micro font-semibold text-slate-700">
                                  <Lock className="size-3" aria-hidden="true" />
                                  On wage sheet
                                </span>
                              )}
                              {saved.get(r.id)?.paidOn && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-px text-micro font-semibold text-amber-900">
                                  H (paid on {saved.get(r.id)!.paidOn!.projectCode})
                                </span>
                              )}
                              {saved.get(r.id)?.halfOn && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-px text-micro font-semibold text-amber-900">
                                  P (half on {saved.get(r.id)!.halfOn!.projectCode})
                                </span>
                              )}
                              {canMark && saved.get(r.id)?.paidOn && (
                                <button type="button" className="py-1 text-micro font-medium text-blue-700 underline" disabled={unshare.isPending} onClick={() => unshare.mutate(r.id)}>
                                  Take off this half
                                </button>
                              )}
                              {!locked && outside && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-px text-micro font-semibold text-amber-900">
                                  <MapPinOff className="size-3" aria-hidden="true" />
                                  Outside site
                                </span>
                              )}
                              {!locked && noLocation && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-px text-micro font-semibold text-slate-700">
                                  <MapPinOff className="size-3" aria-hidden="true" />
                                  No location
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        {!canMark ? (
                          <p className="pl-[3.25rem] text-sm text-slate-700 md:pl-0">
                            <span aria-label={`${r.name} attendance`} className={cn('font-medium', !s && 'text-slate-400')}>
                              {s
                                ? `${STATUS_BUTTONS.find((b) => b.status === s.status)!.word}${s.ot > 0 ? `, OT ${s.ot.toFixed(1)} h` : ''}${s.taskId ? ` · ${taskName.get(s.taskId) ?? 'task'}` : ''}`
                                : 'Not marked'}
                            </span>
                          </p>
                        ) : (
                          <div className="flex flex-col gap-2 min-[420px]:flex-row min-[420px]:items-center md:gap-3">
                            <div role="group" aria-label={`${r.name} attendance`} className="grid flex-1 grid-cols-3 gap-1.5 md:flex-none">
                              {STATUS_BUTTONS.map((b) => (
                                <button
                                  key={b.status}
                                  type="button"
                                  aria-label={`${r.name} ${b.word}`}
                                  aria-pressed={s?.status === b.status}
                                  disabled={disabled}
                                  onClick={() => edit(r.id, { status: b.status, ot: s?.ot ?? 0, taskId: s?.taskId ?? null })}
                                  className={cn(
                                    'flex h-12 min-w-14 flex-col items-center justify-center rounded-lg ring-1 ring-inset transition-colors disabled:opacity-50 md:h-11 md:w-16',
                                    s?.status === b.status ? b.on : STATUS_OFF,
                                  )}
                                >
                                  <span className="text-lg leading-none font-bold">{b.status}</span>
                                  <span className="mt-0.5 text-[10px] leading-none font-medium opacity-80">{b.label}</span>
                                </button>
                              ))}
                            </div>
                            <div
                              role="group"
                              aria-label={`${r.name} overtime`}
                              className="flex shrink-0 items-center justify-between rounded-lg bg-white ring-1 ring-slate-300 ring-inset"
                            >
                              <button
                                type="button"
                                aria-label={`${r.name} less overtime`}
                                disabled={disabled || !s || s.status === 'A' || s.ot <= 0}
                                onClick={() => edit(r.id, { ...s!, ot: Math.max(0, s!.ot - OT_STEP) })}
                                className="flex size-12 items-center justify-center rounded-l-lg text-slate-600 hover:bg-slate-50 disabled:text-slate-300 md:size-11"
                              >
                                <Minus className="size-4" aria-hidden="true" />
                              </button>
                              <span
                                className={cn(
                                  'min-w-14 text-center text-sm font-medium tabular-nums',
                                  (s?.ot ?? 0) > 0 ? 'text-blue-700' : 'text-slate-500',
                                )}
                                aria-label={`${r.name} overtime hours`}
                              >
                                OT {(s?.ot ?? 0).toFixed(1)} h
                              </span>
                              <button
                                type="button"
                                aria-label={`${r.name} more overtime`}
                                disabled={disabled || !s || s.status === 'A' || s.ot >= MAX_OT}
                                onClick={() => edit(r.id, { ...s!, ot: Math.min(MAX_OT, s!.ot + OT_STEP) })}
                                className="flex size-12 items-center justify-center rounded-r-lg text-slate-600 hover:bg-slate-50 disabled:text-slate-300 md:size-11"
                              >
                                <Plus className="size-4" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        )}
                        {canMark && s && s.status !== 'A' && (activeTasks.length > 0 || !!s.taskId) && (
                          <Select
                            aria-label={`${r.name} task`}
                            wrapperClassName="md:w-52 md:shrink-0"
                            className={cn('min-h-11 md:min-h-10', !s.taskId && 'text-slate-500')}
                            disabled={disabled}
                            value={s.taskId ?? ''}
                            onChange={(e) => edit(r.id, { ...s, taskId: e.target.value || null })}
                          >
                            <option value="">No task</option>
                            {s.taskId && !taskName.has(s.taskId) && (
                              <option value={s.taskId} disabled>
                                {tasks.isPending ? 'Loading task…' : 'Task unavailable'}
                              </option>
                            )}
                            {(tasks.data ?? [])
                              .filter((t) => t.active || t.id === s.taskId)
                              .map((t) => (
                                <option key={t.id} value={t.id} disabled={!t.active}>
                                  {t.active ? t.name : t.name + ' (closed)'}
                                </option>
                              ))}
                          </Select>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          )}

          {activeTasks.length === 0 && tasks.data && canMark && rows.length > 0 && (
            <p className="flex items-center gap-1.5 px-1 text-label text-slate-500">
              <ListChecks className="size-3.5" aria-hidden="true" /> Add the site's tasks under Labour → Tasks to book each day's work to them.
            </p>
          )}
          {groupPhotos.content}

          {result && (
            <Callout tone="success" role="status" title={`Attendance saved for ${formatDate(result.date)}.`}>
              {(result.res.shared ?? []).length > 0 && (
                <ul aria-label="Half days on two jobs" className="mt-1 space-y-0.5">
                  {result.res.shared!.map((x) => (
                    <li key={x.partyId}>
                      {names.get(x.partyId) ?? 'Labourer'}: {x.message}
                    </li>
                  ))}
                </ul>
              )}
              {result.res.outsideGeofence.length > 0 && (
                <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-amber-950">
                  <p className="font-medium">
                    Marked from outside the site{result.res.distanceM !== null ? ` (${result.res.distanceM} m away)` : ''}:
                  </p>
                  <ul className="mt-1 list-disc pl-5">
                    {result.res.outsideGeofence.map((id) => (
                      <li key={id}>{names.get(id) ?? 'Labourer'}</li>
                    ))}
                  </ul>
                </div>
              )}
            </Callout>
          )}

          {canMark && (
            <StickyBar className="max-[360px]:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]">
              {!unavailable && review.size > 0 && (
                <button
                  type="button"
                  className="mb-2 text-sm font-medium text-amber-900 underline"
                  onClick={() => document.getElementById('attendance-reviews')?.scrollIntoView({ block: 'center' })}
                >
                  Review {review.size} unsaved {review.size === 1 ? 'mark' : 'marks'}
                </button>
              )}
              <div className="flex items-center gap-3">
                <p className="hidden min-w-0 flex-1 text-sm text-slate-500 sm:block">
                  {changes > 0 ? (
                    <>
                      <span className="font-semibold text-slate-900">{changes}</span> {changes === 1 ? 'change' : 'changes'} not saved yet
                    </>
                  ) : (
                    unavailable ? 'Check attendance before saving' : `${markedCount} of ${rows.length} marked`
                  )}
                </p>
                <Button
                  size="lg"
                  className="w-full sm:w-auto"
                  disabled={!changes || unavailable || save.isPending || sessionChanged}
                  loading={save.isPending}
                  onClick={() => save.mutate(pending.map((r) => r.id))}
                >
                  {save.isPending ? 'Saving…' : changes ? `Save attendance (${changes})` : 'Save attendance'}
                </Button>
              </div>
            </StickyBar>
          )}
        </>
      )}
    </div>
  );
}

const CHIP = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-600/15',
  amber: 'bg-amber-50 text-amber-900 ring-amber-600/20',
  red: 'bg-red-50 text-red-800 ring-red-600/15',
  slate: 'bg-white text-slate-700 ring-slate-300',
} as const;

/** One count of the day's summary strip. */
function SummaryChip({ tone, label, value }: { tone: keyof typeof CHIP; label: string; value: number }) {
  return (
    <div className={cn('flex flex-col items-center rounded-lg px-2 py-1.5 ring-1 ring-inset sm:flex-row sm:gap-2 sm:px-3', CHIP[tone])}>
      <span className="text-lg leading-6 font-semibold tabular-nums">{value}</span>
      <span className="text-[11px] leading-4 font-medium sm:text-label">{label}</span>
    </div>
  );
}
