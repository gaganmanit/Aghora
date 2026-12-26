import { can, type DocStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileSpreadsheet, Plus } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocStatusTabs } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, DataTable, Field, formatDate, Input, Money, PageHeader, Select, StatusBadge, type Column } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { LabourTabs } from './LabourTabs';
import { RateToSetPanel } from './SetRateDialog';
import { WAGE_SHEET_LISTS_KEY, type WageSheetDetail, type WageSheetSummary } from './types';

/** Wage sheets, newest first, with a form that builds one from a project's unbilled attendance. */
const RATE_MISSING: readonly string[] = ['LABOUR_RATE_MISSING'];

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
  const [status, setStatus] = useState<DocStatus | ''>('');
  const list = useQuery({ queryKey: [...WAGE_SHEET_LISTS_KEY, {}], queryFn: () => api<WageSheetSummary[]>('/api/wage-sheets') });
  const canCreate = !!me && can(me.role, 'wages.create');
  const rows = (list.data ?? []).filter((s) => !status || s.status === status);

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
        <Link to="/labour/wage-sheets/$id" params={{ id: s.id }} className="font-medium whitespace-nowrap text-slate-900 hover:text-blue-700 hover:underline">
          {formatDate(s.fromDate)} to {formatDate(s.toDate)}
        </Link>
      ),
    },
    {
      header: 'Project',
      cell: (s) => (
        <span className="whitespace-nowrap">
          <span className="font-medium text-slate-700">{s.projectCode}</span> <span className="text-slate-500">{s.projectName}</span>
        </span>
      ),
    },
    { header: 'Entry', cell: (s) => (s.docNo ? <span className="whitespace-nowrap text-slate-500 tabular-nums">{s.docNo}</span> : <span className="text-slate-300">—</span>) },
    { header: 'Total', numeric: true, cell: (s) => <Money paise={s.totalPaise} className="font-medium" /> },
    { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Labour"
        description="Weekly wage sheets built from marked attendance."
        flush
        actions={
          canCreate &&
          !creating && (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New wage sheet
            </Button>
          )
        }
        tabs={<LabourTabs className="mb-0" />}
      />

      {creating && (
        <Card title="New wage sheet" description="Every unbilled attendance day of the project in this period goes on the sheet.">
          <form
            className="grid gap-4 sm:grid-cols-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Field label="Project">
              <Select value={projectId || projects.data?.[0]?.id || ''} onChange={(e) => setProjectId(e.target.value)} required>
                {(projects.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="From">
              <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} required />
            </Field>
            <Field label="To">
              <Input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} required />
            </Field>
            {create.error ? (
              <div className="sm:col-span-3">
                <ErrorBanner error={create.error} shownBelow={RATE_MISSING} />
                {/* Pass 9, 4.1: the sheet waits for the rates of new labourers; they can be set here. */}
                {create.error instanceof ApiError && RATE_MISSING.includes(create.error.code) && (
                  <section aria-label="Rates to set before this wage sheet" className="space-y-2">
                    <p className="text-sm font-medium text-amber-800">{create.error.message}</p>
                    <RateToSetPanel />
                  </section>
                )}
              </div>
            ) : null}
            <div className="flex gap-2 sm:col-span-3">
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? 'Creating…' : 'Create wage sheet'}
              </Button>
              <Button variant="secondary" onClick={() => setCreating(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      )}

      <ErrorBanner error={list.error} />
      <div>
        <DataTable
          toolbar={<DocStatusTabs variant="segmented" value={status} onChange={setStatus} rows={list.data} />}
          label="Wage sheets"
          columns={columns}
          rows={rows}
          rowKey={(s) => s.id}
          loading={list.isPending}
          onRowClick={(s) => void navigate({ to: '/labour/wage-sheets/$id', params: { id: s.id } })}
          pageSize={25}
          empty={{
            icon: FileSpreadsheet,
            title: status ? 'No wage sheets match' : 'No wage sheets yet.',
            description: status ? 'Try a different status.' : 'Mark attendance through the week, then build a wage sheet from it.',
          }}
          mobileCard={(s) => (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">
                  {s.projectCode} {s.projectName}
                </p>
                <p className="mt-0.5 truncate text-label text-slate-500">
                  {formatDate(s.fromDate)} to {formatDate(s.toDate)}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <Money paise={s.totalPaise} className="text-[15px] font-semibold text-slate-900" />
                <StatusBadge status={s.status} size="sm" />
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
}
