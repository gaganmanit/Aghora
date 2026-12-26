import type { ImportResult, ImportRowResult, ImportRowStatus } from '@aghora/shared';
import { useMutation } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { ErrorBanner } from './ErrorBanner';
import { Badge, Button, Callout, Dialog, Field, Textarea } from './ui';
import { useRequestId } from './useRequestId';

/** A checked row: the runner's fields, and the kind's own (an item's code and name, a party's type). */
export type CsvRow = ImportRowResult & { code?: string; name?: string };

const STATUS: Record<ImportRowStatus, { tone: 'green' | 'slate' | 'amber' | 'red'; label: string }> = {
  new: { tone: 'green', label: 'New' },
  already_there: { tone: 'slate', label: 'Already there' },
  possible_duplicate: { tone: 'amber', label: 'Similar name' },
  error: { tone: 'red', label: 'Mistake' },
};

/**
 * Pass 11, 1.6: the one way a list comes in. Paste it or choose a CSV file, **Check the list**
 * (nothing is saved), see each row by its number with what will happen to it, tick the possible
 * duplicates to add anyway, then **Add {n}**. The add goes under one request id for this list
 * and these ticks, so pressing again after a refusal or a lost answer adds nothing twice.
 */
export function CsvImportDialog({
  title,
  description,
  header,
  example,
  previewPath,
  importPath,
  body,
  noun,
  onImported,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  header: readonly string[];
  example?: string;
  previewPath: string;
  importPath: string;
  /** More fields for both calls (such as where the list goes). */
  body?: Record<string, unknown>;
  noun: [one: string, many: string];
  onImported: (result: ImportResult & { replayed?: true }) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const fileId = useId();
  const [csv, setCsv] = useState('');
  const [checked, setChecked] = useState<{ csv: string; rows: CsvRow[] } | null>(null);
  const [anyway, setAnyway] = useState<Set<number>>(new Set());
  const createAnyway = [...anyway].sort((a, b) => a - b);
  const requestId = useRequestId({ csv: checked?.csv ?? null, createAnyway, body: body ?? null });
  const preview = useMutation({
    mutationFn: (text: string) => api<{ rows: CsvRow[] }>(previewPath, { method: 'POST', body: { ...body, csv: text } }),
    onSuccess: (r, text) => {
      setChecked({ csv: text, rows: r.rows });
      setAnyway(new Set());
    },
  });
  const save = useMutation({
    mutationFn: () => api<ImportResult & { replayed?: true }>(importPath, { method: 'POST', body: { ...body, csv: checked!.csv, createAnyway, requestId } }),
    onSuccess: (r) => onImported(r),
    onError: (e) => {
      // The list changed under it (another person added rows): show the rows as they stand now.
      if (e instanceof ApiError && e.code === 'IMPORT_HAS_ERRORS' && checked) preview.mutate(checked.csv);
    },
  });
  const current = checked && checked.csv === csv ? checked.rows : null;
  const errors = current?.filter((r) => r.status === 'error').length ?? 0;
  const adding = current ? current.filter((r) => r.status === 'new' || (r.status === 'possible_duplicate' && anyway.has(r.row))).length : 0;
  const [one, many] = noun;

  return (
    <Dialog
      title={title}
      size="lg"
      onClose={onClose}
      description={description ?? `One a line, with the first line ${header.join(',')}. Up to 500 at a time.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {current && errors === 0 && adding > 0 ? (
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              {adding === 1 ? `Add 1 ${one}` : `Add ${adding} ${many}`}
            </Button>
          ) : (
            <Button loading={preview.isPending} disabled={!csv.trim()} onClick={() => preview.mutate(csv)}>
              Check the list
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {children}
        <Field label="Paste the list">
          <Textarea rows={6} className="font-mono text-[12px]" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={[header.join(','), example].filter(Boolean).join('\n')} />
        </Field>
        <label htmlFor={fileId} className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-blue-700 hover:underline">
          <FileUp className="size-4" aria-hidden="true" />
          Or choose a CSV file
          <input
            id={fileId}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) setCsv(await f.text());
            }}
          />
        </label>
        <ErrorBanner error={save.error ?? preview.error} />
        {current && (
          <>
            {errors > 0 && (
              <Callout tone="danger" role="alert">
                Correct the rows marked as mistakes, then check the list again.
              </Callout>
            )}
            {errors === 0 && adding === 0 && <Callout tone="info">Nothing new to add: every row is already there.</Callout>}
            <div className="max-h-80 overflow-auto rounded-lg ring-1 ring-slate-200">
              <table aria-label="Rows of the list" className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-slate-50 text-label text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">{one[0]!.toUpperCase() + one.slice(1)}</th>
                    <th className="px-3 py-2 font-medium">Check</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {current.map((r) => (
                    <tr key={r.row} className="align-top">
                      <td className="px-3 py-2 tabular-nums text-slate-500">{r.row}</td>
                      <td className="px-3 py-2">
                        <p className="font-medium text-slate-900">{r.name || r.label || '—'}</p>
                        {r.name && r.label && r.label !== r.name && <p className="font-mono text-[12px] text-slate-500">{r.label}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={STATUS[r.status].tone} size="sm">
                          {STATUS[r.status].label}
                        </Badge>
                        {r.message && <p className="mt-1 text-label text-slate-600">{r.message}</p>}
                        {r.status === 'possible_duplicate' && (
                          <label className="mt-1 flex items-center gap-2 text-label text-slate-700">
                            <input
                              type="checkbox"
                              aria-label={`Add row ${r.row} anyway`}
                              checked={anyway.has(r.row)}
                              onChange={(e) =>
                                setAnyway((s) => {
                                  const n = new Set(s);
                                  if (e.target.checked) n.add(r.row);
                                  else n.delete(r.row);
                                  return n;
                                })
                              }
                            />
                            Add anyway
                          </label>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
