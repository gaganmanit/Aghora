import { SETTING_SCHEMAS } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input } from '../../components/ui';
import { useSettings } from '../../masterData';

/** The generic settings fields leave this key to `OfficeWhatsAppSetting`. */
export const OFFICE_WHATSAPP_DEFS = {
  'company.office_whatsapp': {
    label: 'Office WhatsApp number',
    toDraft: (v: unknown) => JSON.stringify(v ?? null),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

/**
 * Pass 9, 4.4: the office WhatsApp number a client sends a photo of a defect to, printed on the
 * handover pack. Saved by its own button.
 */
export function OfficeWhatsAppSetting() {
  const qc = useQueryClient();
  const settings = useSettings();
  const stored = settings.data?.get('company.office_whatsapp') as string | null | undefined;
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (settings.data) setDraft(stored ?? '');
    // Only the first load fills the field.
  }, [!!settings.data]);
  const save = useMutation({
    mutationFn: (value: string | null) => api('/api/settings/company.office_whatsapp', { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const onSave = () => {
    setSaved(false);
    const digits = draft.replace(/[\s-]/g, '');
    const parsed = SETTING_SCHEMAS['company.office_whatsapp'].safeParse(digits || null);
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'Enter a phone number');
    setProblem(undefined);
    save.mutate(parsed.data);
  };
  return (
    <section id="office-whatsapp" aria-labelledby="settings-office-whatsapp" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <MessageCircle className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-office-whatsapp" className="text-base font-semibold text-slate-900">
              Office WhatsApp for defects
            </h2>
            <p className="mt-0.5 text-label text-slate-500">Printed on the client's handover pack: "To report a defect, WhatsApp this number with a photo." Saved by its own button.</p>
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Office WhatsApp number" hint="Ten digits. Leave empty to leave the line out." error={problem}>
            <Input type="tel" inputMode="tel" aria-invalid={!!problem} value={draft} onChange={(e) => { setDraft(e.target.value); setSaved(false); }} />
          </Field>
          <ErrorBanner error={save.error} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" loading={save.isPending} onClick={onSave}>
              Save number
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
