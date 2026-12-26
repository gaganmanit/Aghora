import { DATE_FORMATS, type ColumnMapping } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { readText } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, cn, Dialog, Field, formatDate, Money, Select, toast } from '../../components/ui';
import { BANK_KEY, type Preview } from './types';

type FieldKey = 'date' | 'description' | 'ref' | 'withdrawal' | 'deposit' | 'amount' | 'drCr' | 'balance';
const FIELDS: Array<{ key: FieldKey; label: string; required?: boolean; hint?: string }> = [
  { key: 'date', label: 'Date', required: true },
  { key: 'description', label: 'Narration', required: true },
  { key: 'ref', label: 'Cheque / reference' },
  { key: 'withdrawal', label: 'Withdrawal (debit)', hint: 'Or one amount column below' },
  { key: 'deposit', label: 'Deposit (credit)' },
  { key: 'amount', label: 'Single amount column' },
  { key: 'drCr', label: 'Dr / Cr column', hint: 'With a single amount column' },
  { key: 'balance', label: 'Balance' },
];

const EMPTY: ColumnMapping = { date: '', description: '', dateFormat: 'DD/MM/YYYY' };

/** Statement import: pick a CSV, the layout is detected (HDFC, SBI, ICICI) or mapped by hand, preview, import. */
export function ImportDialog({ accountId, accountName, onClose }: { accountId: string; accountName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const presets = useQuery({ queryKey: [...BANK_KEY, 'presets'], queryFn: () => api<Array<{ id: string; label: string; mapping: ColumnMapping }>>('/api/bank/presets') });
  const [file, setFile] = useState<File | null>(null);
  const [content, setContent] = useState('');
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const run = useMutation({
    mutationFn: (v: { text: string; mapping?: ColumnMapping }) => api<Preview>('/api/bank/statements/preview', { method: 'POST', body: { content: v.text, mapping: v.mapping } }),
    onSuccess: (p) => {
      setPreview(p);
      if (!mapping) setMapping(p.mapping ?? { ...EMPTY });
    },
  });

  const save = useMutation({
    mutationFn: () => api<{ imported: number; duplicates: number; errors: unknown[] }>('/api/bank/statements', { method: 'POST', body: { accountId, content, mapping, fileName: file?.name } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: BANK_KEY });
      toast.success(`${r.imported} line${r.imported === 1 ? '' : 's'} imported`, r.duplicates > 0 ? `${r.duplicates} already imported earlier were skipped.` : 'Run auto-match to pair them with your entries.');
      onClose();
    },
  });

  const setField = (k: FieldKey, v: string) => {
    const next = { ...(mapping ?? EMPTY), [k]: v || undefined } as ColumnMapping;
    setMapping(next);
    run.mutate({ text: content, mapping: next });
  };
  const applyPreset = (id: string) => {
    const p = presets.data?.find((x) => x.id === id);
    if (!p) return;
    setMapping(p.mapping);
    run.mutate({ text: content, mapping: p.mapping });
  };
  const headers = (preview?.headers ?? []).filter((h) => h.trim());
  const valid = !!mapping?.date && !!mapping.description && !!(mapping.amount || mapping.withdrawal || mapping.deposit);

  return (
    <Dialog
      title="Import bank statement"
      icon={FileSpreadsheet}
      size="lg"
      description={`Into ${accountName}. Download the statement from net banking as CSV (Excel files: save as CSV first). Lines already imported are skipped.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Upload} disabled={!preview || preview.lineCount === 0 || !valid} loading={save.isPending} onClick={() => save.mutate()}>
            {preview && preview.lineCount > 0 ? `Import ${preview.lineCount} lines` : 'Import'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-4 hover:border-blue-400 hover:bg-blue-50/40">
          <FileSpreadsheet className="size-7 shrink-0 text-slate-400" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-slate-900">{file ? file.name : 'Choose the statement CSV'}</span>
            <span className="text-label text-slate-500">HDFC, SBI and ICICI layouts are recognised; any other bank can be mapped below.</span>
          </span>
          <input
            type="file"
            accept=".csv,text/csv,.txt"
            className="sr-only"
            aria-label="Statement file"
            onChange={async (e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              setMapping(null);
              setPreview(null);
              const text = f ? await readText(f) : '';
              setContent(text);
              if (text) run.mutate({ text });
            }}
          />
        </label>

        {preview && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {preview.preset ? (
                <Badge tone="green" dot>
                  {presets.data?.find((p) => p.id === preview.preset)?.label ?? preview.preset} layout detected
                </Badge>
              ) : (
                <Badge tone="amber" dot>
                  Layout not recognised: map the columns
                </Badge>
              )}
              <Select aria-label="Use a bank layout" wrapperClassName="ml-auto w-56" value="" onChange={(e) => applyPreset(e.target.value)}>
                <option value="">Use a bank layout…</option>
                {(presets.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>

            <fieldset className="rounded-xl border border-slate-200 p-4">
              <legend className="px-1 text-sm font-semibold text-slate-900">Column mapping</legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {FIELDS.map((f) => (
                  <Field key={f.key} label={f.label} compact hint={f.hint} required={f.required}>
                    <Select value={(mapping?.[f.key] as string | undefined) ?? ''} onChange={(e) => setField(f.key, e.target.value)}>
                      <option value="">{f.required ? 'Choose…' : 'Not in file'}</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ))}
                <Field label="Date format" compact>
                  <Select value={mapping?.dateFormat ?? 'DD/MM/YYYY'} onChange={(e) => setField('dateFormat' as FieldKey, e.target.value)}>
                    {DATE_FORMATS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </fieldset>

            {preview.errors.length > 0 && (
              <Callout tone="warning" icon={TriangleAlert} title={`${preview.errors.length} row${preview.errors.length === 1 ? '' : 's'} could not be read`}>
                {preview.errors.slice(0, 3).map((e) => (
                  <p key={e.rowNo}>
                    Row {e.rowNo}: {e.message}
                  </p>
                ))}
              </Callout>
            )}

            <div className="overflow-hidden rounded-xl border border-slate-200">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2 text-label text-slate-600">
                <span>
                  Preview · <span className="font-semibold text-slate-900">{preview.lineCount}</span> transactions
                  {preview.ignored > 0 && ` · ${preview.ignored} blank or total rows skipped`}
                </span>
              </div>
              <div className="max-h-64 overflow-auto">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-slate-100">
                    {preview.lines.slice(0, 8).map((l) => (
                      <tr key={l.rowNo}>
                        <td className="px-3 py-2 whitespace-nowrap text-slate-600 tabular-nums">{formatDate(l.date)}</td>
                        <td className="max-w-[18rem] truncate px-3 py-2 text-slate-900" title={l.description}>
                          {l.description}
                          {l.ref && <span className="ml-2 text-label text-slate-400">{l.ref}</span>}
                        </td>
                        <td className={cn('px-3 py-2 text-right whitespace-nowrap', l.amountPaise < 0 ? 'text-red-700' : 'text-emerald-700')}>
                          <Money paise={l.amountPaise} />
                        </td>
                      </tr>
                    ))}
                    {preview.lines.length === 0 && (
                      <tr>
                        <td className="px-3 py-6 text-center text-slate-500">No transactions read with this mapping yet.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
        <ErrorBanner error={run.error ?? save.error} />
      </div>
    </Dialog>
  );
}
