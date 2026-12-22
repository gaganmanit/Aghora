import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, Truck } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Dialog, Field, Input, Select, Textarea, toast } from '../../components/ui';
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
  ratePaise?: number;
  ratePer?: 'day' | 'month';
  onHire: string;
  offHire: string | null;
  note: string | null;
  daysOnHire: number;
  chargePaise?: number;
  createdAt: string;
}

export const HIRES_KEY = ['equipment-hires'] as const;
const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;

/**
 * A hire recorded at the site: supplier, what is hired and how many, the rate agreed per day or
 * month, and the on-hire date. The rate goes to the office; a supervisor does not see it again.
 */
export function HireForm({ projectId: initialProject, onClose }: { projectId?: string; onClose: () => void }) {
  const qc = useQueryClient(), formId = useId();
  const sites = useSites().data ?? [];
  const suppliers = useQuery({ queryKey: [...HIRES_KEY, 'suppliers'], queryFn: () => api<Array<{ id: string; name: string }>>('/api/equipment-hires/suppliers') });
  const [projectId, setProjectId] = useState(initialProject ?? '');
  const site = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const [partyId, setPartyId] = useState('');
  const [description, setDescription] = useState('');
  const [qty, setQty] = useState('1');
  const [ratePaise, setRatePaise] = useState<number | null>(null);
  const [ratePer, setRatePer] = useState<'day' | 'month'>('day');
  const [onHire, setOnHire] = useState(todayIst());
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const errs = {
    site: site ? undefined : 'Choose the site',
    party: partyId ? undefined : 'Choose the supplier',
    description: description.trim().length >= 2 ? undefined : 'Say what is hired',
    qty: QTY_RE.test(qty.trim()) && Number(qty) > 0 ? undefined : 'A number',
    rate: ratePaise !== null && Number.isFinite(ratePaise) && ratePaise > 0 ? undefined : 'Enter the rate agreed',
  };
  const err = (k: keyof typeof errs) => (tried ? errs[k] : undefined);
  const save = useMutation({
    mutationFn: () =>
      api<HireRow>('/api/equipment-hires', {
        method: 'POST',
        body: { projectId: site, partyId, description: description.trim(), qty: qty.trim(), ratePaise, ratePer, onHire, note: note.trim() || null },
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
        <Field label="Rate agreed (₹)" error={err('rate')} hint="Each, for the period chosen. Only the office sees it once saved.">
          <MoneyInput value={ratePaise} invalid={!!err('rate')} onChange={setRatePaise} />
        </Field>
        <Field label="Per">
          <Select value={ratePer} onChange={(e) => setRatePer(e.target.value as 'day' | 'month')}>
            <option value="day">Day</option>
            <option value="month">Month</option>
          </Select>
        </Field>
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
