import { can, CREDIT_NOTE_GST_NOTE, creditShareText, gstOn, rupeesText } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, FilePlus2, FileText, MessageCircle, Plus, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { whatsappHref } from '../../components/share';
import { Badge, Button, buttonClass, Card, Dialog, Field, formatIstDate, Input, Select, StatusBadge, Textarea, toast } from '../../components/ui';
import { SALES_ROOT, type BookingCredit, type BookingDetail } from './types';

const STATE_LABEL: Record<BookingCredit['state'], string> = {
  proposed: 'Waiting for the client',
  waiting: 'Agreed, comes off the last demand',
  on_demand: 'Taken off the last demand',
  credit_note: 'Given by a credit note',
  withdrawn: 'Withdrawn',
};
/**
 * The state as the office reads it. Once a works final account is signed no stage is demanded, so a
 * waiting credit is either taken off by the signed account, or (Pass 13 T-2) agreed after signing and
 * waiting for its own credit note, made again after a discarded one.
 */
function stateLabel(c: BookingCredit, finalSigned: boolean): string {
  if (c.state === 'waiting' && finalSigned && c.countedBySignedAccount === false) return 'Agreed, needs its credit note';
  if (c.state === 'waiting' && finalSigned && c.countedBySignedAccount) return 'Taken off by the final account';
  return STATE_LABEL[c.state];
}
const TONE: Record<BookingCredit['state'], 'amber' | 'green' | 'slate' | 'blue'> = { proposed: 'amber', waiting: 'blue', on_demand: 'green', credit_note: 'green', withdrawn: 'slate' };

/** The client's WhatsApp chat with the request to sign the change. */
export function creditWhatsAppHref(b: Pick<BookingDetail, 'client'>, c: Pick<BookingCredit, 'creditNo' | 'description' | 'amountPaise'>): string {
  return whatsappHref(b.client.phone, creditShareText({ clientName: b.client.name, creditNo: c.creditNo, description: c.description, amountPaise: c.amountPaise }));
}

type Modal = null | 'add' | { agree: BookingCredit } | { withdraw: BookingCredit };

/**
 * Pass 10, 2.2: credits the client earns for work left out or downgraded. The office proposes one
 * and sends it on WhatsApp; an owner or manager marks it agreed with the client's signed change
 * filed in Documents. Before the last demand it comes off that demand; after it, a credit note is
 * drafted for the owner's approval.
 */
