import { SETTING_SCHEMAS } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { btnPrimary, inputClass } from '../components/ui';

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

const text: Pick<Def, 'toDraft' | 'toValue'> = { toDraft: (v) => String(v ?? ''), toValue: (d) => String(d).trim() };

const DEFS: Record<Key, Def> = {
  'company.name': { label: 'Company name', ...text },
  'company.address': { label: 'Company address', hint: 'Printed on every tax invoice', multiline: true, ...text },
  'company.state_code': { label: 'Company state code', hint: '2 digits, e.g. 27', ...text },
  'company.gstin': { label: 'Company GSTIN', hint: 'Leave blank if not registered', toDraft: (v) => String(v ?? ''), toValue: (d) => String(d).trim() || null },
  'gst.rates': {
    label: 'GST rates (%)',
    hint: 'Comma separated, e.g. 0, 5, 12, 18, 28',
    toDraft: (v) => (v as number[]).map(pct).join(', '),
    toValue: (d) => String(d).split(',').map((s) => s.trim()).filter(Boolean).map(toBps),
  },
  'approval.owner_self_approve': { label: 'Owner can approve their own entries', toDraft: (v) => Boolean(v), toValue: (d) => d },
  'labour.hours_per_day': { label: 'Working hours in a day', toDraft: (v) => String(v), toValue: (d) => Number(d) },
  'labour.ot_multiplier': { label: 'Overtime multiplier', hint: 'e.g. 2 for double pay', toDraft: (v) => String(v), toValue: (d) => Number(d) },
  'tds.sections': {
    label: 'TDS rates (%)',
    toDraft: (v) => Object.fromEntries(Object.entries(v as Record<string, number>).map(([k, b]) => [k, pct(b)])),
    toValue: (d) => Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, s]) => [k, toBps(s)])),
  },
};
const KEYS = Object.keys(DEFS) as Key[];

function SettingRow({ settingKey, stored }: { settingKey: Key; stored: unknown }) {
  const qc = useQueryClient();
  const def = DEFS[settingKey];
  const [draft, setDraft] = useState<Draft>(def.toDraft(stored));
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (value: unknown) => api(`/api/settings/${settingKey}`, { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const onSave = () => {
    setSaved(false);
    const parsed = SETTING_SCHEMAS[settingKey].safeParse(def.toValue(draft));
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'Invalid value');
    setProblem(null);
    save.mutate(parsed.data);
  };
  const change = (d: Draft) => {
    setDraft(d);
    setSaved(false);
  };

  return (
    <section className="rounded-lg border border-slate-300 bg-white p-4">
      <h2 className="mb-2 text-lg font-semibold">{def.label}</h2>
      {typeof draft === 'boolean' ? (
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="size-5" checked={draft} onChange={(e) => change(e.target.checked)} aria-label={def.label} />
          {draft ? 'Allowed' : 'Not allowed'}
        </label>
      ) : typeof draft === 'string' && def.multiline ? (
        <textarea className={inputClass} rows={3} aria-label={def.label} value={draft} onChange={(e) => change(e.target.value)} />
      ) : typeof draft === 'string' ? (
        <input className={inputClass} aria-label={def.label} value={draft} onChange={(e) => change(e.target.value)} />
      ) : (
        <div className="space-y-2">
          {Object.entries(draft).map(([k, v]) => (
            <label key={k} className="block">
              <span className="mb-1 block text-sm font-medium">{k}</span>
              <input className={inputClass} inputMode="decimal" value={v} onChange={(e) => change({ ...draft, [k]: e.target.value })} />
            </label>
          ))}
        </div>
      )}
      {def.hint && <p className="mt-1 text-sm text-slate-600">{def.hint}</p>}
      {problem && <p role="alert" className="mt-1 text-sm text-red-700">{problem}</p>}
      <div className="mt-2 flex items-center gap-3">
        <button className={btnPrimary} disabled={save.isPending} onClick={onSave}>Save</button>
        {saved && <span role="status" className="text-green-800">Saved</span>}
      </div>
      <div className="mt-2"><ErrorBanner error={save.error} /></div>
    </section>
  );
}

export function SettingsPage() {
  const list = useQuery({ queryKey: ['settings'], queryFn: () => api<{ key: string; value: unknown }[]>('/api/settings') });
  const byKey = new Map((list.data ?? []).map((s) => [s.key, s.value]));
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold">Settings</h1>
      <ErrorBanner error={list.error} />
      {list.isPending && <p>Loading…</p>}
      {list.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          {KEYS.filter((k) => byKey.has(k)).map((k) => (
            <SettingRow key={k} settingKey={k} stored={byKey.get(k)} />
          ))}
        </div>
      )}
    </div>
  );
}
