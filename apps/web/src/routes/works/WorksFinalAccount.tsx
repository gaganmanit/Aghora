import { can, formatINR, qtyToMilli, TRADE_LABEL, TRADE_UNIT_LABEL, worksByTrade } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, ClipboardCheck, Pencil, Printer, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Badge, Button, buttonClass, Card, Dialog, Field, formatDate, formatIstDate, Input, Select, Textarea, toast } from '../../components/ui';
import { useRequestId } from '../../components/useRequestId';
import { todayIst } from '../../workflow';
import { SALES_ROOT, type BookingDetail } from '../sales/types';
import { qtyUnitText } from './parts';
import type { WorksFinalAccountData, WorksFinalFigures, WorksFinalLine, WorksOldInvoice } from './billTypes';

/**
 * Pass 12, 2.4: the final account by trade of a works booking. Each job line at its final quantity
 * (the verified measured total up to the agreed one, lowered line by line where agreed), grouped by
 * trade; extras and credits; GST; what was billed and received; and the balance. Signing raises the
 * final bill or the credit notes as drafts, for their own approvals. Lines are cards at every width.
 */
export const worksFinalAccountKey = (bookingId: string) => [...SALES_ROOT, 'works-final-account', bookingId] as const;
export const useWorksFinalAccount = (bookingId: string) =>
  useQuery({ queryKey: worksFinalAccountKey(bookingId), queryFn: () => api<WorksFinalAccountData>(`/api/bookings/${bookingId}/works-final-account`), retry: false });

const STATUS_LABEL: Record<string, string> = { draft: 'draft', submitted: 'in approval', verified: 'in approval', posted: 'approved', cancelled: 'cancelled' };

/** The figures under the lines, as the card and the print show them. */
export function worksFinalRows(f: WorksFinalFigures): { label: string; value: string; strong?: boolean; sub?: string }[] {
  return [
    { label: 'Work at final quantities', value: formatINR(f.linesValuePaise) },
    ...(f.extrasPaise ? [{ label: 'Agreed extras', value: formatINR(f.extrasPaise) }] : []),
    ...(f.creditsPaise ? [{ label: 'Agreed credits', value: `− ${formatINR(f.creditsPaise)}` }] : []),
    { label: 'Value before GST', value: formatINR(f.beforeGstPaise), strong: true },
    { label: `GST ${f.gstBps / 100}%`, value: formatINR(f.gstPaise) },
    ...(f.roundOffPaise ? [{ label: 'Rounding on the invoices', value: `${f.roundOffPaise < 0 ? '− ' : ''}${formatINR(Math.abs(f.roundOffPaise))}`, sub: 'Each invoice is rounded to the rupee' }] : []),
    { label: 'Total', value: formatINR(f.totalPaise), strong: true },
    { label: 'Billed before GST', value: formatINR(f.billedTaxablePaise), sub: `${formatINR(f.billedPaise)} with GST, less credit notes` },
    {
      label: 'Received',
      value: formatINR(f.receivedPaise),
      sub: [f.receivedBeforeErpPaise ? `${formatINR(f.receivedBeforeErpPaise)} before the ERP${f.beforeErpOpeningNo ? ` (opening ${f.beforeErpOpeningNo})` : ''}` : '', f.tdsPaise ? `of which TDS deducted by the client ${formatINR(f.tdsPaise)}` : ''].filter(Boolean).join('; ') || undefined,
    },
    { label: f.balancePaise < 0 ? 'Refund due' : 'Balance', value: formatINR(Math.abs(f.balancePaise)), strong: true },
  ];
}

const extrasText = (extras: NonNullable<WorksFinalAccountData['extrasToDemand']>) =>
  extras.length === 1 ? `extra ${extras[0]!.extraNo}` : `extras ${extras.slice(0, -1).map((e) => e.extraNo).join(', ')} and ${extras[extras.length - 1]!.extraNo}`;

