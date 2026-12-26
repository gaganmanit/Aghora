import { GANG_MAX_ROWS, LABOUR_IMPORT_HEADER, LABOUR_SKILL_LABEL, LABOUR_SKILLS, rupeesToPaise, type ImportResult, type ImportRowResult, type LabourSkill } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Plus, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { CsvImportDialog } from '../../components/CsvImport';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { Button, Callout, Checkbox, Field, IconButton, Input, PageHeader, Select, toast } from '../../components/ui';
import { LabourTabs } from './LabourTabs';
import { RATE_TO_SET_KEY } from './SetRateDialog';

/**
 * Pass 11, 3.5 (research L1): the office adds a gang in one go, each with a daily rate, so the first
 * wage sheet never waits for a rate. One card a labourer (name, skill, phone, rate), stacked on a
 * phone, so nothing scrolls sideways. A mistake shows on its row; a rate under the minimum warns and
 * still saves; a labourer like one already on the books is added only when ticked. A supervisor
 * still adds a new labourer on site from attendance.
 */

interface Row {
  key: number;
  name: string;
  skill: LabourSkill | '';
  phone: string;
  rate: string;
}

type GangRowResult = ImportRowResult & { warning?: string };
type GangResult = Omit<ImportResult, 'rows'> & { rows: GangRowResult[]; replayed?: true };

let nextKey = 1;
const blank = (): Row => ({ key: nextKey++, name: '', skill: '', phone: '', rate: '' });
const isBlank = (r: Row) => !r.name.trim() && !r.skill && !r.phone.trim() && !r.rate.trim();
/** The rate in paise; anything unreadable is 0, which the server shows as a mistake on its row. */
const paiseOf = (text: string) => {
  try {
    return Math.max(0, rupeesToPaise(text.trim()));
  } catch {
    return 0;
  }
};

