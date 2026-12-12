import { CONTRACT_MODEL_LABEL, CONTRACT_MODELS, formatINR, MEASURE_TYPE_LABEL, qtyToMilli, qtyValuePaise, TDS_SECTIONS, type ContractModel, type TdsSection } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Flag, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, Callout, Card, Field, IconButton, Input, LoadingState, SegmentedTabs, Select, StickyBar, Textarea, TotalsPanel } from '../../components/ui';
import { bpsLabel, docSettings, projectLabel, useProjects, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Project } from '../masters/types';
import { cleanQty } from '../purchase/parts';
import { useContractors, useRateCards } from './parts';
import { CONTRACT_KEYS, CONTRACTORS_PATH, woKey, type ContractorRow, type RateCard, type WoDetail } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const validQty = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;

interface ItemValues {
  key: number;
  rateItemId: string;
  description: string;
  qty: string;
  ratePaise: number | null;
}
interface MilestoneValues {
  key: number;
  name: string;
  dueDate: string;
  shareBps: number | null;
}
let nextKey = 1;
const blankItem = (): ItemValues => ({
  key: nextKey++,
  rateItemId: '',
  description: '',
  qty: '',
  ratePaise: null,
});
const blankMilestone = (): MilestoneValues => ({
  key: nextKey++,
  name: '',
  dueDate: '',
  shareBps: null,
});

const DEFAULT_TERMS =
  'Work to be measured jointly in the measurement book. Running bills fortnightly against verified measurements. Retention released after the defects liability period. Material issued by us; wastage beyond the agreed norm is recovered at issue rate.';

/**
 * Work order entry: contractor (with a contract profile), site, the rate card the scope
 * comes from, model, dates, retention, advance and TDS; scope lines priced from the card
 * (a different rate is an override the owner must accept); milestones. Saves a draft.
 */
