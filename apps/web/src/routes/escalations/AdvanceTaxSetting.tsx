import { formatINR, fyOf, rupeesToPaise, SETTING_SCHEMAS, type AdvanceTaxEstimate } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input } from '../../components/ui';
import { useSettings } from '../../masterData';
import { todayIst } from '../../workflow';

/** The generic settings fields leave this key to `AdvanceTaxSetting`. */
export const ADVANCE_TAX_DEFS = {
  'tax.advance_tax_estimate': {
    label: "Advance tax estimate from the CA",
    toDraft: (v: unknown) => JSON.stringify(v ?? null),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

/**
 * Pass 10, 4.7 (research D1): the year's advance tax estimate, typed by the owner from the CA. The
 * due list shows 15%, 45%, 75% and 100% of it by 15 June, September, December and March; the app
 * works out no tax itself.
 */
export function AdvanceTaxSetting() {
  const qc = useQueryClient();
  const settings = useSettings();
  const stored = settings.data?.get('tax.advance_tax_estimate') as AdvanceTaxEstimate | undefined;
  const [fy, setFy] = useState(fyOf(todayIst()));
  const [rupees, setRupees] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!settings.data) return;
    if (stored) {
      setFy(stored.fy);
      setRupees(String(stored.paise / 100));
    }
    // Only the first load fills the fields.
  }, [!!settings.data]);
  const save = useMutation({
    mutationFn: (value: AdvanceTaxEstimate) => api('/api/settings/tax.advance_tax_estimate', { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      await qc.invalidateQueries({ queryKey: ['compliance'] });
    },
  });
  const onSave = () => {
    setSaved(false);
    if (rupees.trim() === '') {
      setProblem(undefined);
      return save.mutate(null);
    }
    let paise: number;
    try {
      paise = rupeesToPaise(rupees);
    } catch {
      return setProblem('Enter the amount in rupees, like 2,00,000');
    }
    const parsed = SETTING_SCHEMAS['tax.advance_tax_estimate'].safeParse({ fy: fy.trim(), paise });
    if (!parsed.success) return setProblem('Enter the year as 26-27 and an amount of zero or more');
    setProblem(undefined);
    save.mutate(parsed.data);
  };
  return (
    <section id="advance-tax" aria-labelledby="settings-advance-tax" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Landmark className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-advance-tax" className="text-base font-semibold text-slate-900">
              Advance tax
            </h2>
            <p className="mt-0.5 text-label text-slate-500">Advance tax. CA to confirm for the firm. Type the CA's estimate of the year's tax; the due list shows 15%, 45%, 75% and 100% of it by each 15th.</p>
          </div>
        </div>
        <div className="space-y-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Financial year" hint="Like 26-27">
              <Input value={fy} maxLength={5} onChange={(e) => { setFy(e.target.value); setSaved(false); }} />
            </Field>
            <Field label="Year's tax estimate (₹)" hint={stored ? `Saved: ${formatINR(stored.paise)} for ${stored.fy}` : 'Leave empty until the CA gives it'} error={problem}>
              <Input inputMode="decimal" aria-invalid={!!problem} value={rupees} onChange={(e) => { setRupees(e.target.value); setSaved(false); }} />
            </Field>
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
