import { ERROR_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { Dialog } from '../../components/ui/Dialog';
import { Field } from '../../components/ui/Field';
import { Input } from '../../components/ui/Input';
import { formatDate } from '../../components/ui/format';
import { todayIst } from '../../workflow';
import { HIRES_KEY, type HireRow } from './HireForm';
import { PhotoPicker } from './parts';

/** GET /api/equipment-hires/:id/meter: the site's readings on a hire. No rate or money. */
export interface MeterLog {
  id: string;
  date: string;
  meterStart: string | null;
  meterEnd: string | null;
  hours: string | null;
  trips: number | null;
  idleHours: string | null;
  note: string | null;
  photosNeeded: number;
  photoCount: number;
  createdByName: string | null;
}

const READING_RE = /^\d{1,9}(\.\d)?$/;
const SHOWN_BELOW = ['METER_DAY_RECORDED', 'METER_END_BELOW_START'];

/**
 * Pass 13, 1.4: the day's reading on a hire by the hour (meter at start and end, a photo of
 * each) or by the trip (trips, a photo of the slips). One reading a day; a second for the same
 * day is refused with a way to open the saved one. Idle hours are kept for the office to read
 * against the hire's terms; they are not taken off.
 */
export function HireMeterForm({ hire, onClose }: { hire: HireRow; onClose: () => void }) {
  const qc = useQueryClient();
  const logsKey = [...HIRES_KEY, 'meter', hire.id];
  const logs = useQuery({ queryKey: logsKey, queryFn: () => api<MeterLog[]>(`/api/equipment-hires/${hire.id}/meter`) });
  const [mode, setMode] = useState<'hour' | 'trip'>(hire.meterKind === 'trip' ? 'trip' : 'hour');
  const either = hire.meterKind === 'either';
  const [date, setDate] = useState(todayIst());
  const [meterStart, setMeterStart] = useState('');
  const [meterEnd, setMeterEnd] = useState('');
  const [trips, setTrips] = useState('');
  const [idle, setIdle] = useState('');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const saved = useRef<{ id: string; uploaded: number } | null>(null);
  const [uploaded, setUploaded] = useState(0);
  // Each photo keeps one upload key, so a retry after a dropped connection does not add it twice.
  const keys = useRef(new WeakMap<File, string>());
  const keyOf = (f: File) => {
    let k = keys.current.get(f);
    if (!k) keys.current.set(f, (k = crypto.randomUUID()));
    return k;
  };
  const body = {
    date,
    ...(mode === 'hour' ? { meterStart: meterStart.trim(), meterEnd: meterEnd.trim(), ...(idle.trim() ? { idleHours: idle.trim() } : {}) } : { trips: Number(trips) }),
    ...(note.trim() ? { note: note.trim() } : {}),
  };
  const requestId = useRequestId([hire.id, body]);
  const needed = mode === 'hour' ? 2 : 1;
  const errors = {
    meterStart: mode === 'hour' && !READING_RE.test(meterStart.trim()) ? 'Enter the reading at the start of the day' : undefined,
    meterEnd:
      mode === 'hour' && !READING_RE.test(meterEnd.trim())
        ? 'Enter the reading at the end of the day'
        : mode === 'hour' && Number(meterEnd) < Number(meterStart)
          ? ERROR_MESSAGES.METER_END_BELOW_START
          : undefined,
    trips: mode === 'trip' && !(Number.isInteger(Number(trips)) && Number(trips) > 0) ? 'Enter the trips, 1 or more' : undefined,
    photos: photos.length < needed ? (needed === 2 ? 'Add a photo of the meter at the start and at the end.' : 'Add a photo of the trip slips.') : undefined,
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  const hours = mode === 'hour' && !errors.meterStart && !errors.meterEnd ? (Number(meterEnd) - Number(meterStart)).toFixed(1) : null;

  const save = useMutation({
    mutationFn: async () => {
      if (!saved.current) {
        const log = await api<MeterLog>(`/api/equipment-hires/${hire.id}/meter`, { method: 'POST', body: { ...body, requestId } });
        saved.current = { id: log.id, uploaded: 0 };
      }
      const s = saved.current;
      for (const [i, f] of photos.entries()) {
        if (i < s.uploaded) continue;
        await uploadAttachment('hire_meter_log', s.id, f, keyOf(f));
        s.uploaded = i + 1;
        setUploaded(s.uploaded);
      }
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: logsKey }), qc.invalidateQueries({ queryKey: HIRES_KEY })]);
      saved.current = null;
      setUploaded(0);
      setPhotos([]);
      setMeterStart(meterEnd);
      setMeterEnd('');
      setTrips('');
      setIdle('');
      setNote('');
      setTried(false);
    },
  });
  const code = save.error instanceof ApiError ? save.error.code : null;
  const list = logs.data ?? [];
  const last = [...list].reverse().find((l) => l.meterEnd !== null);

  return (
    <Dialog
      title="Meter and trips"
      description={`${hire.description} from ${hire.partyName}, ${hire.projectCode}.`}
      icon={Gauge}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            type="submit"
            form="hire-meter-form"
            loading={save.isPending}
          >
            Save reading
          </Button>
        </>
      }
    >
      <form
        id="hire-meter-form"
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (save.isPending || Object.values(errors).some(Boolean)) return;
          save.mutate();
        }}
      >
        <ErrorBanner error={save.error} shownBelow={SHOWN_BELOW} />
        {code === 'METER_DAY_RECORDED' && (
          <Callout
            tone="warning"
            action={
              <Button size="sm" variant="secondary" onClick={() => setOpened(date)}>
                Open
              </Button>
            }
          >
            {save.error!.message}
          </Callout>
        )}
        {either && (
          <div role="radiogroup" aria-label="Reading" className="grid grid-cols-2 gap-2">
            {(['hour', 'trip'] as const).map((m) => (
              <label key={m} className={`flex min-h-11 items-center justify-center rounded-lg border text-sm font-medium ${mode === m ? 'border-blue-500 bg-blue-50/60 text-blue-900' : 'border-slate-200 bg-white text-slate-700'}`}>
                <input type="radio" name="hire-meter-mode" className="sr-only" checked={mode === m} onChange={() => setMode(m)} />
                {m === 'hour' ? 'Meter hours' : 'Trips'}
              </label>
            ))}
          </div>
        )}
        <Field label="Date">
          <Input type="date" inputSize="lg" value={date} min={hire.onHire} max={hire.offHire ?? todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {mode === 'hour' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Meter at start" error={show('meterStart')} hint={last ? `Last closing ${last.meterEnd}` : undefined}>
                <Input inputMode="decimal" inputSize="lg" value={meterStart} onChange={(e) => setMeterStart(e.target.value)} />
              </Field>
              <Field label="Meter at end" error={show('meterEnd') ?? (code === 'METER_END_BELOW_START' ? save.error!.message : undefined)}>
                <Input inputMode="decimal" inputSize="lg" value={meterEnd} onChange={(e) => setMeterEnd(e.target.value)} />
              </Field>
            </div>
            {hours !== null && <p className="text-sm font-medium text-slate-800">{hours} hours worked</p>}
            <Field label="Idle hours (optional)" hint="Kept for the office. Not taken off the hours.">
              <Input inputMode="decimal" value={idle} onChange={(e) => setIdle(e.target.value)} />
            </Field>
          </>
        ) : (
          <Field label="Trips" error={show('trips')}>
            <Input inputMode="numeric" inputSize="lg" value={trips} onChange={(e) => setTrips(e.target.value)} />
          </Field>
        )}
        <Field label="Note (optional)">
          <Input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">{mode === 'hour' ? 'Photos of the meter, start and end' : 'Photo of the trip slips'}</p>
          <PhotoPicker files={photos} onChange={setPhotos} uploaded={uploaded} required invalid={!!show('photos')} />
          {show('photos') && <p className="mt-1 text-sm text-red-700">{show('photos')}</p>}
        </div>
      </form>
      <section aria-labelledby="meter-logs-h" className="mt-6">
        <h3 id="meter-logs-h" className="text-sm font-semibold text-slate-900">
          Readings
          {list.length > 0 && hire.hoursRecorded != null && ` · ${hire.hoursRecorded} hours`}
          {list.length > 0 && hire.tripsRecorded != null && ` · ${hire.tripsRecorded} trips`}
        </h3>
        <ErrorBanner error={logs.error} />
        {logs.data && list.length === 0 && <p className="text-sm text-slate-500">No readings yet.</p>}
        <ul className="mt-2 divide-y divide-slate-100">
          {[...list].reverse().map((l) => (
            <li key={l.id} className={`py-2 text-sm ${opened === l.date ? 'rounded-md bg-amber-50 px-2 ring-1 ring-amber-200' : ''}`} aria-current={opened === l.date ? 'true' : undefined}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium text-slate-900">{formatDate(l.date)}</span>
                <span className="tabular-nums text-slate-800">{l.hours !== null ? `${l.hours} h` : `${l.trips} ${l.trips === 1 ? 'trip' : 'trips'}`}</span>
              </div>
              <p className="text-label text-slate-500">
                {l.hours !== null && `${l.meterStart} to ${l.meterEnd}`}
                {l.idleHours && ` · ${l.idleHours} idle`}
                {` · ${l.photoCount} of ${l.photosNeeded} photos`}
                {l.createdByName && ` · ${l.createdByName}`}
              </p>
              {l.note && <p className="text-label text-slate-600">{l.note}</p>}
            </li>
          ))}
        </ul>
      </section>
    </Dialog>
  );
}
