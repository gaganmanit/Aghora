import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building, CalendarDays, Flag, FolderKanban, Hash, MapPin, Pencil, Printer, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import {
  BackLink,
  Button,
  ButtonContent,
  buttonClass,
  Card,
  DataTable,
  DetailList,
  DocPageSkeleton,
  FootCell,
  formatDate,
  PageHeader,
  StatusBadge,
  type Column,
} from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { bpsLabel, byId, projectLabel, useParties, useProjects } from '../../masterData';
import { stateLabel } from '../../states';
import { QualityGateCallout } from '../quality/MilestoneField';
import { DemandShareButton } from './DemandShare';
import { InvoiceForm } from './InvoiceForm';
import { InvoiceTotals } from './InvoiceTotals';
import { invoiceKey, type InvoiceDetail, type InvoiceLineRow } from './types';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const INVOICES_PATH: string = '/invoices';

const money = (p: number | undefined) => (p === undefined ? '' : formatINR(p));
const lineTax = (l: InvoiceLineRow) => (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

/** One sales invoice: header with workflow buttons and the print link, key facts, items, totals, files and history. */
export function InvoiceDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: invoiceKey(id), queryFn: () => api<InvoiceDetail>(`/api/sales-invoices/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={INVOICES_PATH} backLabel="All invoices" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <InvoiceView inv={q.data} />;
}

function InvoiceView({ inv }: { inv: InvoiceDetail }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  const office = me.role !== 'supervisor';
  const hasMoney = inv.totalPaise !== undefined;
  const isDraft = inv.status === 'draft';
  const isCreator = inv.createdBy === me.id;
  const mayAttach = office && isDraft && (isCreator || can(me.role, 'bills.create'));
  const workflow = useWorkflowActions({ docType: 'sales_invoice', doc: inv });
  const client = parties.get(inv.partyId);

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={INVOICES_PATH}>All invoices</BackLink>} title="Edit draft invoice" description="Changes replace the draft's details and lines." />
        <InvoiceForm invoice={inv} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<InvoiceLineRow>[] = [
    { header: '#', width: '48px', cell: (l) => <span className="text-slate-400 tabular-nums">{l.lineNo}</span> },
    { header: 'Description', cell: (l) => <span className="font-medium text-slate-900">{l.description}</span> },
    { header: 'SAC', cell: (l) => <span className="tabular-nums">{l.sac}</span> },
    ...(hasMoney ? [{ header: 'Taxable', numeric: true, cell: (l: InvoiceLineRow) => money(l.taxablePaise) }] : []),
    { header: 'GST', numeric: true, cell: (l) => bpsLabel(l.gstBps) },
    ...(hasMoney ? [{ header: 'Tax', numeric: true, cell: (l: InvoiceLineRow) => money(lineTax(l)) }] : []),
    ...(hasMoney
      ? [{ header: 'Amount', numeric: true, cell: (l: InvoiceLineRow) => <span className="font-medium text-slate-900">{money((l.taxablePaise ?? 0) + lineTax(l))}</span> }]
      : []),
  ];
  const sum = (pick: (l: InvoiceLineRow) => number) => inv.lines.reduce((s, l) => s + pick(l), 0);
  const printable = office && hasMoney;

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={INVOICES_PATH}>All invoices</BackLink>}
        title={`${inv.documentKind === 'bill_of_supply' ? 'Bill of supply' : 'Sales invoice'} ${inv.docNo ?? '(draft)'}`}
        badge={<StatusBadge status={inv.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{inv.partyName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(inv.invoiceDate)}</span>
            {hasMoney && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-slate-700 tabular-nums">{formatINR(inv.totalPaise!)}</span>
              </>
            )}
          </>
        }
        actions={
          office && (printable || (isDraft && isCreator) || workflow.buttons) ? (
            <>
              {printable && (
                <Link to="/invoices/$id/print" params={{ id: inv.id }} className={buttonClass({ variant: 'secondary' })}>
                  <ButtonContent icon={Printer}>{inv.status === 'posted' ? 'Print tax invoice' : 'Print preview (draft)'}</ButtonContent>
                </Link>
              )}
              {printable && <DemandShareButton inv={inv} />}
              {isDraft && isCreator && (
                <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                  Edit draft
                </Button>
              )}
              {workflow.buttons}
            </>
          ) : undefined
        }
      />
      {office && workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      {office && (inv.status === 'draft' || inv.status === 'submitted' || inv.status === 'verified') && <QualityGateCallout projectId={inv.projectId} milestone={inv.milestone} className="mb-5" />}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Client', icon: Building, value: inv.partyName, sub: client ? (client.gstin ? `GSTIN ${client.gstin}` : 'No GSTIN (unregistered)') : undefined },
                { label: 'Invoice date', icon: CalendarDays, value: formatDate(inv.invoiceDate) },
                inv.docNo && { label: 'Invoice no.', icon: Hash, value: inv.docNo },
                { label: 'Project', icon: FolderKanban, value: projects.get(inv.projectId) ? projectLabel(projects.get(inv.projectId)!) : '…' },
                {
                  label: 'Place of supply',
                  icon: MapPin,
                  value: stateLabel(inv.placeOfSupply),
                  sub: inv.interState ? 'Inter-state, IGST' : 'Intra-state, CGST + SGST',
                },
                inv.milestone && { label: 'Billing milestone', icon: Flag, value: inv.milestone },
                inv.createdByName && {
                  label: 'Created by',
                  icon: UserRound,
                  value: (
                    <>
                      {inv.createdByName}
                      {inv.createdByRole ? ` (${inv.createdByRole})` : ''}
                    </>
                  ),
                },
                inv.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{inv.notes}</span>, wide: true },
              ]}
            />
          </Card>

          <Card flush title={<span id="lines-h">Items</span>} description={`${inv.lines.length} ${inv.lines.length === 1 ? 'line' : 'lines'}`} aria-labelledby="lines-h">
            <DataTable
              bare
              label="Invoice items"
              columns={columns}
              rows={inv.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                hasMoney ? (
                  <tr>
                    <FootCell colSpan={3}>Total</FootCell>
                    <FootCell numeric>{formatINR(sum((l) => l.taxablePaise ?? 0))}</FootCell>
                    <FootCell />
                    <FootCell numeric>{formatINR(sum(lineTax))}</FootCell>
                    <FootCell numeric>{formatINR(sum((l) => (l.taxablePaise ?? 0) + lineTax(l)))}</FootCell>
                  </tr>
                ) : undefined
              }
            />
            {hasMoney && (
              <div className="flex justify-end border-t border-slate-200 p-4 md:p-5">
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
              </div>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          {office && inv.attachments && (
            <Card title={<span id="files-h">Attachments</span>} aria-labelledby="files-h" bodyClassName="space-y-4 p-4 md:p-5">
              <AttachmentList files={inv.attachments} empty="No files attached. Add the measurement sheet or the client's certificate if you have one." />
              {mayAttach && (
                <FileCapture
                  docType="sales_invoice"
                  docId={inv.id}
                  inputId={`invoice-file-${inv.id}`}
                  onUploaded={() => void qc.invalidateQueries({ queryKey: invoiceKey(inv.id) })}
                />
              )}
            </Card>
          )}
          <DocHistory history={inv.history} created={{ at: inv.createdAt, by: inv.createdByName }} />
        </div>
      </div>
    </div>
  );
}
