import { BUDGET_HEAD_LABEL, BUDGET_HEADS, CEMENT_KIND_LABEL, CEMENT_KINDS, CURING_ENGINEER_NOTE, LABOUR_SKILL_LABEL, LABOUR_SKILLS, MIN_WAGE_NOTE, PROPS_ELEMENT_LABEL, PROPS_ELEMENTS, SETTING_SCHEMAS, TDS_LIMITS_SETTINGS_NOTE, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { Boxes, Building2, Calculator, CircleCheck, ClipboardCheck, Droplets, Handshake, HardHat, LayoutDashboard, Percent, ShieldCheck, ShoppingCart, Siren, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { DesignPicker } from '../dashboards/DesignPicker';
import { CASH_LIMIT_DEFS, CASH_LIMIT_SECTION } from './vouchers/cashLimitSettings';
import { CLIENT_BANK_DEFS, ClientBankSettings } from './sales/ClientBankSettings';
import { GROUP4_SETTING_DEFS, Group4Settings } from './escalations/Group4Settings';
import { PASS10_GROUP1_SETTING_DEFS, Group1Settings } from './gst/Group1Settings';
import { PASS11_GROUP1_SETTING_DEFS } from './reports/companyTaxSettings';
import { PASS11_GROUP4_SETTING_DEFS, Pass11Group4Settings } from './admin/Pass11Group4Settings';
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
  /** A setting with several parts: each part's label and unit (default %). */
  parts?: Record<string, { label: string; unit?: '%' | '₹' | 'date' | 'days' }>;
  /** The label from the current draft (e.g. a date in it). */
  labelFor?: (d: Draft) => string;
  /** Pass 13: what a yes/no setting means when on and when off (the owner self-approval text by default). */
  checkboxText?: (on: boolean) => string;
}

/** Pass 13, 1.5: whole days per kind; blank -> null. */
const daysDraft = (keys: readonly string[]) => (v: unknown) =>
  Object.fromEntries(keys.map((k) => [k, (v as Record<string, number | null> | null)?.[k] == null ? '' : String((v as Record<string, number>)[k])]));
const daysValue = (d: Draft) => Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, x]) => [k, x.trim() === '' ? null : Number(x)]));

