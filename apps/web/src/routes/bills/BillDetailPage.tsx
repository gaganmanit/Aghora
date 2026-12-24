import { can, formatINR, lateBillYearNote, TDS_SECTION_393_NOTE, TDS_SECTION_LABEL, type TdsSection } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarDays, FileMinus, FolderKanban, Hash, IndianRupee, MapPin, Pencil, Percent, ShoppingCart, Truck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import {
  BackLink,
  Button,
  buttonClass,
  Callout,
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
import { accountLabel, bpsLabel, byId, projectLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { stateLabel } from '../../states';
import { BillForm } from './BillForm';
import { BillTotals } from './BillTotals';
import { BillDebitNotes, mayMakeDebitNote } from './DebitNotes';
import { MatchPanel } from './MatchPanel';
import { PayBillDialog, PayStatusBadge, usePayable } from './PayBillDialog';
import { billKey, formatQty, type BillDetail, type BillLineRow } from './types';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const BILLS_PATH: string = '/bills';

const money = (p: number | undefined) => (p === undefined ? '' : formatINR(p));
const lineTax = (l: BillLineRow) => (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

/**
 * One purchase bill: header with the workflow buttons, key facts, the items with GST and
 * the totals, the bill photo and the history. A supervisor's copy comes without money (and
 * without attachments); it is shown read-only.
 */
export function BillDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: billKey(id), queryFn: () => api<BillDetail>(`/api/purchase-bills/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={BILLS_PATH} backLabel="All bills" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <BillView b={q.data} />;
}

function BillView({ b }: { b: BillDetail }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const accounts = byId(useAccounts().data);
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  const office = me.role !== 'supervisor';
  const hasMoney = b.totalPaise !== undefined;
  const isDraft = b.status === 'draft';
  const isCreator = b.createdBy === me.id;
  const mayAttach = office && isDraft && (isCreator || can(me.role, 'bills.create'));
  const fileInputId = `bill-file-${b.id}`;
  const mismatch = !!b.match && b.match.status !== 'matched';
  const workflow = useWorkflowActions({
    docType: 'purchase_bill',
    doc: b,
    attachmentInputId: mayAttach ? fileInputId : undefined,
    dialogs: mismatch
      ? {
          approve: {
            title: 'Approve a bill that does not match?',
            description: `It differs from ${b.match!.poNo ?? 'its order'} and the deliveries (${b.match!.status === 'qty_mismatch' ? 'quantity' : 'rate'}). Your reason is kept in the audit log.`,
            label: 'Why should it be approved anyway?',
            confirm: 'Approve',
            comment: true,
            required: true,
          },
        }
      : undefined,
  });
  // Pass 8, 1.2: paid, part paid or unpaid, and Pay from the bill's page (office; payment makers pay).
  const [paying, setPaying] = useState(false);
  const payable = usePayable(`/api/purchase-bills/${b.id}/payable`, billKey(b.id), office && b.status === 'posted' && hasMoney);
  const mayPay = !!payable.data && payable.data.payNowPaise > 0 && can(me.role, 'vouchers.create');
  const party = parties.get(b.partyId);
  const latePosted = !!b.postingDate && b.postingDate !== b.billDate;
  const projectName = (pid: string | null) => (pid && projects.get(pid) ? projectLabel(projects.get(pid)!) : '');

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={BILLS_PATH}>All bills</BackLink>} title={`Edit bill ${b.billNo}`} description="Changes replace the draft's details and lines." />
        <BillForm bill={b} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const columns: Column<BillLineRow>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <div className="min-w-48">
          <p className="font-medium text-slate-900">{l.description}</p>
          <p className="mt-0.5 text-label text-slate-500">
            {[
              l.hsnSac && `HSN ${l.hsnSac}`,
              accounts.get(l.accountId) ? accountLabel(accounts.get(l.accountId)!) : null,
              l.projectId && l.projectId !== b.projectId ? projectName(l.projectId) : null,
              l.itcEligible ? null : 'No ITC',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      ),
    },
    { header: 'Qty', numeric: true, cell: (l) => `${formatQty(l.qty)} ${l.unit}` },
    ...(hasMoney ? [{ header: 'Rate', numeric: true, cell: (l: BillLineRow) => money(l.ratePaise) }] : []),
    ...(hasMoney ? [{ header: 'Taxable', numeric: true, cell: (l: BillLineRow) => money(l.taxablePaise) }] : []),
    {
      header: 'GST',
      numeric: true,
      cell: (l) => (
        <span className="inline-flex flex-col items-end">
          {hasMoney && <span>{money(lineTax(l))}</span>}
          <span className={hasMoney ? 'text-label text-slate-500' : ''}>{bpsLabel(l.gstBps)}</span>
        </span>
      ),
    },
    ...(hasMoney ? [{ header: 'Amount', numeric: true, cell: (l: BillLineRow) => <span className="font-medium text-slate-900">{money((l.taxablePaise ?? 0) + lineTax(l))}</span> }] : []),
  ];
  const sum = (pick: (l: BillLineRow) => number) => b.lines.reduce((s, l) => s + pick(l), 0);

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={BILLS_PATH}>All bills</BackLink>}
        title={`Purchase bill ${b.billNo}`}
        badge={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StatusBadge status={b.status} />
            {payable.data && <PayStatusBadge status={payable.data.status} openPaise={payable.data.openPaise} />}
          </span>
        }
        meta={
          <>
            <span className="font-medium text-slate-700">{b.partyName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{latePosted ? `Bill date ${formatDate(b.billDate)} · posted ${formatDate(b.postingDate)}` : formatDate(b.billDate)}</span>
            {b.docNo && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{b.docNo}</span>
              </>
            )}
          </>
        }
        actions={
          office && ((isDraft && isCreator) || workflow.buttons || mayMakeDebitNote(b, me.role) || mayPay) ? (
            <>
              {mayPay && (
                <Button icon={IndianRupee} onClick={() => setPaying(true)}>
                  Pay
                </Button>
              )}
              {mayMakeDebitNote(b, me.role) && (
                <Link to="/debit-notes/new" search={{ billId: b.id }} className={buttonClass({ variant: 'secondary' })}>
                  <FileMinus className="size-4" aria-hidden="true" />
                  Make debit note
                </Link>
              )}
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
      {paying && (
        <PayBillDialog
          title={`Pay bill ${b.billNo}`}
          payablePath={`/api/purchase-bills/${b.id}/payable`}
          payPath={`/api/purchase-bills/${b.id}/pay`}
          queryKey={billKey(b.id)}
          onClose={() => setPaying(false)}
        />
      )}

      {b.match && <div className="mb-5 min-w-0"><MatchPanel match={b.match} status={b.status} /></div>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Supplier',
                  icon: Truck,
                  value: b.partyName,
                  sub: party ? `${party.gstin ? `GSTIN ${party.gstin}` : 'No GSTIN'} · ${party.stateCode ? stateLabel(party.stateCode) : 'State not set'}` : undefined,
                },
                {
                  label: 'Bill date',
                  icon: CalendarDays,
                  value: formatDate(b.billDate),
                  // Pass 10, 1.1: a bill dated in a locked month is posted on the first open day.
                  sub: latePosted ? `Posted ${formatDate(b.postingDate)}. CA to confirm which month the input tax and TDS fall in.${lateBillYearNote(b.billDate, b.postingDate) ? ` ${lateBillYearNote(b.billDate, b.postingDate)}` : ''}` : undefined,
                },
                b.purchaseOrderId && {
                  label: 'Purchase order',
                  icon: ShoppingCart,
                  value: (
                    <Link to="/purchase-orders/$id" params={{ id: b.purchaseOrderId }} className="tabular-nums hover:text-blue-700 hover:underline">
                      {b.poNo ?? 'Order'}
                    </Link>
                  ),
                },
                b.docNo && { label: 'Entry', icon: Hash, value: b.docNo },
                { label: 'Project', icon: FolderKanban, value: projectName(b.projectId) || <span className="text-slate-400">None</span> },
                {
                  label: 'Place of supply',
                  icon: MapPin,
                  value: stateLabel(b.placeOfSupply),
                  sub: b.interState ? 'Inter-state, IGST' : 'Intra-state, CGST + SGST',
                },
                {
                  label: 'TDS',
                  icon: Percent,
                  value: b.tdsSection ? `${TDS_SECTION_LABEL[b.tdsSection as TdsSection] ?? b.tdsSection}${b.tdsBps !== undefined ? ` @ ${bpsLabel(b.tdsBps)}` : ''}` : <span className="text-slate-400">None</span>,
                  // Pass 9, 1.3: the section 393 note, once on the page.
                  ...(b.tdsSection ? { sub: TDS_SECTION_393_NOTE } : {}),
                },
                b.createdByName && {
                  label: 'Created by',
                  icon: UserRound,
                  value: (
                    <>
                      {b.createdByName}
                      {b.createdByRole ? ` (${b.createdByRole})` : ''}
                    </>
                  ),
                },
                b.openGrnNote && {
                  label: 'Billed without the order because',
                  value: <span className="font-normal whitespace-pre-wrap text-slate-700">{b.openGrnNote}</span>,
                  wide: true,
                },
                b.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{b.notes}</span>, wide: true },
              ]}
            />
          </Card>

          <Card flush title={<span id="lines-h">Items</span>} description={`${b.lines.length} ${b.lines.length === 1 ? 'line' : 'lines'}`} aria-labelledby="lines-h">
            <DataTable
              bare
              horizontalScroll
              label="Bill items"
              columns={columns}
              rows={b.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                hasMoney ? (
                  <tr>
                    <FootCell colSpan={3}>Total</FootCell>
                    <FootCell numeric>{formatINR(sum((l) => l.taxablePaise ?? 0))}</FootCell>
                    <FootCell numeric>{formatINR(sum(lineTax))}</FootCell>
                    <FootCell numeric>{formatINR(sum((l) => (l.taxablePaise ?? 0) + lineTax(l)))}</FootCell>
                  </tr>
                ) : undefined
              }
            />
            {hasMoney && (
              <div className="flex justify-end border-t border-slate-200 p-4 md:p-5">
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
                  noteShown
                />
              </div>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          {office && <BillDebitNotes bill={b} />}
          {office && b.attachments && (
            <Card title={<span id="files-h">Bill photo</span>} aria-labelledby="files-h" bodyClassName="space-y-4 p-4 md:p-5">
              {isDraft && b.attachments.length === 0 ? (
                <Callout tone="warning">
                  <p>A photo or PDF of the bill is needed before it can be submitted.</p>
                </Callout>
              ) : (
                <AttachmentList files={b.attachments} />
              )}
              {mayAttach && (
                <FileCapture docType="purchase_bill" docId={b.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: billKey(b.id) })} />
              )}
            </Card>
          )}
          <DocHistory history={b.history} created={{ at: b.createdAt, by: b.createdByName }} />
        </div>
      </div>
    </div>
  );
}
