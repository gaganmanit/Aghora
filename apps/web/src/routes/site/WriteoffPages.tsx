import { formatINR, WRITEOFF_REASON_LABEL, WRITEOFF_REASONS, type WriteoffReason } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArchiveX, CalendarDays, FolderKanban, Hash, HandCoins, IndianRupee, Pencil, UserRound, Wrench } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, Card, DataTable, DetailList, Dialog, DocPageSkeleton, Field, formatDate, Input, Money, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { todayIst } from '../../workflow';
import { assetDateError } from './assetDates';
import { AssetTabs } from './AssetsPage';
import { ContractorSelect, PhotosCard } from './parts';
import { ASSETS_PATH, docKey, listKey, type WriteoffDetail, type WriteoffRow } from './types';

const LIST = `${ASSETS_PATH}/write-offs`;
type Tab = '' | 'draft' | 'submitted' | 'posted' | 'cancelled';

/** Tools and machinery taken off the register: lost, stolen or beyond repair. */
export function WriteoffsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('asset_writeoff'), queryFn: () => api<WriteoffRow[]>('/api/asset-writeoffs') });
  const office = me?.role !== 'supervisor';
  const filtered = (list.data ?? []).filter((w) => matches(q, w.docNo, w.assetTag, w.assetName, w.projectCode, WRITEOFF_REASON_LABEL[w.reason]));
  const rows = filtered.filter((w) => !tab || w.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((x) => x.status === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting approval', count: count('submitted') },
    { id: 'posted' as Tab, label: 'Written off', count: count('posted') },
    { id: 'cancelled' as Tab, label: 'Cancelled', count: count('cancelled') },
  ];
  const columns: Column<WriteoffRow>[] = [
    { header: 'Date', cell: (w) => <span className="whitespace-nowrap tabular-nums">{formatDate(w.writeoffDate)}</span>, width: '112px' },
    {
      header: 'Write-off',
      cell: (w) => (
        <Link to="/assets/write-offs/$id" params={{ id: w.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {w.docNo ?? 'Draft'}
        </Link>
      ),
    },
    {
      header: 'Asset',
      cell: (w) => (
        <span className="text-slate-800">
          <span className="font-mono text-xs font-medium text-slate-600">{w.assetTag}</span> {w.assetName}
        </span>
      ),
    },
    { header: 'Site', hideOnSmall: true, cell: (w) => <span className="whitespace-nowrap text-slate-700">{w.projectCode}</span> },
    { header: 'Pieces', numeric: true, cell: (w) => w.qty },
    { header: 'Reason', cell: (w) => <span className="text-slate-700">{WRITEOFF_REASON_LABEL[w.reason]}</span> },
    ...(office ? [{ header: 'Book value', numeric: true, cell: (w: WriteoffRow) => (w.valuePaise != null ? <Money paise={w.valuePaise} className="font-medium" /> : <span className="text-slate-300">—</span>) }] : []),
    { header: 'Status', cell: (w) => <StatusBadge status={w.status === 'posted' ? 'written_off' : w.status} /> },
  ];

  return (
    <div>
      <PageHeader title="Site assets" description="Raise a write-off from the asset itself. An owner or manager approves it." tabs={<AssetTabs />} />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Write-offs"
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        loading={list.isPending}
        onRowClick={(w) => void navigate({ to: '/assets/write-offs/$id', params: { id: w.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search number, tag, asset or site" label="Search write-offs" />
          </TableToolbar>
        }
        empty={q || tab ? { icon: ArchiveX, title: 'Nothing matches', description: 'Try another tab or search.' } : { icon: ArchiveX, title: 'No write-offs', description: 'Lost, stolen or scrapped tools are written off from the asset’s page.' }}
        mobileCard={(w) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">
                {w.assetName} × {w.qty}
              </p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {w.assetTag} · {WRITEOFF_REASON_LABEL[w.reason]} · {formatDate(w.writeoffDate)}
              </p>
            </div>
            <StatusBadge status={w.status === 'posted' ? 'written_off' : w.status} size="sm" />
          </div>
        )}
      />
    </div>
  );
}

const STEPS = { submit: 'Sent for approval', approve: 'Approved: written off', reject: 'Sent back', cancel: 'Cancelled and reversed', discard: 'Discarded' };
const shown = (s: string) => (s === 'posted' ? 'written_off' : s);

export function WriteoffDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('asset_writeoff', id), queryFn: () => api<WriteoffDetail>(`/api/asset-writeoffs/${id}`) });
  const me = useMe().data;
  if (q.error && (!q.data || (q.error instanceof ApiError && [401, 403, 404].includes(q.error.status)))) return <DocLoadError error={q.error} backTo={LIST} backLabel="Write-offs" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <>
    {q.error && <Callout tone="warning" title="Could not refresh this write-off" className="mb-5"
      action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Check write-off again</Button>}>
      Your open edits and saved evidence are kept.
    </Callout>}
    <WriteoffView w={q.data} />
  </>;
}

