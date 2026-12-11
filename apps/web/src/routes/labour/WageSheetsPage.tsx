import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DataTable, type Column } from '../../components/DataTable';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnPrimary, btnSecondary, inputClass } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { LabourTabs } from './LabourTabs';
import { WAGE_SHEET_LISTS_KEY, type WageSheetDetail, type WageSheetSummary } from './types';

/** Wage sheets, newest first, with a form that builds one from a project's unbilled attendance. */
export function WageSheetsPage() {
  const me = useMe().data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();
  const today = todayIst();
  const [creating, setCreating] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [from, setFrom] = useState(shiftDays(today, -6));
  const [to, setTo] = useState(today);
  const list = useQuery({ queryKey: [...WAGE_SHEET_LISTS_KEY, {}], queryFn: () => api<WageSheetSummary[]>('/api/wage-sheets') });

  const create = useMutation({
    mutationFn: () => api<WageSheetDetail>('/api/wage-sheets', { method: 'POST', body: { projectId: projectId || projects.data?.[0]?.id, from, to } }),
    onSuccess: async (sheet) => {
      await qc.invalidateQueries({ queryKey: WAGE_SHEET_LISTS_KEY });
      await navigate({ to: '/labour/wage-sheets/$id', params: { id: sheet.id } });
    },
  });

  const columns: Column<WageSheetSummary>[] = [
    {
      header: 'Period',
      cell: (s) => (
        <Link to="/labour/wage-sheets/$id" params={{ id: s.id }} className="font-medium underline">
          {s.fromDate} to {s.toDate}
        </Link>
      ),
    },
    { header: 'Project', cell: (s) => `${s.projectCode} ${s.projectName}` },
    { header: 'Entry', cell: (s) => s.docNo ?? '' },
    { header: 'Total', numeric: true, cell: (s) => formatINR(s.totalPaise) },
    { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Labour</h1>
        {me && can(me.role, 'wages.create') && !creating && (
          <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
            New wage sheet
          </button>
        )}
      </div>
      <LabourTabs />

      {creating && (
        <form
          className="grid gap-3 rounded-lg border border-slate-300 p-4 sm:grid-cols-3 md:max-w-3xl"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <label className="block">
            <span className="mb-1 block text-sm font-medium">Project</span>
            <select className={inputClass} value={projectId || projects.data?.[0]?.id || ''} onChange={(e) => setProjectId(e.target.value)} required>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium">From</span>
            <input type="date" className={inputClass} value={from} max={to} onChange={(e) => setFrom(e.target.value)} required />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium">To</span>
            <input type="date" className={inputClass} value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} required />
          </label>
          <div className="sm:col-span-3">
            <ErrorBanner error={create.error} />
          </div>
          <div className="flex gap-2 sm:col-span-3">
            <button type="submit" className={btnPrimary} disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create wage sheet'}
            </button>
            <button type="button" className={btnSecondary} onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <ErrorBanner error={list.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={list.data ?? []} rowKey={(s) => s.id} empty="No wage sheets yet." />}
    </div>
  );
}
