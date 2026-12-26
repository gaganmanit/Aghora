import { CONTRACT_MODEL_LABEL, formatINR, MEASURE_TYPE_OF_UNIT, ratePerUnit, TRADE_LABEL, TRADE_UNIT_LABEL, unitOf, type ContractModel, type JobLine, type Trade } from '@aghora/shared';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FilePlus2, ListPlus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Badge, Button, Card, Checkbox, DocPageSkeleton, Field, Input, PageHeader, Select, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CONTRACTORS_KEY, contractorKey, type ContractorDetail, type ContractorRow, type RateCard, type RateItem } from '../contracts/types';
import { qtyUnitText } from './parts';
import { scopeKey, type JobScope } from './types';


/**
 * Pass 12, 4.2: a work order for this job (owner and manager: it shows our cost). Tick the job's
 * lines, pick a contractor (those who take the lines' trades first), and for each line one of his
 * rate card items measured the same way (pre-picked by trade, then by kind of unit). His rate stands
 * beside our cost, compared per the line's unit; above it, the line asks why (margin is shown and
 * never blocks). The order then goes through its own workflow.
 */

type LineState = { rateItemId: string; qty: string; ratePaise: number | null; reason: string };

const jobLinesKey = (id: string) => ['works', 'job-lines', id] as const;

/** His rate per the job line's unit, or null when the units do not compare. */
export function hisRatePerLineUnit(line: Pick<JobLine, 'unit'>, item: Pick<RateItem, 'uom' | 'measureType'>, ratePaise: number): number | null {
  if (MEASURE_TYPE_OF_UNIT[line.unit] !== item.measureType) return null;
  const his = unitOf(item.uom);
  return his ? ratePerUnit(ratePaise, his, line.unit) : null;
}

/** The item to pre-pick for a line: same trade and kind of unit, then the same kind of unit. */
function prePick(line: JobLine, items: RateItem[]): RateItem | undefined {
  const kind = MEASURE_TYPE_OF_UNIT[line.unit];
  return items.find((i) => i.trade === line.trade && i.measureType === kind) ?? items.find((i) => i.measureType === kind);
}

const qtyPlain = (q: string) => String(Number(q));