export function WoForm({ wo, contractorId, onSaved, onCancel }: { wo?: WoDetail; contractorId?: string; onSaved: (w: WoDetail) => void; onCancel?: () => void }) {
  const contractors = useContractors();
  const cards = useRateCards();
  const projects = useProjects();
  const settings = useSettings();
  const error = contractors.error ?? cards.error ?? projects.error ?? settings.error;
  if (error) return <ErrorBanner error={error} />;
  if (!contractors.data || !cards.data || !projects.data || !settings.data) return <LoadingState />;
  return (
    <Inner
      wo={wo}
      initialContractor={contractorId}
      contractors={contractors.data}
      cards={cards.data}
      projects={projects.data}
      tdsRates={docSettings(settings.data).tdsSections}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function Inner({
  wo,
  initialContractor,
  contractors,
  cards,
  projects,
  tdsRates,
  onSaved,
  onCancel,
}: {
  wo?: WoDetail;
  initialContractor?: string;
  contractors: ContractorRow[];
  cards: RateCard[];
  projects: Project[];
  tdsRates: Partial<Record<TdsSection, number>>;
  onSaved: (w: WoDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const eligible = contractors.filter((c) => (c.active && c.model) || c.id === wo?.contractorId);
  const [contractorId, setContractorId] = useState(wo?.contractorId ?? (initialContractor && eligible.some((c) => c.id === initialContractor) ? initialContractor : ''));
  const contractor = contractors.find((c) => c.id === contractorId);
  const contractorCards = cards.filter((c) => c.contractorId === contractorId && (c.active || c.id === wo?.rateCardId));
  const [rateCardId, setRateCardId] = useState(wo?.rateCardId ?? contractorCards[0]?.id ?? '');
  const card = cards.find((c) => c.id === rateCardId);
  const [projectId, setProjectId] = useState(wo?.projectId ?? '');
  const [model, setModel] = useState<ContractModel>(wo?.contractModel ?? (contractor?.model === 'labour_only' ? 'labour_only' : 'sqft_rate'));
  const [title, setTitle] = useState(wo?.title ?? '');
  const [scope, setScope] = useState(wo?.scope ?? '');
  const [woDate, setWoDate] = useState(wo?.woDate ?? todayIst());
  const [startDate, setStartDate] = useState(wo?.startDate ?? '');
  const [endDate, setEndDate] = useState(wo?.endDate ?? '');
  const [retention, setRetention] = useState<number | null>(wo?.retentionBps ?? contractor?.defaultRetentionBps ?? 500);
  const [tds, setTds] = useState<TdsSection | '' | 'none'>(wo ? (wo.tdsSection ?? 'none') : '');
  const [advance, setAdvance] = useState<number | null>(wo?.advancePaise ?? 0);
  const [recovery, setRecovery] = useState<number | null>(wo?.advanceRecoveryBps ?? 0);
  const [terms, setTerms] = useState(wo?.terms ?? DEFAULT_TERMS);
  const [items, setItems] = useState<ItemValues[]>(() =>
    wo
      ? wo.items.map((i) => ({
          key: nextKey++,
          rateItemId: i.rateItemId,
          description: i.description,
          qty: cleanQty(Number(i.qty)),
          ratePaise: i.ratePaise ?? null,
        }))
      : [blankItem()],
  );
  const [milestones, setMilestones] = useState<MilestoneValues[]>(() =>
    wo
      ? wo.milestones.map((m) => ({
          key: nextKey++,
          name: m.name,
          dueDate: m.dueDate ?? '',
          shareBps: m.shareBps,
        }))
      : [],
  );
  const [tried, setTried] = useState(false);
  const rateItems = useMemo(() => new Map((card?.items ?? []).map((i) => [i.id, i])), [card]);

  const pickContractor = (id: string) => {
    setContractorId(id);
    const c = contractors.find((x) => x.id === id);
    const first = cards.find((x) => x.contractorId === id && x.active);
    setRateCardId(first?.id ?? '');
    setItems([blankItem()]);
    if (c?.defaultRetentionBps != null) setRetention(c.defaultRetentionBps);
    if (c?.model === 'labour_only') setModel('labour_only');
    if (c?.model === 'sqft_rate') setModel('sqft_rate');
  };
  const setItem = (key: number, patch: Partial<ItemValues>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const setMs = (key: number, patch: Partial<MilestoneValues>) => setMilestones((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const amountOf = (i: ItemValues) => (validQty(i.qty) && i.ratePaise && i.ratePaise > 0 ? qtyValuePaise(qtyToMilli(i.qty.trim()), i.ratePaise) : 0);
  const total = items.reduce((s, i) => s + amountOf(i), 0);
  const shareTotal = milestones.reduce((s, m) => s + (m.shareBps ?? 0), 0);
  const modelOk = !contractor?.model || contractor.model === 'both' || contractor.model === model;
  const profileTds = contractor?.tdsSection ?? null;

  const itemErr = (i: ItemValues) => ({
    rateItemId: !i.rateItemId ? 'Choose the item' : items.filter((x) => x.rateItemId === i.rateItemId).length > 1 ? 'Already on the order' : undefined,
    qty: !validQty(i.qty) ? 'Quantity above zero' : undefined,
    ratePaise: !i.ratePaise || i.ratePaise <= 0 ? 'Enter the rate' : undefined,
  });
  const msErr = (m: MilestoneValues) => ({
    name: !m.name.trim() ? 'Name the milestone' : undefined,
  });
  const headErr = {
    contractorId: !contractorId ? 'Choose the contractor' : undefined,
    projectId: !projectId ? 'Choose the site' : undefined,
    rateCardId: !rateCardId ? 'Choose a rate card' : undefined,
    title: !title.trim() ? 'Give the order a title' : undefined,
    model: !modelOk ? `${contractor?.name} is engaged ${contractor?.model === 'labour_only' ? 'for labour only' : 'on item rates'}` : undefined,
    endDate: startDate && endDate && endDate < startDate ? 'Before the start date' : undefined,
    retention: retention == null || Number.isNaN(retention) ? 'Enter a percentage' : undefined,
    recovery: (advance ?? 0) > 0 && !recovery ? 'Set the share of each bill that recovers the advance' : undefined,
    shares: shareTotal > 10000 ? 'Milestone shares add up to more than 100%' : undefined,
  };
  const invalid = Object.values(headErr).some(Boolean) || items.some((i) => Object.values(itemErr(i)).some(Boolean)) || milestones.some((m) => Object.values(msErr(m)).some(Boolean));
  const overrides = items.filter((i) => {
    const ri = rateItems.get(i.rateItemId);
    return ri && i.ratePaise != null && i.ratePaise !== ri.ratePaise;
  });

  const save = useMutation({
    mutationFn: () => {
      const body = {
        projectId,
        rateCardId,
        contractModel: model,
        title: title.trim(),
        scope: scope.trim() || null,
        woDate,
        startDate: startDate || null,
        endDate: endDate || null,
        retentionBps: retention!,
        advancePaise: advance ?? 0,
        advanceRecoveryBps: (advance ?? 0) > 0 ? (recovery ?? 0) : 0,
        ...(tds === '' ? {} : { tdsSection: tds === 'none' ? null : tds }),
        terms: terms.trim() || null,
        items: items.map((i) => ({
          rateItemId: i.rateItemId,
          description: i.description.trim() || null,
          qty: i.qty.trim(),
          ratePaise: i.ratePaise,
        })),
        milestones: milestones.map((m) => ({
          name: m.name.trim(),
          dueDate: m.dueDate || null,
          shareBps: m.shareBps,
        })),
      };
      return wo
        ? api<WoDetail>(`/api/work-orders/${wo.id}`, { method: 'PATCH', body })
        : api<WoDetail>('/api/work-orders', {
            method: 'POST',
            body: { contractorId, ...body },
          });
    },
    onSuccess: async (saved) => {
      qc.setQueryData(woKey(saved.id), saved);
      await Promise.all(CONTRACT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k })));
      onSaved(saved);
    },
  });

  const activeProjects = projects.filter((p) => p.status === 'active' || p.id === projectId);
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!invalid) save.mutate();
      }}
    >
      <ErrorBanner error={save.error} />
      {eligible.length === 0 && (
        <Callout tone="warning" title="No contractor has a contract profile yet">
          <p>
            Add a contractor (or set the profile of one) on the{' '}
            <Link to={CONTRACTORS_PATH} className="font-medium underline">
              Contractors
            </Link>{' '}
            page first.
          </p>
        </Callout>
      )}
      <Card title="Contractor and site" description="Who does the work, where, and the rate card the scope is priced from.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field
            label="Contractor"
            className="sm:col-span-2"
            error={tried ? headErr.contractorId : undefined}
            hint={contractor ? [contractor.gstin ? `GSTIN ${contractor.gstin}` : 'Not GST registered: no GST on bills', contractor.trades].filter(Boolean).join(' · ') : undefined}
          >
            <Select value={contractorId} disabled={!!wo} aria-invalid={tried && !!headErr.contractorId} onChange={(e) => pickContractor(e.target.value)}>
              <option value="">Choose a contractor</option>
              {eligible.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Site" className="sm:col-span-2" error={tried ? headErr.projectId : undefined}>
            <Select value={projectId} aria-invalid={tried && !!headErr.projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose the site</option>
              {activeProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Rate card"
            className="sm:col-span-2"
            error={tried ? headErr.rateCardId : undefined}
            hint={contractorId && contractorCards.length === 0 ? 'This contractor has no rate card yet: add one on their page' : undefined}
          >
            <Select
              value={rateCardId}
              disabled={!contractorId}
              aria-invalid={tried && !!headErr.rateCardId}
              onChange={(e) => {
                setRateCardId(e.target.value);
                setItems([blankItem()]);
              }}
            >
              <option value="">{contractorId ? 'Choose a rate card' : 'Choose the contractor first'}</option>
              {contractorCards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">Contract model</span>
            <SegmentedTabs
              label="Contract model"
              tabs={CONTRACT_MODELS.map((m) => ({
                id: m,
                label: CONTRACT_MODEL_LABEL[m],
              }))}
              value={model}
              onChange={setModel}
            />
            {tried && headErr.model && (
              <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                {headErr.model}
              </p>
            )}
          </div>
        </div>
      </Card>

      <Card title="Order" description="What the order covers and when.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Title" className="sm:col-span-2 lg:col-span-4" error={tried ? headErr.title : undefined}>
            <Input value={title} maxLength={200} placeholder="e.g. Brickwork, ground and first floor" onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Scope of work" className="sm:col-span-2 lg:col-span-4">
            <Textarea rows={3} maxLength={4000} value={scope} placeholder="What is included, drawings, material supplied by us" onChange={(e) => setScope(e.target.value)} />
          </Field>
          <Field label="Order date">
            <Input type="date" value={woDate} onChange={(e) => setWoDate(e.target.value)} />
          </Field>
          <Field label="Start">
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
          <Field label="Finish by" error={tried ? headErr.endDate : undefined}>
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card
        flush
        title={<span id="wo-items-h">Scope lines</span>}
        description={card ? `From ${card.title}. A rate different from the card needs the owner to accept it.` : 'Choose a rate card to add items.'}
        aria-labelledby="wo-items-h"
      >
        <ol className="divide-y divide-slate-200">
          {items.map((i, n) => {
            const e = tried ? itemErr(i) : ({} as Partial<ReturnType<typeof itemErr>>);
            const ri = rateItems.get(i.rateItemId);
            const override = ri && i.ratePaise != null && i.ratePaise !== ri.ratePaise;
            return (
              <li key={i.key} className="px-4 py-4 md:px-5">
                <fieldset className="grid gap-3 md:grid-cols-[1.75rem_minmax(0,1fr)]">
                  <legend className="sr-only">Line {n + 1}</legend>
                  <div className="flex items-center justify-between md:flex-col md:justify-start md:gap-2 md:pt-6">
                    <span className="flex size-7 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 tabular-nums">{n + 1}</span>
                    <IconButton
                      icon={Trash2}
                      label={`Remove line ${n + 1}`}
                      size="sm"
                      className="md:hidden"
                      disabled={items.length <= 1}
                      onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                    />
                  </div>
                  <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.6fr)_7.5rem_9rem_minmax(0,0.9fr)_2.25rem] lg:items-start">
                    <Field compact label="Rate card item" error={e.rateItemId} hint={ri ? `${MEASURE_TYPE_LABEL[ri.measureType]} · ${bpsLabel(ri.gstBps)} GST` : undefined}>
                      <Select
                        aria-label={`Line ${n + 1} item`}
                        value={i.rateItemId}
                        disabled={!card}
                        aria-invalid={!!e.rateItemId}
                        onChange={(ev) => {
                          const x = rateItems.get(ev.target.value);
                          setItem(i.key, {
                            rateItemId: ev.target.value,
                            ratePaise: x?.ratePaise ?? null,
                            description: '',
                          });
                        }}
                      >
                        <option value="">Choose an item</option>
                        {(card?.items ?? [])
                          .filter((x) => x.active || x.id === i.rateItemId)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.description} ({formatINR(x.ratePaise)}/{x.uom})
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Field compact label={`Quantity${ri ? ` (${ri.uom})` : ''}`} error={e.qty}>
                      <Input
                        inputMode="decimal"
                        className="text-right tabular-nums"
                        aria-label={`Line ${n + 1} quantity`}
                        aria-invalid={!!e.qty}
                        value={i.qty}
                        onChange={(ev) => setItem(i.key, { qty: ev.target.value })}
                      />
                    </Field>
                    <Field compact label={`Rate${ri ? ` per ${ri.uom}` : ''}`} error={e.ratePaise} hint={override ? `Card ${formatINR(ri.ratePaise)}: owner to accept` : undefined}>
                      <MoneyInput
                        align="right"
                        aria-label={`Line ${n + 1} rate`}
                        invalid={!!e.ratePaise}
                        value={i.ratePaise}
                        onChange={(v) => setItem(i.key, { ratePaise: v })}
                        className={override ? 'ring-1 ring-amber-400' : undefined}
                      />
                    </Field>
                    <div className="flex items-end justify-between gap-3 self-stretch rounded-lg bg-slate-50 px-3 py-2 lg:flex-col lg:items-end lg:justify-center">
                      <span className="text-micro tracking-wide text-slate-500 uppercase">Amount</span>
                      <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amountOf(i))}</span>
                    </div>
                    <div className="hidden md:block">
                      <IconButton
                        icon={Trash2}
                        label={`Remove line ${n + 1}`}
                        size="sm"
                        className="mt-6"
                        disabled={items.length <= 1}
                        onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                      />
                    </div>
                    <Field compact label="Description on the order (optional)" className="lg:col-span-4">
                      <Input
                        aria-label={`Line ${n + 1} description`}
                        value={i.description}
                        maxLength={300}
                        placeholder={ri?.description}
                        onChange={(ev) => setItem(i.key, { description: ev.target.value })}
                      />
                    </Field>
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} disabled={!card} className="text-blue-700 hover:text-blue-800" onClick={() => setItems((xs) => [...xs, blankItem()])}>
            Add line
          </Button>
          <span className="text-sm text-slate-500">
            Contract value <span className="font-semibold text-slate-900 tabular-nums">{formatINR(total)}</span>
          </span>
        </div>
      </Card>
      {overrides.length > 0 && (
        <Callout tone="warning" title={`${overrides.length} ${overrides.length === 1 ? 'rate differs' : 'rates differ'} from the rate card`}>
          <p>The owner will be asked to say why when approving this order.</p>
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
        <Card title="Money terms" description="Deducted from every RA bill.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Retention (%)" error={tried ? headErr.retention : undefined} hint="Held until the defects liability period ends">
              <PercentInput value={retention} invalid={tried && !!headErr.retention} onChange={setRetention} />
            </Field>
            <Field label="TDS" hint={tds === '' && profileTds ? `As the contractor's profile: ${profileTds}` : undefined}>
              <Select value={tds} onChange={(e) => setTds(e.target.value as TdsSection | '' | 'none')}>
                <option value="">
                  As profile
                  {profileTds ? ` (${profileTds}${tdsRates[profileTds] != null ? `, ${bpsLabel(tdsRates[profileTds]!)}` : ''})` : ''}
                </option>
                {TDS_SECTIONS.filter((t) => t.startsWith('194C')).map((t) => (
                  <option key={t} value={t}>
                    {t}
                    {tdsRates[t] != null ? ` · ${bpsLabel(tdsRates[t]!)}` : ''}
                  </option>
                ))}
                <option value="none">No TDS on this order</option>
              </Select>
            </Field>
            <Field label="Mobilisation advance" hint="Paid separately by a payment voucher">
              <MoneyInput value={advance} onChange={setAdvance} />
            </Field>
            <Field label="Recovered per bill (%)" error={tried ? headErr.recovery : undefined} hint="Share of each bill's gross until the advance is cleared">
              <PercentInput value={recovery} disabled={!advance} invalid={tried && !!headErr.recovery} onChange={setRecovery} />
            </Field>
          </div>
        </Card>
        <Card
          flush
          title="Milestones"
          description="Stages to track; billing stays by measurement."
          actions={
            <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => setMilestones((xs) => [...xs, blankMilestone()])}>
              Add
            </Button>
          }
        >
          {milestones.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-5 text-sm text-slate-500 md:px-5">
              <Flag className="size-4 text-slate-400" aria-hidden="true" /> No milestones.
            </p>
          ) : (
            <ol className="divide-y divide-slate-100">
              {milestones.map((m, n) => {
                const e: { name?: string } = tried ? msErr(m) : {};
                return (
                  <li key={m.key} className="grid grid-cols-[minmax(0,1fr)_2.25rem] gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_9.5rem_6rem_2.25rem] md:px-5">
                    <Field compact label="Milestone" error={e.name}>
                      <Input aria-label={`Milestone ${n + 1}`} value={m.name} maxLength={150} placeholder="e.g. Ground floor walls" onChange={(ev) => setMs(m.key, { name: ev.target.value })} />
                    </Field>
                    <IconButton icon={Trash2} label={`Remove milestone ${n + 1}`} size="sm" className="mt-5 sm:hidden" onClick={() => setMilestones((xs) => xs.filter((x) => x.key !== m.key))} />
                    <Field compact label="Due">
                      <Input type="date" aria-label={`Milestone ${n + 1} due`} value={m.dueDate} onChange={(ev) => setMs(m.key, { dueDate: ev.target.value })} />
                    </Field>
                    <Field compact label="Share %">
                      <PercentInput aria-label={`Milestone ${n + 1} share`} value={m.shareBps} onChange={(v) => setMs(m.key, { shareBps: v })} />
                    </Field>
                    <IconButton
                      icon={Trash2}
                      label={`Remove milestone ${n + 1}`}
                      size="sm"
                      className="mt-5 hidden sm:inline-flex"
                      onClick={() => setMilestones((xs) => xs.filter((x) => x.key !== m.key))}
                    />
                  </li>
                );
              })}
            </ol>
          )}
          {tried && headErr.shares && (
            <p role="alert" className="px-4 pb-3 text-label font-medium text-red-700 md:px-5">
              {headErr.shares}
            </p>
          )}
        </Card>
      </div>

      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-start">
        <Card title="Terms" description="Printed on the order.">
          <Textarea rows={4} aria-label="Terms" maxLength={4000} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </Card>
        <TotalsPanel
          label="Order value"
          live
          className="md:max-w-none"
          rows={[
            {
              label: 'Contract value (before GST)',
              value: formatINR(total),
              emphasis: true,
            },
            {
              label: `Retention ${retention != null && !Number.isNaN(retention) ? bpsLabel(retention) : ''}`,
              value: 'per bill',
              muted: true,
            },
            ...((advance ?? 0) > 0
              ? [
                  {
                    label: 'Advance',
                    value: formatINR(advance ?? 0),
                    muted: true,
                  },
                ]
              : []),
          ]}
        />
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto text-sm text-slate-500">
            <span className="hidden sm:inline">Contract value </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(total)}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
