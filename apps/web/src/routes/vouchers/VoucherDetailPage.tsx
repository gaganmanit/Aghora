import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, FolderKanban, IndianRupee, Pencil, Tag, UserRound, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import {
  BackLink,
  Button,
  Callout,
  Card,
  DataTable,
  DetailList,
  DocPageSkeleton,
  Drawer,
  FootCell,
  formatDate,
  PageHeader,
  StatusBadge,
  type Column,
} from '../../components/ui';
import { useWorkflowActions, useWorkflowContext } from '../../components/WorkflowActions';
import { ACTIONS } from '@aghora/shared';
import { allowedActions } from '../../workflow';
import { ApproveWithReason, CashWarnings } from './CashWarning';
import { PaymentAdviceLink } from './PaymentAdvice';
import { accountLabel, byId, projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { VOUCHER_LABEL, voucherKey, type VoucherDetail, type VoucherLineRow } from './types';
import { VoucherForm } from './VoucherForm';

const NEEDS_ATTACHMENT = new Set(['payment', 'receipt']);
// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const VOUCHERS_PATH: string = '/vouchers';

/** One voucher: key facts, lines with totals, attachments, approval history and the workflow buttons. */
export function VoucherDetailPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: voucherKey(id),
    queryFn: () => api<VoucherDetail>(`/api/vouchers/${id}`),
    refetchOnWindowFocus: 'always',
  });
  const me = useMe().data;
  if (q.error && !q.data) return <DocLoadError error={q.error} backTo={VOUCHERS_PATH} backLabel="All vouchers" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <VoucherView v={q.data} readError={q.error} reading={q.isFetching} />;
}

