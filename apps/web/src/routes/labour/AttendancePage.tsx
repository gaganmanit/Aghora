import type { AttendanceStatus } from '@aghora/shared';
import { can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { btnPrimary, btnSecondary, inputClass } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import type { Party } from '../masters/types';
import { LabourTabs } from './LabourTabs';
import { PageHeader } from '../../components/ui/PageHeader';
import type { AttendanceGrid, MarkResult } from './types';

const LAST_PROJECT_KEY = 'aghora.attendance.project';
const MAX_OT = 12;
const OT_STEP = 0.5;
const GPS_TIMEOUT_MS = 5000;

interface RowState {
  status: AttendanceStatus;
  ot: number;
}

const STATUS_BUTTONS: { status: AttendanceStatus; word: string; on: string }[] = [
  { status: 'P', word: 'present', on: 'border-green-800 bg-green-700 text-white' },
  { status: 'H', word: 'half day', on: 'border-amber-700 bg-amber-500 text-slate-900' },
  { status: 'A', word: 'absent', on: 'border-red-800 bg-red-700 text-white' },
];
const STATUS_OFF = 'border-slate-400 bg-white text-slate-900 hover:bg-slate-100';

/** The phone's position, or nothing if it is denied, unavailable or slower than 5 seconds. Never rejects. */
function currentPosition(): Promise<{ lat: number; lng: number } | undefined> {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
  if (!geo) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), GPS_TIMEOUT_MS + 500);
    const done = (v: { lat: number; lng: number } | undefined) => {
      clearTimeout(timer);
      resolve(v);
    };
    try {
      geo.getCurrentPosition(
        (p) => done({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => done(undefined),
        { timeout: GPS_TIMEOUT_MS, maximumAge: 60_000 },
      );
    } catch {
      done(undefined);
    }
  });
}