export function BookingCredits({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  const credits = b.credits ?? [];
  const live = b.stage === 'booked';
  const canAdd = live && writable && can(me.role, 'crm.manage');
  const canAgree = live && writable && can(me.role, 'bookings.approve');
  // Re-review N-1: a signed final account by trade counts the credits agreed when it was signed, so
  // none of those is withdrawn. Pass 13 T-2: one agreed after signing it does not count can be.
  const finalSigned = !!(b as { billing?: { finalAccountSigned?: boolean } | null }).billing?.finalAccountSigned;
  const fixedBySignature = (c: BookingCredit) => c.countedBySignedAccount ?? finalSigned;
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };
  // Review M-5: the credit note of a credit whose earlier note was cancelled after the last demand.
  const noteAgain = useMutation({
    mutationFn: (c: BookingCredit) => api(`/api/booking-credits/${c.id}/credit-note`, { method: 'POST', body: {} }),
    onSuccess: () => done('Credit note drafted again for approval'),
  });
  if (!b.credits || (b.stage !== 'booked' && credits.length === 0)) return null;
  const agreed = b.money.creditsAgreedPaise ?? 0;
  return (
    <Card
      flush
      aria-label="Agreed credits"
      title="Agreed credits"
      description={agreed > 0 ? `Credits agreed ${rupeesText(agreed)} + GST. ${CREDIT_NOTE_GST_NOTE}` : `Work left out or downgraded, credited before GST. ${CREDIT_NOTE_GST_NOTE}`}
      actions={canAdd ? <Button size="sm" variant="secondary" icon={Plus} onClick={() => setModal('add')}>Add credit</Button> : undefined}
    >
      {noteAgain.error ? (
        <div className="px-4 pt-3 md:px-5">
          <ErrorBanner error={noteAgain.error} />
        </div>
      ) : null}
      {credits.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No credits yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {credits.map((c) => (
            <li key={c.id} className="space-y-2 px-4 py-3 md:px-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">CR-{c.creditNo}: {c.description}</p>
                  <p className="text-label text-slate-500 tabular-nums">
                    {rupeesText(c.amountPaise)}
                    {b.gstBps > 0 ? ` + GST ${rupeesText(gstOn(c.amountPaise, b.gstBps).gstPaise)}` : ''}
                  </p>
                  {c.agreedAt && c.status === 'agreed' && (
                    <p className="text-label text-emerald-700">
                      Client agreed on {formatIstDate(c.agreedAt)}
                      {c.agreedDocumentTitle ? ` · Signed change: ${c.agreedDocumentTitle}` : ''}
                    </p>
                  )}
                  {c.state === 'on_demand' && c.stageName && <p className="text-label text-slate-500">Taken off the {c.stageName} demand</p>}
                  {c.status === 'withdrawn' && c.withdrawnReason && <p className="text-label text-slate-500">Withdrawn: {c.withdrawnReason}</p>}
                  {c.state === 'waiting' && finalSigned && c.countedBySignedAccount === false && (
                    <p className="text-label text-amber-800">Agreed after the final account by trade was signed, so its own credit note gives it. That note was discarded: make it again, or withdraw the credit.</p>
                  )}
                </div>
                <Badge tone={TONE[c.state]} dot size="sm">{stateLabel(c, finalSigned)}</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {c.status === 'proposed' && (
                  <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={creditWhatsAppHref(b, c)} target="_blank" rel="noopener noreferrer">
                    <MessageCircle className="size-4" aria-hidden="true" />
                    Send to client on WhatsApp
                  </a>
                )}
                {c.status === 'proposed' && canAgree && <Button size="sm" icon={CircleCheck} onClick={() => setModal({ agree: c })}>Client agreed</Button>}
                {c.noteAgain && canAgree && (
                  <Button size="sm" variant="secondary" icon={FilePlus2} loading={noteAgain.isPending && noteAgain.variables?.id === c.id} onClick={() => noteAgain.mutate(c)}>
                    Make credit note again
                  </Button>
                )}
                {c.creditNoteId && (
                  <Link to="/credit-notes/$id" params={{ id: c.creditNoteId }} className="flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:underline">
                    <FileText className="size-4" aria-hidden="true" />
                    {c.creditNoteNo ?? 'Draft credit note'}
                  </Link>
                )}
                {c.creditNoteStatus && <StatusBadge status={c.creditNoteStatus} size="sm" />}
                {(c.state === 'proposed' || (c.state === 'waiting' && !fixedBySignature(c))) && canAdd && (
                  <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setModal({ withdraw: c })}>Withdraw</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {modal === 'add' && <AddCreditDialog b={b} onClose={() => setModal(null)} onDone={() => done('Credit added. Send it to the client to sign.')} />}
      {modal && typeof modal === 'object' && 'agree' in modal && <AgreeCreditDialog b={b} c={modal.agree} onClose={() => setModal(null)} onDone={() => done('Client agreement recorded')} />}
      {modal && typeof modal === 'object' && 'withdraw' in modal && <WithdrawCreditDialog c={modal.withdraw} onClose={() => setModal(null)} onDone={() => done('Credit withdrawn')} />}
    </Card>
  );
}

/** The credit form; `from` opens it filled in (the final account's difference, 2.3). */
export function AddCreditDialog({ b, from, onClose, onDone }: { b: BookingDetail; from?: { description: string; amountPaise: number }; onClose: () => void; onDone: () => Promise<void> }) {
  const [description, setDescription] = useState(from?.description ?? '');
  const [amount, setAmount] = useState<number | null>(from?.amountPaise ?? null);
  const ok = description.trim().length >= 3 && !!amount && amount > 0;
  const save = useMutation({
    mutationFn: () => api(`/api/bookings/${b.id}/credits`, { method: 'POST', body: { description: description.trim(), amountPaise: amount } }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title="Add a credit"
      description={`Priced before GST (${b.gstBps / 100}% comes off with it). The client signs the change before it counts.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>Add credit</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="What work is left out or changed?" hint="e.g. Flush doors instead of teak doors">
          <Input aria-label="What work is left out or changed?" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Credit before GST">
          <MoneyInput aria-label="Credit before GST" value={amount} onChange={setAmount} />
        </Field>
      </div>
    </Dialog>
  );
}

interface FiledDoc { id: string; title: string; partyId: string | null; projectId: string | null; category: string }

function AgreeCreditDialog({ b, c, onClose, onDone }: { b: BookingDetail; c: BookingCredit; onClose: () => void; onDone: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState('');
  // A scan already filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const clientDocs = useQuery({
    queryKey: ['dms-client-docs', b.client.id],
    queryFn: () => api<FiledDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'client', partyId: b.client.id })}`),
  });
  const save = useMutation({
    mutationFn: async () => {
      let agreedDocumentId = existing;
      if (!agreedDocumentId && file) {
        if (filed?.file === file) agreedDocumentId = filed.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Signed change: credit CR-${c.creditNo} of ${b.bookingNo}`, category: 'client', partyId: b.client.id, folder: 'Credits' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          agreedDocumentId = doc.id;
        }
      }
      return api(`/api/booking-credits/${c.id}/agree`, { method: 'POST', body: { agreedDocumentId: agreedDocumentId || null } });
    },
    onSuccess: onDone,
  });
  const choices = (clientDocs.data ?? []).filter((d) => d.partyId === b.client.id);
  return (
    <Dialog
      title={`Did the client sign credit CR-${c.creditNo}?`}
      description={`${c.description}, ${rupeesText(c.amountPaise)} + GST. File the change the client signed so the credit is on record.`}
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={CircleCheck} loading={save.isPending} onClick={() => save.mutate()}>Record agreement</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Scan or photo of the signed change" hint="It is filed in Documents under the client.">
          <Input
            aria-label="Scan or photo of the signed change"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={!!existing}
            onChange={(ev) => setFile(ev.target.files?.[0] ?? null)}
          />
        </Field>
        {choices.length > 0 && (
          <Field label="Or choose a signed change already in Documents">
            <Select aria-label="Or choose a signed change already in Documents" value={existing} onChange={(ev) => setExisting(ev.target.value)}>
              <option value="">None</option>
              {choices.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </Select>
          </Field>
        )}
        <p className="text-label text-slate-500">{CREDIT_NOTE_GST_NOTE}</p>
      </div>
    </Dialog>
  );
}

function WithdrawCreditDialog({ c, onClose, onDone }: { c: BookingCredit; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/booking-credits/${c.id}/withdraw`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title={`Withdraw credit CR-${c.creditNo}?`}
      description={`${c.description}. It stays on record as withdrawn and is never credited.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Keep it</Button><Button variant="danger" loading={save.isPending} disabled={reason.trim().length < 5} onClick={() => save.mutate()}>Withdraw credit</Button></>}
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
