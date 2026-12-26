import { formatINR, type DocStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building, CalendarDays, FileText, Hash, Home, MapPin } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Callout, Card, DataTable, DetailList, DocPageSkeleton, FootCell, formatDate, PageHeader, StatusBadge, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { bpsLabel } from '../../masterData';
import { stateLabel } from '../../states';
import type { DocCreator, HistoryStep } from '../../workflow';

const INVOICES_PATH: string = '/invoices';

interface CreditNoteLine {
  lineNo: number;
  description: string;
  sac: string;
  taxablePaise: number;
  gstBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/** GET /api/sales-credit-notes/:id (Pass 10, 2.2). */
export interface CreditNoteDetail extends DocCreator {
  id: string;
  invoiceId: string;
  invoiceNo: string | null;
  invoiceDate: string;
  partyId: string;
  partyName: string;
  partyGstin: string | null;
  projectId: string;
  noteDate: string;
  reason: string;
  placeOfSupply: string;
  interState: boolean;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  status: DocStatus;
  docNo: string | null;
  createdAt: string;
  lines: CreditNoteLine[];
  credit: { id: string; creditNo: number; bookingId: string; bookingNo: string } | null;
  gstNote: string;
  history: HistoryStep[];
}

export const creditNoteKey = (id: string) => ['doc', 'sales_credit_note', id] as const;
const tax = (l: CreditNoteLine) => l.cgstPaise + l.sgstPaise + l.igstPaise;

/** Pass 10, 2.2: one sales credit note, with the workflow buttons; numbered only when approved. */
export function CreditNoteDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: creditNoteKey(id), queryFn: () => api<CreditNoteDetail>(`/api/sales-credit-notes/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={INVOICES_PATH} backLabel="All invoices" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <CreditNoteView n={q.data} />;
}

function CreditNoteView({ n }: { n: CreditNoteDetail }) {
  const workflow = useWorkflowActions({ docType: 'sales_credit_note', doc: { ...n, amountPaise: n.totalPaise } });
  const columns: Column<CreditNoteLine>[] = [
    { header: '#', width: '48px', cell: (l) => <span className="text-slate-400 tabular-nums">{l.lineNo}</span> },
    { header: 'Description', cell: (l) => <span className="font-medium text-slate-900">{l.description}</span> },
    { header: 'SAC', cell: (l) => <span className="tabular-nums">{l.sac}</span> },
    { header: 'Taxable', numeric: true, cell: (l) => formatINR(l.taxablePaise) },
    { header: 'GST', numeric: true, cell: (l) => bpsLabel(l.gstBps) },
    { header: 'Tax', numeric: true, cell: (l) => formatINR(tax(l)) },
    { header: 'Amount', numeric: true, cell: (l) => <span className="font-medium text-slate-900">{formatINR(l.taxablePaise + tax(l))}</span> },
  ];
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={INVOICES_PATH}>All invoices</BackLink>}
        title={`Credit note ${n.docNo ?? '(draft)'}`}
        badge={<StatusBadge status={n.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{n.partyName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(n.noteDate)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700 tabular-nums">{formatINR(n.totalPaise)}</span>
          </>
        }
        actions={workflow.buttons ?? undefined}
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <Callout tone="info" title="GST on this credit" className="mb-5">
        <p>{n.gstNote}</p>
      </Callout>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Client', icon: Building, value: n.partyName, sub: n.partyGstin ? `GSTIN ${n.partyGstin}` : 'No GSTIN (unregistered)' },
                { label: 'Note date', icon: CalendarDays, value: formatDate(n.noteDate) },
                n.docNo && { label: 'Credit note no.', icon: Hash, value: n.docNo },
                {
                  label: 'Against invoice',
                  icon: FileText,
                  value: <Link to="/invoices/$id" params={{ id: n.invoiceId }} className="text-blue-700 hover:underline">{n.invoiceNo ?? 'Invoice'}</Link>,
                  sub: formatDate(n.invoiceDate),
                },
                n.credit && {
                  label: 'Booking credit',
                  icon: Home,
                  value: <Link to="/bookings/$id" params={{ id: n.credit.bookingId }} className="text-blue-700 hover:underline">{n.credit.bookingNo}</Link>,
                  sub: `Credit CR-${n.credit.creditNo}`,
                },
                { label: 'Place of supply', icon: MapPin, value: stateLabel(n.placeOfSupply), sub: n.interState ? 'Inter-state, IGST' : 'Intra-state, CGST + SGST' },
                { label: 'Reason', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{n.reason}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title={<span id="cn-lines-h">Items</span>} aria-labelledby="cn-lines-h">
            <DataTable
              bare
              label="Credit note items"
              columns={columns}
              rows={n.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                <tr>
                  <FootCell colSpan={3}>Total</FootCell>
                  <FootCell numeric>{formatINR(n.taxablePaise)}</FootCell>
                  <FootCell />
                  <FootCell numeric>{formatINR(n.cgstPaise + n.sgstPaise + n.igstPaise)}</FootCell>
                  <FootCell numeric>{formatINR(n.totalPaise)}</FootCell>
                </tr>
              }
            />
            <dl className="border-t border-slate-200 p-4 text-sm md:p-5">
              {n.interState ? (
                <div className="flex justify-between"><dt className="text-slate-500">IGST</dt><dd className="tabular-nums">{formatINR(n.igstPaise)}</dd></div>
              ) : (
                <>
                  <div className="flex justify-between"><dt className="text-slate-500">CGST</dt><dd className="tabular-nums">{formatINR(n.cgstPaise)}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">SGST</dt><dd className="tabular-nums">{formatINR(n.sgstPaise)}</dd></div>
                </>
              )}
            </dl>
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <DocHistory history={n.history} created={{ at: n.createdAt, by: n.createdByName }} />
        </div>
      </div>
    </div>
  );
}
