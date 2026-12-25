import { can, ERROR_MESSAGES, finalAccountShareText, formatINR, rupeesText, sumAreas } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, MessageCircle, Pencil, Plus, Printer, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { whatsappHref } from '../../components/share';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Badge, Button, buttonClass, Card, Dialog, Field, formatDate, IconButton, Input, Select, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { AddCreditDialog } from './BookingCredits';
import { areaText } from './form';
import { Fact } from './parts';
import { SALES_ROOT, type BookingDetail } from './types';

/** Every figure of the final account (GET /api/bookings/:id/final-account), as shown and as signed. */
export interface FinalFigures {
  agreementNo: string | null;
  floors: { name: string; areaSqft: string }[];
  totalAreaSqft: string;
  ratePaise: number;
  agreedRatePaise: number;
  rateNote: string | null;
  measuredValuePaise: number;
  extrasPaise: number;
  creditsPaise: number;
  beforeGstPaise: number;
  gstBps: number;
  gstPaise: number;
  totalPaise: number;
  demandedPaise: number;
  receivedPaise: number;
  /** Review I-2: of the received, money taken before the ERP (absent in figures signed before the fix). */
  receivedBeforeErpPaise?: number;
  beforeErpOpeningNo?: string | null;
  tdsPaise: number;
  balancePaise: number;
  agreedValuePaise: number;
  differencePaise: number;
  gstNote: string;
}

export interface FinalAccountData {
  booking: { id: string; bookingNo: string; stage: string; clientName: string; projectCode: string; projectName: string; siteAddress: string | null };
  saved: null | { status: 'draft' | 'signed'; signedOn: string | null; signedDocumentId: string | null; measurementDocumentId: string | null; rateNote: string | null; updatedAt: string };
  current: FinalFigures;
  snapshot: FinalFigures | null;
  balanceDueBy: string | null;
}

export const finalAccountKey = (bookingId: string) => [...SALES_ROOT, 'final-account', bookingId] as const;
export const useFinalAccount = (bookingId: string, enabled = true) =>
  useQuery({ queryKey: finalAccountKey(bookingId), queryFn: () => api<FinalAccountData>(`/api/bookings/${bookingId}/final-account`), retry: false, enabled });

const sqft = (a: string) => `${Number(a).toLocaleString('en-IN', { maximumFractionDigits: 3 })} sq ft`;

/** The difference between the measured and the agreed value, as the page says it. */
export function differenceText(f: Pick<FinalFigures, 'differencePaise'>): string | null {
  if (f.differencePaise === 0) return null;
  return `Measured value differs from the agreed value by ${rupeesText(Math.abs(f.differencePaise))}. Add it as a client extra, or as an agreed credit.`;
}

/** The figures in order, for the card and the print. */
export function figureRows(f: FinalFigures): { label: string; value: string; strong?: boolean; sub?: string }[] {
  const tds = f.tdsPaise > 0 ? `of which TDS deducted by the client ${formatINR(f.tdsPaise)}` : undefined;
  const before = f.receivedBeforeErpPaise ?? 0;
  // Review I-2: money received before the ERP is on its own line, naming the opening it is in.
  const received = before > 0
    ? [
        { label: f.beforeErpOpeningNo ? `Received before the ERP (opening ${f.beforeErpOpeningNo})` : 'Received before the ERP', value: formatINR(before) },
        { label: 'Received in the app', value: formatINR(f.receivedPaise - before), sub: tds },
      ]
    : [{ label: 'Received', value: formatINR(f.receivedPaise), sub: tds }];
  return [
    { label: `Measured area ${sqft(f.totalAreaSqft)} at ${formatINR(f.ratePaise)} per sq ft`, value: formatINR(f.measuredValuePaise) },
    { label: 'Add: agreed extras', value: formatINR(f.extrasPaise) },
    { label: 'Less: agreed credits', value: formatINR(f.creditsPaise) },
    { label: 'Value before GST', value: formatINR(f.beforeGstPaise), strong: true },
    { label: f.gstNote, value: formatINR(f.gstPaise) },
    { label: 'Total', value: formatINR(f.totalPaise), strong: true },
    ...received,
    { label: f.balancePaise < 0 ? 'Refund due' : 'Balance', value: formatINR(Math.abs(f.balancePaise)), strong: true },
  ];
}

type Modal = null | 'edit' | 'sign' | 'reopen' | 'extra' | 'credit';

/**
 * Pass 10, 2.3: the client's final account at handover. The floors are measured jointly, priced at
 * the agreed rate (a different rate says why), with agreed extras and credits and GST, against
 * what the client has paid. It never changes the booking value or raises a demand: a difference
 * goes in as an extra or a credit. Signed, its figures are fixed; the owner can reopen it.
 */
