import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, Link2, PencilLine, Truck } from 'lucide-react';
import { useId, useState } from 'react';
import { useMe } from '../../auth';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Checkbox, Dialog, Field, formatDate, formatRupees, Input, Select, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { useSites } from './parts';

/** GET /api/equipment-hires. Supervisors get no rate or charge. */
export interface HireRow {
  id: string;
  projectId: string;
  projectCode: string;
  partyId: string;
  partyName: string;
  description: string;
  qty: string;
  /** Null until the office enters it; absent for supervisors. */
  ratePaise?: number | null;
  ratePer?: HireBasis | null;
  onHire: string;
  offHire: string | null;
  /** Pass 10, 3.2: when the hire is expected back (null when not given). */
  expectedOffHire?: string | null;
  note: string | null;
  daysOnHire: number;
  /** Null until the rate is entered; absent for supervisors. */
  chargePaise?: number | null;
  rateMissing?: boolean;
  /** Pass 8, 3.3: approved bills linked to the hire, and what they bill against the expected charge (office only). */
  bills?: Array<{ id: string; purchaseBillId: string; billNo: string; billDate: string; amountPaise: number }>;
  billedPaise?: number;
  differencePaise?: number | null;
  /** Pass 13, 1.4: which reading the site takes, what the readings add up to, and the bill read against them (office). */
  meterKind?: 'hour' | 'trip' | 'either' | null;
  hoursRecorded?: string | null;
  tripsRecorded?: number | null;
  billCheck?: string | null;
  createdAt: string;
  updatedAt?: string;
}

