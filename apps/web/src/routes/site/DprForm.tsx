import { HINDRANCE_CATEGORIES, HINDRANCE_LABEL, WEATHER, WEATHER_LABEL, type HindranceCategory, type Weather } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Boxes, ClipboardList, HardHat, Minus, Plus, Send, Trash2, TriangleAlert, Truck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api } from '../../api';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PhotoPicker } from '../../components/PhotoPicker';
import { Button, Callout, Card, cn, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { useContractors, useNorms } from '../contracts/parts';
import { fmtQty, qtyUnit } from '../contracts/parts';
import { WEATHER_ICON } from './parts';
import { dprContextKey, dprKey, DPR_LISTS_KEY, DPR_SUMMARY_KEY, type DprContext, type DprDetail } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
let seq = 0;
const k = () => ++seq;

interface Crew {
  key: number;
  contractorId: string;
  trade: string;
  headcount: number;
}
interface Work {
  key: number;
  activity: string;
  location: string;
  woItemId: string;
  contractorId: string;
  qty: string;
  uom: string;
  pct: string;
  normId: string;
}
interface Mat {
  key: number;
  itemId: string;
  qty: string;
  contractorId: string;
}
interface Block {
  key: number;
  category: HindranceCategory;
  description: string;
  hoursLost: string;
  /** Resolved from the report page: sent back unchanged so it keeps its resolution. */
  resolved?: boolean;
}

/**
 * The daily progress report, written on a phone at the end of the day: the site and date,
 * weather, contractors' people by trade (direct labour comes from attendance), work done with
 * quantities (against a work-order line, so the contractor and material norm follow), the day's
 * material issues split by contractor, machinery, blockers and site photos. Saved as a draft
 * any time; submitted for the manager's review.
 */
export function DprForm({ dpr, projectId: initialProject, onSaved, onCancel }: { dpr?: DprDetail; projectId?: string; onSaved: (d: DprDetail) => void; onCancel?: () => void }) {
  const projects = useProjects();
  const rows = (projects.data ?? []).filter((p) => p.status === 'active');
  const [chosen, setChosen] = useState(dpr?.projectId ?? initialProject ?? '');
  const projectId = dpr?.projectId ?? (rows.some((p) => p.id === chosen) ? chosen : (rows[0]?.id ?? ''));
  const [date, setDate] = useState(dpr?.reportDate ?? todayIst());
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const ctx = useQuery({
    queryKey: dprContextKey(projectId, date),
    queryFn: () => api<DprContext>(`/api/projects/${projectId}/dpr-context/${date}`),
    enabled: !!projectId && validDate,
  });

  if (projects.error) return <ErrorBanner error={projects.error} />;
  if (!projects.data) return <LoadingState />;
  return (
    <div className="space-y-5">
      {!dpr && (
        <Card title="Site and day">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <Field label="Site">
              <Select className="min-h-11 md:text-[15px]" value={projectId} onChange={(e) => setChosen(e.target.value)}>
                {rows.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Date">
              <Input type="date" inputSize="lg" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
        </Card>
      )}
      <ErrorBanner error={ctx.error} />
      {!dpr && ctx.data?.existing && (
        <Callout
          tone="info"
          title="This day already has a report"
          action={
            <Link to="/dpr/$id" params={{ id: ctx.data.existing.id }} className="text-sm font-semibold text-blue-700 hover:underline">
              Open it
            </Link>
          }
        >
          <p>One report per site and day. Open it to add to it.</p>
        </Callout>
      )}
      {projectId && validDate && !ctx.data && !ctx.error && <LoadingState />}
      {ctx.data && (dpr || !ctx.data.existing) && <Report key={`${projectId}-${date}`} dpr={dpr} projectId={projectId} date={date} ctx={ctx.data} onSaved={onSaved} onCancel={onCancel} />}
    </div>
  );
}

function Report({ dpr, projectId, date, ctx, onSaved, onCancel }: { dpr?: DprDetail; projectId: string; date: string; ctx: DprContext; onSaved: (d: DprDetail) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const contractors = (useContractors().data ?? []).filter((c) => c.active && c.model);
  const norms = (useNorms().data ?? []).filter((n) => n.active);
  const [weather, setWeather] = useState<Weather>(dpr?.weather ?? 'clear');
  const [weatherNote, setWeatherNote] = useState(dpr?.weatherNote ?? '');
  const [crews, setCrews] = useState<Crew[]>(() =>
    (dpr?.manpower ?? [])
      .filter((m) => m.source === 'contractor')
      .map((m) => ({
        key: k(),
        contractorId: m.contractorId ?? '',
        trade: m.trade,
        headcount: m.headcount,
      })),
  );
  const [work, setWork] = useState<Work[]>(() =>
    dpr
      ? dpr.work.map((w) => ({
          key: k(),
          activity: w.activity,
          location: w.location ?? '',
          woItemId: w.woItemId ?? '',
          contractorId: w.contractorId ?? '',
          qty: w.qty ?? '',
          uom: w.uom ?? '',
          pct: w.pctComplete == null ? '' : String(w.pctComplete),
          normId: w.normId ?? '',
        }))
      : [],
  );
  const [mats, setMats] = useState<Mat[]>(() =>
    (dpr?.materials ?? []).map((m) => ({
      key: k(),
      itemId: m.itemId,
      qty: m.qty,
      contractorId: m.contractorId ?? '',
    })),
  );
  const [blocks, setBlocks] = useState<Block[]>(() =>
    (dpr?.hindrances ?? []).map((h) => ({
      key: k(),
      category: h.category,
      description: h.description,
      hoursLost: h.hoursLost ?? '',
      resolved: h.status === 'resolved',
    })),
  );
  const [machinery, setMachinery] = useState(dpr?.machinery ?? '');
  const [notes, setNotes] = useState(dpr?.notes ?? '');
  const [photos, setPhotos] = useState<File[]>([]);
  const [draft, setDraft] = useState<{ id: string; uploaded: number } | null>(dpr ? { id: dpr.id, uploaded: 0 } : null);
  const [tried, setTried] = useState(false);

  const woItem = new Map(ctx.woItems.map((i) => [i.id, i]));
  const issued = new Map(ctx.issued.map((i) => [i.itemId, i]));
  const directTotal = ctx.direct.reduce((s, d) => s + d.headcount, 0);
  const crewTotal = crews.reduce((s, c) => s + (c.headcount || 0), 0);

  // --- validation ---
  const crewErr = (c: Crew) => ({
    contractorId: !c.contractorId ? 'Choose' : undefined,
    trade: !c.trade.trim() ? 'Trade' : undefined,
  });
  const workErr = (w: Work) => {
    const e: {
      activity?: string;
      qty?: string;
      uom?: string;
      pct?: string;
      normId?: string;
    } = {};
    if (!w.activity.trim()) e.activity = 'Say what was done';
    if (w.qty.trim() && !QTY_RE.test(w.qty.trim())) e.qty = 'A number';
    if (w.qty.trim() && !w.uom.trim()) e.uom = 'Unit';
    if (!w.qty.trim() && w.uom.trim()) e.qty = 'Quantity';
    if (w.pct.trim() && !(/^\d{1,3}$/.test(w.pct.trim()) && Number(w.pct) <= 100)) e.pct = '0 to 100';
    if (w.normId && !w.qty.trim()) e.normId = 'Needs the quantity';
    return e;
  };
  const allocated = new Map<string, number>();
  for (const m of mats) if (m.itemId && QTY_RE.test(m.qty.trim())) allocated.set(m.itemId, (allocated.get(m.itemId) ?? 0) + Number(m.qty));
  const matErr = (m: Mat) => {
    const e: { itemId?: string; qty?: string } = {};
    if (!m.itemId) e.itemId = 'Choose';
    if (!QTY_RE.test(m.qty.trim()) || Number(m.qty) <= 0) e.qty = 'A number';
    else if (m.itemId && (allocated.get(m.itemId) ?? 0) > Number(issued.get(m.itemId)?.qty ?? 0) + 1e-9) e.qty = `Only ${fmtQty(issued.get(m.itemId)?.qty ?? '0')} issued`;
    return e;
  };
  const blockErr = (b: Block) => {
    const e: { description?: string; hoursLost?: string } = {};
    if (!b.description.trim()) e.description = 'Describe it';
    if (b.hoursLost.trim() && !(Number(b.hoursLost) >= 0 && Number(b.hoursLost) <= 24)) e.hoursLost = '0 to 24';
    return e;
  };
  const has = (o: object) => Object.values(o).some(Boolean);
  const invalid = crews.some((c) => has(crewErr(c))) || work.some((w) => has(workErr(w))) || mats.some((m) => has(matErr(m))) || blocks.some((b) => has(blockErr(b)));
  const hasPhoto = photos.length > 0 || (dpr?.attachments.length ?? 0) > 0;
  const empty = work.length === 0 && blocks.length === 0;

  const body = () => ({
    weather,
    weatherNote: weatherNote.trim() || null,
    manpower: crews.map((c) => ({
      contractorId: c.contractorId,
      trade: c.trade.trim(),
      headcount: c.headcount,
    })),
    machinery: machinery.trim() || null,
    work: work.map((w) => ({
      activity: w.activity.trim(),
      location: w.location.trim() || null,
      qty: w.qty.trim() || null,
      uom: w.uom.trim() || null,
      pctComplete: w.pct.trim() ? Number(w.pct) : null,
      woItemId: w.woItemId || null,
      contractorId: w.contractorId || null,
      normId: w.normId || null,
    })),
    materials: mats.map((m) => ({
      itemId: m.itemId,
      qty: m.qty.trim(),
      contractorId: m.contractorId || null,
    })),
    hindrances: blocks.map((b) => ({
      category: b.category,
      description: b.description.trim(),
      hoursLost: b.hoursLost.trim() ? Number(b.hoursLost) : null,
    })),
    notes: notes.trim() || null,
  });

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      let id = draft?.id;
      let uploaded = draft?.uploaded ?? 0;
      if (id)
        await api<DprDetail>(`/api/dpr/${id}`, {
          method: 'PATCH',
          body: body(),
        });
      else
        id = (
          await api<DprDetail>('/api/dpr', {
            method: 'POST',
            body: { projectId, reportDate: date, ...body() },
          })
        ).id;
      setDraft({ id, uploaded });
      for (const f of photos.slice(uploaded)) {
        await uploadAttachment('dpr', id, f);
        uploaded += 1;
        setDraft({ id, uploaded });
      }
      const saved = submit
        ? await api<DprDetail>(`/api/dpr/${id}/submit`, {
            method: 'POST',
            body: {},
          })
        : await api<DprDetail>(`/api/dpr/${id}`);
      return { saved, submit };
    },
    onSuccess: async ({ saved, submit }) => {
      qc.setQueryData(dprKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: DPR_LISTS_KEY }), qc.invalidateQueries({ queryKey: DPR_SUMMARY_KEY }), qc.invalidateQueries({ queryKey: ['dpr-context'] })]);
      toast.success(submit ? `Report ${saved.docNo ?? ''} sent for review` : 'Draft saved');
      onSaved(saved);
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (invalid) return;
    if (submit && (empty || !hasPhoto)) return;
    save.mutate(submit);
  };

  const setW = (key: number, p: Partial<Work>) => setWork((ws) => ws.map((w) => (w.key === key ? { ...w, ...p } : w)));
  const pickWoItem = (key: number, id: string) => {
    const i = woItem.get(id);
    setWork((ws) =>
      ws.map((w) =>
        w.key === key
          ? {
              ...w,
              woItemId: id,
              contractorId: i ? i.contractorId : w.contractorId,
              uom: i ? i.uom : w.uom,
              normId: i ? (i.normId ?? '') : w.normId,
              activity: w.activity || (i?.description ?? ''),
            }
          : w,
      ),
    );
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
      <Card title="Weather">
        <div role="radiogroup" aria-label="Weather" className="grid grid-cols-4 gap-2 sm:grid-cols-7">
          {WEATHER.map((w) => {
            const Icon = WEATHER_ICON[w];
            const on = weather === w;
            return (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setWeather(w)}
                className={cn(
                  'flex min-h-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-label font-medium ring-1 transition-colors ring-inset',
                  on ? 'bg-blue-50 text-blue-800 ring-blue-500' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50',
                )}
              >
                <Icon className="size-5" aria-hidden="true" />
                {WEATHER_LABEL[w]}
              </button>
            );
          })}
        </div>
        <Input
          className="mt-3"
          value={weatherNote}
          maxLength={200}
          aria-label="Weather note"
          placeholder="Note, e.g. rain from 2 pm, work stopped 2 hours"
          onChange={(e) => setWeatherNote(e.target.value)}
        />
      </Card>

      <Section title="People on site" description={`${directTotal + crewTotal} today: ${directTotal} direct (from attendance), ${crewTotal} with contractors.`} icon={HardHat}>
        <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70">
          <p className="text-label font-medium text-slate-500">Direct labour (attendance)</p>
          {ctx.direct.length ? (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {ctx.direct.map((d) => (
                <li key={d.trade} className="rounded-full bg-white px-2.5 py-1 text-sm text-slate-700 ring-1 ring-slate-200">
                  {d.trade} <span className="font-semibold tabular-nums">{d.headcount}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-slate-500">No one marked present yet. Mark attendance first.</p>
          )}
        </div>
        {crews.map((c, n) => {
          const e: { contractorId?: string; trade?: string } = tried ? crewErr(c) : {};
          return (
            <div key={c.key} className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_9.5rem_2.75rem] sm:items-end">
              <Field compact label="Contractor" error={e.contractorId}>
                <Select
                  className="min-h-11"
                  value={c.contractorId}
                  aria-invalid={!!e.contractorId}
                  onChange={(ev) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, contractorId: ev.target.value } : x)))}
                >
                  <option value="">Choose</option>
                  {contractors.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove crew ${n + 1}`} className="size-11 sm:order-last" onClick={() => setCrews((cs) => cs.filter((x) => x.key !== c.key))} />
              <Field compact label="Trade" error={e.trade}>
                <Input
                  inputSize="lg"
                  list="dpr-trades"
                  value={c.trade}
                  aria-invalid={!!e.trade}
                  placeholder="Mason"
                  onChange={(ev) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, trade: ev.target.value } : x)))}
                />
              </Field>
              <Field compact label="Headcount">
                <Stepper value={c.headcount} label={`Crew ${n + 1} headcount`} onChange={(v) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, headcount: v } : x)))} />
              </Field>
            </div>
          );
        })}
        <datalist id="dpr-trades">
          {['Mason', 'Helper', 'Bar bender', 'Carpenter', 'Plumber', 'Electrician', 'Painter', 'Tile fixer', 'Welder'].map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <AddButton
          onClick={() =>
            setCrews((cs) => [
              ...cs,
              {
                key: k(),
                contractorId: cs[cs.length - 1]?.contractorId ?? '',
                trade: '',
                headcount: 1,
              },
            ])
          }
        >
          Add a contractor crew
        </AddButton>
      </Section>

      <Section title="Work done" description="Against a work-order line where there is one: the contractor and material norm follow." icon={ClipboardList} invalid={tried && empty}>
        {work.map((w, n) => {
          const e = tried ? workErr(w) : {};
          const unitNorms = norms.filter((x) => !w.uom.trim() || x.activityUom.toLowerCase() === w.uom.trim().toLowerCase());
          return (
            <div key={w.key} className="space-y-3 rounded-lg p-3 ring-1 ring-slate-200">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Activity {n + 1}</span>
                <IconButton icon={Trash2} label={`Remove activity ${n + 1}`} onClick={() => setWork((ws) => ws.filter((x) => x.key !== w.key))} />
              </div>
              {ctx.woItems.length > 0 && (
                <Field compact label="Work-order line (optional)">
                  <Select className="min-h-11" value={w.woItemId} onChange={(ev) => pickWoItem(w.key, ev.target.value)}>
                    <option value="">Not on a work order</option>
                    {ctx.woItems.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.contractorName} · {i.description} ({i.uom})
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field compact label="What was done" error={e.activity}>
                  <Input
                    inputSize="lg"
                    value={w.activity}
                    maxLength={200}
                    aria-invalid={!!e.activity}
                    placeholder="e.g. Brickwork, 2nd floor"
                    onChange={(ev) => setW(w.key, { activity: ev.target.value })}
                  />
                </Field>
                <Field compact label="Where">
                  <Input inputSize="lg" value={w.location} maxLength={150} placeholder="e.g. Block A, grid 3–5" onChange={(ev) => setW(w.key, { location: ev.target.value })} />
                </Field>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field compact label="Quantity" error={e.qty}>
                  <Input inputMode="decimal" inputSize="lg" className="text-right tabular-nums" value={w.qty} aria-invalid={!!e.qty} onChange={(ev) => setW(w.key, { qty: ev.target.value })} />
                </Field>
                <Field compact label="Unit" error={e.uom}>
                  <Input inputSize="lg" value={w.uom} maxLength={20} disabled={!!w.woItemId} aria-invalid={!!e.uom} placeholder="sqm" onChange={(ev) => setW(w.key, { uom: ev.target.value })} />
                </Field>
                <Field compact label="% complete" error={e.pct}>
                  <Input
                    inputMode="numeric"
                    inputSize="lg"
                    className="text-right tabular-nums"
                    value={w.pct}
                    aria-invalid={!!e.pct}
                    placeholder="—"
                    onChange={(ev) => setW(w.key, { pct: ev.target.value })}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field compact label="Contractor">
                  <Select className="min-h-11" value={w.contractorId} disabled={!!w.woItemId} onChange={(ev) => setW(w.key, { contractorId: ev.target.value })}>
                    <option value="">Direct (own labour)</option>
                    {contractors.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field compact label="Material norm to check" error={e.normId}>
                  <Select className="min-h-11" value={w.normId} aria-invalid={!!e.normId} onChange={(ev) => setW(w.key, { normId: ev.target.value })}>
                    <option value="">No check</option>
                    {unitNorms.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} ({fmtQty(x.qtyPerUnit)} {x.itemUom}/{x.activityUom})
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>
          );
        })}
        {tried && empty && (
          <p role="alert" className="flex items-center gap-1.5 text-label font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Add the work done today, or a blocker that held it up.
          </p>
        )}
        <AddButton
          onClick={() =>
            setWork((ws) => [
              ...ws,
              {
                key: k(),
                activity: '',
                location: '',
                woItemId: '',
                contractorId: '',
                qty: '',
                uom: '',
                pct: '',
                normId: '',
              },
            ])
          }
        >
          Add work done
        </AddButton>
      </Section>

      <Section title="Material" description="Deliveries are read from the site's records; split today's issues by who used them." icon={Boxes}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Facts title="Received today" icon={Truck} empty="No deliveries recorded.">
            {ctx.received.map((r) => (
              <li key={`${r.grnId}-${r.itemId}`} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{r.itemName}</span>
                <span className="shrink-0 font-medium tabular-nums">{qtyUnit(r.acceptedQty, r.uom)}</span>
              </li>
            ))}
          </Facts>
          <Facts title="Issued to work today" icon={Boxes} empty="Nothing issued from site stock.">
            {ctx.issued.map((r) => (
              <li key={r.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{r.itemName}</span>
                <span className="shrink-0 font-medium tabular-nums">{qtyUnit(r.qty, r.uom)}</span>
              </li>
            ))}
          </Facts>
        </div>
        {mats.map((m, n) => {
          const e = tried ? matErr(m) : {};
          const it = issued.get(m.itemId);
          return (
            <div key={m.key} className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_8.5rem_minmax(0,1fr)_2.75rem] sm:items-end">
              <Field compact label="Material" error={e.itemId}>
                <Select className="min-h-11" value={m.itemId} aria-invalid={!!e.itemId} onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, itemId: ev.target.value } : x)))}>
                  <option value="">Choose</option>
                  {ctx.issued.map((i) => (
                    <option key={i.itemId} value={i.itemId}>
                      {i.itemName}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove material ${n + 1}`} className="size-11 sm:order-last" onClick={() => setMats((ms) => ms.filter((x) => x.key !== m.key))} />
              <Field compact label={`Qty${it ? ` (${it.uom})` : ''}`} error={e.qty}>
                <Input
                  inputMode="decimal"
                  inputSize="lg"
                  className="text-right tabular-nums"
                  value={m.qty}
                  aria-invalid={!!e.qty}
                  onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, qty: ev.target.value } : x)))}
                />
              </Field>
              <Field compact label="Used by">
                <Select className="min-h-11" value={m.contractorId} onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, contractorId: ev.target.value } : x)))}>
                  <option value="">Direct work</option>
                  {contractors.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          );
        })}
        {ctx.issued.length > 0 && (
          <AddButton
            onClick={() => {
              const left = ctx.issued.find((i) => (allocated.get(i.itemId) ?? 0) < Number(i.qty));
              const rest = left ? Number(left.qty) - (allocated.get(left.itemId) ?? 0) : 0;
              setMats((ms) => [
                ...ms,
                {
                  key: k(),
                  itemId: left?.itemId ?? '',
                  qty: left ? String(Number(rest.toFixed(3))) : '',
                  contractorId: '',
                },
              ]);
            }}
          >
            Allocate an issue
          </AddButton>
        )}
      </Section>

      <Card title="Machinery and tools">
        <Textarea
          rows={2}
          aria-label="Machinery and tools"
          maxLength={1000}
          value={machinery}
          placeholder="e.g. Mixer 1 (8 h), vibrator 2, tower crane idle (no operator)"
          onChange={(e) => setMachinery(e.target.value)}
        />
      </Card>

      <Section title="Blockers" description="What held work up today. They stay open until resolved." icon={TriangleAlert}>
        {ctx.openHindrances.filter((h) => h.dprId !== dpr?.id).length > 0 && (
          <div className="rounded-lg bg-amber-50/70 p-3 ring-1 ring-amber-200">
            <p className="text-label font-semibold text-amber-900">Still open from earlier days</p>
            <ul className="mt-1 space-y-0.5 text-sm text-amber-950">
              {ctx.openHindrances
                .filter((h) => h.dprId !== dpr?.id)
                .map((h) => (
                  <li key={h.id}>
                    {HINDRANCE_LABEL[h.category]}: {h.description} <span className="text-label text-amber-800">(since {h.reportDate})</span>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {blocks.map((b, n) => {
          const e = tried ? blockErr(b) : {};
          if (b.resolved)
            return (
              <p key={b.key} className="rounded-lg bg-emerald-50/60 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">
                <span className="font-medium">Resolved:</span> {HINDRANCE_LABEL[b.category]}, {b.description}
              </p>
            );
          return (
            <div key={b.key} className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[11rem_minmax(0,1fr)_7rem_2.75rem] sm:items-end">
              <Field compact label="Kind">
                <Select
                  className="min-h-11"
                  value={b.category}
                  onChange={(ev) =>
                    setBlocks((bs) =>
                      bs.map((x) =>
                        x.key === b.key
                          ? {
                              ...x,
                              category: ev.target.value as HindranceCategory,
                            }
                          : x,
                      ),
                    )
                  }
                >
                  {HINDRANCE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {HINDRANCE_LABEL[c]}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove blocker ${n + 1}`} className="size-11 sm:order-last" onClick={() => setBlocks((bs) => bs.filter((x) => x.key !== b.key))} />
              <Field compact label="What happened" error={e.description}>
                <Input
                  inputSize="lg"
                  value={b.description}
                  maxLength={500}
                  aria-invalid={!!e.description}
                  placeholder="e.g. Cement not delivered"
                  onChange={(ev) => setBlocks((bs) => bs.map((x) => (x.key === b.key ? { ...x, description: ev.target.value } : x)))}
                />
              </Field>
              <Field compact label="Hours lost" error={e.hoursLost}>
                <Input
                  inputMode="decimal"
                  inputSize="lg"
                  className="text-right tabular-nums"
                  value={b.hoursLost}
                  placeholder="—"
                  aria-invalid={!!e.hoursLost}
                  onChange={(ev) => setBlocks((bs) => bs.map((x) => (x.key === b.key ? { ...x, hoursLost: ev.target.value } : x)))}
                />
              </Field>
            </div>
          );
        })}
        <AddButton
          onClick={() =>
            setBlocks((bs) => [
              ...bs,
              {
                key: k(),
                category: 'material',
                description: '',
                hoursLost: '',
              },
            ])
          }
        >
          Add a blocker
        </AddButton>
      </Section>

      <Card title="Site photos" description="At least one photo of the day's work is needed to submit.">
        {dpr && dpr.attachments.length > 0 && (
          <div className="mb-4">
            <AttachmentList files={dpr.attachments} />
          </div>
        )}
        <PhotoPicker photos={photos} onChange={setPhotos} uploaded={draft?.uploaded ?? 0} invalid={tried && !hasPhoto} />
        {tried && !hasPhoto && (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-label font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Take a photo before submitting (a draft can be saved without one).
          </p>
        )}
      </Card>

      <Card title="Notes (optional)">
        <Textarea rows={2} aria-label="Notes" maxLength={2000} value={notes} placeholder="Anything else the office should know" onChange={(e) => setNotes(e.target.value)} />
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className="flex items-center gap-2 sm:gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{work.length}</span> {work.length === 1 ? 'activity' : 'activities'} ·{' '}
            <span className="font-semibold text-slate-900 tabular-nums">{directTotal + crewTotal}</span> people
          </p>
          {onCancel && (
            <Button variant="ghost" className="hidden sm:inline-flex" disabled={save.isPending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

function Section({ title, description, icon: Icon, invalid, children }: { title: string; description?: string; icon: typeof Plus; invalid?: boolean; children: ReactNode }) {
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Icon className="size-4 text-slate-400" aria-hidden="true" />
          {title}
        </span>
      }
      description={description}
      className={invalid ? 'ring-1 ring-red-300' : undefined}
    >
      <div className="space-y-3">{children}</div>
    </Card>
  );
}

function Facts({ title, icon: Icon, empty, children }: { title: string; icon: typeof Plus; empty: string; children: ReactNode[] }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70">
      <p className="flex items-center gap-1.5 text-label font-medium text-slate-500">
        <Icon className="size-3.5" aria-hidden="true" />
        {title}
      </p>
      {children.length ? <ul className="mt-1.5 space-y-1 text-sm text-slate-700">{children}</ul> : <p className="mt-1 text-sm text-slate-500">{empty}</p>}
    </div>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="secondary" icon={Plus} className="min-h-11 w-full sm:w-auto" onClick={onClick}>
      {children}
    </Button>
  );
}

function Stepper({ value, label, onChange }: { value: number; label: string; onChange: (v: number) => void }) {
  return (
    <div role="group" aria-label={label} className="flex h-11 items-center rounded-lg bg-white ring-1 ring-slate-300 ring-inset">
      <button
        type="button"
        aria-label="One fewer"
        disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
        className="flex h-full w-11 items-center justify-center rounded-l-lg text-slate-600 hover:bg-slate-50 disabled:text-slate-300"
      >
        <Minus className="size-4" aria-hidden="true" />
      </button>
      <input
        aria-label={`${label} number`}
        inputMode="numeric"
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value.replace(/\D/g, ''));
          onChange(Math.max(1, Math.min(2000, v || 1)));
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-center text-base font-semibold text-slate-900 tabular-nums focus:outline-none"
      />
      <button
        type="button"
        aria-label="One more"
        onClick={() => onChange(Math.min(2000, value + 1))}
        className="flex h-full w-11 items-center justify-center rounded-r-lg text-slate-600 hover:bg-slate-50"
      >
        <Plus className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