export function NewGangPage() {
  const qc = useQueryClient();
  const [rows, setRows] = useState<Row[]>(() => Array.from({ length: 5 }, blank));
  // Rows the server called possible duplicates, by key: ticked ones are added anyway.
  const [duplicates, setDuplicates] = useState<Map<number, string>>(new Map());
  const [anyway, setAnyway] = useState<Set<number>>(new Set());
  const [saved, setSaved] = useState<{ added: number; warnings: string[] } | null>(null);
  const [listOpen, setListOpen] = useState(false);

  const filled = rows.filter((r) => !isBlank(r));
  const body = {
    rows: filled.map((r) => ({
      name: r.name.trim(),
      skill: r.skill,
      ...(r.phone.trim() ? { phone: r.phone.trim() } : {}),
      dailyRatePaise: r.rate.trim() ? paiseOf(r.rate) : 0,
    })),
    createAnyway: filled.flatMap((r, i) => (anyway.has(r.key) ? [i + 1] : [])),
  };
  const requestId = useRequestId(body);

  const save = useMutation({
    retry: false,
    mutationFn: () => api<GangResult>('/api/labourers/gang', { method: 'POST', body: { ...body, ...(body.createAnyway.length ? {} : { createAnyway: undefined }), requestId } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['parties', 'labour'] });
      await qc.invalidateQueries({ queryKey: RATE_TO_SET_KEY });
      const byRow = new Map(r.rows.map((x) => [x.row, x]));
      const warnings = r.rows.filter((x) => x.warning && (x.status === 'new' || anyway.has(filled[x.row - 1]?.key ?? -1))).map((x) => `${x.label}: ${x.warning}`);
      // Keep only the possible duplicates not ticked, with what they look like; the rest are added.
      const left = filled.filter((row, i) => byRow.get(i + 1)?.status === 'possible_duplicate' && !anyway.has(row.key));
      setDuplicates(new Map(left.map((row) => [row.key, byRow.get(filled.indexOf(row) + 1)?.message ?? ''])));
      setAnyway(new Set());
      setRows(left.length ? left : Array.from({ length: 5 }, blank));
      setSaved({ added: r.added, warnings });
    },
  });

  const rowError = (n: number) => (save.error instanceof ApiError ? save.error.fields?.[`rows.${n}`]?.[0] : undefined);
  const update = (key: number, change: Partial<Row>) => {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));
    setSaved(null);
  };
  const count = filled.length;

  return (
    <div className="space-y-4 md:space-y-5">
      <PageHeader title="Add a gang" description="Several labourers in one go, each with a daily rate, so their first wage sheet is ready." tabs={<LabourTabs className="mb-0" />} flush />
      <Callout tone="info">A supervisor on site still adds a single new labourer from attendance; the office sets his rate under Balances.</Callout>
      {saved && (
        <section role="status" aria-label="Gang saved" className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900">
          <p className="font-semibold">{saved.added === 1 ? '1 labourer added.' : `${saved.added} labourers added.`}</p>
          {saved.warnings.length > 0 && (
            <ul className="list-disc pl-5 text-amber-900">
              {saved.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {duplicates.size > 0 && <p>The labourers below look like ones already on the books. Tick those to add anyway, or remove them.</p>}
        </section>
      )}
      <ErrorBanner error={save.error} shownBelow={['IMPORT_HAS_ERRORS']} />
      {save.error instanceof ApiError && save.error.code === 'IMPORT_HAS_ERRORS' && (
        <Callout tone="danger" role="alert">
          {save.error.message}
        </Callout>
      )}
      <ul aria-label="Labourers in the gang" className="space-y-3">
        {rows.map((r, i) => {
          const n = i + 1;
          const error = rowError(filled.indexOf(r) + 1);
          const duplicate = duplicates.get(r.key);
          return (
            <li key={r.key} aria-label={`Labourer ${n}`} className="rounded-lg bg-white p-3 ring-1 ring-slate-200">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
                <Field label={`Name, row ${n}`} compact>
                  <Input value={r.name} autoComplete="off" onChange={(e) => update(r.key, { name: e.target.value })} />
                </Field>
                <Field label={`Skill, row ${n}`} compact>
                  <Select value={r.skill} onChange={(e) => update(r.key, { skill: e.target.value as LabourSkill | '' })}>
                    <option value="">Choose…</option>
                    {LABOUR_SKILLS.map((s) => (
                      <option key={s} value={s}>
                        {LABOUR_SKILL_LABEL[s]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={`Phone, row ${n}`} compact>
                  <Input inputMode="tel" value={r.phone} onChange={(e) => update(r.key, { phone: e.target.value })} />
                </Field>
                <Field label={`Daily rate (₹), row ${n}`} compact>
                  <Input inputMode="decimal" value={r.rate} onChange={(e) => update(r.key, { rate: e.target.value })} />
                </Field>
                <IconButton icon={Trash2} label={`Remove row ${n}`} disabled={rows.length === 1} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} />
              </div>
              {error && (
                <p role="alert" className="mt-2 text-sm text-red-700">
                  {error}
                </p>
              )}
              {duplicate !== undefined && (
                <div className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p>{duplicate}</p>
                  <Checkbox
                    label={`Add ${r.name.trim() || `row ${n}`} anyway`}
                    checked={anyway.has(r.key)}
                    onChange={(e) =>
                      setAnyway((s) => {
                        const next = new Set(s);
                        if (e.target.checked) next.add(r.key);
                        else next.delete(r.key);
                        return next;
                      })
                    }
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Button variant="secondary" icon={Plus} disabled={rows.length >= GANG_MAX_ROWS} onClick={() => setRows((all) => [...all, blank()])}>
          Add a row
        </Button>
        <Button variant="ghost" icon={FileUp} onClick={() => setListOpen(true)}>
          Add from a list
        </Button>
        <span className="text-label text-slate-500 sm:mr-auto">Up to {GANG_MAX_ROWS} at a time. Empty rows are left out.</span>
        <Button icon={Users} loading={save.isPending} disabled={count === 0} onClick={() => save.mutate()}>
          {count === 1 ? 'Save 1 labourer' : `Save ${count} labourers`}
        </Button>
      </div>
      {listOpen && (
        <CsvImportDialog
          title="Labourers from a list"
          description={`One labourer a line, with the first line ${LABOUR_IMPORT_HEADER.join(',')}. The skill is unskilled, semi skilled, skilled or highly skilled; the daily rate is in rupees. Up to 500 at a time.`}
          header={LABOUR_IMPORT_HEADER}
          example="Ramesh Kumar,skilled,9826000101,700"
          previewPath="/api/labourers/import/preview"
          importPath="/api/labourers/import"
          noun={['labourer', 'labourers']}
          onClose={() => setListOpen(false)}
          onImported={async (r) => {
            await qc.invalidateQueries({ queryKey: ['parties', 'labour'] });
            toast.success(r.added === 1 ? '1 labourer added' : `${r.added} labourers added`);
            setListOpen(false);
          }}
        />
      )}
    </div>
  );
}