/** Pass 13, 1.4: a hire is charged by the day, month, hour (meter) or trip. */
export type HireBasis = 'day' | 'month' | 'hour' | 'trip';
const BASIS_OPTIONS: Array<[HireBasis, string]> = [['day', 'Day'], ['month', 'Month'], ['hour', 'Hour (meter)'], ['trip', 'Trip']];
function BasisOptions() {
  return (
    <>
      {BASIS_OPTIONS.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </>
  );
}

/** "Billed ₹54,000 of ₹40,500 expected (₹13,500 more)", or null before any bill is linked. */
export function billedText(h: HireRow): string | null {
  if (!h.bills?.length || h.billedPaise === undefined) return null;
  const billed = `Billed ${formatRupees(h.billedPaise)}`;
  // Pass 13, 1.4: by the hour or trip, the bill is read against the site's readings.
  if (h.billCheck) return `${billed}: ${h.billCheck}`;
  if (h.chargePaise == null || h.differencePaise == null) return `${billed} (no rate entered to compare)`;
  const diff = h.differencePaise;
  const how = diff === 0 ? 'as expected' : `${formatRupees(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'}`;
  return `${billed} of ${formatRupees(h.chargePaise)} expected (${how})`;
}

export const HIRES_KEY = ['equipment-hires'] as const;
const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;

/**
 * A hire recorded at the site: supplier, what is hired and how many, and the on-hire date. The
 * office may also give the rate agreed per day or month, or leave it for later; a supervisor
 * never enters or sees it (a manager or the owner enters it).
 */
export function HireForm({ projectId: initialProject, onClose }: { projectId?: string; onClose: () => void }) {
  const qc = useQueryClient(), formId = useId();
  const office = useMe().data?.role !== 'supervisor';
  const sites = useSites().data ?? [];
  const suppliers = useQuery({ queryKey: [...HIRES_KEY, 'suppliers'], queryFn: () => api<Array<{ id: string; name: string }>>('/api/equipment-hires/suppliers') });
  const [projectId, setProjectId] = useState(initialProject ?? '');
  const site = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const [partyId, setPartyId] = useState('');
  const [description, setDescription] = useState('');
  const [qty, setQty] = useState('1');
  const [ratePaise, setRatePaise] = useState<number | null>(null);
  const [ratePer, setRatePer] = useState<HireBasis>('day');
  const [onHire, setOnHire] = useState(todayIst());
  const [expectedOffHire, setExpectedOffHire] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const errs = {
    expected: !expectedOffHire || expectedOffHire >= onHire ? undefined : 'Not before the hire began',
    site: site ? undefined : 'Choose the site',
    party: partyId ? undefined : 'Choose the supplier',
    description: description.trim().length >= 2 ? undefined : 'Say what is hired',
    qty: QTY_RE.test(qty.trim()) && Number(qty) > 0 ? undefined : 'A number',
    rate: ratePaise === null || (Number.isFinite(ratePaise) && ratePaise > 0) ? undefined : 'Enter the rate agreed, or leave it empty',
  };
  const err = (k: keyof typeof errs) => (tried ? errs[k] : undefined);
  const save = useMutation({
    mutationFn: () =>
      api<HireRow>('/api/equipment-hires', {
        method: 'POST',
        body: {
          projectId: site, partyId, description: description.trim(), qty: qty.trim(),
          ...(office ? { ratePaise, ratePer: ratePaise === null ? null : ratePer } : {}),
          onHire, ...(expectedOffHire ? { expectedOffHire } : {}), note: note.trim() || null,
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: HIRES_KEY });
      toast.success('Hire recorded');
      onClose();
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (save.isPending || Object.values(errs).some(Boolean)) return;
    save.mutate();
  };
  return (
    <Dialog
      title="Hired equipment"
      description="Machinery or shuttering taken on hire for a site. Mark it off hire the day it goes back."
      icon={Truck}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={save.isPending}>
            Save hire
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error ?? suppliers.error} />
        </div>
        {sites.length !== 1 && (
          <Field label="Site" error={err('site')}>
            <Select value={projectId} aria-invalid={!!err('site')} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose the site</option>
              {sites.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Supplier" error={err('party')} className={sites.length === 1 ? 'sm:col-span-2' : undefined}>
          <Select value={partyId} aria-invalid={!!err('party')} onChange={(e) => setPartyId(e.target.value)}>
            <option value="">Choose the supplier</option>
            {(suppliers.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="What is hired" error={err('description')} className="sm:col-span-2">
          <Input inputSize="lg" maxLength={200} value={description} aria-invalid={!!err('description')} placeholder="e.g. JCB 3DX with operator" onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="How many" error={err('qty')}>
          <Input inputMode="decimal" inputSize="lg" className="text-right tabular-nums" value={qty} aria-invalid={!!err('qty')} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="On hire from">
          <Input type="date" inputSize="lg" value={onHire} max={todayIst()} onChange={(e) => setOnHire(e.target.value)} />
        </Field>
        {/* Pass 10, 3.2: the office and the manager hear of it the day after this date passes. */}
        <Field label="Expected back (optional)" error={err('expected')} hint="The day it should go back. Leave empty if not known.">
          <Input type="date" inputSize="lg" value={expectedOffHire} min={onHire} aria-invalid={!!err('expected')} onChange={(e) => setExpectedOffHire(e.target.value)} />
        </Field>
        {office && (
          <>
            <Field label="Rate agreed (₹)" error={err('rate')} hint="Each, for the period chosen. Leave it empty if not known yet: a manager enters it later.">
              <MoneyInput value={ratePaise} invalid={!!err('rate')} onChange={setRatePaise} />
            </Field>
            <Field label="Per">
              <Select value={ratePer} onChange={(e) => setRatePer(e.target.value as HireBasis)}>
                <BasisOptions />
              </Select>
            </Field>
          </>
        )}
        <Field label="Note (optional)" className="sm:col-span-2">
          <Textarea rows={2} maxLength={300} value={note} placeholder="e.g. Diesel by us, operator by supplier" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Marks a hire off: the date it went back (not before it came, not after today). */
export function OffHireDialog({ hire, onClose }: { hire: HireRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const save = useMutation({
    mutationFn: () => api<HireRow>(`/api/equipment-hires/${hire.id}/off-hire`, { method: 'POST', body: { offHire: date } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: HIRES_KEY });
      toast.success(`${hire.description} off hire`);
      onClose();
    },
  });
  return (
    <Dialog
      title="Off hire"
      description={`${hire.description} from ${hire.partyName}, on hire since ${hire.onHire}.`}
      icon={CalendarCheck}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => !save.isPending && save.mutate()}>
            Mark off hire
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} />
        <Field label="Went back on">
          <Input type="date" inputSize="lg" value={date} min={hire.onHire} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * The owner or a manager corrects a hire: enters or changes the rate, corrects the dates, or
 * undoes an off-hire ("Still on hire"), saying why. The saved version goes back, so a hire
 * changed meanwhile is refused rather than overwritten.
 */
export function CorrectHireDialog({ hire, onClose }: { hire: HireRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [ratePaise, setRatePaise] = useState<number | null>(hire.ratePaise ?? null);
  const [ratePer, setRatePer] = useState<HireBasis>(hire.ratePer ?? 'day');
  const [onHire, setOnHire] = useState(hire.onHire);
  const [stillOn, setStillOn] = useState(!hire.offHire);
  const [offHire, setOffHire] = useState(hire.offHire ?? todayIst());
  const [expected, setExpected] = useState(hire.expectedOffHire ?? '');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const change: Record<string, unknown> = {};
  if (ratePaise !== null && (ratePaise !== hire.ratePaise || ratePer !== hire.ratePer)) Object.assign(change, { ratePaise, ratePer });
  if (onHire !== hire.onHire) change.onHire = onHire;
  const nextOff = stillOn ? null : offHire;
  if (nextOff !== hire.offHire) change.offHire = nextOff;
  if ((expected || null) !== (hire.expectedOffHire ?? null)) change.expectedOffHire = expected || null;
  const reasonError = reason.trim().length < 5 ? 'Say why (at least 5 letters)' : undefined;
  const save = useMutation({
    mutationFn: () =>
      api<HireRow>(`/api/equipment-hires/${hire.id}`, {
        method: 'PATCH',
        headers: hire.updatedAt ? { 'if-match': JSON.stringify(hire.updatedAt) } : undefined,
        body: { ...change, reason: reason.trim() },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: HIRES_KEY });
      toast.success(`${hire.description} corrected`);
      onClose();
    },
  });
  const submit = () => {
    setTried(true);
    if (save.isPending || reasonError || Object.keys(change).length === 0) return;
    save.mutate();
  };
  return (
    <Dialog
      title="Correct this hire"
      description={`${hire.description} from ${hire.partyName}. The change and the reason are kept in the audit log.`}
      icon={PencilLine}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={submit}>
            Save correction
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error} />
        </div>
        <Field label="Rate agreed (₹)" hint={hire.rateMissing ? 'Not entered yet. No charge is worked out until it is.' : undefined}>
          <MoneyInput value={ratePaise} onChange={setRatePaise} />
        </Field>
        <Field label="Per">
          <Select value={ratePer} onChange={(e) => setRatePer(e.target.value as HireBasis)}>
            <BasisOptions />
          </Select>
        </Field>
        <Field label="On hire from">
          <Input type="date" value={onHire} max={todayIst()} onChange={(e) => setOnHire(e.target.value)} />
        </Field>
        <Field label="Went back on">
          <Input type="date" value={stillOn ? '' : offHire} disabled={stillOn} min={onHire} max={todayIst()} onChange={(e) => setOffHire(e.target.value)} />
        </Field>
        <Field label="Expected back" hint="Move it when the work runs on. Empty: no date.">
          <Input type="date" value={expected} min={onHire} onChange={(e) => setExpected(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <Checkbox label="Still on hire" description={hire.offHire ? 'Undo the off-hire if it was marked by mistake.' : undefined} checked={stillOn} onChange={(e) => setStillOn(e.target.checked)} />
        </div>
        <Field label="Why is it corrected?" error={tried ? reasonError : undefined} className="sm:col-span-2">
          <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {tried && !reasonError && Object.keys(change).length === 0 && <p className="text-sm text-amber-800 sm:col-span-2">Nothing is different yet. Change the rate or a date.</p>}
      </div>
    </Dialog>
  );
}

interface PostedBill { id: string; partyId: string; billNo: string; billDate: string; projectId: string | null; taxablePaise: number; status: string }

/**
 * Pass 8, 3.3: the office links an approved bill of the hire's supplier and site to the hire, with
 * the part of the bill that is for this hire (all of it by default). The difference from the
 * expected charge is only shown.
 */
export function LinkHireBillDialog({ hire, onClose }: { hire: HireRow; onClose: () => void }) {
  const qc = useQueryClient();
  const bills = useQuery({ queryKey: ['purchase-bills', 'posted'], queryFn: () => api<PostedBill[]>('/api/purchase-bills?status=posted') });
  const linked = new Set((hire.bills ?? []).map((b) => b.purchaseBillId));
  const choices = (bills.data ?? []).filter((b) => b.status === 'posted' && b.partyId === hire.partyId && b.projectId === hire.projectId && !linked.has(b.id));
  const [billId, setBillId] = useState('');
  const [amountPaise, setAmountPaise] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const bill = choices.find((b) => b.id === billId);
  const save = useMutation({
    mutationFn: () => api(`/api/equipment-hires/${hire.id}/bills`, { method: 'POST', body: { purchaseBillId: billId, amountPaise: amountPaise ?? bill!.taxablePaise } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: HIRES_KEY });
      toast.success('Bill linked');
      onClose();
    },
  });
  const submit = () => {
    setTried(true);
    if (!bill || save.isPending) return;
    save.mutate();
  };
  return (
    <Dialog
      title="Link a hire bill"
      description={`${hire.description} from ${hire.partyName}. Choose its approved bill for this site.`}
      icon={Link2}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={submit}>
            Link bill
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error ?? bills.error} />
        <Field label="Bill" error={tried && !bill ? 'Choose the bill' : undefined} hint={bills.isSuccess && choices.length === 0 ? 'No approved bill of this supplier for this site is left to link.' : undefined}>
          <Select value={billId} onChange={(e) => { setBillId(e.target.value); setAmountPaise(null); }}>
            <option value="">Choose the bill</option>
            {choices.map((b) => (
              <option key={b.id} value={b.id}>
                {`${b.billNo} · ${formatDate(b.billDate)} · ${formatRupees(b.taxablePaise)}`}
              </option>
            ))}
          </Select>
        </Field>
        {bill && (
          <Field label="Amount for this hire (before GST)" hint="The whole bill, unless part of it is for something else.">
            <MoneyInput value={amountPaise ?? bill.taxablePaise} onChange={setAmountPaise} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