export function FinalAccount({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [modal, setModal] = useState<Modal>(null);
  // Review I-1: a trade works booking has no floors to measure; its final account by trade comes later.
  const byTrade = b.quotation?.kind === 'works';
  const q = useFinalAccount(b.id, !byTrade);
  if (b.stage !== 'booked') return null;
  if (byTrade) {
    return (
      <Card aria-label="Final account" title="Final account" description="At handover: the work done, with extras, credits and GST, against what is received.">
        <p className="text-sm text-slate-600">{ERROR_MESSAGES.FINAL_ACCOUNT_BY_TRADE_LATER}</p>
      </Card>
    );
  }
  const fa = q.data;
  const signed = fa?.saved?.status === 'signed';
  const f = fa ? (fa.snapshot ?? fa.current) : null;
  const canEdit = writable && !signed && can(me.role, 'crm.manage');
  const canSign = writable && !!fa?.saved && !signed && can(me.role, 'bookings.approve');
  const canReopen = writable && signed && me.role === 'owner';
  const diff = f ? differenceText(f) : null;
  const done = async (msg: string) => {
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
    toast.success(msg);
    setModal(null);
  };
  return (
    <Card
      aria-label="Final account"
      title="Final account"
      description="At handover: the floors measured with the client, at the rate, with extras, credits and GST, against what is received."
      actions={
        <div className="flex flex-wrap gap-2">
          {canEdit && <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setModal('edit')}>{fa?.saved ? 'Edit' : 'Measure'}</Button>}
          {canSign && <Button size="sm" icon={CircleCheck} onClick={() => setModal('sign')}>Mark signed</Button>}
          {canReopen && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setModal('reopen')}>Reopen</Button>}
          {fa?.saved && (
            <Link to="/bookings/$id/final-account/print" params={{ id: b.id }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <Printer className="size-4" aria-hidden="true" />
              Print
            </Link>
          )}
          {fa?.saved && f && (
            <a
              href={whatsappHref(b.client.phone, finalAccountShareText({ clientName: b.client.name, bookingNo: b.bookingNo, totalAreaSqft: f.totalAreaSqft, totalPaise: f.totalPaise, receivedPaise: f.receivedPaise, balancePaise: f.balancePaise, balanceDueBy: fa.balanceDueBy }))}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClass({ variant: 'secondary', size: 'sm' })}
            >
              <MessageCircle className="size-4" aria-hidden="true" />
              Send on WhatsApp
            </a>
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
            <Badge tone={signed ? 'green' : fa.saved ? 'amber' : 'slate'} dot size="sm">{signed ? `Signed on ${formatDate(fa.saved!.signedOn!)}` : fa.saved ? 'Draft' : 'Not measured yet'}</Badge>
            {fa.balanceDueBy && f.balancePaise > 0 && <span className="text-sm font-medium text-slate-900">Balance due by {formatDate(fa.balanceDueBy)}</span>}
          </div>
          <dl className="divide-y divide-slate-100">
            {f.floors.map((fl, i) => <Fact key={i} label={fl.name}>{sqft(fl.areaSqft)}</Fact>)}
          </dl>
          {f.ratePaise !== f.agreedRatePaise && <p className="text-label text-slate-500">Agreed rate {formatINR(f.agreedRatePaise)} per sq ft. {f.rateNote}</p>}
          <dl className="divide-y divide-slate-100 border-t border-slate-200">
            {figureRows(f).map((r) => (
              <div key={r.label}>
                <Fact label={r.label} className={r.strong ? 'font-semibold' : undefined}>{r.value}</Fact>
                {r.sub && <p className="-mt-1 pb-1.5 text-right text-label text-slate-500">{r.sub}</p>}
              </div>
            ))}
          </dl>
          {diff && (
            <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              <p>{diff}</p>
              {!signed && writable && can(me.role, 'crm.manage') && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" icon={Plus} onClick={() => setModal('extra')}>Add as client extra</Button>
                  <Button size="sm" variant="secondary" icon={Plus} onClick={() => setModal('credit')}>Add as agreed credit</Button>
                </div>
              )}
            </div>
          )}
          {signed && fa.snapshot && fa.current.receivedPaise !== fa.snapshot.receivedPaise && (
            <p className="text-label text-slate-500">Received since signing: {formatINR(fa.current.receivedPaise - fa.snapshot.receivedPaise)}. The signed figures do not change.</p>
          )}
        </div>
      )}
      {modal === 'edit' && fa && <EditDialog b={b} fa={fa} onClose={() => setModal(null)} onDone={() => done('Final account saved')} />}
      {modal === 'sign' && <SignDialog b={b} onClose={() => setModal(null)} onDone={() => done('Final account signed')} />}
      {modal === 'reopen' && <ReopenDialog b={b} onClose={() => setModal(null)} onDone={() => done('Final account reopened')} />}
      {modal === 'extra' && f && (
        <DifferenceExtraDialog b={b} description={`Final account: measured area ${sqft(f.totalAreaSqft)}`} amountPaise={Math.abs(f.differencePaise)} onClose={() => setModal(null)} onDone={() => done('Extra added. Send it to the client for a yes.')} />
      )}
      {modal === 'credit' && f && (
        <AddCreditDialog b={b} from={{ description: `Final account: measured area ${sqft(f.totalAreaSqft)}`, amountPaise: Math.abs(f.differencePaise) }} onClose={() => setModal(null)} onDone={() => done('Credit added. Send it to the client to sign.')} />
      )}
    </Card>
  );
}

