import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HandCoins } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, DataTable, Dialog, Field, formatDate, formatIstDate, Input, Money, PageHeader, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { useContractors } from './parts';
import { StockControlTabs, StockFigures } from './StockControlTabs';
import type { RecoveryRow } from './types';

type Tab = 'open' | 'recovered' | 'waived' | '';
const KEY = ['recoveries'];
const denied = (error: unknown) => error instanceof ApiError && [401, 403].includes(error.status);

/**
 * What contractors owe for material wasted or tools lost through them: deducted in their RA bills.
 * RA billing reads GET /api/wastage/recoverable and marks each one recovered with the bill number.
 */
export function RecoveriesPage() {
  const me = useMe().data;
  const [tab, setTab] = useState<Tab>('open');
  const [contractorId, setContractorId] = useState('');
  const [refused, setRefused] = useState(false);
  const [acting, setActing] = useState<{ r: RecoveryRow; kind: 'recover' | 'waive' } | null>(null);
  const list = useQuery({ queryKey: KEY, queryFn: () => api<RecoveryRow[]>('/api/wastage/recoveries') });
  const contractors = useContractors().data ?? [];
  const canSettle = !!me && can(me.role, 'recoveries.settle');
  const isOwner = me?.role === 'owner';
  if (refused || denied(list.error)) return <Callout role="alert" tone="warning" title="Recovery access unavailable">Refresh the page to check your current access.</Callout>;
  const filtered = (list.data ?? []).filter((r) => !contractorId || r.contractorId === contractorId);
  const rows = filtered.filter((r) => !tab || r.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((r) => r.status === t).length : undefined);
  const openTotal = filtered.filter((r) => r.status === 'open').reduce((s, r) => s + r.amountPaise, 0);

  const columns: Column<RecoveryRow>[] = [
    { header: 'Raised', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatIstDate(r.createdAt)}</span>, width: '112px' },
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
            <p className="break-words text-label text-slate-600">
              {r.projectCode}
              {r.status === 'recovered' && <> · {r.raBillRef}{r.recoveredOn && ' · ' + formatDate(r.recoveredOn)}</>}
              {r.status === 'waived' && r.waiveReason && <> · {r.waiveReason}</>}
            </p>
            {r.status === 'open' && (isOwner || canSettle) && (
              <div className="flex flex-wrap justify-end gap-2">
                {isOwner && <Button variant="ghost" size="sm" onClick={() => setActing({ r, kind: 'waive' })}>Waive</Button>}
                {canSettle && <Button variant="secondary" size="sm" onClick={() => setActing({ r, kind: 'recover' })}>Mark recovered</Button>}
              </div>
            )}
          </div>
        )}
      />
      {acting && (acting.kind === 'waive' ? isOwner : canSettle) && (
        <SettleDialog r={acting.r} kind={acting.kind} current={list.data?.find(row => row.id === acting.r.id)}
          reload={async () => (await list.refetch({ throwOnError: true })).data ?? []}
          onDenied={() => { setActing(null); setRefused(true); }} onClose={() => setActing(null)} />
      )}
    </div>
  );
}

type Review = 'edit' | 'unconfirmed' | 'failed' | 'mismatch' | 'open' | 'settled';

