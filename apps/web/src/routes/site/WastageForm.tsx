import { WASTAGE_REASON_LABEL, WASTAGE_REASONS, type WastageReason } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Send } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Card, cn, Field, Input, PageHeader, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';
import { ContractorSelect, PhotoPicker, QtyStepper, SiteSelect } from './parts';
import { docKey, listKey, QTY_RE, qtyUnit, STOCK_CONTROL_PATH, type WastageDetail } from './types';

/** /stock-control/wastage/new: log material lost at site from a phone. */
export function NewWastagePage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={STOCK_CONTROL_PATH}>Stock control</BackLink>} title="Log wastage" description="What was lost, how much and why, with a photo. A manager approves it before stock and costs change." />
      <WastageForm onDone={(w) => void navigate({ to: '/stock-control/wastage/$id', params: { id: w.id } })} />
    </div>
  );
}

/** /stock-control/wastage/$id/edit: change a draft (its creator). */
export function EditWastagePage({ id }: { id: string }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: docKey('wastage', id), queryFn: () => api<WastageDetail>(`/api/wastage/${id}`) });
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return null;
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={`/stock-control/wastage/${id}`}>Back to the log</BackLink>} title="Edit wastage" />
      <WastageForm initial={q.data} onDone={(w) => void navigate({ to: '/stock-control/wastage/$id', params: { id: w.id } })} />
    </div>
  );
}

export function WastageForm({ initial, onDone }: { initial?: WastageDetail; onDone: (w: WastageDetail) => void }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(initial?.projectId ?? '');
  const [wastageDate, setDate] = useState(initial?.wastageDate ?? todayIst());
  const [itemId, setItemId] = useState(initial?.itemId ?? '');
  const [qty, setQty] = useState(initial ? String(Number(initial.qty)) : '');
  const [reason, setReason] = useState<WastageReason | ''>(initial?.reason ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [contractorId, setContractorId] = useState(initial?.contractorId ?? '');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const [draft, setDraft] = useState<{ id: string; uploaded: number } | null>(initial ? { id: initial.id, uploaded: 0 } : null);
  const hadPhotos = (initial?.attachments.length ?? 0) > 0;

  const stock = useQuery({
    queryKey: ['stock', 'balances', projectId],
    queryFn: () => api<StockBalance[]>(`/api/stock/balances?projectId=${projectId}`),
    enabled: !!projectId,
  });
  const onHand = useMemo(() => (stock.data ?? []).filter((b) => Number(b.qty) > 0 || b.itemId === itemId), [stock.data, itemId]);
  const item = onHand.find((b) => b.itemId === itemId);

  const errors = {
    projectId: !projectId ? 'Choose the site' : undefined,
    itemId: !itemId ? 'Choose the material' : undefined,
    qty: !QTY_RE.test(qty.trim()) || Number(qty) <= 0 ? 'Enter how much was lost' : item && Number(qty) > Number(item.qty) ? `Only ${qtyUnit(item.qty, item.uom)} on hand` : undefined,
    reason: !reason ? 'Choose a reason' : undefined,
    note: !note.trim() ? 'Say what happened' : undefined,
    photos: !hadPhotos && photos.length === 0 ? 'Add a photo' : undefined,
  };
  const validFor = (submit: boolean) => Object.entries(errors).every(([k, e]) => !e || (!submit && k === 'photos'));
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const body = { wastageDate, itemId, qty: qty.trim(), reason, note: note.trim(), contractorId: contractorId || null };
      let id = draft?.id;
      let uploaded = draft?.uploaded ?? 0;
      if (id) await api(`/api/wastage/${id}`, { method: 'PATCH', body });
      else id = (await api<WastageDetail>('/api/wastage', { method: 'POST', body: { projectId, ...body } })).id;
      setDraft({ id, uploaded });
      for (const f of photos.slice(uploaded)) {
        await uploadAttachment('wastage', id, f);
        uploaded += 1;
        setDraft({ id, uploaded });
      }
      const saved = submit ? await api<WastageDetail>(`/api/wastage/${id}/submit`, { method: 'POST', body: {} }) : await api<WastageDetail>(`/api/wastage/${id}`);
      return { saved, submit };
    },
    onSuccess: async ({ saved, submit }) => {
      qc.setQueryData(docKey('wastage', saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('wastage') }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(submit ? 'Sent for approval' : 'Draft saved');
      onDone(saved);
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (!validFor(submit)) return;
    save.mutate(submit);
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <Card title="Where and when">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Site" error={show('projectId')}>
            <SiteSelect
              value={projectId}
              disabled={!!initial}
              aria-invalid={!!show('projectId')}
              onChange={(id) => {
                setProjectId(id);
                if (!initial) setItemId('');
              }}
            />
          </Field>
          <Field label="Date">
            <Input type="date" value={wastageDate} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card title="What was lost">
        <div className="space-y-4">
          <Field label="Material" error={show('itemId')} hint={projectId && stock.data && onHand.length === 0 ? 'No stock at this site' : undefined}>
            <Select value={itemId} disabled={!projectId} aria-invalid={!!show('itemId')} onChange={(e) => setItemId(e.target.value)}>
              <option value="">{projectId ? 'Choose the material' : 'Choose the site first'}</option>
              {onHand.map((b) => (
                <option key={b.itemId} value={b.itemId}>
                  {b.itemName} · {qtyUnit(b.qty, b.uom)} on hand
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <span className="mb-1.5 block text-sm font-medium text-slate-700" aria-hidden="true">
              Quantity lost
            </span>
            <QtyStepper label="Quantity lost" value={qty} onChange={setQty} unit={item?.uom ?? 'qty'} invalid={!!show('qty')} />
            {show('qty') ? (
              <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                {errors.qty}
              </p>
            ) : (
              item && <p className="mt-1.5 text-label text-slate-500">{qtyUnit(item.qty, item.uom)} on hand at this site</p>
            )}
          </div>
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-700">Reason</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {WASTAGE_REASONS.map((r) => (
                <label
                  key={r}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center justify-center rounded-lg px-3 py-2 text-center text-sm font-medium ring-1 transition-colors ring-inset has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/30',
                    reason === r ? 'bg-blue-50 text-blue-800 ring-blue-500' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
                  )}
                >
                  <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="sr-only" />
                  {WASTAGE_REASON_LABEL[r]}
                </label>
              ))}
            </div>
            {show('reason') && (
              <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                {errors.reason}
              </p>
            )}
          </fieldset>
          <Field label="What happened" error={show('note')}>
            <Textarea rows={2} maxLength={500} value={note} aria-invalid={!!show('note')} placeholder="e.g. Bags torn while unloading in rain" onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field label="Contractor responsible (optional)" hint="Their RA bill will deduct the value once approved">
            <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Nobody / not known" />
          </Field>
        </div>
      </Card>

      <Card title="Photo" description={hadPhotos ? 'Photos already attached stay with the log.' : 'Needed before it goes for approval.'}>
        <PhotoPicker files={photos} onChange={setPhotos} uploaded={draft && !initial ? draft.uploaded : 0} required={!hadPhotos} invalid={!!show('photos')} />
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className="flex items-center justify-end gap-3">
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Send for approval
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