/** Daily attendance for a project: one big row per labourer, saved in one go. Never shows money. */
export function AttendancePage() {
  const qc = useQueryClient();
  const me = useMe().data;
  // Office roles without attendance.mark (the accountant) see the grid but cannot change it.
  const canMark = !!me && can(me.role, 'attendance.mark');
  const today = todayIst();
  const projects = useProjects();
  const projectRows = projects.data ?? [];
  const [chosen, setChosen] = useState(() => localStorage.getItem(LAST_PROJECT_KEY) ?? '');
  const [date, setDate] = useState(today);
  const [edits, setEdits] = useState<Record<string, RowState>>({});
  const [result, setResult] = useState<{ date: string; res: MarkResult } | null>(null);

  const projectId = projectRows.some((p) => p.id === chosen) ? chosen : (projectRows[0]?.id ?? '');
  const dirty = Object.keys(edits).length > 0;

  const labourers = useQuery({
    queryKey: ['parties', 'labour'],
    queryFn: () => api<Party[]>('/api/parties?type=labour'),
  });
  const gridKey = ['attendance', projectId, date] as const;
  const grid = useQuery({
    queryKey: gridKey,
    queryFn: () => api<AttendanceGrid>(`/api/projects/${projectId}/attendance?from=${date}&to=${date}`),
    enabled: !!projectId,
  });

  const saved = useMemo(() => new Map((grid.data?.labourers ?? []).map((l) => [l.partyId, l.days[date]])), [grid.data, date]);
  const active = (labourers.data ?? []).filter((p) => p.active);
  // A labourer who is already marked here stays listed even if made inactive since.
  const rows = [
    ...active,
    ...(grid.data?.labourers ?? []).filter((l) => !active.some((p) => p.id === l.partyId)).map((l) => ({ id: l.partyId, name: l.name, trade: null as string | null })),
  ];

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const stateOf = (id: string): RowState | undefined => {
    if (edits[id]) return edits[id];
    const s = saved.get(id);
    return s ? { status: s.status, ot: Number(s.otHours) } : undefined;
  };
  const isLocked = (id: string) => saved.get(id)?.locked === true;
  const unlocked = rows.filter((r) => !isLocked(r.id));

  const edit = (id: string, next: RowState) => {
    setResult(null);
    setEdits((e) => ({ ...e, [id]: next.status === 'A' ? { status: 'A', ot: 0 } : next }));
  };
  const markAll = () => {
    setResult(null);
    setEdits((e) => ({ ...e, ...Object.fromEntries(unlocked.map((r) => [r.id, { status: 'P' as const, ot: stateOf(r.id)?.ot ?? 0 }])) }));
  };

  /** Asks before throwing away unsaved marks. */
  const leaveIfSure = () => !dirty || window.confirm('You have unsaved attendance. Discard it?');
  const changeDate = (next: string) => {
    if (next === date || !next || next > today || !leaveIfSure()) return;
    setEdits({});
    setResult(null);
    setDate(next);
  };
  const changeProject = (id: string) => {
    if (id === projectId || !leaveIfSure()) return;
    localStorage.setItem(LAST_PROJECT_KEY, id);
    setEdits({});
    setResult(null);
    setChosen(id);
  };

  const save = useMutation({
    mutationFn: async () => {
      const entries = unlocked
        .filter((r) => edits[r.id])
        .map((r) => ({ partyId: r.id, status: edits[r.id]!.status, otHours: edits[r.id]!.ot.toFixed(1) }));
      const pos = await currentPosition();
      return api<MarkResult>(`/api/projects/${projectId}/attendance/${date}`, { method: 'PUT', body: { entries, ...pos } });
    },
    onSuccess: async (res) => {
      setEdits({});
      setResult({ date, res });
      await qc.invalidateQueries({ queryKey: ['attendance', projectId] });
    },
    // A rejected save may mean rows were locked meanwhile: refresh so they show as locked.
    onError: () => qc.invalidateQueries({ queryKey: ['attendance', projectId] }),
  });
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const markedCount = rows.filter((r) => stateOf(r.id)).length;

  return (
    <div className="space-y-4">
      <PageHeader title="Labour" description="Daily attendance by site. Overtime in half hours." tabs={<LabourTabs className="mb-0" />} flush />

      <div className="grid gap-3 sm:max-w-xl">
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Project</span>
          <select className={inputClass} value={projectId} onChange={(e) => changeProject(e.target.value)}>
            {projectRows.map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-end gap-2">
          <button type="button" className={`${btnSecondary} min-h-12 min-w-12`} aria-label="Previous day" onClick={() => changeDate(shiftDays(date, -1))}>
            ‹
          </button>
          <label className="block flex-1">
            <span className="mb-1 block text-sm font-medium">Date</span>
            <input type="date" className={`${inputClass} min-h-12`} value={date} max={today} onChange={(e) => changeDate(e.target.value)} />
          </label>
          <button type="button" className={`${btnSecondary} min-h-12 min-w-12`} aria-label="Next day" disabled={date >= today} onClick={() => changeDate(shiftDays(date, 1))}>
            ›
          </button>
        </div>
      </div>

      <ErrorBanner error={projects.error ?? labourers.error ?? grid.error} />
      {!projects.isPending && projectRows.length === 0 && <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center">No project is assigned to you yet.</p>}

      {projectId && (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-slate-700">
              {markedCount} of {rows.length} marked
            </p>
            {canMark && (
              <button type="button" className={`${btnSecondary} min-h-12`} disabled={unlocked.length === 0 || grid.isPending} onClick={markAll}>
                Mark all present
              </button>
            )}
          </div>

          {(labourers.isPending || grid.isPending) && <p>Loading…</p>}
          {labourers.data && rows.length === 0 && <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center">No active labourers. Add them under Masters.</p>}
          <ul className="space-y-3">
            {rows.map((r) => {
              const s = stateOf(r.id);
              const locked = isLocked(r.id);
              const outside = saved.get(r.id)?.outsideGeofence;
              return (
                <li key={r.id} className={`rounded-xl border p-3 ${locked ? 'border-slate-300 bg-slate-100' : 'border-slate-400 bg-white'}`}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-lg font-semibold">{r.name}</div>
                      {r.trade && <div className="text-sm text-slate-700">{r.trade}</div>}
                    </div>
                    {locked && (
                      <span className="rounded-md bg-slate-200 px-2 py-1 text-sm font-medium text-slate-800">
                        <span aria-hidden="true">🔒 </span>On wage sheet
                      </span>
                    )}
                    {!locked && outside && <span className="rounded-md bg-amber-100 px-2 py-1 text-sm font-medium text-amber-950">Outside site</span>}
                  </div>
                  {!canMark ? (
                    <p className="text-base" aria-label={`${r.name} attendance`}>
                      {s ? `${STATUS_BUTTONS.find((b) => b.status === s.status)!.word}${s.ot > 0 ? `, OT ${s.ot.toFixed(1)} h` : ''}` : 'Not marked'}
                    </p>
                  ) : (
                    <div className="flex items-center gap-2">
                      <div role="group" aria-label={`${r.name} attendance`} className="flex gap-2">
                        {STATUS_BUTTONS.map((b) => (
                          <button
                            key={b.status}
                            type="button"
                            aria-label={`${r.name} ${b.word}`}
                            aria-pressed={s?.status === b.status}
                            disabled={locked || grid.isPending}
                            onClick={() => edit(r.id, { status: b.status, ot: s?.ot ?? 0 })}
                            className={`h-12 min-w-12 rounded-lg border-2 px-4 text-lg font-bold disabled:opacity-60 ${s?.status === b.status ? b.on : STATUS_OFF}`}
                          >
                            {b.status}
                          </button>
                        ))}
                      </div>
                      <div role="group" aria-label={`${r.name} overtime`} className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`${r.name} less overtime`}
                          disabled={locked || grid.isPending || !s || s.status === 'A' || s.ot <= 0}
                          onClick={() => edit(r.id, { status: s!.status, ot: Math.max(0, s!.ot - OT_STEP) })}
                          className={`${btnSecondary} h-12 min-w-12 px-0 text-xl`}
                        >
                          −
                        </button>
                        <span className="min-w-16 text-center text-sm tabular-nums" aria-label={`${r.name} overtime hours`}>
                          OT {(s?.ot ?? 0).toFixed(1)} h
                        </span>
                        <button
                          type="button"
                          aria-label={`${r.name} more overtime`}
                          disabled={locked || grid.isPending || !s || s.status === 'A' || s.ot >= MAX_OT}
                          onClick={() => edit(r.id, { status: s!.status, ot: Math.min(MAX_OT, s!.ot + OT_STEP) })}
                          className={`${btnSecondary} h-12 min-w-12 px-0 text-xl`}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {result && (
            <div role="status" className="space-y-1 rounded-lg border border-green-400 bg-green-50 p-3 text-green-950">
              <p className="font-medium">Attendance saved for {result.date}.</p>
              {result.res.outsideGeofence.length > 0 && (
                <div className="rounded-md border border-amber-400 bg-amber-50 p-2 text-amber-950">
                  <p className="font-medium">Marked from outside the site{result.res.distanceM !== null ? ` (${result.res.distanceM} m away)` : ''}:</p>
                  <ul className="list-disc pl-5">
                    {result.res.outsideGeofence.map((id) => (
                      <li key={id}>{names.get(id) ?? 'Labourer'}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <ErrorBanner error={save.error} />

          {canMark && (
            <div className="sticky bottom-16 z-[5] -mx-4 border-t border-slate-300 bg-white/95 p-3 md:bottom-0 md:mx-0">
              <button type="button" className={`${btnPrimary} min-h-14 w-full text-lg`} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : dirty ? `Save attendance (${Object.keys(edits).length})` : 'Save attendance'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