function WriteoffView({ w }: { w: WriteoffDetail }) {
  const me = useMe().data!;
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const qc = useQueryClient();
  const [refused, setRefused] = useState(false);
  const stale = (refused || !!w.stale) && ['draft', 'submitted'].includes(w.status);
  const markStale = () => { setRefused(true); void qc.invalidateQueries({ queryKey: docKey('asset_writeoff', w.id) }); };
  const money = w.valuePaise !== undefined;
  const mine = w.status === 'draft' && w.createdBy === me.id && !stale && w.assetQty != null;
  const { buttons, feedback } = useWorkflowActions({
    docType: 'asset_writeoff',
    doc: w,
    only: stale ? ['reject', 'discard'] : undefined,
    onError: error => { if (error instanceof ApiError && ['ASSET_WRITEOFF_STALE', 'PROJECT_FORBIDDEN'].includes(error.code)) markStale(); },
    labels: { submit: 'Send for approval', approve: 'Approve write-off' },
    dialogs: {
      approve: { title: `Write off ${w.qty} × ${w.assetName}?`, description: w.capitalised && w.costInBooks ? 'The book cost is charged to 5640 Loss on Assets Written Off and the pieces leave the register.' : 'The pieces leave the register. Nothing more is posted: the cost was expensed, not carried in the asset ledger.', label: 'Comment (optional)', confirm: 'Approve', comment: true, required: false },
      cancel: { title: 'Cancel this write-off?', description: 'The pieces go back on the register and any entry is reversed.', label: 'Reason', confirm: 'Cancel write-off', comment: true },
    },
    onDone: (a) => {
      if (a === 'discard') void navigate({ to: LIST });
    },
  });
  const edit = mine && (
    <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
      Edit
    </Button>
  );

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={LIST}>Write-offs</BackLink>}
        title={w.docNo ? `Write-off ${w.docNo}` : 'Draft write-off'}
        badge={<StatusBadge status={shown(w.status)} />}
        meta={
          <>
            <span className="font-mono font-medium text-slate-700">{w.assetTag}</span>
            <span aria-hidden="true">·</span>
            <span>{w.assetName}</span>
          </>
        }
        actions={
          <>
            {edit}
            {buttons}
          </>
        }
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {stale && <Callout tone="warning" role="alert" className="mb-5" title="Write-off belongs to an earlier site assignment">
        Keep the note and evidence with their original site. Reject or discard this pending write-off and raise a new one against the current assignment.
      </Callout>}
      {w.status === 'submitted' && !stale && w.assetQty != null && w.qty === w.assetQty && (
        <Callout tone="info" className="mb-5">
          This takes every remaining piece of {w.assetTag} off the register.
        </Callout>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Asset', icon: Wrench, value: <Link to="/assets/$id" params={{ id: w.assetId }} className="text-blue-700 hover:underline">{`${w.assetTag} ${w.assetName}`}</Link> },
                { label: 'Site', icon: FolderKanban, value: `${w.projectCode} ${w.projectName}` },
                { label: 'Date', icon: CalendarDays, value: formatDate(w.writeoffDate) },
                { label: 'Pieces', icon: Hash, value: w.assetQty == null ? `${w.qty} ${w.qty === 1 ? 'piece' : 'pieces'}` : `${w.qty} of ${w.assetQty}`, sub: WRITEOFF_REASON_LABEL[w.reason] },
                money && {
                  label: w.status === 'posted' ? 'Written off at' : 'Book value',
                  icon: IndianRupee,
                  value: formatINR(w.valuePaise ?? 0),
                  sub: w.capitalised && w.costInBooks ? 'Dr 5640 Loss on Assets Written Off' : 'Already expensed: nothing to post',
                },
                w.contractorName && { label: 'Recover from', icon: HandCoins, value: w.contractorName, sub: money ? 'Charged as a recovery on approval' : undefined },
                w.createdByName && { label: 'Raised by', icon: UserRound, value: `${w.createdByName}${w.createdByRole ? ` (${w.createdByRole})` : ''}` },
                { label: 'What happened', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{w.note}</span>, wide: true },
              ]}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <PhotosCard docType="asset_writeoff" docId={w.id} files={w.attachments} canAdd={mine} inputId={`awo-${w.id}`} queryKey={docKey('asset_writeoff', w.id)} title="Photos and papers" empty="No photo or police complaint attached." />
          <DocHistory title="History" history={w.history} created={{ at: w.createdAt, by: w.createdByName }} stepLabels={STEPS} statusOf={shown} />
        </div>
      </div>
      {editing && <EditWriteoffDialog w={w} stale={stale} onStale={markStale} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditWriteoffDialog({ w, stale, onStale, onClose }: { w: WriteoffDetail; stale: boolean; onStale: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [qty, setQty] = useState(String(w.qty));
  const [reason, setReason] = useState<WriteoffReason>(w.reason);
  const [date, setDate] = useState(w.writeoffDate);
  const [note, setNote] = useState(w.note);
  const [contractorId, setContractorId] = useState(w.contractorId ?? '');
  const n = Number(qty);
  const dateError = assetDateError(date);
  const ok = !dateError && !stale && w.assetQty != null && /^\d{1,6}$/.test(qty) && n >= 1 && n <= w.assetQty && !!note.trim();
  const save = useMutation({
    mutationFn: () => api(`/api/asset-writeoffs/${w.id}`, { method: 'PATCH', body: { qty: n, reason, writeoffDate: date, note: note.trim(), contractorId: contractorId || null } }),
    onError: error => { if (error instanceof ApiError && ['ASSET_WRITEOFF_STALE', 'PROJECT_FORBIDDEN'].includes(error.code)) onStale(); },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: docKey('asset_writeoff', w.id) }), qc.invalidateQueries({ queryKey: listKey('asset_writeoff') })]);
      toast.success('Saved');
      onClose();
    },
  });
  return (
    <Dialog
      title="Edit write-off"
      icon={Pencil}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button disabled={!ok} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {stale && <Callout tone="warning" title="Write-off belongs to an earlier site assignment">Your unsaved edits are kept here. Review the original-site draft before starting a fresh write-off.</Callout>}
        <fieldset disabled={stale || save.isPending} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reason">
            <Select value={reason} onChange={(e) => setReason(e.target.value as WriteoffReason)}>
              {WRITEOFF_REASONS.map((r) => (
                <option key={r} value={r}>
                  {WRITEOFF_REASON_LABEL[r]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={w.assetQty == null ? 'Pieces' : `Pieces (of ${w.assetQty})`}>
            <Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          <Field label="Date" error={dateError}>
            <Input type="date" aria-invalid={!!dateError} value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Recover from contractor">
            <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Nobody" />
          </Field>
        </div>
        <Field label="What happened">
          <Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        </fieldset>
        {!stale && <ErrorBanner error={save.error} />}
      </div>
    </Dialog>
  );
}
