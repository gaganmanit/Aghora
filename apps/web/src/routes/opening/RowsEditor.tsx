import type { OpeningSection } from '@aghora/shared';
import { OPENING_SECTION_LABEL, OPENING_SECTIONS } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, IconButton, Money, Select, cn, toast } from '../../components/ui';
import { draftOf, OPENING_KEY, type Opening, type OpeningRow, type RowDraft } from './types';

/** One field of a row: its label (also the input's accessible name, with the row number) and its control. */
export interface RowField {
  label: string;
  /** Wider fields take two grid columns on a wide screen. */
  wide?: boolean;
  cell: (row: RowDraft, set: (patch: Partial<RowDraft>) => void, name: string) => ReactNode;
}

/** The section's part of the save address (the key itself). */
const OPENING_SECTION_PATH = Object.fromEntries(OPENING_SECTIONS.map((k) => [k, k])) as Record<OpeningSection, string>;

const amountOf = (r: RowDraft) => (r.debitPaise ?? 0) + (r.creditPaise ?? 0);
/** A row sits on the credit side when its credit is filled, or the side picker says so while the amount is blank. */
const onCredit = (r: RowDraft) => (r.creditPaise ?? 0) > 0 || ((r.debitPaise ?? 0) === 0 && r.ref?.side === 'credit');

/** The amount of a row and the side it sits on, as two fields (the side picker shows when the section lets the user choose). */
export function amountFields(sides?: { debit: string; credit: string }): RowField[] {
  const amount: RowField = {
    label: 'Amount',
    cell: (r, set, name) => (
      <MoneyInput
        aria-label={name}
        align="right"
        value={amountOf(r) || null}
        onChange={(p) => {
          const v = p != null && Number.isFinite(p) ? p : 0;
          // The side is kept while the box is cleared and typed again.
          set(onCredit(r) ? { creditPaise: v, debitPaise: 0, ref: { ...r.ref, side: 'credit' } } : { debitPaise: v, creditPaise: 0, ref: { ...r.ref, side: 'debit' } });
        }}
      />
    ),
  };
  if (!sides) return [amount];
  return [
    {
      label: 'Side',
      cell: (r, set, name) => (
        <Select
          aria-label={name}
          value={onCredit(r) ? 'credit' : 'debit'}
          onChange={(e) => {
            const v = amountOf(r);
            set(e.target.value === 'credit' ? { creditPaise: v, debitPaise: 0, ref: { ...r.ref, side: 'credit' } } : { debitPaise: v, creditPaise: 0, ref: { ...r.ref, side: 'debit' } });
          }}
        >
          <option value="debit">{sides.debit}</option>
          <option value="credit">{sides.credit}</option>
        </Select>
      ),
    },
    amount,
  ];
}

/** The side picker keeps its choice in `ref.side` while the amount is blank; the server's `ref` has no such key. */
const forServer = (r: RowDraft): RowDraft => {
  const { side: _s, ...ref } = r.ref ?? {};
  return {
    ...r,
    debitPaise: r.debitPaise ?? 0,
    creditPaise: r.creditPaise ?? 0,
    docNo: r.docNo?.trim() || null,
    docDate: r.docDate || null,
    ref,
  };
};

/**
 * Pass 11, 1.1: one section of the opening as a list of rows. The maker edits a draft opening; every
 * one else reads. Save sends the whole section with the version the screen loaded, so a change made
 * elsewhere meanwhile is refused (OPENING_CHANGED) rather than lost.
 */
export function RowsEditor({
  section,
  opening,
  rows,
  editable,
  fields,
  blank,
  intro,
  noun = 'row',
}: {
  section: OpeningSection;
  opening: Opening;
  rows: OpeningRow[];
  editable: boolean;
  fields: RowField[];
  blank: RowDraft;
  intro?: ReactNode;
  noun?: string;
}) {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<RowDraft[]>(() => rows.map(draftOf));
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDrafts(rows.map(draftOf));
  }, [rows, dirty]);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/opening-balances/${opening.id}/sections/${OPENING_SECTION_PATH[section]}`, { method: 'PUT', body: { rows: drafts.map(forServer), expectedRevision: opening.updatedAt } }),
    onSuccess: async () => {
      setDirty(false);
      await qc.invalidateQueries({ queryKey: OPENING_KEY });
      toast.success(`${OPENING_SECTION_LABEL[section]} saved`);
    },
  });
  const change = (i: number, patch: Partial<RowDraft>) => {
    setDirty(true);
    setDrafts((d) => d.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const debit = drafts.reduce((s, r) => s + (r.debitPaise ?? 0), 0);
  const credit = drafts.reduce((s, r) => s + (r.creditPaise ?? 0), 0);

  return (
    <section aria-label={OPENING_SECTION_LABEL[section]} className="space-y-3">
      {intro}
      <fieldset disabled={!editable || save.isPending} className="space-y-2">
        {drafts.length === 0 && <p className="rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-500">No {noun}s yet.</p>}
        {drafts.map((r, i) => (
          <div key={i} className="rounded-lg border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-label font-medium text-slate-500">Row {i + 1}</span>
              {editable && (
                <IconButton
                  icon={Trash2}
                  label={`Remove row ${i + 1}`}
                  size="sm"
                  onClick={() => {
                    setDirty(true);
                    setDrafts((d) => d.filter((_, j) => j !== i));
                  }}
                />
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {fields.map((f) => (
                <label key={f.label} className={cn('block min-w-0 text-label text-slate-600', f.wide && 'lg:col-span-2')}>
                  <span className="mb-1 block font-medium">{f.label}</span>
                  {f.cell(r, (p) => change(i, p), `${f.label}, row ${i + 1}`)}
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <p className="text-sm text-slate-600">
          This section: debits <Money paise={debit} /> · credits <Money paise={credit} />
        </p>
        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              icon={Plus}
              onClick={() => {
                setDirty(true);
                setDrafts((d) => [...d, { ...blank }]);
              }}
            >
              Add {noun}
            </Button>
            <Button icon={Save} loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
              Save {OPENING_SECTION_LABEL[section].toLowerCase()}
            </Button>
          </div>
        )}
      </div>
      <ErrorBanner error={save.error} />
    </section>
  );
}
