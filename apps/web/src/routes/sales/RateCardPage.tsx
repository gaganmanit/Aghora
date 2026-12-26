import { BUDGET_HEAD_LABEL, BUDGET_HEADS, budgetSplitSchema, can, DEFAULT_PAYMENT_STAGES, formatINR, tierUpdateSchema, type BudgetSplit, type PaymentStage, type QuoteTier } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Button, Card, cn, Drawer, Field, formatIstDate, IconButton, Input, LoadingState, PageHeader, Textarea, toast } from '../../components/ui';
import { useSettings } from '../../masterData';
import { fieldErrors } from './form';
import { TierChip, tierStyle, useTiers } from './parts';
import { fromDrafts, StagesEditor, stagesProblem, toDrafts, type StageDraft } from './StagesEditor';
import { QUOTATIONS_PATH, TIERS_KEY, type RateTier, type SpecRow } from './types';

/** Tier rates and specifications quotations start from, plus the default payment schedule. */
export function RateCardPage() {
  const me = useMe().data;
  const tiers = useTiers();
  const settings = useSettings();
  const [editing, setEditing] = useState<RateTier | null>(null);
  const canEdit = !!me && can(me.role, 'rates.manage');
  const canStages = !!me && can(me.role, 'settings.write');

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={QUOTATIONS_PATH}>Quotations</BackLink>}
        title="Rate card"
        description="Per sq ft rates before GST and what each tier includes. New quotations copy these; quotations already made keep their own."
      />
      <ErrorBanner error={tiers.error ?? settings.error} />
      {!tiers.data ? (
        <LoadingState />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {tiers.data.map((t) => (
            <section key={t.tier} aria-label={t.label} className={cn('flex flex-col overflow-hidden rounded-xl border bg-white shadow-card', t.tier === 'smart' ? 'border-blue-300' : 'border-slate-200')}>
              <header className={cn('border-b border-slate-200 px-4 py-4 md:px-5', tierStyle(t.tier).head)}>
                <div className="flex items-start justify-between gap-2">
                  <TierChip tier={t.tier} />
                  {canEdit && <IconButton icon={Pencil} label={`Edit ${t.label}`} size="sm" onClick={() => setEditing(t)} />}
                </div>
                <p className="mt-3 text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
                  {formatINR(t.ratePaise).replace(/\.00$/, '')}
                  <span className="ml-1 text-sm font-normal text-slate-500">per sq ft</span>
                </p>
                {t.tagline && <p className="mt-1 text-sm text-slate-600">{t.tagline}</p>}
                {t.costRatePaise !== undefined && (
                  <p className="mt-2 text-label text-slate-600">
                    Our cost: {t.costRatePaise == null ? 'not entered' : `${formatINR(t.costRatePaise).replace(/\.00$/, '')} per sq ft`} · never printed
                    {t.costRatePaise == null && canEdit && (
                      <button type="button" className="ml-2 font-medium text-blue-700 hover:underline" onClick={() => setEditing(t)}>
                        Enter our cost
                      </button>
                    )}
                  </p>
                )}
                <TierCheck tier={t} canCheck={canEdit} />
              </header>
              <dl className="flex-1 divide-y divide-slate-100 text-sm">
                {t.specs.map((s, i) => (
                  <div key={i} className="px-4 py-2.5 md:px-5">
                    <dt className="text-label font-medium text-slate-500">{s.label}</dt>
                    <dd className="mt-0.5 text-slate-800">{s.value}</dd>
                  </div>
                ))}
              </dl>
              <footer className="border-t border-slate-100 px-4 py-2.5 text-label text-slate-500 md:px-5">Updated {formatIstDate(t.updatedAt)}</footer>
            </section>
          ))}
        </div>
      )}

      {settings.data && me && (me.role === 'owner' || me.role === 'manager') && (
        <BudgetSplitCard
          key={JSON.stringify(settings.data.get('budget.split_bps') ?? null)}
          stored={(settings.data.get('budget.split_bps') as BudgetSplit | null | undefined) ?? null}
          canEdit={canStages}
        />
      )}

      {settings.data && (
        <DefaultStages
          key={JSON.stringify(settings.data.get('sales.payment_stages') ?? null)}
          stored={(settings.data.get('sales.payment_stages') as PaymentStage[] | undefined) ?? DEFAULT_PAYMENT_STAGES}
          canEdit={canStages}
        />
      )}

      {editing && <TierDrawer tier={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

/**
 * Pass 11, 2.2: "Checked by the owner on {date}", or a first draft the owner has not yet checked
 * (with **Mark checked** for the owner). An owner's edit keeps it checked; anyone else's clears it.
 */
function TierCheck({ tier, canCheck }: { tier: RateTier; canCheck: boolean }) {
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: () => api<RateTier>(`/api/quote-tiers/${tier.tier}/checked`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: TIERS_KEY });
      toast.success(`${tier.label} marked checked`);
    },
  });
  if (tier.checkedAt) {
    return (
      <p className="mt-2 flex items-center gap-1 text-label font-medium text-emerald-700">
        <BadgeCheck className="size-3.5" aria-hidden="true" />
        Checked by the owner on {formatIstDate(tier.checkedAt)}
      </p>
    );
  }
  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-label font-medium text-amber-700">Not yet checked by the owner: the wording is a first draft.</p>
      {canCheck && (
        <Button size="sm" variant="secondary" icon={BadgeCheck} loading={check.isPending} onClick={() => check.mutate()}>
          Mark {tier.label} checked
        </Button>
      )}
      <ErrorBanner error={check.error} />
    </div>
  );
}

