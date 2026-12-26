import { can, CHOICE_STATUS_LABEL, choiceUpgradePaise, ERROR_MESSAGES, rupeesText, type ChoiceStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, ListChecks, Pencil, Plus, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Badge, Button, Card, Dialog, Field, formatDate, Input, Select, Textarea, toast } from '../../components/ui';
import { AddExtraDialog } from './BookingExtras';
import { bookingChoicesKey, SALES_ROOT, sqft, type BookingChoice, type BookingDetail } from './types';

const TONE: Record<ChoiceStatus, 'amber' | 'green' | 'slate'> = { open: 'amber', chosen: 'green', withdrawn: 'slate' };
const rate = (paise: number, unit: string | null) => `${rupeesText(paise)}${unit ? ` per ${unit}` : ''}`;
const amountOf = (qty: string, unit: string | null) => (unit === 'sq ft' ? sqft(qty) : `${Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`);

type Modal = null | { edit: BookingChoice } | { choose: BookingChoice } | { withdraw: BookingChoice } | { extra: BookingChoice };

/**
 * Pass 9, 2.5 (research B3): the client's choices of tiles, fittings and paint, started from the
 * booked tier's specification. Each has the date the site needs it and the allowance in the tier;
 * the choice is recorded only with the client's WhatsApp reply filed in Documents (owner ruling 5),
 * and a choice over the allowance is billed as a client extra.
 */