/** The difference as a client extra, filled in; the client agrees to it on the Extras card as usual. */
function DifferenceExtraDialog({ b, description: start, amountPaise, onClose, onDone }: { b: BookingDetail; description: string; amountPaise: number; onClose: () => void; onDone: () => Promise<void> }) {
  const [description, setDescription] = useState(start);
  const [amount, setAmount] = useState<number | null>(amountPaise);
  const ok = description.trim().length >= 3 && !!amount && amount > 0;
  const save = useMutation({ mutationFn: () => api(`/api/bookings/${b.id}/extras`, { method: 'POST', body: { description: description.trim(), amountPaise: amount } }), onSuccess: onDone });
  return (
    <Dialog
      title="Add an extra"
      description={`Priced before GST (${b.gstBps / 100}% is added on the demand). The client agrees before any demand.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>Add extra</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="What is the extra work?"><Input aria-label="What is the extra work?" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Amount before GST"><MoneyInput aria-label="Amount before GST" value={amount} onChange={setAmount} /></Field>
      </div>
    </Dialog>
  );
}

let nextKey = 1;

function EditDialog({ b, fa, onClose, onDone }: { b: BookingDetail; fa: FinalAccountData; onClose: () => void; onDone: () => Promise<void> }) {
  const f = fa.current;
  const [floors, setFloors] = useState(() => f.floors.map((x) => ({ key: nextKey++, name: x.name, area: String(Number(x.areaSqft)) })));
  const [rate, setRate] = useState<number | null>(f.ratePaise);
  const [note, setNote] = useState(f.rateNote ?? '');
  const good = floors.every((x) => x.name.trim() && Number(areaText(x.area)) > 0);
  const total = good ? sumAreas(floors.map((x) => areaText(x.area))) : null;
  const save = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${b.id}/final-account`, {
        method: 'PUT',
        body: { floors: floors.map((x) => ({ name: x.name.trim(), areaSqft: areaText(x.area) })), ratePaise: rate, rateNote: note.trim() || null },
      }),
    onSuccess: onDone,
  });
  const set = (key: number, patch: Partial<{ name: string; area: string }>) => setFloors((fs) => fs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  return (
    <Dialog
      title="Measure the house with the client"
      description="Each floor as measured jointly at handover. It does not change the booking value or raise a demand."
      size="md"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!good || !rate} onClick={() => save.mutate()}>Save</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        {floors.map((x, i) => (
          <div key={x.key} className="flex items-end gap-2">
            <Field label={`Floor ${i + 1}`} className="flex-1"><Input aria-label={`Floor ${i + 1} name`} value={x.name} maxLength={80} onChange={(e) => set(x.key, { name: e.target.value })} /></Field>
            <Field label="Sq ft" className="w-32"><Input aria-label={`Floor ${i + 1} area`} inputMode="decimal" className="text-right tabular-nums" value={x.area} onChange={(e) => set(x.key, { area: e.target.value })} /></Field>
            <IconButton icon={Trash2} label={`Remove floor ${i + 1}`} size="sm" disabled={floors.length <= 1} onClick={() => setFloors((fs) => fs.filter((y) => y.key !== x.key))} />
          </div>
        ))}
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" icon={Plus} disabled={floors.length >= 20} onClick={() => setFloors((fs) => [...fs, { key: nextKey++, name: `Floor ${fs.length + 1}`, area: '' }])}>Add floor</Button>
          {total && <span className="text-sm font-medium tabular-nums">Total {sqft(total)}</span>}
        </div>
        <Field label="Rate per sq ft before GST" hint={`Agreed rate ${formatINR(f.agreedRatePaise)}`}>
          <MoneyInput aria-label="Rate per sq ft before GST" value={rate} onChange={setRate} />
        </Field>
        {rate !== f.agreedRatePaise && (
          <Field label="Why is the rate different?" hint="Needed when the rate is not the agreed one">
            <Textarea aria-label="Why is the rate different?" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

interface FiledDoc { id: string; title: string; partyId: string | null; projectId: string | null }

function SignDialog({ b, onClose, onDone }: { b: BookingDetail; onClose: () => void; onDone: () => Promise<void> }) {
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
          form.append('meta', JSON.stringify({ title: `Final account signed: ${b.bookingNo}`, category: 'project', projectId: b.project.id, folder: 'Final account' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          signedDocumentId = doc.id;
        }
      }
      return api(`/api/bookings/${b.id}/final-account/sign`, { method: 'POST', body: { signedDocumentId: signedDocumentId || null, signedOn } });
    },
    onSuccess: onDone,
  });
  const choices = (docs.data ?? []).filter((d) => d.projectId === b.project.id);
  return (
    <Dialog
      title="Did both sides sign the final account?"
      description="File the signed paper. Its figures are then fixed, and the balance is due in 7 days."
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

function ReopenDialog({ b, onClose, onDone }: { b: BookingDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const save = useMutation({ mutationFn: () => api(`/api/bookings/${b.id}/final-account/reopen`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: onDone });
  return (
    <Dialog
      tone="danger"
      title="Reopen the signed final account?"
      description="The signed figures are kept in the audit log. The final account goes back to draft."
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
