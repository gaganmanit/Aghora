import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HandCoins } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, DataTable, Dialog, Field, formatDate, Input, Money, PageHeader, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { useContractors } from './parts';
import { StockControlTabs, StockFigures } from './StockControlTabs';
import type { RecoveryRow } from './types';

type Tab = 'open' | 'recovered' | 'waived' | '';
const KEY = ['recoveries'];

/**
 * What contractors owe for material wasted or tools lost through them: deducted in their RA bills.
 * RA billing reads GET /api/wastage/recoverable and marks each one recovered with the bill number.
 */
export function RecoveriesPage() {
  const me = useMe().data;
  const [tab, setTab] = useState<Tab>('open');
  const [contractorId, setContractorId] = useState('');
  const [acting, setActing] = useState<{ r: RecoveryRow; kind: 'recover' | 'waive' } | null>(null);
  const list = useQuery({ queryKey: KEY, queryFn: () => api<RecoveryRow[]>('/api/wastage/recoveries') });
  const contractors = useContractors().data ?? [];
  const canSettle = !!me && can(me.role, 'recoveries.settle');
  const isOwner = me?.role === 'owner';
  const filtered = (list.data ?? []).filter((r) => !contractorId || r.contractorId === contractorId);
  const rows = filtered.filter((r) => !tab || r.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((r) => r.status === t).length : undefined);
  const openTotal = filtered.filter((r) => r.status === 'open').reduce((s, r) => s + r.amountPaise, 0);

  const columns: Column<RecoveryRow>[] = [
    { header: 'Raised', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatDate(r.createdAt.slice(0, 10))}</span>, width: '112px' },
    { header: 'Contractor', cell: (r) => <span className="font-medium text-slate-900">{r.contractorName}</span> },
    {
      header: 'For',
      cell: (r) => (
        <div className="min-w-48">
          {r.sourceType === 'wastage' ? (
            <Link to="/stock-control/wastage/$id" params={{ id: r.sourceId }} className="font-medium text-slate-800 tabular-nums hover:text-blue-700 hover:underline">
              {r.sourceNo}
            </Link>
          ) : (
            <Link to="/assets/write-offs/$id" params={{ id: r.sourceId }} className="font-medium text-slate-800 tabular-nums hover:text-blue-700 hover:underline">
              {r.sourceNo}
            </Link>
          )}
          <p className="text-label text-slate-500">{r.description}</p>
        </div>
      ),
    },
    { header: 'Site', hideOnSmall: true, cell: (r) => <span className="whitespace-nowrap text-slate-700">{r.projectCode}</span> },
    { header: 'Amount', numeric: true, cell: (r) => <Money paise={r.amountPaise} className="font-semibold text-slate-900" /> },
    {
      header: 'Status',
      cell: (r) => (
        <div>
          <StatusBadge status={r.status} />
          {r.status === 'recovered' && <p className="mt-1 text-label text-slate-500">{r.raBillRef} · {formatDate(r.recoveredOn!)}</p>}
          {r.status === 'waived' && r.waiveReason && <p className="mt-1 line-clamp-1 max-w-48 text-label text-slate-500">{r.waiveReason}</p>}
        </div>
      ),
    },
    {
      header: '',
      cell: (r) =>
        r.status === 'open' && (canSettle || isOwner) ? (
          <div className="flex justify-end gap-2">
            {isOwner && (
              <Button variant="ghost" size="sm" onClick={() => setActing({ r, kind: 'waive' })}>
                Waive
              </Button>
            )}
            {canSettle && (
              <Button variant="secondary" size="sm" onClick={() => setActing({ r, kind: 'recover' })}>
                Mark recovered
              </Button>
            )}
          </div>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader title="Stock control" description="Amounts to deduct from contractors’ RA bills for material wasted or tools lost through them." tabs={<StockControlTabs />} />
      <StockFigures />
      <Tabs
        label="Status"
        tabs={[
          { id: 'open' as Tab, label: 'To recover', count: count('open') },
          { id: 'recovered' as Tab, label: 'Recovered', count: count('recovered') },
          { id: 'waived' as Tab, label: 'Waived', count: count('waived') },
          { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
        ]}
        value={tab}
        onChange={setTab}
        className="mb-4"
      />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Contractor recoveries"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <Select aria-label="Contractor" wrapperClassName="min-w-0 flex-1 sm:w-72 sm:flex-none" value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
              <option value="">All contractors</option>
              {contractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            {tab === 'open' && list.data && (
              <p className="ml-auto text-sm text-slate-600">
                To recover: <span className="font-semibold text-slate-900 tabular-nums">{formatINR(openTotal)}</span>
              </p>
            )}
          </TableToolbar>
        }
        empty={{ icon: HandCoins, title: tab === 'open' ? 'Nothing to recover' : 'No recoveries here', description: 'Approved wastage or lost tools with a contractor named show here.' }}
        mobileCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">{r.contractorName}</p>
                <p className="mt-0.5 line-clamp-2 text-label text-slate-500">
                  {r.sourceNo} · {r.description}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Money paise={r.amountPaise} className="font-semibold text-slate-900" />
                <StatusBadge status={r.status} size="sm" />
              </div>
            </div>
            {r.status === 'open' && canSettle && (
              <Button variant="secondary" size="sm" onClick={() => setActing({ r, kind: 'recover' })}>
                Mark recovered
              </Button>
            )}
          </div>
        )}
      />
      {acting && <SettleDialog r={acting.r} kind={acting.kind} onClose={() => setActing(null)} />}
    </div>
  );
}

function SettleDialog({ r, kind, onClose }: { r: RecoveryRow; kind: 'recover' | 'waive'; onClose: () => void }) {
  const qc = useQueryClient();
  const [voucherNo, setVoucherNo] = useState('');
  const [reason, setReason] = useState('');
  const run = useMutation({
    mutationFn: () =>
      kind === 'recover'
        ? api(`/api/wastage/recoveries/${r.id}/recover`, { method: 'POST', body: { voucherNo: voucherNo.trim().toUpperCase() } })
        : api(`/api/wastage/recoveries/${r.id}/waive`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: ['inventory'] }), qc.invalidateQueries({ queryKey: ['doc'] })]);
      toast.success(kind === 'recover' ? 'Marked recovered' : 'Recovery waived');
      onClose();
    },
  });
  const ready = kind === 'recover' ? voucherNo.trim().length > 0 : reason.trim().length > 0;
  return (
    <Dialog
      title={kind === 'recover' ? 'Mark as recovered' : 'Waive this recovery'}
      description={`${r.contractorName} · ${r.sourceNo} · ${formatINR(r.amountPaise)}`}
      icon={HandCoins}
      tone={kind === 'waive' ? 'danger' : 'default'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant={kind === 'waive' ? 'danger' : 'primary'} disabled={!ready} loading={run.isPending} onClick={() => run.mutate()}>
            {kind === 'recover' ? 'Mark recovered' : 'Waive'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {kind === 'recover' ? (
          <>
            <Callout tone="info">Deductions made in an RA bill are marked recovered when the bill is approved. Use this only for money recovered outside a bill.</Callout>
            <Field label="Receipt or journal voucher no." hint="The posted voucher that credits 5310 Recoveries from Contractors for this site">
              <Input value={voucherNo} maxLength={40} className="font-mono uppercase placeholder:font-sans placeholder:normal-case" placeholder="e.g. RV/26-27/00012" onChange={(e) => setVoucherNo(e.target.value)} />
            </Field>
          </>
        ) : (
          <>
            <Callout tone="warning">The contractor will not be charged. This cannot be undone.</Callout>
            <Field label="Why?">
              <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </>
        )}
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}
