import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, CalendarDays, FolderKanban, IndianRupee, Truck, TriangleAlert, UserRound } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Badge, Callout, Card, DataTable, DetailList, DocPageSkeleton, FootCell, formatDate, PageHeader, StatusBadge, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { PhotosCard } from './parts';
import { docKey, qtyUnit, STOCK_CONTROL_PATH, type TransferDetail, type TransferLine } from './types';

const LIST = `${STOCK_CONTROL_PATH}/transfers`;
const STEPS = { submit: 'Sent for approval', approve: 'Approved: stock moved', reject: 'Sent back', cancel: 'Cancelled and reversed', discard: 'Discarded' };
const shown = (s: string) => (s === 'posted' ? 'received' : s);

export function TransferDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('stock_transfer', id), queryFn: () => api<TransferDetail>(`/api/stock-transfers/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={LIST} backLabel="Transfers" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <TransferView t={q.data} />;
}

function TransferView({ t }: { t: TransferDetail }) {
  const me = useMe().data!;
  const navigate = useNavigate();
  const money = t.valuePaise !== undefined;
  const inputId = `str-file-${t.id}`;
  const { buttons, feedback } = useWorkflowActions({
    docType: 'stock_transfer',
    doc: t,
    labels: { submit: 'Send for approval', approve: 'Approve and move stock' },
    dialogs: { cancel: { title: 'Cancel this transfer?', description: 'The material is moved back in the books and the entry reversed. Not possible once the receiving site has used it.', label: 'Reason', confirm: 'Cancel transfer', comment: true } },
    onDone: (a) => {
      if (a === 'discard') void navigate({ to: LIST });
    },
  });
  const short = t.lines.filter((l) => l.short);

  const columns: Column<TransferLine>[] = [
    { header: 'Item', cell: (l) => <span className="font-medium text-slate-900">{l.itemName}</span> },
    {
      header: 'Quantity',
      numeric: true,
      cell: (l) => (
        <span className="whitespace-nowrap">
          <span className="font-semibold text-slate-900">{qtyUnit(l.qty, l.uom)}</span>
          {l.short && (
            <Badge tone="red" size="sm" className="ml-2">
              Only {qtyUnit(l.onHandQty, l.uom)}
            </Badge>
          )}
        </span>
      ),
    },
    ...(money
      ? [
          { header: 'Rate', numeric: true, cell: (l: TransferLine) => (l.unitCostPaise ? formatINR(l.unitCostPaise) : <span className="text-slate-400">avg.</span>) },
          { header: 'Value', numeric: true, cell: (l: TransferLine) => formatINR(l.valuePaise ?? 0) },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={LIST}>Transfers</BackLink>}
        title={t.docNo ? `Transfer ${t.docNo}` : 'Draft transfer'}
        badge={<StatusBadge status={shown(t.status)} />}
        meta={
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
            {t.fromProjectCode} <ArrowRight className="size-3.5 text-slate-400" aria-label="to" /> {t.toProjectCode}
          </span>
        }
        actions={buttons}
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {short.length > 0 && (
        <Callout tone="warning" icon={TriangleAlert} className="mb-5" title="Not enough stock at the sending site">
          {short.map((l) => l.itemName).join(', ')}: reduce the quantity or wait for stock before it can be approved.
        </Callout>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'From', icon: FolderKanban, value: `${t.fromProjectCode} ${t.fromProjectName}` },
                { label: 'To', icon: FolderKanban, value: `${t.toProjectCode} ${t.toProjectName}` },
                { label: 'Date sent', icon: CalendarDays, value: formatDate(t.transferDate) },
                { label: 'Vehicle', icon: Truck, value: t.vehicleNo ?? <span className="text-slate-400">Not given</span> },
                money && { label: t.status === 'posted' ? 'Value moved' : 'Value (estimate)', icon: IndianRupee, value: formatINR(t.valuePaise ?? 0), sub: 'At the sending site’s average cost' },
                t.createdByName && { label: 'Raised by', icon: UserRound, value: `${t.createdByName}${t.createdByRole ? ` (${t.createdByRole})` : ''}` },
                t.note && { label: 'Note', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{t.note}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title={<span id="tl-h">Material</span>} aria-labelledby="tl-h">
            <DataTable
              bare
              label="Transfer items"
              columns={columns}
              rows={t.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                money ? (
                  <tr>
                    <FootCell colSpan={3}>Total</FootCell>
                    <FootCell numeric>{formatINR(t.valuePaise ?? 0)}</FootCell>
                  </tr>
                ) : undefined
              }
              mobileCard={(l) => (
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[15px] font-medium text-slate-900">{l.itemName}</p>
                  <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{qtyUnit(l.qty, l.uom)}</span>
                </div>
              )}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <PhotosCard docType="stock_transfer" docId={t.id} files={t.attachments} canAdd={t.status === 'draft' && t.createdBy === me.id} inputId={inputId} queryKey={docKey('stock_transfer', t.id)} title="Challan and photos" empty="No challan or photos." />
          <DocHistory title="History" history={t.history} created={{ at: t.createdAt, by: t.createdByName }} stepLabels={STEPS} statusOf={shown} />
        </div>
      </div>
    </div>
  );
}
