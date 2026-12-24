import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BookUser, Printer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Avatar, buttonClass, Callout, DataTable, FilterField, FootCell, Input, PageHeader, Select, TableToolbar, type Column } from '../../components/ui';
import { projectLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Project } from '../masters/types';
import { CsvButton } from '../reports/controls';
import { LabourTabs } from './LabourTabs';

/** One labourer in GET /api/labour/register (Pass 10, 3.7). */
export interface LabourRegisterRow {
  partyId: string;
  name: string;
  sites: string[];
  days: string;
  otHours: string;
  earnedPaise: number;
  advancesPaise: number;
  kharchiPaise: number;
  paidPaise: number;
  balancePaise: number;
}
export interface LabourRegister {
  from: string;
  to: string;
  projectId: string | null;
  rows: LabourRegisterRow[];
}
export interface RegisterQuery {
  from: string;
  to: string;
  projectId?: string;
}

export const LABOUR_REGISTER_NOTE = 'Working register. Which statutory registers apply to the firm: CA to confirm.';

export const registerParams = (q: RegisterQuery) => new URLSearchParams({ from: q.from, to: q.to, ...(q.projectId ? { projectId: q.projectId } : {}) });
export function useLabourRegister(q: RegisterQuery) {
  return useQuery({
    queryKey: ['labour', 'register', q.from, q.to, q.projectId ?? ''],
    queryFn: () => api<LabourRegister>(`/api/labour/register?${registerParams(q)}`),
    enabled: q.from <= q.to,
  });
}

const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const sum = (rows: LabourRegisterRow[], pick: (r: LabourRegisterRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
const muted = (paise: number) => <span className={paise === 0 ? 'text-slate-400' : undefined}>{formatINR(paise)}</span>;

/**
 * Pass 10, 3.7 (research L1): the register of wages and attendance per labourer for a period,
 * from posted wage sheets ending in it: days, overtime, earned, advances, kharchi, paid, and the
 * balance on the last day, with the sites. The office only; CSV and an A4 print.
 */
export function LabourRegisterPage() {
  const [from, setFrom] = useState(monthStart(todayIst()));
  const [to, setTo] = useState(todayIst());
  const [projectId, setProjectId] = useState('');
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });
  const q = { from, to, ...(projectId ? { projectId } : {}) };
  const register = useLabourRegister(q);
  const rows = register.data?.rows ?? [];

  const columns: Column<LabourRegisterRow>[] = [
    {
      header: 'Labourer',
      cell: (r) => (
        <div className="flex items-center gap-3">
          <Avatar name={r.name} />
          <div className="min-w-0">
            <p className="font-medium text-slate-900">{r.name}</p>
            <p className="text-label text-slate-500">{r.sites.join(', ') || 'No sheet in the period'}</p>
          </div>
        </div>
      ),
    },
    { header: 'Days', numeric: true, cell: (r) => r.days },
    { header: 'OT hours', numeric: true, hideOnSmall: true, cell: (r) => r.otHours },
    { header: 'Earned', numeric: true, cell: (r) => muted(r.earnedPaise) },
    { header: 'Advances', numeric: true, hideOnSmall: true, cell: (r) => muted(r.advancesPaise) },
    { header: 'Kharchi', numeric: true, hideOnSmall: true, cell: (r) => muted(r.kharchiPaise) },
    { header: 'Paid', numeric: true, cell: (r) => muted(r.paidPaise) },
    { header: 'Balance', numeric: true, cell: (r) => <strong className={r.balancePaise < 0 ? 'text-amber-700' : 'text-slate-900'}>{formatINR(r.balancePaise)}</strong> },
  ];

  return (
    <div className="space-y-4 md:space-y-5">
      <PageHeader title="Labour" description="Days, wages, advances and payments per labourer for a period." tabs={<LabourTabs className="mb-0" />} flush />
      <ErrorBanner error={register.error ?? projects.error} />
      <Callout tone="info">{LABOUR_REGISTER_NOTE}</Callout>
      <DataTable
        label="Labour register"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.partyId}
        loading={register.isPending && from <= to}
        toolbar={
          <TableToolbar className="flex-wrap items-end">
            <FilterField label="From" className="w-[calc(50%-0.25rem)] sm:w-40">
              <Input type="date" className="tabular-nums" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            </FilterField>
            <FilterField label="To" className="w-[calc(50%-0.25rem)] sm:w-40">
              <Input type="date" className="tabular-nums" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
            </FilterField>
            <FilterField label="Site" className="w-full sm:w-56">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
              </Select>
            </FilterField>
            <div className="flex gap-2">
              <CsvButton path={`/api/labour/register?${registerParams(q)}&format=csv`} disabled={!register.data} />
              <Link to="/labour/register/print" search={q} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                <Printer className="size-4" aria-hidden="true" />
                Print
              </Link>
            </div>
          </TableToolbar>
        }
        empty={{ icon: BookUser, title: 'No wages in this period', description: 'Posted wage sheets ending in the period, and advances, kharchi and payments in it, show here.' }}
        foot={
          rows.length > 0 ? (
            <tr>
              <FootCell>Total</FootCell>
              <FootCell numeric>{String(sum(rows, (r) => Number(r.days)))}</FootCell>
              <FootCell numeric hideOnSmall>{String(sum(rows, (r) => Number(r.otHours)))}</FootCell>
              <FootCell numeric>{formatINR(sum(rows, (r) => r.earnedPaise))}</FootCell>
              <FootCell numeric hideOnSmall>{formatINR(sum(rows, (r) => r.advancesPaise))}</FootCell>
              <FootCell numeric hideOnSmall>{formatINR(sum(rows, (r) => r.kharchiPaise))}</FootCell>
              <FootCell numeric>{formatINR(sum(rows, (r) => r.paidPaise))}</FootCell>
              <FootCell numeric>{formatINR(sum(rows, (r) => r.balancePaise))}</FootCell>
            </tr>
          ) : undefined
        }
        mobileCard={(r) => (
          <div className="flex items-center gap-3">
            <Avatar name={r.name} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-slate-900">{r.name}</p>
              <p className="text-label text-slate-500 tabular-nums">
                {`${r.days} days · earned ${formatINR(r.earnedPaise)} · paid ${formatINR(r.paidPaise)}`}
              </p>
            </div>
            <div className="text-right">
              <p className="text-micro tracking-wide text-slate-500 uppercase">Balance</p>
              <p className="font-semibold text-slate-900 tabular-nums">{formatINR(r.balancePaise)}</p>
            </div>
          </div>
        )}
      />
    </div>
  );
}
