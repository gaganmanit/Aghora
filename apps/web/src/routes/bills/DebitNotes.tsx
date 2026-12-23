import { can, computeLine, ERROR_MESSAGES, formatINR, type DocStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarDays, FileMinus, Hash, ReceiptIndianRupee, Truck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { DocStatusTabs } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  BackLink,
  Button,
  Callout,
  Card,
  DataTable,
  DetailList,
  DocPageSkeleton,
  Field,
  FormActions,
  formatDate,
  Input,
  Money,
  PageHeader,
  Select,
  StatusBadge,
  Textarea,
  TotalsPanel,
  type Column,
} from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { bpsLabel } from '../../masterData';
import { todayIst, type HistoryStep } from '../../workflow';
import { billKey, formatQty, type BillDetail } from './types';

const BILLS_PATH: string = '/bills';
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

export interface DebitNoteLineRow {
  id: string;
  billLineId: string;
  lineNo: number;
  description: string;
  unit: string;
  ratePaise?: number;
  gstBps: number;
  /** Null for a price claim. */
  qty: string | null;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
}
export interface DebitNoteSummary {
  id: string;
  billId: string;
  billNo: string;
  billDocNo: string | null;
  partyId: string;
  partyName: string;
  projectId: string | null;
  date: string;
  reason: string;
  /** Pass 8, 1.3: the supplier's credit note (needed before approval). */
  supplierNoteNo?: string | null;
  supplierNoteDate?: string | null;
  /** Review I-2: only a taxed note of a supplier with a GSTIN needs the supplier's credit note. */
  supplierNoteNeeded?: boolean;
  interState?: boolean;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  totalPaise?: number;
  status: DocStatus;
  docNo: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
export interface DebitNoteDetail extends DebitNoteSummary {
  lines: DebitNoteLineRow[];
  tdsNote?: string;
  history: HistoryStep[];
  createdByName?: string | null;
}

export const debitNoteKey = (id: string) => ['doc', 'debit_note', id] as const;
const LISTS_KEY = ['docs', 'debit_note'] as const;

type Claim = 'none' | 'qty' | 'amount';
interface LineDraft {
  claim: Claim;
  qty: string;
  amountPaise: number | null;
}

/** New debit note against an approved bill: per line, the quantity returned or the amount claimed. */
export function NewDebitNotePage({ billId }: { billId: string }) {
  const bill = useQuery({ queryKey: billKey(billId), queryFn: () => api<BillDetail>(`/api/purchase-bills/${billId}`), enabled: !!billId });
  if (!billId) return <DocLoadError error={new Error('Choose the bill first')} backTo={BILLS_PATH} backLabel="All bills" />;
  if (bill.error) return <DocLoadError error={bill.error} backTo={BILLS_PATH} backLabel="All bills" />;
  if (!bill.data) return <DocPageSkeleton />;
  return <NewDebitNoteForm bill={bill.data} />;
}

function NewDebitNoteForm({ bill }: { bill: BillDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [date, setDate] = useState(() => (todayIst() < bill.billDate ? bill.billDate : todayIst()));
  const [reason, setReason] = useState('');
  const [noteNo, setNoteNo] = useState('');
  const [noteDate, setNoteDate] = useState('');
  const [drafts, setDrafts] = useState<LineDraft[]>(() => bill.lines.map(() => ({ claim: 'qty', qty: '', amountPaise: null })));
  const [tried, setTried] = useState(false);

  type Picked = { line: BillDetail['lines'][number]; body: { billLineId: string; qty: string } | { billLineId: string; taxablePaise: number } };
  const picked = bill.lines.flatMap((l, i): Picked[] => {
    const d = drafts[i]!;
    if (!l.id || d.claim === 'none') return [];
    if (d.claim === 'qty') return QTY.test(d.qty.trim()) && Number(d.qty) > 0 ? [{ line: l, body: { billLineId: l.id, qty: d.qty.trim() } }] : [];
    return d.amountPaise && d.amountPaise > 0 ? [{ line: l, body: { billLineId: l.id, taxablePaise: d.amountPaise } }] : [];
  });
  const totals = picked.reduce(
    (t, { line, body }) => {
      const tax = computeLine({
        qty: 'qty' in body ? body.qty : '1',
        ratePaise: 'qty' in body ? (line.ratePaise ?? 0) : body.taxablePaise,
        gstBps: line.gstBps,
        interState: bill.interState,
      });
      return { taxable: t.taxable + tax.taxablePaise, tax: t.tax + tax.cgstPaise + tax.sgstPaise + tax.igstPaise };
    },
    { taxable: 0, tax: 0 },
  );
  const reasonError = reason.trim().length < 3 ? 'Say why (for example, damaged bags returned)' : undefined;

  const save = useMutation({
    mutationFn: () => api<DebitNoteDetail>('/api/debit-notes', { method: 'POST', body: {
          billId: bill.id,
          date,
          reason: reason.trim(),
          supplierNoteNo: noteNo.trim() || null,
          supplierNoteDate: noteDate || null,
          lines: picked.map((p) => p.body),
        },
      }),
    onSuccess: async (saved) => {
      qc.setQueryData(debitNoteKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: LISTS_KEY }), qc.invalidateQueries({ queryKey: billKey(bill.id) })]);
      void navigate({ to: '/debit-notes/$id', params: { id: saved.id } });
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (reasonError || picked.length === 0) return;
    save.mutate();
  };

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={`/bills/${bill.id}`}>{`Bill ${bill.billNo}`}</BackLink>}
        title="New debit note"
        description={`Against ${bill.partyName}'s bill ${bill.billNo} of ${formatDate(bill.billDate)}. Goods returned leave site stock when the note is approved.`}
      />
      <form onSubmit={submit} noValidate className="space-y-5">
        <Callout tone="info">{ERROR_MESSAGES.DEBIT_NOTE_TDS}</Callout>
        <Card>
          <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Field label="Date">
              <Input type="date" value={date} min={bill.billDate} max={todayIst()} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </Field>
            <Field label="Reason" error={tried ? reasonError : undefined}>
              <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <SupplierNoteFields no={noteNo} date={noteDate} onNo={setNoteNo} onDate={setNoteDate} />
          </div>
        </Card>
        <Card flush title="Lines" description="For each line, the quantity sent back (valued at the bill rate) or the amount claimed before GST.">
          <ul className="divide-y divide-slate-100">
            {bill.lines.map((l, i) => {
              const d = drafts[i]!;
              const set = (patch: Partial<LineDraft>) => setDrafts((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              const badQty = d.claim === 'qty' && d.qty.trim() !== '' && (!QTY.test(d.qty.trim()) || Number(d.qty) <= 0);
              return (
                <li key={l.lineNo} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1fr)_11rem_11rem] md:items-start md:px-5">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{l.description}</p>
                    <p className="text-label text-slate-500">
                      Billed {formatQty(l.qty)} {l.unit} @ {formatINR(l.ratePaise ?? 0)} + {bpsLabel(l.gstBps)} GST
                    </p>
                  </div>
                  <Field label="Claim" compact>
                    <Select aria-label={`${l.description} claim`} value={d.claim} onChange={(e) => set({ claim: e.target.value as Claim })}>
                      <option value="qty">Goods returned</option>
                      <option value="amount">Price claim</option>
                      <option value="none">Nothing on this line</option>
                    </Select>
                  </Field>
                  {d.claim === 'qty' && (
                    <Field label={`Quantity (${l.unit})`} compact error={badQty ? 'A quantity, up to 3 decimals' : undefined}>
                      <Input aria-label={`${l.description} quantity returned`} inputMode="decimal" className="tabular-nums" value={d.qty} onChange={(e) => set({ qty: e.target.value })} />
                    </Field>
                  )}
                  {d.claim === 'amount' && (
                    <Field label="Amount before GST" compact>
                      <MoneyInput aria-label={`${l.description} amount claimed`} value={d.amountPaise} onChange={(v) => set({ amountPaise: v })} />
                    </Field>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex justify-end border-t border-slate-200 p-4 md:p-5">
            <TotalsPanel
              label="Debit note totals"
              live
              rows={[
                { label: 'Taxable value', value: formatINR(totals.taxable) },
                { label: 'GST', value: formatINR(totals.tax) },
                { label: 'Debit note total', value: formatINR(totals.taxable + totals.tax), emphasis: true },
              ]}
            />
          </div>
        </Card>
        {tried && picked.length === 0 && (
          <Callout tone="warning" role="status">
            Give the quantity returned or the amount claimed on at least one line.
          </Callout>
        )}
        <ErrorBanner error={save.error} />
        <FormActions>
          <Link to="/bills/$id" params={{ id: bill.id }} className="inline-flex items-center px-3 text-sm font-medium text-slate-600 hover:text-slate-900">
            Cancel
          </Link>
          <Button type="submit" loading={save.isPending}>
            Save draft
          </Button>
        </FormActions>
      </form>
    </div>
  );
}

/** One debit note: lines and totals, the TDS note, workflow buttons and history. */
export function DebitNoteDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: debitNoteKey(id), queryFn: () => api<DebitNoteDetail>(`/api/debit-notes/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo="/debit-notes" backLabel="All debit notes" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <DebitNoteView n={q.data} />;
}

function DebitNoteView({ n }: { n: DebitNoteDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const office = me.role !== 'supervisor';
  const hasMoney = n.totalPaise !== undefined;
  const workflow = useWorkflowActions({
    docType: 'debit_note',
    doc: { ...n, amountPaise: n.totalPaise },
    onDone: () => void qc.invalidateQueries({ queryKey: billKey(n.billId) }),
    labels: { cancel: 'Cancel and reverse' },
  });
  const columns: Column<DebitNoteLineRow>[] = [
    { header: 'Item', cell: (l) => <span className="font-medium text-slate-900">{l.description}</span> },
    { header: 'Claim', cell: (l) => (l.qty ? `${formatQty(l.qty)} ${l.unit} returned` : 'Price claim') },
    ...(hasMoney
      ? [
          { header: 'Taxable', numeric: true, cell: (l: DebitNoteLineRow) => formatINR(l.taxablePaise ?? 0) },
          { header: 'GST', numeric: true, cell: (l: DebitNoteLineRow) => `${formatINR((l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0))} @ ${bpsLabel(l.gstBps)}` },
        ]
      : []),
  ];
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to="/debit-notes">All debit notes</BackLink>}
        title={n.docNo ? `Debit note ${n.docNo}` : 'Draft debit note'}
        badge={<StatusBadge status={n.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{n.partyName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(n.date)}</span>
          </>
        }
        actions={office ? workflow.buttons : undefined}
      />
      {office && workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          {n.tdsNote && <Callout tone="info">{n.tdsNote}</Callout>}
          <Card flush>
            <DetailList
              items={[
                { label: 'Supplier', icon: Truck, value: n.partyName },
                {
                  label: 'Bill',
                  icon: ReceiptIndianRupee,
                  value: (
                    <Link to="/bills/$id" params={{ id: n.billId }} className="hover:text-blue-700 hover:underline">
                      {n.billNo}
                    </Link>
                  ),
                  sub: n.billDocNo ?? undefined,
                },
                { label: 'Date', icon: CalendarDays, value: formatDate(n.date) },
                n.docNo && { label: 'Number', icon: Hash, value: n.docNo },
                n.supplierNoteNo && {
                  label: "Supplier's credit note",
                  icon: FileMinus,
                  value: n.supplierNoteNo,
                  sub: n.supplierNoteDate ? formatDate(n.supplierNoteDate) : undefined,
                },
                { label: 'Reason', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{n.reason}</span>, wide: true },
              ]}
            />
          </Card>
          {office && n.status === 'draft' && n.supplierNoteNeeded !== false && !(n.supplierNoteNo && n.supplierNoteDate) && <AddSupplierNote n={n} mayEdit={n.createdBy === me.id} />}
          <Card flush title="Lines">
            <DataTable bare label="Debit note lines" columns={columns} rows={n.lines} rowKey={(l) => l.id} />
            {hasMoney && (
              <div className="flex justify-end border-t border-slate-200 p-4 md:p-5">
                <TotalsPanel
                  label="Debit note totals"
                  rows={[
                    { label: 'Taxable value', value: formatINR(n.taxablePaise!) },
                    ...(n.interState
                      ? [{ label: 'IGST', value: formatINR(n.igstPaise!) }]
                      : [
                          { label: 'CGST', value: formatINR(n.cgstPaise!) },
                          { label: 'SGST', value: formatINR(n.sgstPaise!) },
                        ]),
                    { label: 'Debit note total', value: formatINR(n.totalPaise!), emphasis: true },
                  ]}
                />
              </div>
            )}
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <DocHistory history={n.history} created={{ at: n.createdAt, by: n.createdByName ?? null }} />
        </div>
      </div>
    </div>
  );
}

/** Pass 8, 1.3: the supplier's credit note number and date (GSTR-2B is matched by them). */
function SupplierNoteFields({ no, date, onNo, onDate }: { no: string; date: string; onNo: (v: string) => void; onDate: (v: string) => void }) {
  return (
    <>
      <Field label="Supplier's credit note no." hint="Needed before approval">
        <Input autoComplete="off" maxLength={40} value={no} onChange={(e) => onNo(e.target.value)} />
      </Field>
      <Field label="Supplier's credit note date">
        <Input type="date" value={date} max={todayIst()} onChange={(e) => onDate(e.target.value)} />
      </Field>
    </>
  );
}

/** A draft without the supplier's credit note: says it is needed, and its maker can add it. */
function AddSupplierNote({ n, mayEdit }: { n: DebitNoteDetail; mayEdit: boolean }) {
  const qc = useQueryClient();
  const [no, setNo] = useState(n.supplierNoteNo ?? '');
  const [date, setDate] = useState(n.supplierNoteDate ?? '');
  const save = useMutation({
    mutationFn: () => api<DebitNoteDetail>(`/api/debit-notes/${n.id}`, { method: 'PATCH', body: { supplierNoteNo: no.trim(), supplierNoteDate: date } }),
    onSuccess: (saved) => {
      qc.setQueryData(debitNoteKey(n.id), saved);
      void qc.invalidateQueries({ queryKey: LISTS_KEY });
    },
  });
  return (
    <Card title="Supplier's credit note" bodyClassName="space-y-4 p-4 md:p-5">
      <Callout tone="warning">
        <p className="recovery">{ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED}</p>
      </Callout>
      {mayEdit && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <SupplierNoteFields no={no} date={date} onNo={setNo} onDate={setDate} />
          </div>
          <ErrorBanner error={save.error} />
          <div className="flex justify-end">
            <Button variant="secondary" loading={save.isPending} disabled={!no.trim() || !date} onClick={() => save.mutate()}>
              Save credit note
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/** Debit notes, newest first. */
export function DebitNotesPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<DocStatus | ''>('');
  const list = useQuery({ queryKey: [...LISTS_KEY, {}], queryFn: () => api<DebitNoteSummary[]>('/api/debit-notes') });
  const rows = (list.data ?? []).filter((n) => !status || n.status === status);
  const columns: Column<DebitNoteSummary>[] = [
    { header: 'Date', cell: (n) => <span className="whitespace-nowrap tabular-nums">{formatDate(n.date)}</span>, width: '120px' },
    {
      header: 'Number',
      cell: (n) => (
        <Link to="/debit-notes/$id" params={{ id: n.id }} className="font-medium whitespace-nowrap text-slate-900 hover:text-blue-700 hover:underline">
          {n.docNo ?? 'Draft'}
        </Link>
      ),
    },
    { header: 'Supplier', cell: (n) => <span className="font-medium text-slate-900">{n.partyName}</span> },
    { header: 'Bill', hideOnSmall: true, cell: (n) => n.billNo },
    { header: 'Total', numeric: true, cell: (n) => <Money paise={n.totalPaise} className="font-medium" /> },
    { header: 'Status', cell: (n) => <StatusBadge status={n.status} /> },
  ];
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={BILLS_PATH}>All bills</BackLink>} title="Debit notes" description="Goods returned to suppliers and price claims, against approved bills. Make one from the bill." />
      <DocStatusTabs value={status} onChange={setStatus} rows={list.data} />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Debit notes"
        columns={columns}
        rows={rows}
        rowKey={(n) => n.id}
        loading={list.isPending}
        onRowClick={(n) => void navigate({ to: '/debit-notes/$id', params: { id: n.id } })}
        pageSize={25}
        empty={{ icon: FileMinus, title: 'No debit notes', description: 'Open an approved bill and choose Make debit note.' }}
        mobileCard={(n) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{n.partyName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {n.docNo ?? 'Draft'} · {formatDate(n.date)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Money paise={n.totalPaise} className="text-[15px] font-semibold text-slate-900" />
              <StatusBadge status={n.status} size="sm" />
            </div>
          </div>
        )}
      />
    </div>
  );
}

/** On the bill page: the notes against it and their posted total, and the way to make one. */
export function BillDebitNotes({ bill }: { bill: BillDetail }) {
  const notes = bill.debitNotes ?? [];
  if (notes.length === 0) return null;
  return (
    <section aria-label="Debit notes">
      <Card title={`Debit notes: ${formatINR(bill.debitNotesPaise ?? 0)}`} description="Approved notes lower what is owed to the supplier." bodyClassName="p-0">
        <ul className="divide-y divide-slate-100">
          {notes.map((n) => (
            <li key={n.id}>
              <Link to="/debit-notes/$id" params={{ id: n.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                <span className="min-w-0">
                  <span className="block font-medium text-slate-900 tabular-nums">{n.docNo ?? 'Draft debit note'}</span>
                  <span className="block truncate text-label text-slate-500">
                    {formatDate(n.date)} · {n.reason}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-sm font-medium text-slate-900 tabular-nums">{formatINR(n.totalPaise)}</span>
                  <StatusBadge status={n.status} size="sm" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** Whether this user may make a debit note against the bill. */
export const mayMakeDebitNote = (bill: BillDetail, role: Parameters<typeof can>[0]) => bill.status === 'posted' && bill.totalPaise !== undefined && can(role, 'bills.create');
