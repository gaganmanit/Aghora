import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Camera, Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ERROR_MESSAGES } from '@aghora/shared';
import { api, ApiError, isQueued, sendOrQueue } from '../../api';
import { useMe } from '../../auth';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { BackLink, Button, Callout, Card, Field, formatDateShort, IconButton, Input, LoadingState, PageHeader, Select, StickyBar, Textarea } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { useItems } from './parts';
import { refreshProcurement } from './refresh';
import { DELIVERIES_PATH, type GrnDetail } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const validQty = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;
let nextKey = 1;
interface Row { key: number; itemId: string; qty: string }
const blank = (): Row => ({ key: nextKey++, itemId: '', qty: '' });

/** The supplier pick list for site staff: active vendors, names only (the one hires use). */
const useSiteSuppliers = () =>
  useQuery({ queryKey: ['equipment-hires', 'suppliers'], queryFn: () => api<Array<{ id: string; name: string }>>('/api/equipment-hires/suppliers') });

/**
 * Pass 9, 1.5: sand or bricks that came on a phone call, before the office made the order.
 * The site records what came: supplier, items and quantities, challan and photos. No rate is
 * asked. The delivery stays a draft until the office makes and approves its order.
 */
export function GrnWithoutOrderPage() {
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={DELIVERIES_PATH}>All deliveries</BackLink>}
        title="Delivery without an order"
        description="Material that came before the office made the order. Count what came and photograph the challan; the office adds the order and its rates."
      />
      <GrnWithoutOrderForm />
    </div>
  );
}

