import { bpsPct, formatINR, jvCreateSchema, jvPatchSchema, JV_STATUS_LABEL, JV_STATUSES, type JvShareModel, type JvStatus } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LandPlot, Plus, ScrollText, Trash2, Users, Wallet, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, cn, Drawer, Field, FormSection, IconButton, Input, SegmentedTabs, Select, Textarea } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { areaText, fieldErrors, livePaise, orNull } from '../sales/form';
import { Meter } from '../sales/parts';
import { trancheBody, trancheDraft, TrancheFields, type TrancheDraft } from './TrancheFields';
import { acres, JV_ROOT, type JvDetail } from './types';

let ownerKey = 1;
interface OwnerDraft {
  key: number;
  name: string;
  phone: string;
  pan: string;
  address: string;
  shareBps: number | null;
}
const ownerDraft = (o: Partial<OwnerDraft> = {}): OwnerDraft => ({ key: ownerKey++, name: '', phone: '', pan: '', address: '', shareBps: null, ...o });

/**
 * A JV parcel: land (village, khasra, area), the share model and landowners' share, the agreed
 * deposit and advance with their tranche schedule (new parcels only; edit tranches on the
 * parcel), and the development project it feeds.
 */
export function JvForm({ jv, onClose, onSaved }: { jv?: JvDetail; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const developments = (useProjects().data ?? []).filter((p) => p.type === 'development' && (p.status === 'active' || p.id === jv?.projectId));
  const [name, setName] = useState(jv?.name ?? '');
  const [village, setVillage] = useState(jv?.village ?? '');
  const [tehsil, setTehsil] = useState(jv?.tehsil ?? '');
  const [district, setDistrict] = useState(jv?.district ?? '');
  const [khasraNos, setKhasra] = useState(jv?.khasraNos ?? '');
  const [area, setArea] = useState(jv ? String(Number(jv.areaSqft)) : '');
  const [shareModel, setShareModel] = useState<JvShareModel>(jv?.shareModel ?? 'area');
  const [ownerShareBps, setOwnerShare] = useState<number | null>(jv?.ownerShareBps ?? 4000);
  const [depositPaise, setDeposit] = useState<number | null>(jv?.depositPaise ?? 0);
  const [advancePaise, setAdvance] = useState<number | null>(jv?.advancePaise ?? 0);
  const [agreementDate, setAgreementDate] = useState(jv?.agreementDate ?? '');
  const [status, setStatus] = useState<JvStatus>(jv?.status ?? 'negotiation');
  const [projectId, setProject] = useState(jv?.projectId ?? '');
  const [notes, setNotes] = useState(jv?.notes ?? '');
  const [owners, setOwners] = useState<OwnerDraft[]>(() =>
    jv ? jv.landowners.map((o) => ownerDraft({ name: o.name, phone: o.phone ?? '', pan: o.pan ?? '', address: o.address ?? '', shareBps: o.shareBps })) : [ownerDraft({ shareBps: 10000 })],
  );
  const [tranches, setTranches] = useState<TrancheDraft[]>([]);
  const [tried, setTried] = useState(false);

  const head = {
    name: name.trim(),
    village: village.trim(),
    tehsil: orNull(tehsil),
    district: district.trim(),
    khasraNos: khasraNos.trim(),
    areaSqft: areaText(area),
    shareModel,
    ownerShareBps: ownerShareBps ?? 0,
    depositPaise: depositPaise ?? 0,
    advancePaise: advancePaise ?? 0,
    agreementDate: orNull(agreementDate),
    status,
    projectId: projectId || null,
    notes: orNull(notes),
    landowners: owners.map((o) => ({ name: o.name.trim(), phone: orNull(o.phone.replace(/\s/g, '')), pan: orNull(o.pan.toUpperCase()), address: orNull(o.address), shareBps: o.shareBps ?? 0 })),
  };
  const body = jv ? head : { ...head, tranches: tranches.map(trancheBody) };
  const parsed = jv ? jvPatchSchema.safeParse(body) : jvCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const ownerTotal = owners.reduce((s, o) => s + (o.shareBps != null && Number.isFinite(o.shareBps) ? o.shareBps : 0), 0);
  const sched = (kind: 'deposit' | 'advance') => tranches.filter((t) => t.kind === kind).reduce((s, t) => s + livePaise(t.amountPaise), 0);

  const suggest = () => {
    const base = agreementDate || todayIst();
    const plus = (days: number) => {
      const d = new Date(`${base}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const adv = livePaise(advancePaise);
    const half = Math.round(adv / 2 / 100) * 100;
    setTranches([
      ...(livePaise(depositPaise) ? [trancheDraft({ name: 'Security deposit on signing', kind: 'deposit', amountPaise: depositPaise, dueDate: base, requires: ['title_search', 'land_records', 'encumbrance', 'landowner_kyc'] })] : []),
      ...(adv ? [trancheDraft({ name: 'Advance on diversion order', kind: 'advance', amountPaise: half, dueDate: plus(90), requires: ['jv_agreement', 'diversion'] })] : []),
      ...(adv ? [trancheDraft({ name: 'Advance on T&CP layout approval', kind: 'advance', amountPaise: adv - half, dueDate: plus(180), requires: ['tncp_layout'] })] : []),
    ]);
  };

  const save = useMutation({
    mutationFn: () => (jv ? api<JvDetail>(`/api/jv/${jv.id}`, { method: 'PATCH', body }) : api<JvDetail>('/api/jv', { method: 'POST', body })),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      onSaved(saved.id);
    },
  });

  return (
    <Drawer
      width="xl"
      title={jv ? `Edit ${jv.code}` : 'New JV parcel'}
      description="The land, who owns it, what they get, and what we pay them."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="jv-form" icon={LandPlot} loading={save.isPending}>
            {jv ? 'Save parcel' : 'Create parcel'}
          </Button>
        </>
      }
    >
      <form
        id="jv-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (parsed.success) save.mutate();
        }}
      >
        <ErrorBanner error={save.error} />
        <FormSection title="Land" icon={LandPlot}>
          <Field label="Parcel name" required error={errors.name} className="sm:col-span-2">
            <Input value={name} placeholder="e.g. Kolar Road 3.2 acre JV" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Village" required error={errors.village}>
            <Input value={village} onChange={(e) => setVillage(e.target.value)} />
          </Field>
          <Field label="Tehsil" error={errors.tehsil}>
            <Input value={tehsil} onChange={(e) => setTehsil(e.target.value)} />
          </Field>
          <Field label="District" required error={errors.district}>
            <Input value={district} onChange={(e) => setDistrict(e.target.value)} />
          </Field>
          <Field label="Khasra numbers" required error={errors.khasraNos}>
            <Input value={khasraNos} placeholder="e.g. 112/1, 112/2, 113" onChange={(e) => setKhasra(e.target.value)} />
          </Field>
          <Field label="Area (sq ft)" required error={errors.areaSqft} hint={Number(areaText(area)) > 0 ? acres(areaText(area)) : '1 acre = 43,560 sq ft'}>
            <Input inputMode="decimal" value={area} onChange={(e) => setArea(e.target.value)} />
          </Field>
          <Field label="Development project" hint="Link once the project is opened in Masters" error={errors.projectId}>
            <Select value={projectId} onChange={(e) => setProject(e.target.value)}>
              <option value="">Not yet</option>
              {developments.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
        </FormSection>

        <FormSection title="Share and money" icon={Wallet}>
          <div className="sm:col-span-2">
            <SegmentedTabs
              label="Share model"
              value={shareModel}
              onChange={setShareModel}
              tabs={[
                { id: 'area', label: 'Share of built area' },
                { id: 'revenue', label: 'Share of revenue' },
              ]}
            />
          </div>
          <Field label="Landowners’ share" required error={errors.ownerShareBps} hint={ownerShareBps != null ? `We keep ${bpsPct(10000 - ownerShareBps)}` : undefined}>
            <PercentInput value={ownerShareBps} onChange={setOwnerShare} />
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as JvStatus)}>
              {JV_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {JV_STATUS_LABEL[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Refundable deposit agreed" error={errors.depositPaise} hint="Returned when the project is handed over">
            <MoneyInput value={depositPaise} onChange={setDeposit} />
          </Field>
          <Field label="Land advance agreed" error={errors.advancePaise} hint="Adjusted against the landowners’ share">
            <MoneyInput value={advancePaise} onChange={setAdvance} />
          </Field>
          <Field label="Agreement date" error={errors.agreementDate}>
            <Input type="date" value={agreementDate} onChange={(e) => setAgreementDate(e.target.value)} />
          </Field>
        </FormSection>

        <FormSection title="Landowners" icon={Users} columns={1} description="Their shares split the landowners’ part between them and must total 100%.">
          {errors.landowners && <p className="text-sm text-red-600">{errors.landowners}</p>}
          <ol className="space-y-3">
            {owners.map((o, i) => (
              <li key={o.key} className="rounded-lg border border-slate-200 p-3">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_7rem_auto]">
                  <Field label={`Landowner ${i + 1}`} compact error={errors[`landowners.${i}.name`]}>
                    <Input value={o.name} onChange={(e) => setOwners((xs) => xs.map((x) => (x.key === o.key ? { ...x, name: e.target.value } : x)))} />
                  </Field>
                  <Field label="Phone" compact error={errors[`landowners.${i}.phone`]}>
                    <Input type="tel" value={o.phone} onChange={(e) => setOwners((xs) => xs.map((x) => (x.key === o.key ? { ...x, phone: e.target.value } : x)))} />
                  </Field>
                  <Field label="PAN" compact error={errors[`landowners.${i}.pan`]}>
                    <Input value={o.pan} className="uppercase" maxLength={10} onChange={(e) => setOwners((xs) => xs.map((x) => (x.key === o.key ? { ...x, pan: e.target.value } : x)))} />
                  </Field>
                  <Field label="Share" compact error={errors[`landowners.${i}.shareBps`]}>
                    <PercentInput value={o.shareBps} onChange={(v) => setOwners((xs) => xs.map((x) => (x.key === o.key ? { ...x, shareBps: v } : x)))} />
                  </Field>
                  <div className="flex items-end">
                    <IconButton icon={Trash2} label={`Remove landowner ${i + 1}`} disabled={owners.length === 1} onClick={() => setOwners((xs) => xs.filter((x) => x.key !== o.key))} />
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="secondary" size="sm" icon={Plus} disabled={owners.length >= 20} onClick={() => setOwners((xs) => [...xs, ownerDraft()])}>
              Add landowner
            </Button>
            <div className="w-48">
              <p className={cn('text-right text-label font-medium tabular-nums', ownerTotal === 10000 ? 'text-emerald-700' : 'text-amber-700')}>Total {bpsPct(ownerTotal)}</p>
              <Meter value={ownerTotal} total={10000} tone={ownerTotal === 10000 ? 'green' : 'amber'} label="Landowners’ shares" />
            </div>
          </div>
        </FormSection>

        {!jv && (
          <FormSection title="Tranche schedule" icon={ScrollText} columns={1} description="When the deposit and advance are paid, and which approvals must be signed off first.">
            {tranches.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3">
                <p className="text-sm text-slate-600">No tranches yet. Add them one by one, or start from a typical schedule.</p>
                <Button variant="secondary" size="sm" icon={Wand2} disabled={!depositPaise && !advancePaise} onClick={suggest}>
                  Suggest a schedule
                </Button>
              </div>
            ) : (
              <ol className="space-y-3">
                {tranches.map((t, i) => (
                  <li key={t.key} className="relative rounded-lg border border-slate-200 p-3 pr-12">
                    <TrancheFields
                      idPrefix={`t${t.key}`}
                      value={t}
                      onChange={(v) => setTranches((xs) => xs.map((x) => (x.key === t.key ? v : x)))}
                      errors={Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(`tranches.${i}.`)).map(([k, v]) => [k.replace(`tranches.${i}.`, ''), v]))}
                    />
                    <IconButton className="absolute top-2 right-2" icon={Trash2} label={`Remove tranche ${i + 1}`} onClick={() => setTranches((xs) => xs.filter((x) => x.key !== t.key))} />
                  </li>
                ))}
              </ol>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button variant="secondary" size="sm" icon={Plus} disabled={tranches.length >= 30} onClick={() => setTranches((xs) => [...xs, trancheDraft()])}>
                Add tranche
              </Button>
              {tranches.length > 0 && (
                <p className="text-label text-slate-500 tabular-nums">
                  Deposit {formatINR(sched('deposit'))} of {formatINR(livePaise(depositPaise))} · advance {formatINR(sched('advance'))} of {formatINR(livePaise(advancePaise))}
                </p>
              )}
            </div>
          </FormSection>
        )}

        <Field label="Notes">
          <Textarea rows={3} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </form>
    </Drawer>
  );
}