/** What signing would raise, or has raised, in one sentence. */
function toBillText(f: WorksFinalFigures, signed: boolean, extras: WorksFinalAccountData['extrasToDemand'] = []): string | null {
  if (signed || f.toBillPaise === 0) return null;
  const demands = extras.length ? ` Agreed ${extrasText(extras)} ${extras.length === 1 ? 'is' : 'are'} not demanded yet: signing demands ${extras.length === 1 ? 'it' : 'each'} as a draft too.` : '';
  return f.toBillPaise > 0
    ? `${formatINR(f.toBillPaise)} of work is not billed yet, before GST. Signing raises a final bill for it as a draft.${demands}`
    : `${formatINR(-f.toBillPaise)} was billed above the final measurement, before GST. Signing raises credit notes for it as drafts.${demands}`;
}

const Figure = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div className="flex items-baseline justify-between gap-3 sm:block">
    <dt className="text-label text-slate-500">{label}</dt>
    <dd className={strong ? 'font-semibold text-slate-900 tabular-nums' : 'text-slate-800 tabular-nums'}>{value}</dd>
  </div>
);

function LineCard({ l }: { l: WorksFinalLine }) {
  const lowered = qtyToMilli(l.finalQty) < qtyToMilli(l.measuredQty);
  return (
    <li className="py-2.5">
      <p className="font-medium text-slate-900">
        <span className="text-slate-500">Line {l.lineNo} · </span>
        {l.description}
      </p>
      <dl className="mt-1.5 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-6">
        <Figure label="Agreed" value={qtyUnitText(l.agreedQty, l.unit)} />
        <Figure label="Measured" value={qtyUnitText(l.measuredQty, l.unit)} />
        <Figure label="Final" value={qtyUnitText(l.finalQty, l.unit)} strong />
        <Figure label="Billed" value={qtyUnitText(l.billedQty, l.unit)} />
        <Figure label="Rate" value={`${formatINR(l.ratePaise)} per ${TRADE_UNIT_LABEL[l.unit]}`} />
        <Figure label="Amount" value={formatINR(l.amountPaise)} strong />
      </dl>
      {(l.note || lowered) && <p className="mt-1 text-label text-slate-500">{l.note ?? 'Lowered from the measured quantity'}</p>}
    </li>
  );
}

type Modal = null | 'edit' | 'sign' | 'reopen' | 'check';

/** Pass 13 T-1: "Invoice B-7 of 1 Nov 2026", or "Invoice with no number". */
const oldInvoiceName = (r: WorksOldInvoice) => `Invoice ${r.docNo ?? 'with no number'}${r.docDate ? ` of ${formatDate(r.docDate)}` : ''}`;

/** Pass 13 T-1: where one old invoice stands, in a sentence. */
function oldInvoiceState(r: WorksOldInvoice): string {
  if (r.checked) return `Checked by ${r.checked.byName} on ${formatIstDate(r.checked.at)}: "${r.checked.reason}". Signing does not wait for it.`;
  if (!r.openingPosted) return 'The opening is not approved yet: correct this row there before signing, as a stage demanded before the ERP or on its own site.';
  return 'Not checked yet: the owner checks it before the account is signed.';
}

/**
 * Pass 13 T-1: old invoices of the client in the opening's dues, on this job's site, from an opening
 * that starts on or after the booking date. The final account cannot count them as billed, so signing
 * waits until each is corrected in the opening (not approved yet) or checked once by the owner.
 */
