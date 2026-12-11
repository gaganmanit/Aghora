import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DataTable, type Column } from '../../components/DataTable';
import { DocHistory } from '../../components/DocHistory';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnSecondary } from '../../components/ui';
import { WorkflowActions } from '../../components/WorkflowActions';
import { accountLabel, bpsLabel, byId, projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { stateLabel } from '../../states';
import { BillForm } from './BillForm';
import { BillTotals } from './BillTotals';
import { billKey, formatQty, type BillDetail, type BillLineRow } from './types';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const BILLS_PATH: string = '/bills';

const money = (p: number | undefined) => (p === undefined ? '' : formatINR(p));

/**
 * One purchase bill: header, lines, totals, the bill photo, workflow buttons and history.
 * A supervisor's copy comes without money (and without attachments); it is shown read-only.
 */
export function BillDetailPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: billKey(id), queryFn: () => api<BillDetail>(`/api/purchase-bills/${id}`) });
  const accounts = byId(useAccounts().data);
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data || !me) return <p>Loading…</p>;
  const b = q.data;
  const office = me.role !== 'supervisor';
  const hasMoney = b.totalPaise !== undefined;
  const isDraft = b.status === 'draft';
  const isCreator = b.createdBy === me.id;
  const mayAttach = office && isDraft && (isCreator || can(me.role, 'bills.create'));
  const fileInputId = `bill-file-${b.id}`;
  const party = parties.get(b.partyId);
  const projectName = (pid: string | null) => (pid && projects.get(pid) ? projectLabel(projects.get(pid)!) : '');

  if (editing) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Edit bill {b.billNo}</h1>
        <BillForm bill={b} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<BillLineRow>[] = [
    { header: 'Description', cell: (l) => l.description },
    { header: 'HSN/SAC', cell: (l) => l.hsnSac ?? '' },
    { header: 'Account', cell: (l) => (accounts.get(l.accountId) ? accountLabel(accounts.get(l.accountId)!) : '…') },
    { header: 'Project', cell: (l) => projectName(l.projectId) },
    { header: 'Qty', numeric: true, cell: (l) => `${formatQty(l.qty)} ${l.unit}` },
    ...(hasMoney ? [{ header: 'Rate', numeric: true, cell: (l: BillLineRow) => money(l.ratePaise) }] : []),
    { header: 'GST', numeric: true, cell: (l) => bpsLabel(l.gstBps) },
    { header: 'ITC', cell: (l) => (l.itcEligible ? 'Yes' : 'No') },
    ...(hasMoney
      ? [
          { header: 'Taxable', numeric: true, cell: (l: BillLineRow) => money(l.taxablePaise) },
          { header: 'Tax', numeric: true, cell: (l: BillLineRow) => money((l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0)) },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link to={BILLS_PATH} className="text-sm underline">
          ← All bills
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">Purchase bill {b.billNo}</h1>
          <StatusBadge status={b.status} />
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Supplier</dt>
          <dd>
            {b.partyName}
            {party && (
              <span className="block text-sm text-slate-700">
                {party.gstin ? `GSTIN ${party.gstin}` : 'No GSTIN'} · {party.stateCode ? stateLabel(party.stateCode) : 'State not set'}
              </span>
            )}
          </dd>
          <dt className="font-medium">Bill date</dt>
          <dd>{b.billDate}</dd>
          {b.docNo && (
            <>
              <dt className="font-medium">Entry</dt>
              <dd>{b.docNo}</dd>
            </>
          )}
          {b.projectId && (
            <>
              <dt className="font-medium">Project</dt>
              <dd>{projectName(b.projectId)}</dd>
            </>
          )}
          <dt className="font-medium">Place of supply</dt>
          <dd>
            {stateLabel(b.placeOfSupply)} ({b.interState ? 'inter-state, IGST' : 'intra-state, CGST + SGST'})
          </dd>
          <dt className="font-medium">TDS</dt>
          <dd>{b.tdsSection ? `${b.tdsSection}${b.tdsBps !== undefined ? ` @ ${bpsLabel(b.tdsBps)}` : ''}` : 'None'}</dd>
          {b.createdByName && (
            <>
              <dt className="font-medium">Created by</dt>
              <dd>
                {b.createdByName}
                {b.createdByRole ? ` (${b.createdByRole})` : ''}
              </dd>
            </>
          )}
          {b.notes && (
            <>
              <dt className="font-medium">Notes</dt>
              <dd className="whitespace-pre-wrap">{b.notes}</dd>
            </>
          )}
        </dl>
      </div>

      <section aria-labelledby="lines-h" className="space-y-3">
        <h2 id="lines-h" className="text-lg font-bold">Lines</h2>
        <DataTable columns={columns} rows={b.lines} rowKey={(l) => String(l.lineNo)} />
        {hasMoney && (
          <BillTotals
            totals={{
              taxablePaise: b.taxablePaise!,
              cgstPaise: b.cgstPaise!,
              sgstPaise: b.sgstPaise!,
              igstPaise: b.igstPaise!,
              roundOffPaise: b.roundOffPaise!,
              totalPaise: b.totalPaise!,
              tdsPaise: b.tdsPaise!,
              payablePaise: b.payablePaise!,
            }}
            interState={b.interState}
            tdsSection={b.tdsSection}
            tdsBps={b.tdsBps}
          />
        )}
      </section>

      {office && b.attachments && (
        <section aria-labelledby="files-h" className="space-y-3">
          <h2 id="files-h" className="text-lg font-bold">Bill photo</h2>
          {isDraft && b.attachments.length === 0 && <p className="text-slate-700">A photo or PDF of the bill is needed before it can be submitted.</p>}
          <AttachmentList files={b.attachments} />
          {mayAttach && (
            <FileCapture docType="purchase_bill" docId={b.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: billKey(b.id) })} />
          )}
        </section>
      )}

      {office && (
        <section aria-labelledby="actions-h" className="space-y-2">
          <h2 id="actions-h" className="sr-only">Actions</h2>
          {isDraft && isCreator && (
            <button type="button" className={btnSecondary} onClick={() => setEditing(true)}>
              Edit draft
            </button>
          )}
          <WorkflowActions docType="purchase_bill" doc={b} attachmentInputId={mayAttach ? fileInputId : undefined} />
        </section>
      )}

      <DocHistory history={b.history} />
    </div>
  );
}
