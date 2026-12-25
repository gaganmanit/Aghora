import { can, RECOVERY } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, FolderKanban, MessageCircle, Pencil, ShoppingCart, StickyNote, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { whatsappHref } from '../../components/share';
import { BackLink, Button, buttonClass, Callout, Card, DataTable, DetailList, DocPageSkeleton, formatDate, formatIstDate, PageHeader, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { todayIst } from '../../workflow';
import { IndentForm } from './IndentForm';
import { IndentStatusBadge, pctOf, PoStatusBadge, ProgressBar, QtyOf } from './parts';
import { refreshProcurement } from './refresh';
import { indentKey, INDENTS_PATH, qtyUnit, type IndentDetail, type IndentLine } from './types';

/** Words for an indent's workflow (no verify step; approval is the whole decision). */
const INDENT_STEPS = { approve: 'Approved', cancel: 'Cancelled' };
const indentStatusOf = (s: string) => (s === 'posted' ? 'approved' : s);

/** One indent: the items asked for and how much of each is on order, linked orders, history. */
export function IndentDetailPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const [denial, setDenial] = useState<{ id: string; error: ApiError }>();
  const denied = id === denial?.id ? denial.error : null;
  const q = useQuery({
    queryKey: indentKey(id), enabled: !denied, refetchOnWindowFocus: 'always',
    queryFn: async () => {
      const saved = await api<IndentDetail>(`/api/indents/${id}`);
      if (saved.id !== id) throw new ApiError(502, 'INDENT_ID_MISMATCH', RECOVERY.unexpectedReply('indent'));
      return saved;
    },
  });
  const me = useMe().data;
  const rejected = q.error instanceof ApiError && [401, 403, 404].includes(q.error.status) ? q.error : null;
  useEffect(() => {
    if (!rejected) return;
    setDenial({ id, error: rejected });
    qc.removeQueries({ queryKey: indentKey(id), exact: true });
  }, [rejected, qc, id]);
  if (denied || rejected || (q.error && !q.data)) return <DocLoadError error={denied ?? q.error} backTo={INDENTS_PATH} backLabel="All indents" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <>
    {q.error && <Callout tone="warning" title="Could not refresh this indent" className="mb-5"
      action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Check indent again</Button>}>
      Your entries are still here. Check the saved copy before continuing.
    </Callout>}
    <IndentView key={id} i={q.data} unavailable={!!q.error} />
  </>;
}

