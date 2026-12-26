import { coverEndsOn, TRADE_LABEL, TRADE_UNIT_LABEL, type Trade, type TradeUnit } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Printer, Save } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Card, Checkbox, DetailList, DocPageSkeleton, Field, formatDate, Input, LoadingState, PageHeader, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { docKey, HANDOVER_PATH, listKey, type ChecklistLine, type HandoverDetail } from './types';

/**
 * Pass 12, 3.11: Hand over the job. A works booking's completion note asks for no unit (the
 * booking number stands for it) and no keys or meter readings; its checklist is the works one and
 * its defect repair months start from the quotation's.
 */
interface WorksDefault {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  clientName: string | null;
  months: number;
  source: 'quotation' | 'agreement' | 'development' | 'setting';
  quoteNo: string | null;
  checklist: string[];
  handoverId: string | null;
}

const monthsOk = (v: string) => /^\d{1,3}$/.test(v) && Number(v) <= 120;

export function WorksHandoverPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['quality', 'works-handover-default', id], queryFn: () => api<WorksDefault>(`/api/bookings/${id}/works-handover/default`) });
  if (q.error) return <DocLoadError error={q.error} backTo={`/bookings/${id}`} backLabel="Booking" />;
  if (!q.data) return <DocPageSkeleton />;
  return <WorksHandoverForm key={id} d={q.data} />;
}

function WorksHandoverForm({ d }: { d: WorksDefault }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tried, setTried] = useState(false);
  const [handoverDate, setDate] = useState(todayIst());
  const [receivedBy, setReceivedBy] = useState('');
  const [months, setMonths] = useState(String(d.months));
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [checklist, setChecklist] = useState<ChecklistLine[]>(d.checklist.map((label) => ({ label, handed: false, note: null })));
  const n = Number(months);
  const shorter = d.source === 'quotation' && monthsOk(months) && n < d.months;
  const setLine = (i: number, p: Partial<ChecklistLine>) => setChecklist((c) => c.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const save = useMutation({
    mutationFn: () =>
      api<HandoverDetail>(`/api/bookings/${d.bookingId}/works-handover`, {
        method: 'POST',
        body: {
          handoverDate,
          receivedBy: receivedBy.trim(),
          dlpMonths: n,
          dlpReason: reason.trim() || null,
          checklist: checklist.map((l) => ({ label: l.label, handed: l.handed, note: l.note?.trim() || null })),
          notes: notes.trim() || null,
        },
      }),
    onSuccess: async (h) => {
      qc.setQueryData(docKey('handover', h.id), h);
      await qc.invalidateQueries({ queryKey: listKey('handover') });
      toast.success('Completion note prepared');
      void navigate({ to: '/handover/$id', params: { id: h.id } });
    },
  });
  const ready = receivedBy.trim() && monthsOk(months) && handoverDate && (!shorter || reason.trim().length >= 5);
  return (
    <div className="mx-auto max-w-4xl pb-4">
      <PageHeader
        eyebrow={<BackLink to={`/bookings/${d.bookingId}`}>Booking</BackLink>}
        title="Hand over the job"
        description="The completion note for this job. The client signs it; an owner or manager issues it once the job's snags are closed."
      />
      <div className="space-y-5">
        <Card title="Job and client">
          <DetailList items={[{ label: 'Booking', value: d.bookingNo }, { label: 'Client', value: d.clientName ?? 'Not recorded' }]} />
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Field label="Received by (for the client)" error={tried && !receivedBy.trim() ? 'Who signs for the client?' : undefined}>
              <Input value={receivedBy} maxLength={120} placeholder="The client or their representative" onChange={(e) => setReceivedBy(e.target.value)} />
            </Field>
            <Field label="Completion date">
              <Input type="date" value={handoverDate} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field
              label="Defect repair period (months)"
              hint={monthsOk(months) && handoverDate ? (n === 0 ? 'No defect repair period.' : `Covers defects until ${formatDate(coverEndsOn(handoverDate, n))}`) : undefined}
              error={tried && !monthsOk(months) ? '0 to 120 months' : undefined}
            >
              <Input inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
            </Field>
            <p className="text-label self-end font-medium text-slate-700">{d.source === 'quotation' ? `From quotation ${d.quoteNo ?? ''}`.trim() : 'From Settings'}</p>
            {shorter && (
              <Field label="Why fewer months than the quotation?" className="md:col-span-2" hint={`The quotation offers ${d.months} months. 5 to 300 characters.`} error={tried && reason.trim().length < 5 ? 'Say why, in at least 5 characters' : undefined}>
                <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            )}
            <Field label="Notes (optional)" className="md:col-span-2">
              <Textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </Card>
        <Card
          flush
          title="Before handing over"
          description="Tick what is done. Anything not done needs a note (it is printed on the note)."
          actions={
            <Button size="sm" variant="secondary" disabled={checklist.every((l) => l.handed)} onClick={() => setChecklist((c) => c.map((l) => ({ ...l, handed: true })))}>
              Tick all
            </Button>
          }
        >
          <ul className="divide-y divide-slate-100">
            {checklist.map((l, i) => (
              <li key={l.label} className="grid gap-2 px-4 py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:items-center md:px-5">
                <Checkbox label={l.label} checked={l.handed} onChange={(e) => setLine(i, { handed: e.target.checked })} />
                <Input aria-label={`${l.label} note`} value={l.note ?? ''} maxLength={150} placeholder={l.handed ? 'Note (optional)' : 'Why not? (needed)'} onChange={(e) => setLine(i, { note: e.target.value || null })} />
              </li>
            ))}
          </ul>
        </Card>
        <ErrorBanner error={save.error} />
        <div className="flex justify-end">
          <Button
            icon={Save}
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (ready) save.mutate();
            }}
          >
            Save completion note
          </Button>
        </div>
      </div>
    </div>
  );
}