/** Rupees as typed -> paise, blank -> null. */
const paiseOrNull = (s: string) => (s.trim() === '' ? null : Math.round(Number(s.replace(/,/g, '')) * 100));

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
  'tds.194c_single_limit_paise': {
    label: '194C single bill limit (₹)',
    hint: TDS_LIMITS_SETTINGS_NOTE,
    toDraft: (v) => (typeof v === 'number' ? String(v / 100) : ''),
    toValue: (d) => (String(d).trim() === '' ? null : Math.round(Number(String(d).replace(/,/g, '')) * 100)),
  },
  'tds.194c_year_limit_paise': {
    label: '194C limit for a year of bills (₹)',
    hint: 'A warning on RA bills only; the bill still deducts at the section rate. Leave blank for no warning.',
    toDraft: (v) => (typeof v === 'number' ? String(v / 100) : ''),
    toValue: (d) => (String(d).trim() === '' ? null : Math.round(Number(String(d).replace(/,/g, '')) * 100)),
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
  // Pass 13, 2.7: the plot itself is billed without GST; its development charges are not.
  'sales.land_extra_gst_bps': {
    label: 'GST on development charges for plots (%)',
    hint: 'Charged on an agreed extra on a land-sale project, billed on a tax invoice apart from the plot. CA to confirm.',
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
    hint: `Section 194H. ${TDS_SECTION_393_NOTE}`,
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
  'labour.min_daily_wage': {
    label: 'Minimum daily wage',
    hint: MIN_WAGE_NOTE,
    labelFor: (d) => {
      const from = (d as Record<string, string>).asFrom?.trim();
      return from ? `Minimum daily wage (as notified by MP from ${from})` : 'Minimum daily wage (as notified by MP)';
    },
    parts: {
      asFrom: { label: 'Notified from', unit: 'date' },
      ...Object.fromEntries(LABOUR_SKILLS.map((k) => [k, { label: LABOUR_SKILL_LABEL[k], unit: '₹' as const }])),
    },
    toDraft: (v) => Object.fromEntries(Object.entries(v as Record<string, number | string | null>).map(([k, x]) => [k, x == null ? '' : k === 'asFrom' ? String(x) : String(Number(x) / 100)])),
    toValue: (d) => Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, x]) => [k, k === 'asFrom' ? x.trim() || null : paiseOrNull(x)])),
  },
  'budget.split_bps': {
    label: 'Budget split',
    hint: "How a quotation's cost fills the budget heads. The parts must add up to 100%. Blank everywhere: not set.",
    parts: Object.fromEntries(BUDGET_HEADS.map((h) => [h, { label: BUDGET_HEAD_LABEL[h], unit: '%' as const }])),
    toDraft: (v) => Object.fromEntries(BUDGET_HEADS.map((h) => [h, v && (v as Record<string, number>)[h] != null ? pct((v as Record<string, number>)[h]!) : ''])),
    toValue: (d) => {
      const parts = Object.entries(d as Record<string, string>).filter(([, x]) => x.trim() !== '');
      return parts.length === 0 ? null : Object.fromEntries(parts.map(([h, x]) => [h, toBps(x)]));
    },
  },
  'compliance.start_period': {
    label: 'Track return due dates from (month)',
    hint: 'YYYY-MM. Set when this release was installed. Blank: the current month only, so keep a month here. GST filing as set under GST filing below. CA to confirm.',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => String(d).trim() || null,
  },
  'tds.sections': {
    label: 'TDS rates (%)',
    toDraft: (v) => Object.fromEntries(Object.entries(v as Record<string, number>).map(([k, b]) => [k, pct(b)])),
    toValue: (d) => Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, s]) => [k, toBps(s)])),
  },  ...CASH_LIMIT_DEFS,
  ...CLIENT_BANK_DEFS,
  ...GROUP4_SETTING_DEFS,
  ...PASS10_GROUP1_SETTING_DEFS,
  ...PASS11_GROUP1_SETTING_DEFS,
  ...PASS11_GROUP4_SETTING_DEFS,
  // Pass 11, 3.6: the headcount that prompts "ask your labour consultant about registration".
  'labour.headcount_watch': {
    label: 'Ask about registration at (workers on a day)',
    hint: "Labourers present plus contractors' workers on the daily report. Your labour consultant or the CA confirms what applies.",
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => Number(d),
  },
  // Pass 13, 1.5: curing and props-out days, from the engineer; empty until filled.
  'quality.curing_days': {
    label: 'Curing days after a pour, by cement',
    hint: `${CURING_ENGINEER_NOTE}. Blank: no curing date is worked out for that cement.`,
    parts: Object.fromEntries(CEMENT_KINDS.map((k) => [k, { label: CEMENT_KIND_LABEL[k], unit: 'days' as const }])),
    toDraft: daysDraft(CEMENT_KINDS),
    toValue: daysValue,
  },
  'quality.props_out_days': {
    label: 'Props out after a pour, by element',
    hint: `${CURING_ENGINEER_NOTE}. Blank: no props-out date is worked out for that element.`,
    parts: Object.fromEntries(PROPS_ELEMENTS.map((k) => [k, { label: PROPS_ELEMENT_LABEL[k], unit: 'days' as const }])),
    toDraft: daysDraft(PROPS_ELEMENTS),
    toValue: daysValue,
  },
  // Pass 13, 2.6: the review link in the thank-you a week after a job.
  'company.google_review_url': {
    label: 'Google review link (optional)',
    hint: 'Added to the thank-you sent a week after a job. Leave empty to send the thank-you without it.',
    toDraft: (v) => String(v ?? ''),
    toValue: (d) => String(d).trim() || null,
  },
  // Pass 13, 1.2: a site spend paid from the supervisor's own UPI.
  'site.own_upi_allowed': {
    label: 'Supervisors may pay a site spend from their own UPI',
    checkboxText: (on) =>
      on
        ? 'Allowed: the spend needs the UPI reference and a screenshot, and the office repays it. Site cash is not used.'
        : 'Not allowed: every site spend is paid from the site cash.',
    toDraft: (v) => v !== false,
    toValue: (d) => d === true,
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
    description: 'Your business details as printed on tax invoices.',
    icon: Building2,
    keys: ['company.name', 'company.gstin', 'company.state_code', 'company.address', 'company.pan', 'company.tan', 'company.gst_registered_on', 'company.tan_allotted_on'],
  },
  {
    id: 'tax',
    title: 'GST and TDS',
    description: 'Rates offered on bills and invoices.',
    icon: Percent,
    keys: ['gst.rates', 'tds.sections', 'tds.194c_single_limit_paise', 'tds.194c_year_limit_paise', 'compliance.start_period'],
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
      'sales.land_extra_gst_bps',
      'sales.manager_discount_limit_bps',
      'sales.quote_validity_days',
      'sales.commission_bps',
      'sales.max_commission_bps',
      'sales.commission_tds_bps',
      'sales.hold_days',
      'jv.expiry_alert_days',
      'company.google_review_url',
    ],
  },
  {
    id: 'labour',
    title: 'Labour',
    description: 'Used to work out wages from attendance.',
    icon: HardHat,
    keys: ['labour.hours_per_day', 'labour.ot_multiplier', 'labour.min_daily_wage', 'labour.headcount_watch'],
  },
  {
    id: 'site',
    title: 'Site cash',
    description: 'How site spends may be paid.',
    icon: Wallet,
    keys: ['site.own_upi_allowed'],
  },
  {
    id: 'quality',
    title: 'Curing and props',
    description: 'Days after a pour, from the engineer. The app takes nothing from IS 456 by itself.',
    icon: Droplets,
    keys: ['quality.curing_days', 'quality.props_out_days'],
  },
  {
    id: 'stock',
    title: 'Stock and site assets',
    description: 'Physical counts, tools and machinery at site.',
    icon: Boxes,
    keys: ['stock_audit.tolerance_pct', 'assets.capitalisation_threshold_paise', 'assets.verification_interval_days'],
  },
  {
    id: 'budget',
    title: 'Project budgets',
    description: "Filling a project's budget from its quotation.",
    icon: Calculator,
    keys: ['budget.split_bps'],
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
  },  CASH_LIMIT_SECTION,
];
/** Fields that share a row on wide screens. */
const HALF = new Set<Key>([
  'company.gstin',
  'company.state_code',
  'company.pan',
  'company.tan',
  'tds.194c_single_limit_paise',
  'tds.194c_year_limit_paise',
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
  'sales.land_extra_gst_bps',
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
            def.checkboxText?.(draft) ??
            (draft ? 'Allowed: an owner may approve an entry they made themselves.' : 'Not allowed: another approver must approve the owner’s entries.')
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
            inputMode={HALF.has(settingKey) && settingKey !== 'company.gstin' ? 'decimal' : undefined}
            value={draft}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
    );
  const order = def.parts ? Object.keys(def.parts).filter((k) => k in draft) : Object.keys(draft);
  return (
    <fieldset className="sm:col-span-2">
      <legend className="mb-1.5 text-sm font-medium text-slate-700">{def.labelFor?.(draft) ?? def.label}</legend>
      {def.hint && <p className="-mt-1 mb-2 text-label text-slate-500">{def.hint}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        {order.map((k) => {
          const part = def.parts?.[k];
          const unit = part?.unit ?? '%';
          return (
            <label key={k} className="block">
              <span className="mb-1 block text-label font-medium text-slate-500">{part?.label ?? k}</span>
              {unit === 'date' ? (
                <Input type="date" value={draft[k]} onChange={(e) => onChange({ ...draft, [k]: e.target.value })} />
              ) : (
                <span className="relative block">
                  {unit === '₹' && (
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">
                      ₹
                    </span>
                  )}
                  <Input
                    inputMode="decimal"
                    className={unit === '₹' ? 'pl-7 text-right tabular-nums' : unit === 'days' ? 'pr-12 text-right tabular-nums' : 'pr-8 text-right tabular-nums'}
                    value={draft[k]}
                    onChange={(e) => onChange({ ...draft, [k]: e.target.value })}
                  />
                  {(unit === '%' || unit === 'days') && (
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-400" aria-hidden="true">
                      {unit === 'days' ? 'days' : '%'}
                    </span>
                  )}
                </span>
              )}
            </label>
          );
        })}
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
          <ClientBankSettings />
          <Group4Settings />
          <Group1Settings />
          <Pass11Group4Settings />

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
