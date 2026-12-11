import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnSecondary } from '../../components/ui';
import { useWorkflowContext, WorkflowActions } from '../../components/WorkflowActions';
import { accountLabel, byId, projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { ACTION_LABEL, formatIstDateTime } from '../../workflow';
import { VOUCHER_LABEL, voucherKey, type VoucherDetail, type VoucherLineRow } from './types';
import { VoucherForm } from './VoucherForm';

const NEEDS_ATTACHMENT = new Set(['payment', 'receipt']);
// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const VOUCHERS_PATH: string = '/vouchers';

/** One voucher: lines and totals, attachments, approval history and the workflow buttons. */
export function VoucherDetailPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const ctx = useWorkflowContext();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: voucherKey(id), queryFn: () => api<VoucherDetail>(`/api/vouchers/${id}`) });
  const accounts = byId(useAccounts().data);
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data || !me) return <p>Loading…</p>;
  const v = q.data;
  const isDraft = v.status === 'draft';
  const isCreator = v.createdBy === me.id;
  const mayAttach = isDraft && (isCreator || can(me.role, 'vouchers.create'));
  const fileInputId = `voucher-file-${v.id}`;
  const projectName = (pid: string | null) => (pid && projects.get(pid) ? projectLabel(projects.get(pid)!) : '');

  const columns: Column<VoucherLineRow>[] = [
    { header: 'Account', cell: (l) => (accounts.get(l.accountId) ? accountLabel(accounts.get(l.accountId)!) : '…') },
    { header: 'Party', cell: (l) => (l.partyId ? (parties.get(l.partyId)?.name ?? '…') : '') },
    { header: 'Project', cell: (l) => projectName(l.projectId) },
    { header: 'Debit', numeric: true, cell: (l) => (l.debitPaise > 0 ? formatINR(l.debitPaise) : '') },
    { header: 'Credit', numeric: true, cell: (l) => (l.creditPaise > 0 ? formatINR(l.creditPaise) : '') },
  ];
  const totalDebit = v.lines.reduce((s, l) => s + l.debitPaise, 0);
  const totalCredit = v.lines.reduce((s, l) => s + l.creditPaise, 0);

  return (
    <div className="space-y-6">
      <div>
        <Link to={VOUCHERS_PATH} className="text-sm underline">
          ← All vouchers
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">
            {VOUCHER_LABEL[v.type]} voucher {v.docNo ?? '(draft)'}
          </h1>
          <StatusBadge status={v.status} />
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Date</dt>
          <dd>{v.date}</dd>
          <dt className="font-medium">Amount</dt>
          <dd className="tabular-nums">{formatINR(v.amountPaise)}</dd>
          {v.projectId && (
            <>
              <dt className="font-medium">Project</dt>
              <dd>{projectName(v.projectId)}</dd>
            </>
          )}
          <dt className="font-medium">Narration</dt>
          <dd className="whitespace-pre-wrap">{v.narration}</dd>
        </dl>
      </div>

      <section aria-labelledby="lines-h" className="space-y-2">
        <h2 id="lines-h" className="text-lg font-bold">Lines</h2>
        <DataTable columns={columns} rows={v.lines.map((l, i) => ({ ...l, key: String(i) }))} rowKey={(l) => l.key} />
        <p className="flex flex-wrap justify-end gap-x-6 tabular-nums">
          <span>Total debit: <strong>{formatINR(totalDebit)}</strong></span>
          <span>Total credit: <strong>{formatINR(totalCredit)}</strong></span>
        </p>
      </section>

      <section aria-labelledby="files-h" className="space-y-3">
        <h2 id="files-h" className="text-lg font-bold">Attachments</h2>
        {isDraft && NEEDS_ATTACHMENT.has(v.type) && v.attachments.length === 0 && (
          <p className="text-slate-700">A photo or PDF of the bill or receipt is needed before this voucher can be submitted.</p>
        )}
        <AttachmentList files={v.attachments} />
        {mayAttach && (
          <FileCapture docType="voucher" docId={v.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: voucherKey(v.id) })} />
        )}
      </section>

      <section aria-labelledby="actions-h" className="space-y-2">
        <h2 id="actions-h" className="sr-only">Actions</h2>
        {isDraft && isCreator && (
          <button type="button" className={btnSecondary} onClick={() => setEditing(true)}>
            Edit draft
          </button>
        )}
        <WorkflowActions docType="voucher" doc={v} attachmentInputId={mayAttach ? fileInputId : undefined} />
      </section>

      <section aria-labelledby="history-h" className="space-y-2">
        <h2 id="history-h" className="text-lg font-bold">Approval history</h2>
        {v.history.length === 0 ? (
          <p className="text-slate-700">Not submitted yet.</p>
        ) : (
          <ol className="space-y-2">
            {v.history.map((h, i) => (
              <li key={i} className="rounded-lg border border-slate-300 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{ACTION_LABEL[h.action]}</span>
                  <StatusBadge status={h.toStatus} />
                  <span className="text-sm text-slate-700">
                    {formatIstDateTime(h.at)}
                    {ctx.userName(h.actorId) ? ` · ${ctx.userName(h.actorId)}` : ''}
                  </span>
                </div>
                {h.comment && <p className="mt-1 whitespace-pre-wrap">{h.comment}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>

      {editing && (
        <Drawer title={`Edit ${VOUCHER_LABEL[v.type].toLowerCase()} voucher`} onClose={() => setEditing(false)}>
          <VoucherForm type={v.type} voucher={v} onSaved={() => setEditing(false)} />
        </Drawer>
      )}
    </div>
  );
}