function GrnWithoutOrderForm() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();
  const suppliers = useSiteSuppliers();
  const items = useItems();
  const photoId = useId();
  const activeProjects = useMemo(() => (projects.data ?? []).filter((p) => p.status === 'active'), [projects.data]);
  const [projectId, setProjectId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [grnDate, setGrnDate] = useState(todayIst());
  const [challanNo, setChallanNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  // Once saved, a retry only sends the photos still to go up; it never saves the delivery twice.
  const saved = useRef<{ id: string; uploaded: number } | null>(null);
  const previews = useMemo(() => photos.map((f) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : '')), [photos]);
  useEffect(() => () => previews.forEach((p) => p && URL.revokeObjectURL(p)), [previews]);
  useEffect(() => {
    if (!projectId && activeProjects.length === 1) setProjectId(activeProjects[0]!.id);
  }, [projectId, activeProjects]);

  const usable = (items.data ?? []).filter((i) => i.active);
  const unitOf = (itemId: string) => usable.find((i) => i.id === itemId)?.uom ?? '';
  const rowErr = (r: Row) => ({
    itemId: !r.itemId ? 'Choose the item' : rows.some((o) => o !== r && o.itemId === r.itemId) ? 'This item is already on the list' : undefined,
    qty: !validQty(r.qty) ? 'Enter the quantity that came' : undefined,
  });
  const headErr = {
    projectId: !projectId ? 'Choose the site' : undefined,
    vendorId: !vendorId ? 'Choose the supplier' : undefined,
    grnDate: !/^\d{4}-\d{2}-\d{2}$/.test(grnDate) ? 'Choose the date' : grnDate > todayIst() ? 'Cannot be a future date' : undefined,
  };
  const invalid = Object.values(headErr).some(Boolean) || rows.some((r) => Object.values(rowErr(r)).some(Boolean));
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const me = useMe().data;
  // Review I-4: one id per delivery meant, kept across retries and refusals until the form changes.
  const requestId = useRequestId({ projectId, vendorId, grnDate, challanNo, vehicleNo, notes, rows });
  // Pass 13, 1.1: each photo keeps one upload id, so a save sent again from the outbox files it once.
  const photoKeys = useRef(new WeakMap<File, string>());
  const keyOf = (f: File) => {
    const k = photoKeys.current.get(f) ?? crypto.randomUUID();
    photoKeys.current.set(f, k);
    return k;
  };
  const [queued, setQueued] = useState(false);
  const save = useMutation({
    // Pass 13, 1.1: run with no signal too, so the save reaches the outbox instead of waiting paused.
    networkMode: 'always',
    retry: false,
    onMutate: () => setQueued(false),
    mutationFn: async () => {
      const body = {
        withoutOrder: true,
        // Review I-4: the same id on every retry, so a lost answer does not make two deliveries.
        requestId,
        ...(me ? { expectedOperatorId: me.id } : {}),
        projectId,
        vendorId,
        grnDate,
        challanNo: challanNo.trim() || null,
        vehicleNo: vehicleNo.trim() || null,
        notes: notes.trim() || null,
        lines: rows.map((r) => ({ itemId: r.itemId, qtyReceived: r.qty.trim() })),
      };
      const small = await Promise.all(photos.map(async (f) => ({ key: keyOf(f), file: await shrinkPhoto(f) })));
      const site = activeProjects.find((p) => p.id === projectId)?.code ?? 'site';
      const supplier = suppliers.data?.find((v) => v.id === vendorId)?.name ?? 'supplier';
      const draft = {
        userId: me?.id ?? '',
        kind: 'grn_without_order' as const,
        label: `Delivery from ${supplier}, ${site}, ${formatDateShort(grnDate)}`,
        summary: [
          `Site: ${site}`,
          `Supplier: ${supplier}`,
          `Date: ${grnDate}`,
          ...rows.map((r) => `${usable.find((i) => i.id === r.itemId)?.name ?? 'Item'}: ${r.qty.trim()} ${unitOf(r.itemId)}`.trim()),
          ...(challanNo.trim() ? [`Challan: ${challanNo.trim()}`] : []),
        ],
        createPath: '/api/grns',
        body: body as typeof body & { requestId: string },
        docType: 'grn' as const,
        files: small.map(({ key, file }) => ({ blob: file, name: file.name, type: file.type, requestId: key })),
        submitPath: null,
        openPath: '/deliveries/:id',
      };
      return sendOrQueue(draft, async () => {
        if (!saved.current) {
          const made = await api<GrnDetail>('/api/grns', { method: 'POST', body });
          saved.current = { id: made.id, uploaded: 0 };
        }
        const s = saved.current;
        for (const { key, file } of small.slice(s.uploaded)) {
          await uploadAttachment('grn', s.id, file, key);
          s.uploaded += 1;
        }
        return s.id;
      });
    },
    onSuccess: async (id) => {
      if (isQueued(id)) {
        saved.current = null;
        setRows([blank()]);
        setPhotos([]);
        setChallanNo('');
        setVehicleNo('');
        setNotes('');
        setTried(false);
        setQueued(true);
        return;
      }
      await refreshProcurement(qc);
      void navigate({ to: '/deliveries/$id', params: { id } });
    },
  });

  const loadError = [projects, suppliers, items].find((q) => q.error && q.data === undefined)?.error;
  if (loadError) return <ErrorBanner error={loadError} />;
  if (!projects.data || !suppliers.data || !items.data) return <LoadingState />;
  const locked = !!saved.current;

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!invalid && !save.isPending) save.mutate();
      }}
    >
      <ErrorBanner error={save.error} />
      {queued && (
        <Callout tone="warning" role="status" title={ERROR_MESSAGES.OUTBOX_SAVED} />
      )}
      {locked && save.isError && (
        <Callout tone="warning" role="alert" title="The delivery is saved">
          <p>Some photos did not go up. Save again to send the rest; the delivery is not saved twice.</p>
        </Callout>
      )}
      <fieldset disabled={locked} className="space-y-5">
        <Card title="Where and from whom">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Site" error={tried ? headErr.projectId : undefined}>
              <Select value={projectId} aria-invalid={tried && !!headErr.projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Choose the site</option>
                {activeProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Supplier" error={tried ? headErr.vendorId : undefined}>
              <Select value={vendorId} aria-invalid={tried && !!headErr.vendorId} onChange={(e) => setVendorId(e.target.value)}>
                <option value="">Choose the supplier</option>
                {suppliers.data.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Date received" error={tried ? headErr.grnDate : undefined}>
              <Input type="date" inputSize="lg" max={todayIst()} value={grnDate} onChange={(e) => setGrnDate(e.target.value)} />
            </Field>
            <Field label="Challan no.">
              <Input inputSize="lg" maxLength={60} value={challanNo} onChange={(e) => setChallanNo(e.target.value)} />
            </Field>
            <Field label="Vehicle no.">
              <Input inputSize="lg" maxLength={30} value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} />
            </Field>
          </div>
        </Card>

        <Card title="What came" description="Only the quantities. The office adds the rates when it makes the order.">
          <ul className="space-y-4">
            {rows.map((r, idx) => {
              const n = idx + 1;
              const err: Partial<ReturnType<typeof rowErr>> = tried ? rowErr(r) : {};
              return (
                <li key={r.key} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
                  <Field label={`Item ${n}`} error={err.itemId}>
                    <Select aria-label={`Line ${n} item`} value={r.itemId} aria-invalid={!!err.itemId} onChange={(e) => setRow(r.key, { itemId: e.target.value })}>
                      <option value="">Choose the item</option>
                      {usable.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={unitOf(r.itemId) ? `Received (${unitOf(r.itemId)})` : 'Received'} error={err.qty}>
                    <Input
                      inputMode="decimal"
                      inputSize="lg"
                      className="text-right text-lg font-semibold tabular-nums"
                      aria-label={`Line ${n} quantity received`}
                      aria-invalid={!!err.qty}
                      value={r.qty}
                      onChange={(e) => setRow(r.key, { qty: e.target.value })}
                    />
                  </Field>
                  {rows.length > 1 && <IconButton icon={Trash2} label={`Remove line ${n}`} onClick={() => setRows((rs) => rs.filter((o) => o.key !== r.key))} />}
                </li>
              );
            })}
          </ul>
          {rows.length < 50 && (
            <Button type="button" variant="secondary" icon={Plus} className="mt-4" onClick={() => setRows((rs) => [...rs, blank()])}>
              Add another item
            </Button>
          )}
        </Card>

        <Card title="Photos" description="The challan and the material as unloaded.">
          <div className="space-y-3">
            {previews.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {previews.map((p, i) => (
                  <li key={`${i}-${p}`} className="relative">
                    <img src={p} alt={`Photo ${i + 1}`} className="size-24 rounded-lg object-cover ring-1 ring-slate-200" />
                    <IconButton icon={Trash2} size="sm" label={`Remove photo ${i + 1}`} className="absolute top-1 right-1 bg-white/90 shadow-sm ring-1 ring-slate-200" onClick={() => setPhotos((ps) => ps.filter((_, j) => j !== i))} />
                  </li>
                ))}
              </ul>
            )}
            <label
              htmlFor={photoId}
              className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3 hover:border-blue-400 hover:bg-blue-50/40"
            >
              <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
                <Camera className="size-4" aria-hidden="true" />
              </span>
              <span className="text-sm">
                <span className="block font-medium text-slate-900">{photos.length ? 'Take another photo' : 'Take a photo'}</span>
                <span className="block text-label text-slate-500">Opens the camera on a phone</span>
              </span>
              <input
                id={photoId}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  setPhotos((ps) => [...ps, ...files]);
                }}
              />
            </label>
          </div>
        </Card>

        <Card title="Note (optional)">
          <Textarea rows={2} aria-label="Note" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Ordered on the phone by the site engineer" />
        </Card>
      </fieldset>

      <StickyBar>
        <div className="flex items-center justify-end gap-2">
          <Button type="submit" icon={Save} loading={save.isPending}>
            Save delivery
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