function OldInvoices({ rows, canCheck, onCheck }: { rows: WorksOldInvoice[]; canCheck: boolean; onCheck: () => void }) {
  const one = rows.length === 1;
  const waiting = rows.some((r) => !r.checked);
  return (
    <section aria-label="Old invoices from before the ERP" className={`space-y-2 rounded-md p-3 text-sm ${waiting ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
      <h3 className="font-semibold">Old invoices from before the ERP</h3>
      <p>
        {one
          ? 'This job was booked before the opening date, and the opening holds an old invoice of this client for this site. The final account cannot tell what work it billed, so it does not count it as billed.'
          : 'This job was booked before the opening date, and the opening holds old invoices of this client for this site. The final account cannot tell what work they billed, so it does not count them as billed.'}
      </p>
      <ul className="list-disc space-y-1 pl-5">
        {rows.map((r) => (
          <li key={r.openingRowId}>{`${oldInvoiceName(r)}: ${formatINR(r.amountPaise)} still due when the ERP started. ${oldInvoiceState(r)}`}</li>
        ))}
      </ul>
      {canCheck && <Button size="sm" variant="secondary" icon={ClipboardCheck} onClick={onCheck}>Check old invoices</Button>}
    </section>
  );
}

export function WorksFinalAccount({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  const q = useWorksFinalAccount(b.id);
  const fa = q.data;
  const signed = fa?.status === 'signed';
  const f = fa ? (fa.snapshot ?? fa.current) : null;
  const canEdit = writable && !!fa && !signed && can(me.role, 'bookings.manage');
  const canSign = writable && !!fa && !signed && can(me.role, 'bookings.approve');
  const canReopen = writable && signed && me.role === 'owner';
  const oldInvoices = fa?.oldInvoices ?? [];
  const toCheck = oldInvoices.filter((r) => r.openingPosted && !r.checked);
  const canCheck = writable && !!fa && !signed && me.role === 'owner' && toCheck.length > 0;
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };
  const due = f ? toBillText(f, signed, fa?.extrasToDemand) : null;
  return (
    <Card
      aria-label="Final account by trade"
      title="Final account by trade"
      description="At the end of the job: each line at its final quantity, with extras, credits and GST, against what is billed and received."
      actions={
        <div className="flex flex-wrap gap-2">
          {canEdit && <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setModal('edit')}>Edit final quantities</Button>}
          {canSign && <Button size="sm" icon={CircleCheck} onClick={() => setModal('sign')}>Mark signed</Button>}
          {canReopen && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setModal('reopen')}>Reopen</Button>}
          {fa && (
            <Link to="/bookings/$id/works-final-account/print" params={{ id: b.id }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <Printer className="size-4" aria-hidden="true" />
              Print
            </Link>
          )}
        </div>
      }
    >
      {q.error && (
        <p className="text-sm text-slate-500">
          The final account could not be loaded.{' '}
          <button type="button" className="font-medium text-blue-700 hover:underline" onClick={() => void q.refetch()}>Try again</button>
        </p>
      )}
      {fa && f && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={signed ? 'green' : 'amber'} dot size="sm">{signed ? `Signed on ${formatDate(fa.signedOn!)}` : 'Draft'}</Badge>
            {fa.settled && <Badge tone="green" size="sm">Settled</Badge>}
          </div>
          {worksByTrade(f.lines).map((g) => (
            <section key={g.trade} className="border-t border-slate-100 pt-2">
              <h3 className="flex items-baseline justify-between text-sm font-semibold text-slate-800">
                <span>{TRADE_LABEL[g.trade]}</span>
                <span className="tabular-nums">{formatINR(g.subtotalPaise)}</span>
              </h3>
              <ul aria-label={TRADE_LABEL[g.trade]} className="divide-y divide-slate-100">
                {g.lines.map((l) => <LineCard key={l.jobLineId} l={l} />)}
              </ul>
            </section>
          ))}
          <dl className="divide-y divide-slate-100 border-t border-slate-200 text-sm">
            {worksFinalRows(f).map((r) => (
              <div key={r.label} className="py-1.5">
                <div className={`flex items-baseline justify-between gap-3 ${r.strong ? 'font-semibold' : ''}`}>
                  <dt>{r.label}</dt>
                  <dd className="tabular-nums">{r.value}</dd>
                </div>
                {r.sub && <p className="text-right text-label text-slate-500">{r.sub}</p>}
              </div>
            ))}
          </dl>
          {due && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{due}</p>}
          {oldInvoices.length > 0 && <OldInvoices rows={oldInvoices} canCheck={canCheck} onCheck={() => setModal('check')} />}
          {fa.finalBill && (
            <p className="text-sm text-slate-700">
              Final bill: {formatINR(fa.finalBill.invoiceTotalPaise)} with GST, {STATUS_LABEL[fa.finalBill.invoiceStatus]}.{' '}
              <Link to="/invoices/$id" params={{ id: fa.finalBill.salesInvoiceId }} className="font-medium text-blue-700 hover:underline">Open the invoice</Link>
            </p>
          )}
          {(fa.extraDemands ?? []).length > 0 && (
            <ul aria-label="Extras demanded on signing" className="space-y-1 text-sm text-slate-700">
              {fa.extraDemands!.map((d) => (
                <li key={d.invoiceId}>
                  {`Extra ${d.extraNo} (${d.description}): ${formatINR(d.totalPaise)} with GST, ${STATUS_LABEL[d.invoiceStatus]}. `}
                  <Link to="/invoices/$id" params={{ id: d.invoiceId }} className="font-medium text-blue-700 hover:underline">Open the invoice</Link>
                </li>
              ))}
            </ul>
          )}
          {fa.creditNotes.length > 0 && (
            <ul aria-label="Credit notes from this final account" className="space-y-1 text-sm text-slate-700">
              {fa.creditNotes.map((n) => (
                <li key={n.id}>{`Credit note${n.docNo ? ` ${n.docNo}` : ''} on invoice ${n.invoiceNo ?? 'not numbered'}: ${formatINR(n.totalPaise)}, ${STATUS_LABEL[n.status]}`}</li>
              ))}
            </ul>
          )}
          {signed && fa.snapshot && fa.current.receivedPaise !== fa.snapshot.receivedPaise && (
            <p className="text-label text-slate-500">Received since signing: {formatINR(fa.current.receivedPaise - fa.snapshot.receivedPaise)}. The signed figures do not change.</p>
          )}
          <p className="text-label text-slate-500">{f.gstNote}</p>
        </div>
      )}
      {modal === 'edit' && fa && <EditDialog bookingId={b.id} fa={fa} onClose={() => setModal(null)} onDone={() => done('Final quantities saved')} />}
      {modal === 'sign' && fa && <SignDialog b={b} fa={fa} onClose={() => setModal(null)} onDone={() => done('Final account signed')} />}
      {modal === 'reopen' && <ReopenDialog bookingId={b.id} onClose={() => setModal(null)} onDone={() => done('Final account reopened')} />}
      {modal === 'check' && <CheckOldInvoicesDialog bookingId={b.id} rows={toCheck} onClose={() => setModal(null)} onDone={() => done('Old invoices checked')} />}
    </Card>
  );
}

function EditDialog({ bookingId, fa, onClose, onDone }: { bookingId: string; fa: WorksFinalAccountData; onClose: () => void; onDone: () => Promise<void> }) {
  const [rows, setRows] = useState(() => fa.lines.map((l) => ({ id: l.jobLineId, qty: String(Number(l.finalQty)), note: l.note ?? '' })));
  const [note, setNote] = useState(fa.note ?? '');
  const good = rows.every((r) => /^\d{1,11}(\.\d{1,3})?$/.test(r.qty.trim()));
  const save = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${bookingId}/works-final-account`, {
        method: 'PUT',
        body: { lines: rows.map((r) => ({ jobLineId: r.id, finalQty: r.qty.trim(), note: r.note.trim() || null })), note: note.trim() || null, ...(fa.updatedAt ? { expectedUpdatedAt: fa.updatedAt } : {}) },
      }),
    onSuccess: onDone,
  });
  const set = (id: string, patch: Partial<{ qty: string; note: string }>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  return (
    <Dialog
      title="Final quantities"
      description="Each line starts at what was measured and verified, up to the agreed quantity. Lower a line where both sides agree; more than agreed needs an extra first."
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!good} onClick={() => save.mutate()}>Save</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        {fa.lines.map((l) => {
          const r = rows.find((x) => x.id === l.jobLineId)!;
          return (
            <div key={l.jobLineId} className="rounded-md border border-slate-200 p-2.5">
              <p className="text-sm font-medium text-slate-900">Line {l.lineNo} · {l.description}</p>
              <p className="text-label text-slate-500">Agreed {qtyUnitText(l.agreedQty, l.unit)}, measured {qtyUnitText(l.measuredQty, l.unit)}</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_1fr]">
                <Field label={`Final (${TRADE_UNIT_LABEL[l.unit]})`}>
                  <Input aria-label={`Line ${l.lineNo} final quantity`} inputMode="decimal" className="text-right tabular-nums" value={r.qty} onChange={(e) => set(l.jobLineId, { qty: e.target.value })} />
                </Field>
                <Field label="Why, if lowered">
                  <Input aria-label={`Line ${l.lineNo} note`} maxLength={300} value={r.note} onChange={(e) => set(l.jobLineId, { note: e.target.value })} />
                </Field>
              </div>
            </div>
          );
        })}
        <Field label="Note on the account">
          <Textarea aria-label="Note on the account" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