/**
 * Pass 11, 2.2: how our cost fills a new project's budget heads (`budget.split_bps`), asked for
 * beside the rate card. Skippable: "not entered" until the owner sets it. Must add up to 100%.
 */
function BudgetSplitCard({ stored, canEdit }: { stored: BudgetSplit | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(BUDGET_HEADS.map((h) => [h, stored?.[h] != null ? String(stored[h]! / 100) : ''])),
  );
  const filled = Object.entries(draft).filter(([, v]) => v.trim() !== '');
  const value = filled.length === 0 ? null : Object.fromEntries(filled.map(([h, v]) => [h, Math.round(Number(v) * 100)]));
  const parsed = value === null ? { success: true as const } : budgetSplitSchema.safeParse(value);
  const total = filled.reduce((s, [, v]) => s + (Number(v) || 0), 0);
  const dirty = JSON.stringify(value) !== JSON.stringify(stored && Object.fromEntries(Object.entries(stored).filter(([, v]) => v != null)));
  const save = useMutation({
    mutationFn: () => api('/api/settings/budget.split_bps', { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Budget split saved');
    },
  });
  return (
    <Card
      className="mt-6"
      title="Budget split"
      description="How our cost fills a new project's budget heads. Skip it if not known; the project's budget is then typed by hand."
      actions={
        canEdit ? (
          <Button icon={Save} size="sm" disabled={!dirty || !parsed.success} loading={save.isPending} onClick={() => save.mutate()}>
            Save split
          </Button>
        ) : undefined
      }
    >
      <ErrorBanner error={save.error} />
      {!canEdit ? (
        <p className="text-sm text-slate-600">
          {stored ? BUDGET_HEADS.filter((h) => stored[h] != null).map((h) => `${BUDGET_HEAD_LABEL[h]} ${stored[h]! / 100}%`).join(' · ') : 'Budget split: not entered'}
        </p>
      ) : (
        <>
          {!stored && <p className="mb-3 text-sm text-slate-600">Budget split: not entered</p>}
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {BUDGET_HEADS.map((h) => (
              <Field key={h} label={`${BUDGET_HEAD_LABEL[h]} (%)`}>
                <Input inputMode="decimal" value={draft[h] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [h]: e.target.value }))} />
              </Field>
            ))}
          </div>
          <p className={cn('mt-2 text-label', filled.length > 0 && !parsed.success ? 'text-red-600' : 'text-slate-500')}>
            {filled.length === 0 ? 'Blank everywhere: not entered.' : `Adds up to ${total}%. It must be 100%.`}
          </p>
        </>
      )}
    </Card>
  );
}

function DefaultStages({ stored, canEdit }: { stored: readonly PaymentStage[]; canEdit: boolean }) {
  const qc = useQueryClient();
  const [stages, setStages] = useState<StageDraft[]>(() => toDrafts(stored));
  const dirty = JSON.stringify(fromDrafts(stages)) !== JSON.stringify(stored.map((s) => ({ name: s.name, bps: s.bps })));
  const problem = stagesProblem(stages);
  const save = useMutation({
    mutationFn: () => api('/api/settings/sales.payment_stages', { method: 'PUT', body: { value: fromDrafts(stages) } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['settings'] });
      toast.success('Default payment stages saved');
    },
  });
  return (
    <Card
      className="mt-6"
      title="Default payment stages"
      description="Construction-linked stages new quotations and bookings start with; each can still be changed per client."
      actions={
        canEdit ? (
          <Button icon={Save} size="sm" disabled={!dirty || !!problem} loading={save.isPending} onClick={() => save.mutate()}>
            Save stages
          </Button>
        ) : undefined
      }
    >
      <ErrorBanner error={save.error} />
      {canEdit ? (
        <StagesEditor value={stages} onChange={setStages} amountPaise={100_000_000} defaults={DEFAULT_PAYMENT_STAGES} showError={dirty} />
      ) : (
        <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          {stored.map((s, i) => (
            <li key={i} className="flex justify-between px-3 py-2">
              <span>
                <span className="mr-2 text-slate-400 tabular-nums">{i + 1}.</span>
                {s.name}
              </span>
              <span className="font-medium tabular-nums">{s.bps / 100}%</span>
            </li>
          ))}
        </ol>
      )}
      {canEdit && <p className="mt-2 text-label text-slate-500">Amounts shown for a ₹10 lakh contract, as an example.</p>}
    </Card>
  );
}

