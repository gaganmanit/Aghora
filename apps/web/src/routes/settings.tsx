import { SETTING_SCHEMAS } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { Boxes, Building2, CircleCheck, ClipboardCheck, Handshake, HardHat, LayoutDashboard, Percent, ShieldCheck, ShoppingCart, Siren } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { DesignPicker } from '../dashboards/DesignPicker';
import { Button, Checkbox, Field, Input, LoadingState, PageHeader, StickyBar, Textarea } from '../components/ui';

type Key = keyof typeof SETTING_SCHEMAS;
type Draft = string | boolean | Record<string, string>;

const pct = (bps: number) => String(bps / 100);
const toBps = (s: string) => Math.round(Number(s) * 100);

interface Def {
  label: string;
  hint?: string;
  /** Text that may run over several lines (shown as a text area). */
  multiline?: boolean;
  /** Stored value -> editable draft. */
  toDraft: (v: unknown) => Draft;
  /** Draft -> value to send (may be invalid; the schema decides). */
  toValue: (d: Draft) => unknown;
}

const text: Pick<Def, 'toDraft' | 'toValue'> = {
  toDraft: (v) => String(v ?? ''),
  toValue: (d) => String(d).trim(),
};

const DEFS: Record<Key, Def> = {
  'company.name': { label: 'Company name', ...text },
  'company.address': {
    label: 'Company address',
    hint: 'Printed on every tax invoice',
    multiline: true,
    ...text,
  },
  'company.state_code': {
    label: 'Company state code',
    hint: '2 digits, e.g. 27',
    ...text,
  },
  'company.gstin': {
    label: 'Company GSTIN',
    hint: 'Leave blank if not registered',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => String(d).trim() || null,
  },
  'company.phone': {
    label: 'Office phone',
    hint: 'Printed on client proposals; leave blank to leave it off',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => String(d).trim() || null,
  },
  'company.email': {
    label: 'Office email',
    hint: 'Printed on client proposals; leave blank to leave it off',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => String(d).trim() || null,
  },
  'gst.rates': {
    label: 'GST rates (%)',
    hint: 'Comma separated, e.g. 0, 5, 12, 18, 28',
    toDraft: (v) => (v as number[]).map(pct).join(', '),
    toValue: (d) =>
      String(d)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map(toBps),
  },
  'approval.owner_self_approve': {
    label: 'Owner can approve their own entries',
    toDraft: (v) => Boolean(v),
    toValue: (d) => d,
  },
  'labour.hours_per_day': {
    label: 'Working hours in a day',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'labour.ot_multiplier': {
    label: 'Overtime multiplier',
    hint: 'e.g. 2 for double pay',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'po.owner_approval_threshold_paise': {
    label: 'Owner approves purchase orders above (₹)',
    hint: 'A manager approves orders up to this total. Leave blank to send every order to the owner.',
    toDraft: (v) => (typeof v === 'number' ? String(v / 100) : ''),
    toValue: (d) => (String(d).trim() === '' ? null : Math.round(Number(String(d).replace(/,/g, '')) * 100)),
  },
  'grn.over_receipt_tolerance_pct': {
    label: 'Over-delivery allowed (%)',
    hint: 'How far past the ordered quantity a delivery may be accepted',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'match.tolerance_pct': {
    label: '3-way match tolerance (%)',
    hint: 'Bill quantity and rate differences within this count as matched',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'stock_audit.tolerance_pct': {
    label: 'Stock audit tolerance (%)',
    hint: 'A count further than this from the book is flagged for the approver',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'assets.capitalisation_threshold_paise': {
    label: 'Capitalise tools costing over (₹ a piece)',
    hint: 'Cheaper tools are expensed to the project; machinery is always capitalised',
    toDraft: (v) => String(Number(v) / 100),
    toValue: (d) => Math.round(Number(String(d).replace(/,/g, '')) * 100),
  },
  'assets.verification_interval_days': {
    label: 'Asset check-in every (days)',
    hint: 'Assets not seen for this long show as due',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'dlp.default_months': {
    label: 'Defect liability period (months)',
    hint: 'Offered on new handovers',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'dlp.ticket_sla_days': {
    label: 'Defect ticket fix within (days)',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'warranty.alert_days': {
    label: 'Warn of warranties ending within (days)',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'sales.gst_bps': {
    label: 'GST on construction quotations (%)',
    hint: 'Applied to turnkey quotations and contracts. Confirm with the CA.',
    toDraft: (v) => pct(v as number),
    toValue: (d) => toBps(String(d)),
  },
  'sales.unit_gst_bps': {
    label: 'GST on unit sales (%)',
    hint: 'Default for flat and house bookings in our developments. Confirm with the CA.',
    toDraft: (v) => pct(v as number),
    toValue: (d) => toBps(String(d)),
  },
  'sales.quote_validity_days': {
    label: 'Quotation valid for (days)',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'sales.manager_discount_limit_bps': {
    label: 'Managers approve discounts up to (%)',
    hint: 'Below the rate card. Above this the owner approves; blank sends every discounted quotation to the owner.',
    toDraft: (v) => (typeof v === 'number' ? pct(v) : ''),
    toValue: (d) => (String(d).trim() === '' ? null : toBps(String(d))),
  },
  'sales.payment_stages': {
    label: 'Default payment stages',
    toDraft: (v) => JSON.stringify(v),
    toValue: (d) => JSON.parse(String(d)) as unknown,
  },
  'sales.commission_bps': {
    label: 'Channel partner commission (%)',
    hint: 'Of the agreement value; a partner can have their own rate.',
    toDraft: (v) => pct(v as number),
    toValue: (d) => toBps(String(d)),
  },
  'sales.max_commission_bps': {
    label: 'Highest partner commission (%)',
    hint: 'A partner’s own rate above this needs the owner.',
    toDraft: (v) => pct(v as number),
    toValue: (d) => toBps(String(d)),
  },
  'sales.commission_tds_bps': {
    label: 'TDS on commission (%)',
    hint: 'Section 194H. Confirm with the CA.',
    toDraft: (v) => pct(v as number),
    toValue: (d) => toBps(String(d)),
  },
  'sales.hold_days': {
    label: 'Unit hold on token (days)',
    hint: 'How long a pre-booked unit is held for the buyer.',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'jv.expiry_alert_days': {
    label: 'Warn before approvals expire (days)',
    hint: 'JV land approvals (RERA, building permission) expiring within this many days are flagged.',
    toDraft: (v) => String(v),
    toValue: (d) => Number(d),
  },
  'dashboard.default_design': {
    label: 'Company dashboard design',
    hint: 'Chosen in the Dashboard design section below',
    ...text,
  },
  'escalation.interval_minutes': {
    label: 'Check escalations every (minutes)',
    hint: 'How often overdue approvals, mismatches and expiring documents are checked; 0 turns the automatic check off.',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => Number(d),
  },
  'tds.sections': {
    label: 'TDS rates (%)',
    toDraft: (v) => Object.fromEntries(Object.entries(v as Record<string, number>).map(([k, b]) => [k, pct(b)])),
    toValue: (d) => Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, s]) => [k, toBps(s)])),
  },
};

interface Section {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  keys: Key[];
}

/** How the settings are grouped on the page; a key the server does not return is left out. */
const SECTIONS: Section[] = [
  {
    id: 'company',
    title: 'Company',
    description: 'Your business details as printed on tax invoices and client proposals.',
    icon: Building2,
    keys: ['company.name', 'company.gstin', 'company.state_code', 'company.phone', 'company.email', 'company.address'],
  },
  {
    id: 'tax',
    title: 'GST and TDS',
    description: 'Rates offered on bills and invoices.',
    icon: Percent,
    keys: ['gst.rates', 'tds.sections'],
  },
  {
    id: 'approvals',
    title: 'Approvals',
    description: 'Who may approve what.',
    icon: ShieldCheck,
    keys: ['approval.owner_self_approve'],
  },
  {
    id: 'purchase',
    title: 'Purchase',
    description: 'Purchase order approval and delivery checks.',
    icon: ShoppingCart,
    keys: ['po.owner_approval_threshold_paise', 'grn.over_receipt_tolerance_pct', 'match.tolerance_pct'],
  },
  {
    id: 'sales',
    title: 'Sales and JV land',
    description: 'Quotation GST and validity, discount approval, partner commission and unit holds. Tier rates and the default payment stages are on the Rate card.',
    icon: Handshake,
    keys: [
      'sales.gst_bps',
      'sales.unit_gst_bps',
      'sales.manager_discount_limit_bps',
      'sales.quote_validity_days',
      'sales.commission_bps',
      'sales.max_commission_bps',
      'sales.commission_tds_bps',
      'sales.hold_days',
      'jv.expiry_alert_days',
    ],
  },
  {
    id: 'labour',
    title: 'Labour',
    description: 'Used to work out wages from attendance.',
    icon: HardHat,
    keys: ['labour.hours_per_day', 'labour.ot_multiplier'],
  },
  {
    id: 'stock',
    title: 'Stock and site assets',
    description: 'Physical counts, tools and machinery at site.',
    icon: Boxes,
    keys: ['stock_audit.tolerance_pct', 'assets.capitalisation_threshold_paise', 'assets.verification_interval_days'],
  },
  {
    id: 'quality',
    title: 'Handover and warranties',
    description: 'Defect liability after handover, and warranty reminders.',
    icon: ClipboardCheck,
    keys: ['dlp.default_months', 'dlp.ticket_sla_days', 'warranty.alert_days'],
  },
  {
    id: 'alerts',
    title: 'Alerts and escalations',
    description: 'The escalation rules themselves are on the Escalations screen.',
    icon: Siren,
    keys: ['escalation.interval_minutes'],
  },
];
/** Fields that share a row on wide screens. */
const HALF = new Set<Key>([
  'company.gstin',
  'company.state_code',
  'company.phone',
  'company.email',
  'labour.hours_per_day',
  'labour.ot_multiplier',
  'grn.over_receipt_tolerance_pct',
  'match.tolerance_pct',
  'stock_audit.tolerance_pct',
  'assets.capitalisation_threshold_paise',
  'assets.verification_interval_days',
  'dlp.default_months',
  'dlp.ticket_sla_days',
  'warranty.alert_days',
  'sales.gst_bps',
  'sales.unit_gst_bps',
  'sales.quote_validity_days',
  'sales.manager_discount_limit_bps',
  'sales.commission_bps',
  'sales.max_commission_bps',
  'sales.commission_tds_bps',
  'sales.hold_days',
  'jv.expiry_alert_days',
  'escalation.interval_minutes',
]);

const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

function SettingField({ settingKey, draft, problem, onChange }: { settingKey: Key; draft: Draft; problem?: string; onChange: (d: Draft) => void }) {
  const def = DEFS[settingKey];
  if (typeof draft === 'boolean')
    return (
      <div className="sm:col-span-2">
        <Checkbox
          label={def.label}
          description={
            draft ? 'Allowed: an owner may approve an entry they made themselves.' : 'Not allowed: another approver must approve the owner’s entries.'
          }
          checked={draft}
          onChange={(e) => onChange(e.target.checked)}
        />
        {problem && (
          <p role="alert" className="mt-1 text-label font-medium text-red-700">
            {problem}
          </p>
        )}
      </div>
    );
  if (typeof draft === 'string')
    return (
      <Field label={def.label} hint={def.hint} error={problem} className={HALF.has(settingKey) ? undefined : 'sm:col-span-2'}>
        {def.multiline ? (
          <Textarea rows={3} aria-invalid={!!problem} value={draft} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <Input
            aria-invalid={!!problem}
            inputMode={settingKey === 'company.phone' ? 'tel' : settingKey === 'company.email' ? 'email' : HALF.has(settingKey) && settingKey !== 'company.gstin' ? 'decimal' : undefined}
            value={draft}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
    );
  return (
    <fieldset className="sm:col-span-2">
      <legend className="mb-1.5 text-sm font-medium text-slate-700">{def.label}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {Object.entries(draft).map(([k, v]) => (
          <label key={k} className="block">
            <span className="mb-1 block text-label font-medium text-slate-500">{k}</span>
            <span className="relative block">
              <Input inputMode="decimal" className="pr-8 text-right tabular-nums" value={v} onChange={(e) => onChange({ ...draft, [k]: e.target.value })} />
              <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">
                %
              </span>
            </span>
          </label>
        ))}
      </div>
      {problem && (
        <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
          {problem}
        </p>
      )}
    </fieldset>
  );
}

/** Settings grouped into cards; every change is saved together from the bar at the bottom. */
export function SettingsPage() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<{ key: string; value: unknown }[]>('/api/settings'),
  });
  const [stored, setStored] = useState<Partial<Record<Key, Draft>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<Key, Draft>>>({});
  const [problems, setProblems] = useState<Partial<Record<Key, string>>>({});
  const [saved, setSaved] = useState(false);

  // Start from the server's values the first time they arrive.
  useEffect(() => {
    if (!list.data || Object.keys(stored).length) return;
    const initial: Partial<Record<Key, Draft>> = {};
    for (const { key, value } of list.data) if (key in DEFS) initial[key as Key] = DEFS[key as Key].toDraft(value);
    setStored(initial);
    setDrafts(initial);
  }, [list.data, stored]);

  const changed = (Object.keys(drafts) as Key[]).filter((k) => !same(drafts[k]!, stored[k]!));

  const save = useMutation({
    mutationFn: async (values: [Key, unknown][]) => {
      for (const [key, value] of values) await api(`/api/settings/${key}`, { method: 'PUT', body: { value } });
    },
    onSuccess: async () => {
      setStored(drafts);
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const onSave = () => {
    setSaved(false);
    const found: Partial<Record<Key, string>> = {};
    const values: [Key, unknown][] = [];
    for (const k of changed) {
      const parsed = SETTING_SCHEMAS[k].safeParse(DEFS[k].toValue(drafts[k]!));
      if (parsed.success) values.push([k, parsed.data]);
      else found[k] = parsed.error.issues[0]?.message ?? 'Invalid value';
    }
    setProblems(found);
    if (Object.keys(found).length === 0) save.mutate(values);
  };
  const change = (k: Key, d: Draft) => {
    setDrafts((all) => ({ ...all, [k]: d }));
    setSaved(false);
    if (problems[k]) setProblems(({ [k]: _gone, ...rest }) => rest);
  };
  const discard = () => {
    setDrafts(stored);
    setProblems({});
  };

  const ready = Object.keys(stored).length > 0;
  return (
    <div>
      <PageHeader title="Settings" description="Company details, tax rates, approval rules, sales and labour wage settings." />
      <ErrorBanner error={list.error} />
      {list.isPending && <LoadingState />}
      {ready && (
        <div className="space-y-5">
          {SECTIONS.map((sec) => {
            const keys = sec.keys.filter((k) => k in drafts);
            if (keys.length === 0) return null;
            return (
              <section key={sec.id} aria-labelledby={`settings-${sec.id}`} className="rounded-xl border border-slate-200 bg-white shadow-card">
                <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                      <sec.icon className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div>
                      <h2 id={`settings-${sec.id}`} className="text-base font-semibold text-slate-900">
                        {sec.title}
                      </h2>
                      <p className="mt-0.5 text-label text-slate-500">{sec.description}</p>
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {keys.map((k) => (
                      <SettingField key={k} settingKey={k} draft={drafts[k]!} problem={problems[k]} onChange={(d) => change(k, d)} />
                    ))}
                  </div>
                </div>
              </section>
            );
          })}

          <section id="dashboard-design" aria-labelledby="settings-dashboard-design" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
            <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                  <LayoutDashboard className="size-[18px]" aria-hidden="true" />
                </span>
                <div>
                  <h2 id="settings-dashboard-design" className="text-base font-semibold text-slate-900">
                    Dashboard design
                  </h2>
                  <p className="mt-0.5 text-label text-slate-500">
                    Every design stays available. Preview one, use it yourself, or make it what everyone sees unless they choose their own. Saved at once.
                  </p>
                </div>
              </div>
              <DesignPicker company />
            </div>
          </section>

          {(changed.length > 0 || saved || !!save.error) && (
            <StickyBar>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 text-sm">
                  {save.error ? (
                    <ErrorBanner error={save.error} />
                  ) : saved && changed.length === 0 ? (
                    <span role="status" className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                      <CircleCheck className="size-4" aria-hidden="true" />
                      Saved
                    </span>
                  ) : (
                    <span className="text-slate-600">
                      <span className="font-semibold text-slate-900">{changed.length}</span> unsaved {changed.length === 1 ? 'change' : 'changes'}
                    </span>
                  )}
                </div>
                <Button variant="secondary" disabled={changed.length === 0 || save.isPending} onClick={discard}>
                  Discard
                </Button>
                <Button disabled={changed.length === 0} loading={save.isPending} onClick={onSave}>
                  {save.isPending ? 'Saving…' : 'Save changes'}
                </Button>
              </div>
            </StickyBar>
          )}
        </div>
      )}
    </div>
  );
}