export function BookingChoices({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  const q = useQuery({ queryKey: bookingChoicesKey(b.id), queryFn: () => api<BookingChoice[]>(`/api/bookings/${b.id}/choices`) });
  const canEdit = writable && b.stage !== 'cancelled' && can(me.role, 'crm.manage');
  const canExtra = writable && b.stage === 'booked' && can(me.role, 'bookings.manage');
  const start = useMutation({
    mutationFn: () => api<BookingChoice[]>(`/api/bookings/${b.id}/choices/start`, { method: 'POST', body: {} }),
    onSuccess: (rows) => qc.setQueryData(bookingChoicesKey(b.id), rows),
  });
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };
  const rows = q.data ?? [];
  if (b.stage === 'cancelled' && rows.length === 0) return null;

  return (
    <Card
      flush
      aria-label="Client choices"
      title="Client choices"
      description="Tiles, fittings and paint the client picks, by when the site needs each, and the allowance in the package."
    >
      <div className="px-4 md:px-5">
        <ErrorBanner error={q.error ?? start.error} />
      </div>
      {q.isPending ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="space-y-3 px-4 py-5 text-sm text-slate-600 md:px-5">
          <p>Start from the package's specification: flooring tiles, sanitary and CP fittings, electrical, paint, and doors and windows.</p>
          {canEdit && (
            <Button size="sm" variant="secondary" icon={ListChecks} loading={start.isPending} onClick={() => start.mutate()}>
              Start client choices
            </Button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((c) => {
            const liveExtra = !!c.extraId && c.extraStatus !== 'withdrawn';
            return (
              <li key={c.id} className="space-y-2 px-4 py-3 md:px-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium text-slate-900">{c.name}</p>
                    {c.spec && <p className="text-label text-slate-500">{c.spec}</p>}
                    <p className="text-label text-slate-600 tabular-nums">
                      {[
                        c.neededBy ? `Needed by ${formatDate(c.neededBy)}` : 'No date set',
                        c.allowanceRatePaise != null ? `Allowance ${rate(c.allowanceRatePaise, c.allowanceUnit)}${c.qty ? ` × ${amountOf(c.qty, c.allowanceUnit)}` : ''}` : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                    {c.status === 'chosen' && (
                      <p className="text-label text-emerald-700">
                        Chosen: {c.choice}
                        {c.chosenRatePaise != null ? ` at ${rate(c.chosenRatePaise, c.allowanceUnit)}` : ''}
                        {c.replyDocumentTitle ? ` · Reply filed: ${c.replyDocumentTitle}` : ''}
                      </p>
                    )}
                    {c.status === 'chosen' && !!c.upgradePaise && (
                      <p className="text-label font-medium text-amber-800 tabular-nums">Over the allowance by {rupeesText(c.upgradePaise)} + GST</p>
                    )}
                    {liveExtra && <p className="text-label text-slate-600">Billed as extra {c.extraNo}</p>}
                  </div>
                  <Badge tone={TONE[c.status]} dot size="sm">{CHOICE_STATUS_LABEL[c.status]}</Badge>
                </div>
                {(c.status === 'open' && canEdit) || (c.status === 'chosen' && !!c.upgradePaise && !liveExtra && canExtra) ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {c.status === 'open' && canEdit && (
                      <>
                        <Button size="sm" icon={CircleCheck} aria-label={`Client chose ${c.name}`} onClick={() => setModal({ choose: c })}>Client chose</Button>
                        <Button size="sm" variant="secondary" icon={Pencil} aria-label={`Edit ${c.name}`} onClick={() => setModal({ edit: c })}>Edit</Button>
                        <Button size="sm" variant="ghost" icon={Undo2} aria-label={`Withdraw ${c.name}`} onClick={() => setModal({ withdraw: c })}>Withdraw</Button>
                      </>
                    )}
                    {c.status === 'chosen' && !!c.upgradePaise && !liveExtra && canExtra && (
                      <Button size="sm" variant="secondary" icon={Plus} onClick={() => setModal({ extra: c })}>Add the difference as a client extra</Button>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {modal && 'edit' in modal && <EditDialog c={modal.edit} onClose={() => setModal(null)} onDone={() => done('Choice saved')} />}
      {modal && 'choose' in modal && <ChooseDialog b={b} c={modal.choose} onClose={() => setModal(null)} onDone={() => done("Client's choice recorded")} />}
      {modal && 'withdraw' in modal && <WithdrawDialog c={modal.withdraw} onClose={() => setModal(null)} onDone={() => done('Choice withdrawn')} />}
      {modal && 'extra' in modal && (
        <AddExtraDialog
          b={b}
          from={{ description: `${modal.extra.name} upgrade: ${modal.extra.choice ?? ''}`.slice(0, 300), amountPaise: modal.extra.upgradePaise!, choiceId: modal.extra.id }}
          onClose={() => setModal(null)}
          onDone={() => done('Extra added. Send it to the client for a yes.')}
        />
      )}
    </Card>
  );
}

function EditDialog({ c, onClose, onDone }: { c: BookingChoice; onClose: () => void; onDone: () => Promise<void> }) {
  const [name, setName] = useState(c.name);
  const [neededBy, setNeededBy] = useState(c.neededBy ?? '');
  const [allowance, setAllowance] = useState<number | null>(c.allowanceRatePaise);
  const [unit, setUnit] = useState(c.allowanceUnit ?? '');
  const [qty, setQty] = useState(c.qty ? String(Number(c.qty)) : '');
  const save = useMutation({
    mutationFn: () =>
      api(`/api/booking-choices/${c.id}`, {
        method: 'PUT',
        body: { name: name.trim(), neededBy: neededBy || null, allowanceRatePaise: allowance || null, allowanceUnit: unit.trim() || null, qty: qty.trim() || null },
      }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title={c.name}
      description="By when the site needs the client's choice, and the allowance in the package. Open choices escalate 5 days before the date."
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Save</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Name"><Input aria-label="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Needed by" hint="Optional"><Input aria-label="Needed by" type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Allowance per unit" hint="Before GST"><MoneyInput aria-label="Allowance per unit" value={allowance} onChange={setAllowance} /></Field>
          <Field label="Unit" hint="e.g. sq ft, nos"><Input aria-label="Unit" value={unit} maxLength={20} onChange={(e) => setUnit(e.target.value)} /></Field>
          <Field label="Quantity"><Input aria-label="Quantity" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        </div>
      </div>
    </Dialog>
  );
}

interface ClientDoc { id: string; title: string; partyId: string | null; category: string }

function ChooseDialog({ b, c, onClose, onDone }: { b: BookingDetail; c: BookingChoice; onClose: () => void; onDone: () => Promise<void> }) {
  const [choice, setChoice] = useState('');
  const [chosenRate, setChosenRate] = useState<number | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState('');
  // A screenshot already filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const docs = useQuery({
    queryKey: ['dms-client-docs', b.client.id],
    queryFn: () => api<ClientDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'client', partyId: b.client.id })}`),
  });
  const upgrade = choiceUpgradePaise(c.allowanceRatePaise, chosenRate, c.qty);
  const ok = choice.trim().length >= 2 && (!!file || !!existing);
  const save = useMutation({
    mutationFn: async () => {
      let replyDocumentId = existing;
      if (!replyDocumentId && file) {
        if (filed?.file === file) replyDocumentId = filed.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Client reply: ${c.name.toLowerCase()} for ${b.bookingNo}`, category: 'client', partyId: b.client.id, folder: 'Choices' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          replyDocumentId = doc.id;
        }
      }
      return api(`/api/booking-choices/${c.id}/choose`, { method: 'POST', body: { choice: choice.trim(), chosenRatePaise: chosenRate, replyDocumentId } });
    },
    onSuccess: onDone,
  });
  const replies = (docs.data ?? []).filter((d) => d.partyId === b.client.id);
  const unit = c.allowanceUnit ?? 'unit';
  return (
    <Dialog
      title={`What did the client choose for ${c.name.toLowerCase()}?`}
      description={c.allowanceRatePaise != null ? `Allowance ${rate(c.allowanceRatePaise, c.allowanceUnit)}${c.qty ? ` × ${amountOf(c.qty, c.allowanceUnit)}` : ''}.` : undefined}
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={CircleCheck} loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>Record choice</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="What the client chose" hint="Brand, range and shade, as in the client's reply">
          <Textarea aria-label="What the client chose" rows={2} maxLength={300} value={choice} onChange={(e) => setChoice(e.target.value)} />
        </Field>
        <Field label={`Rate per ${unit}`} hint="Before GST; leave blank if it has no price">
          <MoneyInput aria-label={`Rate per ${unit}`} value={chosenRate} onChange={setChosenRate} />
        </Field>
        {!!upgrade && <p className="text-sm font-medium text-amber-800 tabular-nums">Over the allowance by {rupeesText(upgrade)} + GST</p>}
        <Field label="Screenshot of the client's reply" hint={!file && !existing ? ERROR_MESSAGES.CHOICE_NEEDS_REPLY : 'It is filed in Documents under the client.'}>
          <Input
            aria-label="Screenshot of the client's reply"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={!!existing}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
        {replies.length > 0 && (
          <Field label="Or choose a reply already in Documents">
            <Select aria-label="Or choose a reply already in Documents" value={existing} onChange={(e) => setExisting(e.target.value)}>
              <option value="">None</option>
              {replies.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function WithdrawDialog({ c, onClose, onDone }: { c: BookingChoice; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/booking-choices/${c.id}/withdraw`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title={`Withdraw ${c.name.toLowerCase()}?`}
      description="It stays on record as withdrawn and no longer escalates."
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Keep it</Button><Button variant="danger" loading={save.isPending} disabled={reason.trim().length < 5} onClick={() => save.mutate()}>Withdraw choice</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Why?" hint="At least 5 characters, e.g. the client buys the fittings himself">
          <Textarea aria-label="Why?" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