let specKey = 1;
interface SpecDraft extends SpecRow {
  key: number;
}

function TierDrawer({ tier, onClose }: { tier: RateTier; onClose: () => void }) {
  const qc = useQueryClient();
  const [rate, setRate] = useState<number | null>(tier.ratePaise);
  const [cost, setCost] = useState<number | null>(tier.costRatePaise ?? null);
  const [tagline, setTagline] = useState(tier.tagline ?? '');
  const [specs, setSpecs] = useState<SpecDraft[]>(() => tier.specs.map((s) => ({ ...s, key: specKey++ })));
  const [submitted, setSubmitted] = useState(false);
  const body = {
    ratePaise: rate ?? 0, tagline: tagline.trim() || null, specs: specs.map(({ label, value }) => ({ label: label.trim(), value: value.trim() })),
    // Only a reader who was given the cost sends it back; otherwise it stays as it is.
    ...(tier.costRatePaise !== undefined ? { costRatePaise: cost } : {}),
  };
  const parsed = tierUpdateSchema.safeParse(body);
  const errors = submitted && !parsed.success ? fieldErrors(parsed.error) : {};
  const save = useMutation({
    mutationFn: () => api<RateTier>(`/api/quote-tiers/${tier.tier as QuoteTier}`, { method: 'PUT', body }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: TIERS_KEY });
      toast.success(`${tier.label} rate card saved`);
      onClose();
    },
  });
  const setSpec = (key: number, patch: Partial<SpecRow>) => setSpecs((xs) => xs.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  return (
    <Drawer
      title={`Edit ${tier.label}`}
      description="Changes apply to new quotations only."
      width="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            icon={Save}
            loading={save.isPending}
            onClick={() => {
              setSubmitted(true);
              if (parsed.success) save.mutate();
            }}
          >
            Save tier
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <ErrorBanner error={save.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Rate per sq ft (₹, before GST)" required error={errors.ratePaise}>
            <MoneyInput value={rate} onChange={setRate} invalid={!!errors.ratePaise} />
          </Field>
          <Field label="Tagline" hint="One line under the tier name" error={errors.tagline}>
            <Input value={tagline} maxLength={160} onChange={(e) => setTagline(e.target.value)} />
          </Field>
          {tier.costRatePaise !== undefined && (
            <Field label="Our cost per sq ft (never printed)" hint="Owners and managers see the margin on each quotation. Leave empty if not known." error={errors.costRatePaise}>
              <MoneyInput aria-label="Our cost per sq ft (never printed)" value={cost} onChange={setCost} invalid={!!errors.costRatePaise} />
            </Field>
          )}
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Specifications</h3>
            <span className="text-label text-slate-500">{specs.length} of 25</span>
          </div>
          {errors.specs && <p className="mb-2 text-sm text-red-600">{errors.specs}</p>}
          <ol className="space-y-2">
            {specs.map((s, i) => (
              <li key={s.key} className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                <div className="flex items-center gap-2">
                  <Input aria-label={`Item ${i + 1}`} className="font-medium" value={s.label} maxLength={60} placeholder="Item, e.g. Cement" onChange={(e) => setSpec(s.key, { label: e.target.value })} />
                  <IconButton icon={Trash2} label={`Remove ${s.label || `item ${i + 1}`}`} disabled={specs.length === 1} onClick={() => setSpecs((xs) => xs.filter((x) => x.key !== s.key))} />
                </div>
                <Textarea
                  aria-label={`Specification ${i + 1}`}
                  className="mt-2"
                  rows={2}
                  value={s.value}
                  maxLength={300}
                  placeholder="What this tier includes"
                  onChange={(e) => setSpec(s.key, { value: e.target.value })}
                />
              </li>
            ))}
          </ol>
          {submitted && specs.some((s) => !s.label.trim() || !s.value.trim()) && <p className="mt-2 text-sm text-red-600">Fill in or remove the empty rows.</p>}
          <Button className="mt-3" variant="secondary" size="sm" icon={Plus} disabled={specs.length >= 25} onClick={() => setSpecs((xs) => [...xs, { key: specKey++, label: '', value: '' }])}>
            Add item
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
