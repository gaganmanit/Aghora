import { ITEM_IMPORT_HEADER } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, ListPlus } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Dialog, Field, Textarea, toast } from '../../components/ui';
import { ITEMS_KEY } from './types';

interface PreviewRow {
  row: number;
  code: string;
  name: string;
  status: 'new' | 'possible_duplicate' | 'error';
  message?: string;
}

const STATUS: Record<PreviewRow['status'], { tone: 'green' | 'amber' | 'red'; label: string }> = {
  new: { tone: 'green', label: 'New' },
  possible_duplicate: { tone: 'amber', label: 'Similar name' },
  error: { tone: 'red', label: 'Mistake' },
};

/**
 * Pass 9, 1.10: add items from a list (paste or a CSV file). The list is checked first: each row
 * is new, has a name like an existing item (added only when ticked), or has a mistake (nothing
 * is added until it is corrected). Then one press adds them all.
 */
export function ItemImportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Add from a list
      </Button>
      {open && <ItemImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ItemImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const fileId = useId();
  const [csv, setCsv] = useState('');
  const [checked, setChecked] = useState<{ csv: string; rows: PreviewRow[] } | null>(null);
  const [anyway, setAnyway] = useState<Set<number>>(new Set());
  const preview = useMutation({
    mutationFn: (text: string) => api<{ rows: PreviewRow[] }>('/api/items/import/preview', { method: 'POST', body: { csv: text } }),
    onSuccess: (r, text) => {
      setChecked({ csv: text, rows: r.rows });
      setAnyway(new Set());
    },
  });
  const save = useMutation({
    mutationFn: () => api<{ added: number }>('/api/items/import', { method: 'POST', body: { csv: checked!.csv, createAnyway: [...anyway].sort((a, b) => a - b) } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ITEMS_KEY });
      toast.success(r.added === 1 ? '1 item added' : `${r.added} items added`);
      onClose();
    },
  });
  const current = checked && checked.csv === csv ? checked.rows : null;
  const errors = current?.filter((r) => r.status === 'error').length ?? 0;
  const adding = current ? current.filter((r) => r.status === 'new' || (r.status === 'possible_duplicate' && anyway.has(r.row))).length : 0;

  return (
    <Dialog
      title="Add items from a list"
      size="lg"
      onClose={onClose}
      description={`One item a line, with the first line ${ITEM_IMPORT_HEADER.join(',')}. GST is a percentage, like 18. Up to 500 items.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {current && errors === 0 && adding > 0 ? (
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              {adding === 1 ? 'Add 1 item' : `Add ${adding} items`}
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
        <Field label="Paste the list">
          <Textarea rows={6} className="font-mono text-[12px]" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={`${ITEM_IMPORT_HEADER.join(',')}\nCEM-OPC53,Cement OPC 53 grade (50 kg bag),material,bag,2523,18`} />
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
        <ErrorBanner error={preview.error ?? save.error} />
        {current && (
          <>
            {errors > 0 && (
              <Callout tone="danger" role="alert">
                Correct the rows marked as mistakes, then check the list again.
              </Callout>
            )}
            <div className="max-h-80 overflow-auto rounded-lg ring-1 ring-slate-200">
              <table aria-label="Rows of the list" className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-slate-50 text-label text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">Item</th>
                    <th className="px-3 py-2 font-medium">Check</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {current.map((r) => (
                    <tr key={r.row} className="align-top">
                      <td className="px-3 py-2 tabular-nums text-slate-500">{r.row}</td>
                      <td className="px-3 py-2">
                        <p className="font-medium text-slate-900">{r.name || '—'}</p>
                        <p className="font-mono text-[12px] text-slate-500">{r.code}</p>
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
