import { can, EXTRA_STATUS_LABEL, extraLinesShareText, extraShareText, gstOn, rupeesText, type ExtraLine, type ExtraStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, FileText, MessageCircle, Plus, Receipt, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Badge, Button, buttonClass, Card, Dialog, Field, formatIstDate, Input, Select, StatusBadge, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { whatsappHref } from '../../components/share';
import { draftsToLines, ExtraLinesEditor, ExtraLinesView, type LineDraft } from './ExtraLines';
import { SALES_ROOT, type BookingDetail, type BookingExtra } from './types';

/** Pass 12, 3.1: an extra with its lines by quantity (none for a lump sum); cost and margin for the owner and the manager. */
type Extra = BookingExtra & { lines?: ExtraLine[]; costPaise?: number | null; marginPaise?: number | null };

const TONE: Record<ExtraStatus, 'amber' | 'green' | 'slate'> = { proposed: 'amber', agreed: 'green', withdrawn: 'slate' };

/** The client's WhatsApp chat with the request for a yes; without a number WhatsApp asks who to send it to. */
export function extraWhatsAppHref(b: Pick<BookingDetail, 'client'>, e: Pick<Extra, 'description' | 'amountPaise' | 'lines'>): string {
  const base = { clientName: b.client.name, description: e.description, amountPaise: e.amountPaise };
  const text = e.lines?.length ? extraLinesShareText({ ...base, lines: e.lines }) : extraShareText(base);
  return whatsappHref(b.client.phone, text);
}

const liveDemand = (e: BookingExtra) => !!e.invoiceId && e.invoiceStatus !== 'cancelled';

type Modal = null | 'add' | { agree: BookingExtra } | { withdraw: BookingExtra } | { demand: BookingExtra };

/**
 * Pass 8, 2.1: extra work the client asks for after the agreement. The office adds it and sends it
 * to the client on WhatsApp; an owner or manager records the client's yes with the reply filed in
 * Documents; only then can the demand be raised, as a draft GST invoice like a stage demand.
 */
export function BookingExtras({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  // Pass 12, 3.1: lines by quantity on a works booking; the owner and the manager also see our cost.
  const works = b.quotation?.kind === 'works';
  const seesCost = me.role === 'owner' || me.role === 'manager';
  const withCost = works && seesCost && (b.extras ?? []).some((e) => (e as Extra).lines?.length);
  const costed = useQuery({
    queryKey: [...SALES_ROOT, 'extras', b.id],
    queryFn: () => api<{ extras: Extra[] }>(`/api/bookings/${b.id}/extras`),
    enabled: withCost,
  });
  // The agree dialog reads the same list for its plan question; when this card does not keep it
  // fresh, that copy must not stand in for the booking's own extras (a demand would not show).
  const extras: Extra[] = (b.extras ?? []).map((e) => (withCost ? costed.data?.extras?.find((x) => x.id === e.id) : undefined) ?? (e as Extra));
  const billing = (b as { billing?: { mode: string | null; finalAccountSigned?: boolean } | null }).billing;
  const byMeasurement = billing?.mode === 'measurement';
  // Re-review N-1: a signed final account by trade bills the job's lines, an extra's lines with them.
  const finalSigned = !!billing?.finalAccountSigned;
  const live = b.stage === 'booked';
  const canAdd = live && writable && can(me.role, 'bookings.manage');
  const canAgree = writable && can(me.role, 'bookings.approve');
  const canDemand = live && writable && can(me.role, 'bills.create');
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };
  // Pass 12, 3.6 and 3.11: a works job (converted as pre-booking) keeps its material list and its
  // completion note at any stage but cancelled.
  if (b.stage !== 'booked' && extras.length === 0 && !(works && b.stage !== 'cancelled')) return null;
  const agreed = b.extrasAgreedPaise ?? 0;

  return (
    <Card
      flush
      aria-label="Client extras"
      title="Client extras"
      description={agreed > 0 ? `Extras agreed ${rupeesText(agreed)}` : 'Work the client asks for after the agreement, priced before GST.'}
      actions={
        canAdd || works ? (
          <div className="flex flex-wrap gap-2">
            {/* Pass 12, 3.6: the job's material list, for the office. */}
            {works && (
              <Link to="/bookings/$id/material-list" params={{ id: b.id }} className={buttonClass({ size: 'sm', variant: 'secondary' })}>
                Material list
              </Link>
            )}
            {/* Pass 12, 3.11: the job's completion note. */}
            {works && b.stage !== 'cancelled' && can(me.role, 'handover.manage') && (
              <Link to="/bookings/$id/works-handover" params={{ id: b.id }} className={buttonClass({ size: 'sm', variant: 'secondary' })}>
                Hand over the job
              </Link>
            )}
            {canAdd && <Button size="sm" variant="secondary" icon={Plus} onClick={() => setModal('add')}>Add extra</Button>}
          </div>
        ) : undefined
      }
    >
      {extras.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No extras yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {extras.map((e) => (
            <li key={e.id} className="space-y-2 px-4 py-3 md:px-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">Extra {e.extraNo}: {e.description}</p>
                  <p className="text-label text-slate-500 tabular-nums">{rupeesText(e.amountPaise)}{(b.extraGstBps ?? b.gstBps) > 0 ? ` + GST ${rupeesText(gstOn(e.amountPaise, b.extraGstBps ?? b.gstBps).gstPaise)}` : ''}</p>
                  {e.status === 'agreed' && e.agreedAt && (
                    <p className="text-label text-emerald-700">
                      Client agreed on {formatIstDate(e.agreedAt)}{e.agreedNote ? `: ${e.agreedNote}` : ''}
                      {e.agreedDocumentId && <> · Reply filed in Documents{e.agreedDocumentTitle ? `: ${e.agreedDocumentTitle}` : ''}</>}
                    </p>
                  )}
                  {e.status === 'withdrawn' && e.withdrawnReason && <p className="text-label text-slate-500">Withdrawn: {e.withdrawnReason}</p>}
                  {!!e.lines?.length && <ExtraLinesView lines={e.lines} {...(seesCost && 'costPaise' in e ? { costPaise: e.costPaise, marginPaise: e.marginPaise } : {})} />}
                  {!!e.lines?.length && finalSigned && e.status === 'agreed' && !liveDemand(e) ? (
                    <p className="text-label text-slate-500">Billed with the job's lines on the final account.</p>
                  ) : (
                    !!e.lines?.length && byMeasurement && e.status === 'agreed' && <p className="text-label text-slate-500">Billed with the job's lines on a running bill, once measured.</p>
                  )}
                </div>
                <Badge tone={TONE[e.status]} dot size="sm">{EXTRA_STATUS_LABEL[e.status]}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {e.status === 'proposed' && (
                  <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={extraWhatsAppHref(b, e)} target="_blank" rel="noopener noreferrer">
                    <MessageCircle className="size-4" aria-hidden="true" />
                    Send to client on WhatsApp
                  </a>
                )}
                {e.status === 'proposed' && canAgree && !(finalSigned && e.lines?.length) && (
                  <Button size="sm" icon={CircleCheck} onClick={() => setModal({ agree: e })}>Client agreed</Button>
                )}
                {e.invoiceId && (
                  <Link to="/invoices/$id" params={{ id: e.invoiceId }} className="flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:underline">
                    <FileText className="size-4" aria-hidden="true" />
                    {e.invoiceNo ?? 'Draft invoice'}
                  </Link>
                )}
                {e.invoiceStatus && <StatusBadge status={e.invoiceStatus} size="sm" />}
                {e.status === 'agreed' && !liveDemand(e) && canDemand && !((byMeasurement || finalSigned) && e.lines?.length) && (
                  <Button size="sm" icon={Receipt} onClick={() => setModal({ demand: e })}>Raise demand</Button>
                )}
                {e.status !== 'withdrawn' && !liveDemand(e) && canAdd && !(finalSigned && e.status === 'agreed' && e.lines?.length) && (
                  <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setModal({ withdraw: e })}>Withdraw</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {modal === 'add' && <AddExtraDialog b={b} byQuantity={works} onClose={() => setModal(null)} onDone={() => done('Extra added. Send it to the client for a yes.')} />}
      {modal && typeof modal === 'object' && 'agree' in modal && <AgreeDialog b={b} e={modal.agree} onClose={() => setModal(null)} onDone={() => done('Client agreement recorded')} />}
      {modal && typeof modal === 'object' && 'withdraw' in modal && <WithdrawDialog e={modal.withdraw} onClose={() => setModal(null)} onDone={() => done('Extra withdrawn')} />}
      {modal && typeof modal === 'object' && 'demand' in modal && <DemandDialog b={b} e={modal.demand} onClose={() => setModal(null)} onDone={() => done('Demand raised as a draft invoice')} />}
    </Card>
  );
}

/**
 * The extra form. Pass 9, 2.5: a client choice over its allowance opens it filled in (`from`), and
 * the saved extra is linked to that choice.
 */
export function AddExtraDialog({
  b,
  from,
  byQuantity = false,
  onClose,
  onDone,
}: {
  b: BookingDetail;
  from?: { description: string; amountPaise: number; choiceId: string };
  /** Pass 12, 3.1: a works booking offers lines by quantity (the default) or a lump sum. */
  byQuantity?: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [description, setDescription] = useState(from?.description ?? '');
  const [amount, setAmount] = useState<number | null>(from?.amountPaise ?? null);
  const [mode, setMode] = useState<'lines' | 'lump'>(byQuantity && !from ? 'lines' : 'lump');
  const [drafts, setDrafts] = useState<LineDraft[]>([]);
  const lines = mode === 'lines' ? draftsToLines(drafts) : null;
  const ok = description.trim().length >= 3 && (mode === 'lines' ? !!lines : !!amount && amount > 0);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${b.id}/extras`, {
        method: 'POST',
        body: { description: description.trim(), ...(mode === 'lines' ? { lines } : { amountPaise: amount }), ...(from ? { choiceId: from.choiceId } : {}) },
      }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title="Add an extra"
      description={`Priced before GST (${(b.extraGstBps ?? b.gstBps) / 100}% is added on the demand). The client agrees before any demand.`}
      size={mode === 'lines' ? 'lg' : undefined}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>Add extra</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="What is the extra work?" hint="e.g. Puja room in teak, parapet raised to 4 ft">
          <Input aria-label="What is the extra work?" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {byQuantity && !from && (
          <div role="radiogroup" aria-label="How is the extra priced?" className="flex flex-wrap gap-2">
            <Button size="sm" role="radio" aria-checked={mode === 'lines'} variant={mode === 'lines' ? 'primary' : 'secondary'} onClick={() => setMode('lines')}>By quantity</Button>
            <Button size="sm" role="radio" aria-checked={mode === 'lump'} variant={mode === 'lump' ? 'primary' : 'secondary'} onClick={() => setMode('lump')}>Lump sum</Button>
          </div>
        )}
        {mode === 'lines' ? (
          <ExtraLinesEditor bookingId={b.id} drafts={drafts} onChange={setDrafts} />
        ) : (
          <Field label="Amount before GST">
            <MoneyInput aria-label="Amount before GST" value={amount} onChange={setAmount} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

interface ClientDoc { id: string; title: string; partyId: string | null; category: string }

function AgreeDialog({ b, e, onClose, onDone }: { b: BookingDetail; e: BookingExtra; onClose: () => void; onDone: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState('');
  // A screenshot already filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const docs = useQuery({
    queryKey: ['dms-client-docs', b.client.id],
    queryFn: () => api<ClientDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'client', partyId: b.client.id })}`),
  });
  // Pass 12, 3.2: on a project with a RERA number, whether the extra changes the sanctioned plan, and its two papers.
  const info = useQuery({ queryKey: [...SALES_ROOT, 'extras', b.id], queryFn: () => api<{ asksPlanChange?: boolean }>(`/api/bookings/${b.id}/extras`) });
  const asks = !!info.data?.asksPlanChange;
  const [planChange, setPlanChange] = useState<boolean | null>(null);
  const [consent, setConsent] = useState('');
  const [architect, setArchitect] = useState('');
  const projectDocs = useQuery({
    queryKey: ['dms-project-docs', b.projectId],
    queryFn: () => api<ClientDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'project', projectId: b.projectId })}`),
    enabled: asks && planChange === true,
  });
  const papers = [...(docs.data ?? []).filter((d) => d.partyId === b.client.id), ...(projectDocs.data ?? [])];
  const ok = note.trim().length >= 5 && (!!file || !!existing) && (!asks || planChange !== null);
  const save = useMutation({
    mutationFn: async () => {
      let documentId = existing;
      if (!documentId && file) {
        if (filed?.file === file) documentId = filed.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Client reply: extra ${e.extraNo} of ${b.bookingNo}`, category: 'client', partyId: b.client.id, folder: 'Extras' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          documentId = doc.id;
        }
      }
      const plan = asks ? { planChange, ...(planChange ? { consentDocumentId: consent || null, architectNoteDocumentId: architect || null } : {}) } : {};
      return api(`/api/booking-extras/${e.id}/agree`, { method: 'POST', body: { note: note.trim(), documentId, ...plan } });
    },
    onSuccess: onDone,
  });
  const choices = (docs.data ?? []).filter((d) => d.partyId === b.client.id);
  return (
    <Dialog
      title={`Did the client agree to extra ${e.extraNo}?`}
      description={`${e.description}, ${rupeesText(e.amountPaise)} + GST. File the client's WhatsApp reply so the yes is on record.`}
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={CircleCheck} loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>Record agreement</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="How did the client agree?" hint="At least 5 characters, e.g. Replied YES on WhatsApp on 21 Dec">
          <Textarea aria-label="How did the client agree?" rows={2} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} />
        </Field>
        <Field label="Screenshot of the client's reply" hint="It is filed in Documents under the client.">
          <Input
            aria-label="Screenshot of the client's reply"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={!!existing}
            onChange={(ev) => setFile(ev.target.files?.[0] ?? null)}
          />
        </Field>
        {choices.length > 0 && (
          <Field label="Or choose a reply already in Documents">
            <Select aria-label="Or choose a reply already in Documents" value={existing} onChange={(ev) => setExisting(ev.target.value)}>
              <option value="">None</option>
              {choices.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </Select>
          </Field>
        )}
        {asks && (
          <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
            <legend className="px-1 text-sm font-medium text-slate-900">Does this change the sanctioned plan or specification?</legend>
            <div role="radiogroup" aria-label="Does this change the sanctioned plan or specification?" className="flex gap-2">
              <Button size="sm" role="radio" aria-checked={planChange === true} variant={planChange === true ? 'primary' : 'secondary'} onClick={() => setPlanChange(true)}>Yes</Button>
              <Button size="sm" role="radio" aria-checked={planChange === false} variant={planChange === false ? 'primary' : 'secondary'} onClick={() => setPlanChange(false)}>No</Button>
            </div>
            {planChange && (
              <>
                <Field label="Allottee's signed consent" hint="Filed in Documents under the client or this site.">
                  <Select aria-label="Allottee's signed consent" value={consent} onChange={(ev) => setConsent(ev.target.value)}>
                    <option value="">Not filed yet</option>
                    {papers.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                  </Select>
                </Field>
                <Field label="Architect's or engineer's note" hint="Filed in Documents under the client or this site.">
                  <Select aria-label="Architect's or engineer's note" value={architect} onChange={(ev) => setArchitect(ev.target.value)}>
                    <option value="">Not filed yet</option>
                    {papers.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                  </Select>
                </Field>
                <p className="text-label text-slate-500">Section 14(2) of RERA: RERA consultant to confirm.</p>
              </>
            )}
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}

function WithdrawDialog({ e, onClose, onDone }: { e: BookingExtra; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/booking-extras/${e.id}/withdraw`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title={`Withdraw extra ${e.extraNo}?`}
      description={`${e.description}. It stays on record as withdrawn and is never demanded.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Keep it</Button><Button variant="danger" loading={save.isPending} disabled={reason.trim().length < 5} onClick={() => save.mutate()}>Withdraw extra</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Why?" hint="At least 5 characters">
          <Textarea aria-label="Why?" rows={2} maxLength={300} value={reason} onChange={(ev) => setReason(ev.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function DemandDialog({ b, e, onClose, onDone }: { b: BookingDetail; e: BookingExtra; onClose: () => void; onDone: () => Promise<void> }) {
  const [date, setDate] = useState(todayIst());
  const [due, setDue] = useState('');
  const bad = due && due < date ? 'The due date cannot be before the demand' : null;
  const save = useMutation({ mutationFn: () => api(`/api/booking-extras/${e.id}/demand`, { method: 'POST', body: { invoiceDate: date, dueDate: due || null } }), onSuccess: onDone });
  return (
    <Dialog
      title={`Raise the demand for extra ${e.extraNo}`}
      description={`A draft tax invoice for ${rupeesText(e.amountPaise)} + GST ${rupeesText(gstOn(e.amountPaise, b.extraGstBps ?? b.gstBps).gstPaise)} goes to the invoice approvals.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!date || !!bad} onClick={() => save.mutate()}>Create demand</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Demand date"><Input type="date" value={date} min={b.agreementDate ?? b.bookingDate} onChange={(ev) => setDate(ev.target.value)} /></Field>
          <Field label="Payment due by" hint="Optional" error={bad ?? undefined}><Input type="date" value={due} min={date} onChange={(ev) => setDue(ev.target.value)} /></Field>
        </div>
      </div>
    </Dialog>
  );
}