function IndentView({ i, unavailable }: { i: IndentDetail; unavailable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const isDraft = i.status === 'draft';
  const isCreator = i.createdBy === me.id;
  const workflow = useWorkflowActions({
    docType: 'indent',
    onDone: () => { void refreshProcurement(qc); },
    doc: i,
    submitRevision: i.updatedAt,
    labels: { approve: 'Approve', cancel: 'Cancel indent' },
    // An indent with orders against it cannot be cancelled (the server refuses).
    only: i.orders.some((o) => o.status !== 'cancelled') ? ['submit', 'approve', 'reject', 'discard'] : undefined,
    dialogs: {
      cancel: { title: 'Cancel this indent?', label: 'Reason', description: 'Nothing is ordered against it yet. The site will need a new indent.', confirm: 'Cancel indent', comment: true },
    },
  });
  const mayOrder = can(me.role, 'purchase.manage') && i.status === 'posted' && i.orderStatus !== 'ordered';
  const late = i.requiredBy < todayIst() && i.orderStatus !== 'ordered' && (i.status === 'submitted' || i.status === 'posted');

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={INDENTS_PATH}>All indents</BackLink>} title="Edit indent" />
        <IndentForm indent={i} detailUnavailable={unavailable} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<IndentLine>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{l.itemName}</p>
          <p className="mt-0.5 text-label text-slate-500">{[l.itemCode, l.note].filter(Boolean).join(' · ')}</p>
        </div>
      ),
    },
    { header: 'Asked for', numeric: true, cell: (l) => <span className="font-medium text-slate-900">{qtyUnit(l.qty, l.uom)}</span> },
    ...(i.status === 'posted'
      ? [
          {
            header: 'On order',
            cell: (l: IndentLine) => (
              <div className="w-40 space-y-1.5">
                <QtyOf part={l.orderedQty} whole={l.qty} unit={l.uom} />
                <ProgressBar pct={pctOf(l.orderedQty, l.qty)} label={`${l.itemName} ordered`} />
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={INDENTS_PATH}>All indents</BackLink>}
        title={i.docNo ? `Indent ${i.docNo}` : 'Draft indent'}
        badge={<IndentStatusBadge indent={i} />}
        meta={
          <>
            <span className="font-medium text-slate-700">
              {i.projectCode} {i.projectName}
            </span>
            <span aria-hidden="true">·</span>
            <span className={late ? 'font-medium text-red-700' : 'tabular-nums'}>Needed by {formatDate(i.requiredBy)}</span>
          </>
        }
        actions={
          !unavailable && ((isDraft && isCreator) || workflow.buttons || mayOrder) ? (
            <>
              {isDraft && isCreator && (
                <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                  Edit draft
                </Button>
              )}
              {workflow.buttons}
              {mayOrder && (
                <Link to="/purchase-orders/new" search={{ indentId: i.id }} className={buttonClass()}>
                  <ShoppingCart className="size-4" aria-hidden="true" />
                  Create purchase order
                </Link>
              )}
            </>
          ) : undefined
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      {/* Pass 11, 4.7: the supervisor tells the office himself; nothing is sent by the app. */}
      {i.status === 'submitted' && me.role === 'supervisor' && i.docNo && (
        <div className="-mt-2 mb-5">
          <a
            href={whatsappHref(null, `Indent ${i.docNo} for ${i.projectCode} is waiting for approval: ${window.location.origin}${INDENTS_PATH}/${i.id}`)}
            target="_blank"
            rel="noreferrer"
            className={buttonClass({ variant: 'secondary', className: 'w-full sm:w-auto' })}
          >
            <MessageCircle className="size-4" aria-hidden="true" />
            Tell the office on WhatsApp
          </a>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Site', icon: FolderKanban, value: `${i.projectCode} ${i.projectName}` },
                { label: 'Needed by', icon: CalendarClock, value: formatDate(i.requiredBy), sub: late ? 'Past the date' : undefined },
                {
                  label: 'Raised by',
                  icon: UserRound,
                  value: i.createdByName ?? (isCreator ? me.name : '—'),
                  sub: `${formatIstDate(i.createdAt)}${i.createdByRole ? ` · ${i.createdByRole}` : ''}`,
                },
                i.note && { label: 'Note', icon: StickyNote, value: <span className="font-normal whitespace-pre-wrap text-slate-700">{i.note}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title={<span id="il-h">Items</span>} description={`${i.lines.length} ${i.lines.length === 1 ? 'item' : 'items'}`} aria-labelledby="il-h">
            <DataTable
              bare
              label="Indent items"
              columns={columns}
              rows={i.lines}
              rowKey={(l) => l.id}
              mobileCard={(l) => (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-[15px] font-medium text-slate-900">{l.itemName}</p>
                    <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{qtyUnit(l.qty, l.uom)}</span>
                  </div>
                  {l.note && <p className="text-label text-slate-500">{l.note}</p>}
                  {i.status === 'posted' && (
                    <div className="space-y-1">
                      <p className="text-label text-slate-500">
                        On order: <QtyOf part={l.orderedQty} whole={l.qty} unit={l.uom} />
                      </p>
                      <ProgressBar pct={pctOf(l.orderedQty, l.qty)} label={`${l.itemName} ordered`} />
                    </div>
                  )}
                </div>
              )}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          {i.orders.length > 0 && (
            <Card title="Purchase orders" bodyClassName="divide-y divide-slate-100 p-0">
              {i.orders.map((o) => (
                <Link key={o.id} to="/purchase-orders/$id" params={{ id: o.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 tabular-nums">{o.docNo ?? 'Order, not issued yet'}</span>
                    <span className="block text-label text-slate-500 tabular-nums">{formatDate(o.poDate)}</span>
                  </span>
                  <PoStatusBadge po={o} size="sm" />
                </Link>
              ))}
            </Card>
          )}
          <DocHistory history={i.history} created={{ at: i.createdAt, by: i.createdByName }} stepLabels={INDENT_STEPS} statusOf={indentStatusOf} />
        </div>
      </div>
    </div>
  );
}