function VoucherView({ v, readError, reading }: { v: VoucherDetail; readError: unknown; reading: boolean }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const [editing, setEditing] = useState<VoucherDetail | null>(null);
  const [openingActor] = useState(me);
  const [denied, setDenied] = useState(false);
  const actorChanged = me.id !== openingActor.id || me.role !== openingActor.role || !me.active;
  useEffect(() => {
    if (actorChanged || (readError instanceof ApiError && [401, 403, 404].includes(readError.status))) setDenied(true);
  }, [readError, actorChanged]);
  const concealed = denied || actorChanged || (readError instanceof ApiError && [401, 403, 404].includes(readError.status));
  const accounts = byId(useAccounts().data);
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  const isDraft = v.status === 'draft';
  const isCreator = v.createdBy === me.id;
  const mayAttach = isDraft && (isCreator || can(me.role, 'vouchers.create'));
  const fileInputId = `voucher-file-${v.id}`;
  // Pass 9, 1.2: a cash receipt over the limit is approved only with the owner's reason.
  const wctx = useWorkflowContext();
  const receiptOverLimit = v.type === 'receipt' && !!v.cashWarnings?.some((w) => w.kind === 'receipt' && !w.noParty);
  const mayApprove =
    receiptOverLimit &&
    allowedActions({ role: me.role, userId: me.id, status: v.status, createdBy: v.createdBy, creatorRole: v.createdByRole ?? undefined, ownerSelfApprove: wctx.ownerSelfApprove, awaitingMe: false }).includes('approve');
  const workflow = useWorkflowActions({
    docType: 'voucher',
    doc: v,
    attachmentInputId: mayAttach ? fileInputId : undefined,
    ...(receiptOverLimit ? { only: ACTIONS.filter((a) => a !== 'approve') } : {}),
  });
  // Pass 9, 1.9: a posted payment to a supplier or contractor can tell them what it settled.
  const toSupplier =
    v.type === 'payment' && v.status === 'posted' && v.lines.some((l) => l.debitPaise > 0 && !!l.partyId && ['vendor', 'contractor'].includes(parties.get(l.partyId)?.type ?? ''));
  const projectName = (pid: string | null) => (pid && projects.get(pid) ? projectLabel(projects.get(pid)!) : '');
  const partyIds = [...new Set(v.lines.map((l) => l.partyId).filter((p): p is string => !!p))];
  const lineProjects = [...new Set(v.lines.map((l) => l.projectId).filter((p): p is string => !!p))];
  const projectIds = v.projectId ? [v.projectId] : lineProjects;

  const columns: Column<VoucherLineRow & { key: string }>[] = [
    {
      header: 'Account',
      cell: (l) => (
        <span className={l.creditPaise > 0 ? 'pl-4 text-slate-700' : 'font-medium text-slate-900'}>
          {accounts.get(l.accountId) ? accountLabel(accounts.get(l.accountId)!) : '…'}
        </span>
      ),
    },
    ...(partyIds.length === 0
      ? []
      : [
          {
            header: 'Party',
            cell: (l: VoucherLineRow) => (l.partyId ? (parties.get(l.partyId)?.name ?? '…') : <span className="text-slate-300">—</span>),
          },
        ]),
    { header: 'Project', hideOnSmall: true, cell: (l) => projectName(l.projectId) || <span className="text-slate-300">—</span> },
    { header: 'Debit', numeric: true, width: '150px', cell: (l) => (l.debitPaise > 0 ? formatINR(l.debitPaise) : '') },
    { header: 'Credit', numeric: true, width: '150px', cell: (l) => (l.creditPaise > 0 ? formatINR(l.creditPaise) : '') },
  ];
  const totalDebit = v.lines.reduce((s, l) => s + l.debitPaise, 0);
  const totalCredit = v.lines.reduce((s, l) => s + l.creditPaise, 0);
  const needsFile = isDraft && NEEDS_ATTACHMENT.has(v.type) && v.attachments.length === 0;

  return (
    <div>
      {concealed ? (
        <DocLoadError
          error={readError ?? new ApiError(403, 'FORBIDDEN', 'Voucher access needs checking')}
          backTo={VOUCHERS_PATH}
          backLabel="All vouchers"
        />
      ) : (
        <>
          <ErrorBanner error={readError} />
          <PageHeader
            eyebrow={<BackLink to={VOUCHERS_PATH}>All vouchers</BackLink>}
            title={`${VOUCHER_LABEL[v.type]} voucher ${v.docNo ?? '(draft)'}`}
            badge={<StatusBadge status={v.status} />}
            meta={
              <>
                <span className="tabular-nums">{formatDate(v.date)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-slate-700 tabular-nums">{formatINR(v.amountPaise)}</span>
              </>
            }
            actions={
              (isDraft && isCreator) || workflow.buttons || mayApprove || toSupplier ? (
                <>
                  {isDraft && isCreator && (
                    <Button variant="secondary" icon={Pencil} onClick={() => setEditing(v)}>
                      Edit draft
                    </Button>
                  )}
                  {workflow.buttons}
                  {mayApprove && <ApproveWithReason voucherId={v.id} />}
                  {toSupplier && <PaymentAdviceLink voucherId={v.id} />}
                </>
              ) : undefined
            }
          />
          {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
          <CashWarnings warnings={v.cashWarnings} />

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
            <div className="min-w-0 space-y-5">
              <Card flush>
                <DetailList
                  items={[
                    { label: 'Date', icon: CalendarDays, value: formatDate(v.date) },
                    { label: 'Type', icon: Tag, value: `${VOUCHER_LABEL[v.type]} voucher` },
                    { label: 'Amount', icon: IndianRupee, value: <span className="tabular-nums">{formatINR(v.amountPaise)}</span> },
                    {
                      label: partyIds.length > 1 ? 'Parties' : 'Party',
                      icon: Users,
                      value: partyIds.length ? (
                        partyIds.map((p) => parties.get(p)?.name ?? '…').join(', ')
                      ) : (
                        <span className="text-slate-400">None</span>
                      ),
                    },
                    {
                      label: 'Project',
                      icon: FolderKanban,
                      value: projectIds.length ? projectIds.map(projectName).join(', ') : <span className="text-slate-400">None</span>,
                    },
                    !!v.instrumentRef && {
                      label: 'Cheque / UTR no.',
                      value: <span className="font-mono">{v.instrumentRef}</span>,
                    },
                    v.createdByName && {
                      label: 'Created by',
                      icon: UserRound,
                      value: (
                        <>
                          {v.createdByName}
                          {v.createdByRole ? ` (${v.createdByRole})` : ''}
                        </>
                      ),
                    },
                    {
                      label: 'Narration',
                      value: <span className="font-normal whitespace-pre-wrap text-slate-700">{v.narration}</span>,
                      wide: true,
                    },
                  ]}
                />
              </Card>

              <Card
                title={<span id="lines-h">Lines</span>}
                description={`${v.lines.length} ledger ${v.lines.length === 1 ? 'entry' : 'entries'}`}
                flush
                aria-labelledby="lines-h"
              >
                <DataTable
                  bare
                  label="Voucher lines"
                  columns={columns}
                  rows={v.lines.map((l, i) => ({ ...l, key: String(i) }))}
                  rowKey={(l) => l.key}
                  foot={
                    <tr>
                      <FootCell colSpan={partyIds.length === 0 ? 1 : 2}>Total</FootCell>
                      <FootCell hideOnSmall />
                      <FootCell numeric>{formatINR(totalDebit)}</FootCell>
                      <FootCell numeric>{formatINR(totalCredit)}</FootCell>
                    </tr>
                  }
                />
              </Card>
            </div>

            <div className="min-w-0 space-y-5">
              <Card title={<span id="files-h">Attachments</span>} aria-labelledby="files-h" bodyClassName="space-y-4 p-4 md:p-5">
                {needsFile && (
                  <Callout tone="warning">
                    <p>A photo or PDF of the bill or receipt is needed before this voucher can be submitted.</p>
                  </Callout>
                )}
                {!needsFile && <AttachmentList files={v.attachments} />}
                {mayAttach && (
                  <FileCapture
                    docType="voucher"
                    docId={v.id}
                    inputId={fileInputId}
                    onUploaded={() => void qc.invalidateQueries({ queryKey: voucherKey(v.id) })}
                  />
                )}
              </Card>
              <DocHistory history={v.history} created={{ at: v.createdAt, by: v.createdByName }} />
            </div>
          </div>
        </>
      )}
      {editing && (
        <Drawer
          title={`Edit ${VOUCHER_LABEL[editing.type].toLowerCase()} voucher`}
          description="Changes replace the draft's details and lines."
          width={editing.type === 'journal' ? '2xl' : 'lg'}
          onClose={() => setEditing(null)}
        >
          <VoucherForm
            type={editing.type}
            voucher={editing}
            currentVoucher={v}
            readError={readError}
            reading={reading}
            onChecked={() => setDenied(false)}
            onConceal={() => setDenied(true)}
            onSaved={() => setEditing(null)}
          />
        </Drawer>
      )}
    </div>
  );
}