export function WoFromJobPage({ id }: { id: string }) {
  const me = useMe().data;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const scope = useQuery({ queryKey: scopeKey(id), queryFn: () => api<JobScope>(`/api/jobs/${id}/scope`) });
  const lines = useQuery({ queryKey: jobLinesKey(id), queryFn: () => api<JobLine[]>(`/api/bookings/${id}/job-lines`) });
  const [ticked, setTicked] = useState<string[]>([]);
  const [contractorId, setContractorId] = useState('');
  const [title, setTitle] = useState('');
  const [woDate, setWoDate] = useState(todayIst());
  const [model, setModel] = useState<ContractModel | ''>('');
  const [state, setState] = useState<Record<string, LineState>>({});
  const [tried, setTried] = useState(false);
  const all = lines.data ?? [];
  const chosen = all.filter((l) => ticked.includes(l.id));
  const trades = [...new Set(chosen.map((l) => l.trade))];
  const everyone = useQuery({ queryKey: CONTRACTORS_KEY, queryFn: () => api<ContractorRow[]>('/api/contractors') });
  const byTrade = useQueries({ queries: trades.map((t) => ({ queryKey: [...CONTRACTORS_KEY, 'trade', t], queryFn: () => api<Array<ContractorRow & { tradeItems: unknown[] }>>(`/api/contractors?trade=${t}`) })) });
  const takers = new Set(byTrade.flatMap((q) => (q.data ?? []).map((c) => c.id)));
  const contractor = useQuery({ queryKey: contractorKey(contractorId), queryFn: () => api<ContractorDetail>(`/api/contractors/${contractorId}`), enabled: !!contractorId });
  const card: RateCard | undefined = contractor.data?.rateCards.find((c) => c.active && c.items.some((i) => i.active));
  const items = (card?.items ?? []).filter((i) => i.active);
  const profileModel = contractor.data?.profile?.model;
  const contractModel: ContractModel = model || (profileModel === 'sqft_rate' ? 'sqft_rate' : 'labour_only');

  const lineState = (l: JobLine): LineState => {
    const s = state[l.id];
    if (s && items.some((i) => i.id === s.rateItemId)) return s;
    const pick = prePick(l, items);
    return { rateItemId: pick?.id ?? '', qty: qtyPlain(l.agreedQty), ratePaise: pick?.ratePaise ?? null, reason: s?.reason ?? '' };
  };
  const setLine = (l: JobLine, patch: Partial<LineState>) => setState((m) => ({ ...m, [l.id]: { ...lineState(l), ...patch } }));
  const check = (l: JobLine) => {
    const s = lineState(l);
    const item = items.find((i) => i.id === s.rateItemId);
    const his = item && s.ratePaise ? hisRatePerLineUnit(l, item, s.ratePaise) : null;
    const above = his !== null && l.costRatePaise != null && his > l.costRatePaise;
    return {
      item,
      his,
      above,
      errors: {
        item: !item ? 'Pick one of his items, or add one to his rate card' : undefined,
        qty: !/^\d{1,11}(\.\d{1,3})?$/.test(s.qty.trim()) || Number(s.qty) <= 0 ? 'Enter the quantity' : undefined,
        rate: !s.ratePaise || s.ratePaise <= 0 ? 'Enter his rate' : undefined,
        reason: above && s.reason.trim().length < 5 ? 'Say why his rate is above our cost' : undefined,
      },
    };
  };
  const defaultTitle = `${trades.map((t) => TRADE_LABEL[t as Trade]).join(' and ') || 'Work'} for ${scope.data?.clientName ?? 'the job'}`;
  const invalid = !contractorId || chosen.length === 0 || chosen.some((l) => Object.values(check(l).errors).some(Boolean));

  const save = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`/api/bookings/${id}/work-order`, {
        method: 'POST',
        body: {
          contractorId,
          rateCardId: card?.id ?? null,
          contractModel,
          title: (title.trim() || defaultTitle).slice(0, 200),
          woDate,
          retentionBps: contractor.data?.profile?.defaultRetentionBps ?? 500,
          lines: chosen.map((l) => {
            const s = lineState(l);
            const c = check(l);
            return { jobLineId: l.id, rateItemId: s.rateItemId, qty: s.qty.trim(), ratePaise: s.ratePaise, ...(c.above ? { overCostReason: s.reason.trim() } : {}) };
          }),
        },
      }),
    onSuccess: async (wo) => {
      await qc.invalidateQueries({ queryKey: ['work-orders'] });
      toast.success('Work order saved as a draft');
      void navigate({ to: '/work-orders/$id', params: { id: wo.id } });
    },
  });

  if (scope.error || lines.error) return <DocLoadError error={scope.error ?? lines.error} backTo={`/jobs/${id}`} backLabel="Job" />;
  if (!scope.data || !lines.data || !me) return <DocPageSkeleton />;
  const j = scope.data;
  const contractors = [...(everyone.data ?? [])].filter((c) => c.active).sort((a, b) => Number(takers.has(b.id)) - Number(takers.has(a.id)) || a.name.localeCompare(b.name));

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow={<BackLink to={`/jobs/${id}`}>{`Job ${j.bookingNo}`}</BackLink>} title="Work order for this job" description={`${j.clientName} · ${j.projectCode}. Tick the lines the contractor will do. His rate stands beside our cost.`} />
      <div className="space-y-5">
        <ErrorBanner error={save.error} />
        <Card title="The contractor">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Contractor" error={tried && !contractorId ? 'Pick the contractor' : undefined} hint={trades.length > 0 ? `Those who take ${trades.map((t) => TRADE_LABEL[t as Trade]).join(', ')} are listed first` : undefined}>
              <Select value={contractorId} onChange={(e) => { setContractorId(e.target.value); setState({}); setModel(''); }}>
                <option value="">Choose the contractor</option>
                {contractors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {takers.has(c.id) ? `${c.name} · takes this trade` : c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Title" hint={`Left blank: ${defaultTitle}`}>
              <Input value={title} maxLength={200} placeholder={defaultTitle} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label="Order date">
              <Input type="date" value={woDate} onChange={(e) => setWoDate(e.target.value)} />
            </Field>
            {profileModel === 'both' && (
              <Field label="Kind of order">
                <Select value={contractModel} onChange={(e) => setModel(e.target.value as ContractModel)}>
                  {(['labour_only', 'sqft_rate'] as const).map((m) => (
                    <option key={m} value={m}>
                      {CONTRACT_MODEL_LABEL[m]}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          {contractorId && contractor.data && !card && (
            <p className="mt-3 text-sm text-amber-800">{contractor.data.name} has no rate card yet. Add one on his page, then come back.</p>
          )}
        </Card>
        {tried && chosen.length === 0 && <p role="alert" className="text-sm text-red-700">Tick at least one line of the job.</p>}
        <ul aria-label="Lines of the job" className="space-y-3">
          {all.map((l) => {
            const on = ticked.includes(l.id);
            const s = lineState(l);
            const c = check(l);
            const unit = TRADE_UNIT_LABEL[l.unit];
            const e = tried ? c.errors : ({} as Partial<typeof c.errors>);
            return (
              <li key={l.id} className="rounded-xl border border-slate-200 bg-white p-3 md:p-4">
                <Checkbox
                  label={`Line ${l.lineNo}: ${l.description}`}
                  description={`${TRADE_LABEL[l.trade]} · ${qtyUnitText(l.agreedQty, l.unit)} agreed`}
                  checked={on}
                  onChange={(ev) => setTicked((xs) => (ev.target.checked ? [...xs, l.id] : xs.filter((x) => x !== l.id)))}
                />
                {on && (
                  <div className="mt-2 space-y-3 pl-7">
                    <p className="text-sm text-slate-600">{l.costRatePaise != null ? `Our cost ${formatINR(l.costRatePaise)} per ${unit}` : 'No cost of ours on this line'}</p>
                    {contractorId && card && (
                      <>
                        <div className="grid gap-3 sm:grid-cols-3">
                          <Field compact label="His item" error={e.item} className="sm:col-span-3">
                            <Select aria-label={`His item for line ${l.lineNo}`} value={s.rateItemId} onChange={(ev) => { const it = items.find((i) => i.id === ev.target.value); setLine(l, { rateItemId: ev.target.value, ratePaise: it?.ratePaise ?? null }); }}>
                              <option value="">Choose his item</option>
                              {items.map((i) => (
                                <option key={i.id} value={i.id}>
                                  {`${i.description} · ${formatINR(i.ratePaise)} / ${i.uom}`}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          <Field compact label={`Quantity${c.item ? ` (${c.item.uom})` : ''}`} error={e.qty}>
                            <Input aria-label={`Quantity for line ${l.lineNo}`} inputMode="decimal" value={s.qty} onChange={(ev) => setLine(l, { qty: ev.target.value })} />
                          </Field>
                          <Field compact label={`His rate${c.item ? ` per ${c.item.uom}` : ''}`} error={e.rate}>
                            <MoneyInput aria-label={`His rate for line ${l.lineNo}`} value={s.ratePaise} onChange={(v) => setLine(l, { ratePaise: v })} />
                          </Field>
                        </div>
                        {c.item && s.ratePaise ? (
                          c.his === null ? (
                            <p className="text-sm text-slate-600">Units differ: compare by hand</p>
                          ) : (
                            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                              <span>{`His rate ${formatINR(c.his)} per ${unit}`}</span>
                              {c.above && <Badge tone="amber">Above our cost</Badge>}
                            </p>
                          )
                        ) : null}
                        {c.above && (
                          <Field compact label="Why is it agreed?" error={e.reason}>
                            <Textarea aria-label={`Why above our cost, line ${l.lineNo}`} rows={2} maxLength={300} value={s.reason} onChange={(ev) => setLine(l, { reason: ev.target.value })} />
                          </Field>
                        )}
                        {!c.item && (
                          <AddToCard contractorId={contractorId} card={card} line={l} onAdded={() => void qc.invalidateQueries({ queryKey: contractorKey(contractorId) })} />
                        )}
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end">
          <Button
            icon={FilePlus2}
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!invalid) save.mutate();
            }}
          >
            Make the work order
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Adds the job line as an item of his card (its trade and kind of unit), at the rate the user gives. */
function AddToCard({ contractorId, card, line, onAdded }: { contractorId: string; card: RateCard; line: JobLine; onAdded: () => void }) {
  const [rate, setRate] = useState<number | null>(null);
  const add = useMutation({
    mutationFn: () =>
      api<RateCard>(`/api/rate-cards/${card.id}`, {
        method: 'PATCH',
        body: {
          items: [
            ...card.items.map((i) => ({ id: i.id, description: i.description, uom: i.uom, measureType: i.measureType, ratePaise: i.ratePaise, gstBps: i.gstBps, sac: i.sac, normId: i.normId, active: i.active, trade: i.trade ?? null })),
            { description: line.description, uom: line.unit, measureType: MEASURE_TYPE_OF_UNIT[line.unit], ratePaise: rate!, gstBps: 0, sac: null, normId: null, active: true, trade: line.trade },
          ],
        },
      }),
    onSuccess: () => {
      toast.success('Added to his rate card');
      onAdded();
    },
  });
  void contractorId;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <ErrorBanner error={add.error} />
      <Field compact label={`His rate per ${TRADE_UNIT_LABEL[line.unit]}`}>
        <MoneyInput aria-label={`New rate for line ${line.lineNo}`} value={rate} onChange={setRate} />
      </Field>
      <Button size="sm" variant="secondary" icon={ListPlus} disabled={!rate} loading={add.isPending} onClick={() => add.mutate()}>
        Add to his rate card
      </Button>
    </div>
  );
}
