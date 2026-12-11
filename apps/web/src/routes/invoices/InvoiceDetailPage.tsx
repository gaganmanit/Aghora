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
import { bpsLabel, byId, projectLabel, useParties, useProjects } from '../../masterData';
import { stateLabel } from '../../states';
import { InvoiceForm } from './InvoiceForm';
import { InvoiceTotals } from './InvoiceTotals';
import { invoiceKey, type InvoiceDetail, type InvoiceLineRow } from './types';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const INVOICES_PATH: string = '/invoices';

const money = (p: number | undefined) => (p === undefined ? '' : formatINR(p));

/** One sales invoice: header, lines, totals, files, workflow buttons, history and the print link. */
export function InvoiceDetailPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: invoiceKey(id), queryFn: () => api<InvoiceDetail>(`/api/sales-invoices/${id}`) });
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data || !me) return <p>Loading…</p>;
  const inv = q.data;
  const office = me.role !== 'supervisor';
  const hasMoney = inv.totalPaise !== undefined;
  const isDraft = inv.status === 'draft';
  const isCreator = inv.createdBy === me.id;
  const mayAttach = office && isDraft && (isCreator || can(me.role, 'bills.create'));
  const client = parties.get(inv.partyId);

  if (editing) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Edit draft invoice</h1>
        <InvoiceForm invoice={inv} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<InvoiceLineRow>[] = [
    { header: 'Description', cell: (l) => l.description },
    { header: 'SAC', cell: (l) => l.sac },
    ...(hasMoney ? [{ header: 'Taxable', numeric: true, cell: (l: InvoiceLineRow) => money(l.taxablePaise) }] : []),
    { header: 'GST', numeric: true, cell: (l) => bpsLabel(l.gstBps) },
    ...(hasMoney ? [{ header: 'Tax', numeric: true, cell: (l: InvoiceLineRow) => money((l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0)) }] : []),
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link to={INVOICES_PATH} className="text-sm underline">
          ← All invoices
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">Sales invoice {inv.docNo ?? '(draft)'}</h1>
          <StatusBadge status={inv.status} />
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Client</dt>
          <dd>
            {inv.partyName}
            {client && <span className="block text-sm text-slate-700">{client.gstin ? `GSTIN ${client.gstin}` : 'No GSTIN (unregistered)'}</span>}
          </dd>
          <dt className="font-medium">Invoice date</dt>
          <dd>{inv.invoiceDate}</dd>
          <dt className="font-medium">Project</dt>
          <dd>{projects.get(inv.projectId) ? projectLabel(projects.get(inv.projectId)!) : ''}</dd>
          <dt className="font-medium">Place of supply</dt>
          <dd>
            {stateLabel(inv.placeOfSupply)} ({inv.interState ? 'inter-state, IGST' : 'intra-state, CGST + SGST'})
          </dd>
          {inv.createdByName && (
            <>
              <dt className="font-medium">Created by</dt>
              <dd>
                {inv.createdByName}
                {inv.createdByRole ? ` (${inv.createdByRole})` : ''}
              </dd>
            </>
          )}
          {inv.notes && (
            <>
              <dt className="font-medium">Notes</dt>
              <dd className="whitespace-pre-wrap">{inv.notes}</dd>
            </>
          )}
        </dl>
      </div>

      <section aria-labelledby="lines-h" className="space-y-3">
        <h2 id="lines-h" className="text-lg font-bold">Lines</h2>
        <DataTable columns={columns} rows={inv.lines} rowKey={(l) => String(l.lineNo)} />
        {hasMoney && (
          <InvoiceTotals
            totals={{
              taxablePaise: inv.taxablePaise!,
              cgstPaise: inv.cgstPaise!,
              sgstPaise: inv.sgstPaise!,
              igstPaise: inv.igstPaise!,
              roundOffPaise: inv.roundOffPaise!,
              totalPaise: inv.totalPaise!,
            }}
            interState={inv.interState}
          />
        )}
      </section>

      {office && hasMoney && (
        <Link to="/invoices/$id/print" params={{ id: inv.id }} className={`${btnSecondary} inline-flex items-center`}>
          {inv.status === 'posted' ? 'Print tax invoice' : 'Print preview (draft)'}
        </Link>
      )}

      {office && inv.attachments && (
        <section aria-labelledby="files-h" className="space-y-3">
          <h2 id="files-h" className="text-lg font-bold">Attachments</h2>
          <AttachmentList files={inv.attachments} />
          {mayAttach && (
            <FileCapture docType="sales_invoice" docId={inv.id} inputId={`invoice-file-${inv.id}`} onUploaded={() => void qc.invalidateQueries({ queryKey: invoiceKey(inv.id) })} />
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
          <WorkflowActions docType="sales_invoice" doc={inv} />
        </section>
      )}

      <DocHistory history={inv.history} />
    </div>
  );
}