interface FiledDoc { id: string; title: string; partyId: string | null; projectId: string | null }

function SignDialog({ b, fa, onClose, onDone }: { b: BookingDetail; fa: WorksFinalAccountData; onClose: () => void; onDone: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState('');
  const [signedOn, setSignedOn] = useState(todayIst());
  // A scan already filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const docs = useQuery({
    queryKey: ['dms-project-docs', b.project.id],
    queryFn: () => api<FiledDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'project', projectId: b.project.id })}`),
  });
  const save = useMutation({
    mutationFn: async () => {
      let signedDocumentId = existing;
      if (!signedDocumentId && file) {
        if (filed?.file === file) signedDocumentId = filed.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Final account by trade signed: ${b.bookingNo}`, category: 'project', projectId: b.project.id, folder: 'Final account' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          signedDocumentId = doc.id;
        }
      }
      return api(`/api/bookings/${b.id}/works-final-account/sign`, { method: 'POST', body: { signedDocumentId: signedDocumentId || null, signedOn } });
    },
    onSuccess: onDone,
  });
  const choices = (docs.data ?? []).filter((d) => d.projectId === b.project.id);
  const raises = fa.current.toBillPaise > 0 ? 'a final bill' : fa.current.toBillPaise < 0 ? 'credit notes' : null;
  // Review I-2: an agreed lump-sum extra not yet demanded is demanded on signing.
  const what = [raises, (fa.extrasToDemand ?? []).length ? 'the demands for agreed extras' : null].filter(Boolean).join(' and ') || null;
  return (
    <Dialog
      title="Did both sides sign the final account by trade?"
      description={`File the signed paper. Its figures are then fixed${what ? `, and ${what} go to approval as drafts` : ''}.`}
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={CircleCheck} loading={save.isPending} onClick={() => save.mutate()}>Mark signed</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Signed on"><Input aria-label="Signed on" type="date" value={signedOn} max={todayIst()} onChange={(e) => setSignedOn(e.target.value)} /></Field>
        <Field label="Scan of the signed final account" hint="It is filed in Documents under the project.">
          <Input aria-label="Scan of the signed final account" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={!!existing} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {choices.length > 0 && (
          <Field label="Or choose one already in Documents">
            <Select aria-label="Or choose one already in Documents" value={existing} onChange={(e) => setExisting(e.target.value)}>
              <option value="">None</option>
              {choices.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function ReopenDialog({ bookingId, onClose, onDone }: { bookingId: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/bookings/${bookingId}/works-final-account/reopen`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title="Reopen the signed final account?"
      description="Its final bill or credit notes, still drafts, are discarded. The signed figures are kept in the audit log."
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Keep it signed</Button><Button variant="danger" loading={save.isPending} disabled={reason.trim().length < 5} onClick={() => save.mutate()}>Reopen</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Why?" hint="At least 5 characters">
          <Textarea aria-label="Why?" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Pass 13 T-1: the owner checks the old invoices once for this job, with a reason that is recorded with his name. */
function CheckOldInvoicesDialog({ bookingId, rows, onClose, onDone }: { bookingId: string; rows: WorksOldInvoice[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const openingRowIds = rows.map((r) => r.openingRowId);
  const requestId = useRequestId({ openingRowIds, reason: reason.trim() });
  const save = useMutation({
    mutationFn: () => api(`/api/bookings/${bookingId}/works-final-account/old-invoices/check`, { method: 'POST', body: { openingRowIds, reason: reason.trim(), requestId } }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title="Check the old invoices"
      description="Say why signing this final account does not bill the work of these invoices again, for example that they were for other work. It is recorded with your name, once for this job."
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={ClipboardCheck} loading={save.isPending} disabled={reason.trim().length < 5} onClick={() => save.mutate()}>Record the check</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          {rows.map((r) => <li key={r.openingRowId}>{`${oldInvoiceName(r)}, ${formatINR(r.amountPaise)}`}</li>)}
        </ul>
        <Field label="Why does signing not bill this work again?" hint="At least 5 characters">
          <Textarea aria-label="Why does signing not bill this work again?" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