interface WorksNote {
  id: string;
  docNo: string | null;
  status: string;
  bookingId: string;
  bookingNo: string;
  company: { name: string; address: string; gstin: string | null };
  clientName: string | null;
  projectCode: string;
  projectName: string;
  siteAddress: string | null;
  handoverDate: string;
  receivedBy: string;
  checklist: ChecklistLine[];
  notes: string | null;
  dlpMonths: number;
  dlpEndsOn: string;
  defectText: string;
  finalFrom: 'final_account' | 'measured';
  lines: Array<{ lineNo: number; trade: string; description: string; unit: string; finalQty: string; from: 'final_account' | 'measured' }>;
  snagsClosed: Array<{ docNo: string; location: string; description: string }>;
  clientMaterialLeft: Array<{ material: string; unit: string; qty: string }>;
}

const num = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The completion note's A4 print. No money on it. */
export function WorksNotePage({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['quality', 'works-note', id], queryFn: () => api<WorksNote>(`/api/handovers/${id}/works-note`) });
  if (q.error) return <DocLoadError error={q.error} backTo={HANDOVER_PATH} backLabel="Handovers" />;
  if (!q.data) return <LoadingState />;
  const n = q.data;
  const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
  const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-left text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`${HANDOVER_PATH}/${n.id}`}>Back to the handover</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print two copies for signatures.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <article className="mx-auto max-w-[210mm] space-y-5 bg-white p-6 text-sm text-slate-800 shadow-sm ring-1 ring-slate-200 md:p-10 print:p-0 print:shadow-none print:ring-0">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-300 pb-3">
          <div>
            <p className="text-base font-semibold">{n.company.name}</p>
            <p className="text-xs text-slate-600">{n.company.address}</p>
          </div>
          <div className="text-right">
            <h1 className="text-lg font-semibold">Job completion note</h1>
            <p className="text-xs text-slate-600">{n.docNo ?? (n.status === 'posted' ? '' : 'DRAFT – not issued')}</p>
          </div>
        </header>
        <DetailList
          items={[
            { label: 'Client', value: n.clientName ?? 'Not recorded' },
            { label: 'Booking', value: n.bookingNo },
            { label: 'Site', value: `${n.projectCode} ${n.projectName}${n.siteAddress ? `, ${n.siteAddress}` : ''}` },
            { label: 'Completed on', value: formatDate(n.handoverDate) },
          ]}
        />
        <section>
          <h2 className="mb-2 font-semibold">Work done</h2>
          <p className="mb-2 text-xs text-slate-600">{n.finalFrom === 'final_account' ? 'Quantities from the signed final account.' : 'Quantities as measured, up to the agreed quantity of each line.'}</p>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={head}>#</th>
                <th className={head}>Trade</th>
                <th className={head}>Work</th>
                <th className={`${head} text-right`}>Final quantity</th>
              </tr>
            </thead>
            <tbody>
              {n.lines.map((l) => (
                <tr key={l.lineNo}>
                  <td className={`${cell} tabular-nums`}>{l.lineNo}</td>
                  <td className={cell}>{TRADE_LABEL[l.trade as Trade] ?? l.trade}</td>
                  <td className={cell}>{l.description}</td>
                  <td className={`${cell} text-right tabular-nums`}>{`${num(l.finalQty)} ${TRADE_UNIT_LABEL[l.unit as TradeUnit] ?? l.unit}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Snags closed</h2>
          {n.snagsClosed.length === 0 ? (
            <p className="text-slate-600">None recorded.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-5">
              {n.snagsClosed.map((s) => (
                <li key={s.docNo}>{`${s.docNo}: ${s.location}, ${s.description}`}</li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Client's material still with us</h2>
          {n.clientMaterialLeft.length === 0 ? (
            <p className="text-slate-600">None.</p>
          ) : (
            <table className="w-full border-collapse">
              <tbody>
                {n.clientMaterialLeft.map((m) => (
                  <tr key={`${m.material}:${m.unit}`}>
                    <td className={cell}>{m.material}</td>
                    <td className={`${cell} text-right tabular-nums`}>{`${num(m.qty)} ${m.unit}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Checklist</h2>
          <ul className="space-y-1">
            {n.checklist.map((c) => (
              <li key={c.label}>{`${c.handed ? 'Done' : 'Not done'}: ${c.label}${c.note ? ` (${c.note})` : ''}`}</li>
            ))}
          </ul>
        </section>
        <section>
          <h2 className="mb-2 font-semibold">Defect repair</h2>
          <p>{n.defectText}</p>
          {n.notes && <p className="mt-2 text-slate-700">{n.notes}</p>}
        </section>
        <footer className="grid grid-cols-2 gap-10 pt-12">
          <div className="border-t border-slate-400 pt-1 text-xs">
            <p>Client's signature</p>
            <p className="text-slate-600">{n.receivedBy}</p>
          </div>
          <div className="border-t border-slate-400 pt-1 text-xs">
            <p>For {n.company.name}</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
