import { SETTING_SCHEMAS } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input } from '../../components/ui';
import { useSettings } from '../../masterData';
import type { ClientBank } from '../invoices/DemandShare';

type Part = 'accountName' | 'accountNo' | 'ifsc' | 'bankName' | 'upiId';
const PARTS: Array<{ key: Part; label: string; hint?: string; half?: boolean }> = [
  { key: 'accountName', label: 'Account name', hint: 'As the bank has it' },
  { key: 'accountNo', label: 'Account number', half: true },
  { key: 'ifsc', label: 'IFSC', half: true },
  { key: 'bankName', label: 'Bank (optional)', half: true },
  { key: 'upiId', label: 'UPI ID (optional)', hint: 'Like name@bank', half: true },
];
const blank: Record<Part, string> = { accountName: '', accountNo: '', ifsc: '', bankName: '', upiId: '' };

/**
 * The setting `company.client_bank` holds an object, so the page's generic fields do not edit it;
 * this keeps it out of their list (it is shown by `ClientBankSettings` instead).
 */
export const CLIENT_BANK_DEFS = {
  'company.client_bank': {
    label: 'Our bank details for clients',
    toDraft: (v: unknown) => JSON.stringify(v ?? null),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

/**
 * Pass 9, 2.4 (research B2): the bank account clients pay into, printed on every invoice and sent
 * with each demand on WhatsApp. The owner types it once; it is not checked with the bank.
 * Saved by its own button, like the dashboard design.
 */
export function ClientBankSettings() {
  const qc = useQueryClient();
  const settings = useSettings();
  const stored = settings.data?.get('company.client_bank') as ClientBank | null | undefined;
  const [draft, setDraft] = useState<Record<Part, string>>(blank);
  const [problems, setProblems] = useState<Partial<Record<Part, string>>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!settings.data) return;
    setDraft({ ...blank, ...Object.fromEntries(Object.entries(stored ?? {}).map(([k, v]) => [k, String(v ?? '')])) });
    // Only the first load fills the form; a save writes what was typed.
  }, [!!settings.data]);

  const save = useMutation({
    mutationFn: (value: unknown) => api(`/api/settings/company.client_bank`, { method: 'PUT', body: { value } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const onSave = () => {
    setSaved(false);
    const value = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ''));
    const parsed = SETTING_SCHEMAS['company.client_bank'].safeParse(Object.keys(value).length ? value : null);
    if (!parsed.success) {
      const found: Partial<Record<Part, string>> = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as Part | undefined;
        if (k && !found[k]) found[k] = issue.path.length && issue.code === 'invalid_type' ? 'Enter this' : issue.message;
      }
      setProblems(found);
      return;
    }
    setProblems({});
    save.mutate(parsed.data);
  };

  return (
    <section id="client-bank" aria-labelledby="settings-client-bank" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Landmark className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-client-bank" className="text-base font-semibold text-slate-900">
              Our bank details for clients
            </h2>
            <p className="mt-0.5 text-label text-slate-500">Printed on every invoice and sent with each demand on WhatsApp. Check them with the bank: the app does not. Saved by its own button.</p>
          </div>
        </div>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {PARTS.map((p) => (
              <Field key={p.key} label={p.label} hint={p.hint} error={problems[p.key]} className={p.half ? undefined : 'sm:col-span-2'}>
                <Input
                  aria-invalid={!!problems[p.key]}
                  inputMode={p.key === 'accountNo' ? 'numeric' : undefined}
                  autoCapitalize={p.key === 'ifsc' ? 'characters' : undefined}
                  value={draft[p.key]}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, [p.key]: e.target.value }));
                    setSaved(false);
                    if (problems[p.key]) setProblems(({ [p.key]: _gone, ...rest }) => rest);
                  }}
                />
              </Field>
            ))}
          </div>
          <ErrorBanner error={save.error} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" loading={save.isPending} onClick={onSave}>
              Save bank details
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
