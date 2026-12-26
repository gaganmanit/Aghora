import { can, CLIENT_MATERIAL_KIND_LABEL, CLIENT_MATERIAL_KINDS, CLIENT_MATERIAL_TAX_NOTE, type ClientMaterialKind } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PackageOpen, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { useRequestId } from '../../components/useRequestId';
import { BackLink, Button, Card, cn, DocPageSkeleton, Field, formatDate, Input, PageHeader, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { PhotoPicker } from '../site/parts';

/**
 * Pass 12, 3.9: material the client supplies, by quantity only. What is with us per material, then
 * each move. Received and broken need a photo, filed in the site's Documents. No value for anyone:
 * nothing here posts or is stock. Built for a supervisor's phone.
 */

interface Balance { material: string; unit: string; receivedQty: string; usedQty: string; returnedQty: string; brokenQty: string; balanceQty: string }
interface Move { id: string; material: string; unit: string; movedOn: string; kind: ClientMaterialKind; qty: string; note: string | null; photoDocumentId: string | null; createdByName: string | null }
interface ClientMaterialData { bookingId: string; bookingNo: string; projectId: string; materials: Balance[]; moves: Move[] }

const key = (id: string) => ['client-material', id];
const num = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const KIND_HINT: Record<ClientMaterialKind, string> = {
  received: 'Arrived at site',
  used: 'Fixed in the work',
  returned: 'Given back',
  broken: 'Damaged on site',
};

export function ClientMaterialPage({ id }: { id: string }) {
  const me = useMe().data;
  const q = useQuery({ queryKey: key(id), queryFn: () => api<ClientMaterialData>(`/api/bookings/${id}/client-material`) });
  const [recording, setRecording] = useState(false);
  if (q.error && !q.data) return <DocLoadError error={q.error} backTo={`/jobs/${id}`} backLabel="Job" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  const d = q.data;
  const records = can(me.role, 'grn.create');
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<BackLink to={`/jobs/${id}`}>{`Job ${d.bookingNo}`}</BackLink>}
        title="Client's material"
        description="Material the client buys and we fix. Counted by quantity only."
        actions={records && !recording ? <Button icon={PackageOpen} onClick={() => setRecording(true)}>Record</Button> : undefined}
      />
      <div className="space-y-5">
        {recording && <MoveForm d={d} onDone={() => setRecording(false)} />}
        <Card title="With us now" flush>
          {d.materials.length === 0 ? (
            <p className="px-4 py-3 text-sm text-slate-600 md:px-5">Nothing from the client yet.</p>
          ) : (
            <ul aria-label="Client's material" className="divide-y divide-slate-100">
              {d.materials.map((m) => (
                <li key={`${m.material}:${m.unit}`} className="px-4 py-3 md:px-5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 font-medium text-slate-900">{m.material}</p>
                    <p className="shrink-0 font-semibold text-slate-900 tabular-nums">{`${num(m.balanceQty)} ${m.unit} with us`}</p>
                  </div>
                  <p className="mt-0.5 text-label text-slate-600 tabular-nums">
                    {`Received ${num(m.receivedQty)} · Used ${num(m.usedQty)} · Returned ${num(m.returnedQty)} · Broken ${num(m.brokenQty)}`}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-slate-100 px-4 py-2 text-label text-slate-500 md:px-5">{CLIENT_MATERIAL_TAX_NOTE}</p>
        </Card>
        {d.moves.length > 0 && (
          <Card title="Each move" flush>
            <ul aria-label="Moves" className="divide-y divide-slate-100">
              {[...d.moves].reverse().map((m) => (
                <li key={m.id} className="px-4 py-2.5 text-sm md:px-5">
                  <p className="text-slate-900">
                    <span className="font-medium">{CLIENT_MATERIAL_KIND_LABEL[m.kind]}</span>
                    {` ${num(m.qty)} ${m.unit} · ${m.material}`}
                  </p>
                  <p className="text-label text-slate-500">
                    {formatDate(m.movedOn)}
                    {m.createdByName ? ` · ${m.createdByName}` : ''}
                    {m.photoDocumentId ? ' · Photo filed' : ''}
                    {m.note ? ` · ${m.note}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}

function MoveForm({ d, onDone }: { d: ClientMaterialData; onDone: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<ClientMaterialKind>('received');
  const [material, setMaterial] = useState(d.materials.length === 1 ? d.materials[0]!.material : '');
  const [unit, setUnit] = useState(d.materials.length === 1 ? d.materials[0]!.unit : '');
  const [qty, setQty] = useState('');
  const [movedOn, setMovedOn] = useState(todayIst());
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  // The photo already filed, so a retry does not file it twice.
  const filed = useRef<{ file: File; id: string } | null>(null);
  const needsPhoto = kind === 'received' || kind === 'broken';
  const errors = {
    material: material.trim().length < 2 ? 'Name the material' : undefined,
    unit: !unit.trim() ? 'Give the unit' : undefined,
    qty: !(/^\d{1,11}(\.\d{1,3})?$/.test(qty.trim()) && Number(qty) > 0) ? 'Enter the quantity' : undefined,
    photo: needsPhoto && photos.length === 0 ? 'photo' : undefined,
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  const requestId = useRequestId({ kind, material: material.trim(), unit: unit.trim(), qty: qty.trim(), movedOn, note: note.trim(), photo: needsPhoto ? photos[0]?.name ?? null : null });
  const save = useMutation({
    mutationFn: async () => {
      let photoDocumentId: string | null = null;
      if (needsPhoto && photos[0]) {
        if (filed.current?.file === photos[0]) photoDocumentId = filed.current.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Client's material ${kind}: ${material.trim()} (${d.bookingNo})`.slice(0, 200), category: 'project', projectId: d.projectId, folder: 'Client material' }));
          form.append('file', await shrinkPhoto(photos[0]));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          filed.current = { file: photos[0], id: doc.id };
          photoDocumentId = doc.id;
        }
      }
      return api(`/api/bookings/${d.bookingId}/client-material`, {
        method: 'POST',
        body: { material: material.trim(), unit: unit.trim(), movedOn, kind, qty: qty.trim(), ...(photoDocumentId ? { photoDocumentId } : {}), ...(note.trim() ? { note: note.trim() } : {}), requestId },
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: key(d.bookingId) });
      toast.success('Recorded.');
      onDone();
    },
  });
  const known = d.materials.map((m) => m.material);
  return (
    <Card title="Record client's material" bodyClassName="space-y-4 p-4 md:p-5">
      <div role="radiogroup" aria-label="What happened" className="grid grid-cols-2 gap-2">
        {CLIENT_MATERIAL_KINDS.map((k) => (
          <label
            key={k}
            className={cn(
              'flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border px-3 py-2 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15',
              kind === k ? 'border-blue-500 bg-blue-50/60' : 'border-slate-200 bg-white',
            )}
          >
            <input type="radio" name="client-material-kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
            <span className="text-sm font-semibold text-slate-900">{CLIENT_MATERIAL_KIND_LABEL[k]}</span>
            <span className="text-label text-slate-500" aria-hidden="true">{KIND_HINT[k]}</span>
          </label>
        ))}
      </div>
      <Field label="Material" error={show('material')}>
        <Input
          list="client-material-names"
          value={material}
          maxLength={120}
          placeholder="Vitrified tiles 600 x 600"
          onChange={(e) => {
            setMaterial(e.target.value);
            const hit = d.materials.find((m) => m.material === e.target.value);
            if (hit) setUnit(hit.unit);
          }}
        />
      </Field>
      <datalist id="client-material-names">
        {known.map((m) => <option key={m} value={m} />)}
      </datalist>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Quantity" error={show('qty')}>
          <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="Unit" error={show('unit')}>
          <Input value={unit} maxLength={20} placeholder="boxes" onChange={(e) => setUnit(e.target.value)} />
        </Field>
      </div>
      <Field label="Date">
        <Input type="date" value={movedOn} max={todayIst()} onChange={(e) => setMovedOn(e.target.value)} />
      </Field>
      {needsPhoto && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Photo of the material</p>
          <PhotoPicker files={photos.slice(0, 1)} onChange={(f) => setPhotos(f.slice(-1))} required invalid={!!show('photo')} hint="Filed in this site's Documents" />
        </div>
      )}
      <Field label="Note (optional)">
        <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <ErrorBanner error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          icon={Send}
          className="min-h-11 flex-1 sm:flex-none"
          loading={save.isPending}
          onClick={() => {
            setTried(true);
            if (Object.values(errors).every((e) => !e)) save.mutate();
          }}
        >
          Save
        </Button>
        <Button variant="secondary" className="min-h-11" onClick={onDone}>Cancel</Button>
      </div>
    </Card>
  );
}