function SettleDialog({ r, current, kind, reload, onDenied, onClose }: {
  r: RecoveryRow;
  current?: RecoveryRow;
  kind: 'recover' | 'waive';
  reload: () => Promise<RecoveryRow[]>;
  onDenied: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [voucherNo, setVoucherNo] = useState('');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState<Review>('edit');
  const recovering = kind === 'recover';
  const voucher = voucherNo.trim().toUpperCase();
  const matches = (row: RecoveryRow | undefined) => !!row && row.id === r.id &&
    row.contractorId === r.contractorId && row.projectId === r.projectId && row.amountPaise === r.amountPaise &&
    row.sourceId === r.sourceId && row.sourceType === r.sourceType && row.sourceNo === r.sourceNo;

  const refreshRelated = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['inventory'] }),
    qc.invalidateQueries({ queryKey: ['doc'] }),
    qc.invalidateQueries({ queryKey: ['wastage', 'recoverable', r.contractorId] }),
  ]);

  const run = useMutation({
    mutationFn: () => api(`/api/wastage/recoveries/${r.id}/${kind}`, {
      method: 'POST', body: recovering ? { voucherNo: voucher } : { reason: reason.trim() },
    }),
    retry: false,
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), refreshRelated()]);
      toast.success(recovering ? 'Marked recovered' : 'Recovery waived');
      onClose();
    },
    onError: error => {
      if (denied(error)) return onDenied();
      if (!(error instanceof ApiError) || error.status >= 500 || [404, 408, 409].includes(error.status)) setReview('unconfirmed');
      else setReview('edit');
    },
  });

  // A dropped response can follow a committed settlement. Only a fresh read may allow another attempt.
  const check = useMutation({
    mutationFn: reload, retry: false,
    onSuccess: async rows => {
      const found = rows.find(row => row.id === r.id);
      if (!found || !matches(found)) return setReview('mismatch');
      setReview(found.status === 'open' ? 'open' : 'settled');
      await refreshRelated();
    },
    onError: error => denied(error) ? onDenied() : setReview('failed'),
  });
  const settled = review === 'settled' && matches(current) && !!current && current.status !== 'open';
  const confirmed = settled && (recovering
    ? current.status === 'recovered' && !current.raBillId && current.raBillRef === voucher
    : current.status === 'waived' && current.waiveReason === reason.trim());
  const mustCheck = !settled && (!matches(current) || current?.status !== 'open' || (review !== 'edit' && review !== 'open'));
  const pending = run.isPending || check.isPending;
  const ready = !mustCheck && !settled && !pending && !!(recovering ? voucher : reason.trim());
  const close = () => {
    if (pending) return;
    if (mustCheck) void qc.invalidateQueries({ queryKey: KEY });
    onClose();
  };
  return (
    <Dialog
      title={recovering ? 'Mark as recovered' : 'Waive this recovery'}
      description={`${r.contractorName} · ${r.projectCode} · ${r.sourceNo} · ${formatINR(r.amountPaise)}`}
      icon={HandCoins}
      tone={kind === 'waive' && !settled ? 'danger' : 'default'}
      onClose={close}
      footer={settled ? <Button onClick={close}>Done</Button> : (
        <>
          <Button variant="secondary" disabled={pending} onClick={close}>Close</Button>
          <Button variant={recovering ? 'primary' : 'danger'} disabled={!ready} loading={run.isPending} onClick={() => { if (ready) run.mutate(); }}>
            {recovering ? 'Mark recovered' : 'Waive'}
          </Button>
        </>
      )}
    >
      {settled ? (
        <Callout tone={confirmed ? 'success' : 'info'} role="status"
          title={confirmed ? (recovering ? 'Recovery confirmed' : 'Waiver confirmed') : 'Already settled'}>
          <p className="break-words">{current.status === 'waived' ? `Waived · ${current.waiveReason ?? 'No reason recorded'}` :
            `Recovered · ${current.raBillRef ?? 'Reference unavailable'}${current.recoveredOn ? ' · ' + formatDate(current.recoveredOn) : ''}`}</p>
          {current.settledByName && <p>Recorded by {current.settledByName}</p>}
        </Callout>
      ) : (
        <div className="space-y-4">
          {mustCheck && (
            <Callout tone="warning" role="alert"
              title={review === 'failed' ? 'Could not confirm the recovery.' : review === 'mismatch' ? 'Could not match this recovery.' : 'Check the current status'}
              action={<Button variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>Check status</Button>}>
              Check the saved record before trying again. Your entry is still here.
            </Callout>
          )}
          {!mustCheck && review === 'open' && <Callout tone="info" role="status" title="Still open">Review your entry before submitting again.</Callout>}
          {recovering ? (
            <Field label="Receipt or journal voucher no." hint="Use a posted voucher crediting 5310 at this site. Approved RA bills apply deductions automatically.">
              <Input disabled={pending || mustCheck} value={voucherNo} maxLength={40} className="font-mono uppercase placeholder:font-sans placeholder:normal-case" placeholder="e.g. RV/26-27/00012" onChange={e => setVoucherNo(e.target.value)} />
            </Field>
          ) : (
            <>
              <Callout tone="warning">The contractor will not be charged. This cannot be undone.</Callout>
              <Field label="Why?">
                <Textarea disabled={pending || mustCheck} rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
              </Field>
            </>
          )}
          {review === 'edit' && !mustCheck && <ErrorBanner error={run.error} />}
        </div>
      )}
    </Dialog>
  );
}
