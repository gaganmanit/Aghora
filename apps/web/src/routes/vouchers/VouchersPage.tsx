import { can, DOC_STATUSES, formatINR, VOUCHER_TYPES, type DocStatus, type VoucherType } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnPrimary, inputClass } from '../../components/ui';
import { byId, projectLabel, useProjects } from '../../masterData';
import { VOUCHER_LABEL, VOUCHER_LISTS_KEY, type VoucherSummary } from './types';
import { VoucherForm } from './VoucherForm';

/** Vouchers list with status/type filters and a "New voucher" menu. */
export function VouchersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [type, setType] = useState<VoucherType | ''>('');
  const [creating, setCreating] = useState<VoucherType | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  const qs = params.toString();
  const list = useQuery({
    queryKey: [...VOUCHER_LISTS_KEY, { status, type }],
    queryFn: () => api<VoucherSummary[]>(`/api/vouchers${qs ? `?${qs}` : ''}`),
  });
  const projects = byId(useProjects().data);

  const columns: Column<VoucherSummary>[] = [
    { header: 'Date', cell: (v) => v.date },
    {
      header: 'Number',
      cell: (v) => (
        <Link to="/vouchers/$id" params={{ id: v.id }} className="font-medium underline">
          {v.docNo ?? 'Draft'}
        </Link>
      ),
    },
    { header: 'Type', cell: (v) => VOUCHER_LABEL[v.type] },
    { header: 'Narration', cell: (v) => <span className="line-clamp-2 max-w-xs">{v.narration}</span> },
    { header: 'Project', cell: (v) => (v.projectId && projects.get(v.projectId) ? projectLabel(projects.get(v.projectId)!) : '') },
    { header: 'Amount', numeric: true, cell: (v) => formatINR(v.amountPaise) },
    { header: 'Status', cell: (v) => <StatusBadge status={v.status} /> },
  ];

  const startNew = (t: VoucherType) => {
    if (menu.current) menu.current.open = false;
    setCreating(t);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Vouchers</h1>
        {me && can(me.role, 'vouchers.create') && (
          <details ref={menu} className="relative">
            <summary className={`${btnPrimary} flex cursor-pointer list-none items-center`}>New voucher</summary>
            <div className="absolute right-0 z-10 mt-1 flex w-48 flex-col rounded-lg border border-slate-300 bg-white p-1 shadow-lg">
              {VOUCHER_TYPES.map((t) => (
                <button key={t} type="button" className="min-h-11 rounded-md px-3 text-left font-medium hover:bg-slate-100" onClick={() => startNew(t)}>
                  {VOUCHER_LABEL[t]}
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 md:max-w-xl">
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Status</span>
          <select className={inputClass} value={status} onChange={(e) => setStatus(e.target.value as DocStatus | '')}>
            <option value="">All statuses</option>
            {DOC_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s[0]!.toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Type</span>
          <select className={inputClass} value={type} onChange={(e) => setType(e.target.value as VoucherType | '')}>
            <option value="">All types</option>
            {VOUCHER_TYPES.map((t) => (
              <option key={t} value={t}>
                {VOUCHER_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBanner error={list.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={list.data ?? []} rowKey={(v) => v.id} empty="No vouchers match." />}
      {creating && (
        <Drawer title={`New ${VOUCHER_LABEL[creating].toLowerCase()} voucher`} onClose={() => setCreating(null)}>
          <VoucherForm
            key={creating}
            type={creating}
            onSaved={(v) => {
              setCreating(null);
              void navigate({ to: '/vouchers/$id', params: { id: v.id } });
            }}
          />
        </Drawer>
      )}
    </div>
  );
}
