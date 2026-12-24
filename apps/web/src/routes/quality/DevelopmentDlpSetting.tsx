import { SETTING_SCHEMAS } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input } from '../../components/ui';
import { useSettings } from '../../masterData';
import { RERA_DLP_NOTE } from './HandoverPages';

const asNumber = { toDraft: (v: unknown) => String(v ?? ''), toValue: (d: unknown) => Number(d) };
/** The generic settings fields leave these keys to `DevelopmentDlpSetting`. */
export const DEVELOPMENT_DLP_DEFS = {
  'dlp.development_months': { label: 'Defect repair months for a development unit', ...asNumber },
  'dlp.development_ticket_days': { label: 'Days to fix a development unit’s defect', ...asNumber },
} as const;

type Key = keyof typeof DEVELOPMENT_DLP_DEFS;
const KEYS = Object.keys(DEVELOPMENT_DLP_DEFS) as Key[];

/**
 * Pass 10, 4.2 (research J2): a development unit's defect repair months (at least this many; RERA
 * Act section 14(3)) and its defect tickets' target. Saved by its own button.
 */
export function DevelopmentDlpSetting() {
  const qc = useQueryClient();
  const settings = useSettings();
  const [draft, setDraft] = useState<Record<Key, string>>({ 'dlp.development_months': '', 'dlp.development_ticket_days': '' });
  const [problems, setProblems] = useState<Partial<Record<Key, string>>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (settings.data) setDraft({ 'dlp.development_months': String(settings.data.get('dlp.development_months') ?? 60), 'dlp.development_ticket_days': String(settings.data.get('dlp.development_ticket_days') ?? 30) });
    // Only the first load fills the fields.
  }, [!!settings.data]);
  const save = useMutation({
    mutationFn: async (values: Record<Key, number>) => {
      for (const k of KEYS) await api(`/api/settings/${k}`, { method: 'PUT', body: { value: values[k] } });
    },
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const onSave = () => {
    setSaved(false);
    const found: Partial<Record<Key, string>> = {};
    const values = {} as Record<Key, number>;
    for (const k of KEYS) {
      const parsed = SETTING_SCHEMAS[k].safeParse(Number(draft[k]));
      if (!/^\d{1,3}$/.test(draft[k].trim()) || !parsed.success) found[k] = 'Enter a whole number';
      else values[k] = parsed.data;
    }
    setProblems(found);
    if (Object.keys(found).length === 0) save.mutate(values);
  };
  return (
    <section id="development-dlp" aria-labelledby="settings-development-dlp" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Building2 className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-development-dlp" className="text-base font-semibold text-slate-900">
              Development units: defect repair
            </h2>
            <p className="mt-0.5 text-label text-slate-500">{RERA_DLP_NOTE}</p>
          </div>
        </div>
        <div className="space-y-3">
          <div className="grid gap-4 sm:grid-cols-2">
            {KEYS.map((k) => (
              <Field key={k} label={DEVELOPMENT_DLP_DEFS[k].label} error={problems[k]}>
                <Input inputMode="numeric" aria-invalid={!!problems[k]} value={draft[k]} onChange={(e) => { setDraft({ ...draft, [k]: e.target.value }); setSaved(false); }} />
              </Field>
            ))}
          </div>
          <ErrorBanner error={save.error} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" loading={save.isPending} onClick={onSave}>
              Save
            </Button>
            {saved && (
              <span role="status" className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700">
                <CircleCheck className="size-4" aria-hidden="true" />
                Saved
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
