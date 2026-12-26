import { GST_PORTAL_NOTE, SETTING_SCHEMAS, type GstItcOpening } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Receipt } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Field, Input } from '../../components/ui';
import { useSettings } from '../../masterData';

/** Pass 10, Group 1: settings kept by their own cards, so the page's generic fields leave them alone. */
export const PASS10_GROUP1_SETTING_DEFS = {
  'gst.itc_opening': {
    label: 'GST credit when the books start',
    toDraft: (v: unknown) => JSON.stringify(v ?? null),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

const HEADS = ['cgst', 'sgst', 'igst'] as const;

/**
 * Pass 10, 1.3: the credit on the portal's electronic credit ledger in the month the books start
 * (setting `gst.itc_opening`). Blank month: the chain starts at zero with the first GST document.
 */
export function Group1Settings() {
  const qc = useQueryClient();
  const settings = useSettings();
  const stored = settings.data?.get('gst.itc_opening') as GstItcOpening | null | undefined;
  const [month, setMonth] = useState('');
  const [amounts, setAmounts] = useState<Record<(typeof HEADS)[number], number | null>>({ cgst: null, sgst: null, igst: null });
  const [problem, setProblem] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!settings.data) return;
    setMonth(stored?.month ?? '');
    setAmounts({ cgst: stored?.cgstPaise ?? null, sgst: stored?.sgstPaise ?? null, igst: stored?.igstPaise ?? null });
    // Only the first load fills the fields.
  }, [!!settings.data]);
  const save = useMutation({
    mutationFn: (value: GstItcOpening | null) => api('/api/settings/gst.itc_opening', { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      await qc.invalidateQueries({ queryKey: ['gst'] });
    },
  });
  const onSave = () => {
    setSaved(false);
    const value = month.trim() ? { month: month.trim(), cgstPaise: amounts.cgst ?? 0, sgstPaise: amounts.sgst ?? 0, igstPaise: amounts.igst ?? 0 } : null;
    const parsed = SETTING_SCHEMAS['gst.itc_opening'].safeParse(value);
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'Enter the month and the amounts');
    setProblem(undefined);
    save.mutate(parsed.data);
  };
  return (
    <section id="gst-opening-credit" aria-labelledby="settings-gst-opening-credit" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Receipt className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-gst-opening-credit" className="text-base font-semibold text-slate-900">
              GST credit when the books start
            </h2>
            <p className="mt-0.5 text-label text-slate-500">
              The credit on the portal's electronic credit ledger at the start of a month. Later months carry the credit on from there. {GST_PORTAL_NOTE}
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Month" hint="Leave blank to start at zero with the first GST document." error={problem}>
            <Input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setSaved(false); }} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            {HEADS.map((h) => (
              <Field key={h} label={`Opening ${h.toUpperCase()}`}>
                <MoneyInput aria-label={`Opening ${h.toUpperCase()}`} value={amounts[h]} onChange={(v) => { setAmounts((a) => ({ ...a, [h]: v })); setSaved(false); }} />
              </Field>
            ))}
          </div>
          <ErrorBanner error={save.error} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" loading={save.isPending} onClick={onSave}>
              Save opening credit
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
