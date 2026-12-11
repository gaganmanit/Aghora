import { formatINR, type VoucherType } from '@aghora/shared';
import { useMemo } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { MoneyInput } from '../../components/MoneyInput';
import { btnPrimary, btnSecondary, btnSmall, inputClass } from '../../components/ui';
import { accountLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import { ProjectOptions, type Refs } from './fields';
import { buildGridLines, gridRowError, gridTotals, orphanAmountError, type GridLine } from './lines';
import type { VoucherDetail } from './types';
import { fieldError, headerErrors, resolverFrom, useSaveVoucher } from './useSaveVoucher';

interface LinesValues {
  date: string;
  narration: string;
  lines: GridLine[];
}

const blankLine = (): GridLine => ({ accountId: '', partyId: '', projectId: '', debitPaise: null, creditPaise: null });

/**
 * Free lines grid (journal vouchers): account, party, project, debit, credit per line with
 * live debit/credit totals (of lines with an account). Save stays disabled until there
 * are two lines, the totals balance and no amount sits on a line without an account. `allowCashBank` offers cash/bank ledgers (editing a payment, receipt or contra
 * draft the simple forms cannot show); a journal never has cash/bank lines.
 */
export function LinesForm({
  type,
  voucher,
  initialLines,
  allowCashBank,
  refs,
  onSaved,
}: {
  type: VoucherType;
  voucher?: VoucherDetail;
  initialLines?: GridLine[];
  allowCashBank: boolean;
  refs: Refs;
  onSaved: (v: VoucherDetail) => void;
}) {
  const { accounts, parties, projects } = refs;
  const ledgers = accounts.filter((a) => !a.isGroup && a.active && (allowCashBank || !a.isCashBank));

  const resolver = useMemo(
    () =>
      resolverFrom<LinesValues>((v) => {
        const e: Record<string, unknown> = headerErrors(v);
        const rowErrors = v.lines.map((r) => {
          const msg = gridRowError(r, accounts, parties);
          return msg ? { accountId: fieldError(msg) } : undefined;
        });
        if (rowErrors.some(Boolean)) e.lines = rowErrors;
        return e as FieldErrors<LinesValues>;
      }),
    [accounts, parties],
  );

  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<LinesValues>({
    resolver,
    defaultValues: {
      date: voucher?.date ?? todayIst(),
      narration: voucher?.narration ?? '',
      lines: initialLines && initialLines.length > 0 ? initialLines : [blankLine(), blankLine()],
    },
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const rows = (useWatch({ control, name: 'lines' }) ?? []) as GridLine[];
  const totals = gridTotals(rows);
  const filled = rows.filter((r) => r.accountId).length;
  const balanced = totals.debit === totals.credit && totals.debit > 0;
  const orphans = rows.some((r) => orphanAmountError(r) !== null);
  const ready = balanced && filled >= 2 && !orphans;

  const save = useSaveVoucher(voucher, onSaved);
  const onSubmit = handleSubmit((v) =>
    save.mutate({ type, date: v.date, narration: v.narration.trim(), projectId: voucher?.projectId ?? null, lines: buildGridLines(v.lines) }),
  );

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <ErrorBanner error={save.error} />
      <FormField label="Date" error={errors.date?.message}>
        <input type="date" className={inputClass} aria-invalid={!!errors.date} {...register('date')} />
      </FormField>
      <FormField label="Narration" error={errors.narration?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.narration} {...register('narration')} />
      </FormField>

      <div className="space-y-3">
        {fields.map((f, i) => {
          const row = rows[i] ?? blankLine();
          const account = accounts.find((a) => a.id === row.accountId);
          const allowed = account?.controlPartyType?.split(',');
          const partyChoices = parties.filter((p) => p.active && (!allowed || allowed.includes(p.type)));
          const rowError = orphanAmountError(row) ?? errors.lines?.[i]?.accountId?.message;
          const n = i + 1;
          return (
            <fieldset key={f.id} className="grid gap-2 rounded-lg border border-slate-300 p-3 md:grid-cols-[2fr_1.5fr_1.5fr_1fr_1fr_auto] md:items-end">
              <legend className="sr-only">Line {n}</legend>
              <label className="block">
                <span className="mb-1 block text-sm font-medium md:sr-only">Account</span>
                <select className={inputClass} aria-label={`Line ${n} account`} aria-invalid={!!rowError} {...register(`lines.${i}.accountId`)}>
                  <option value="">Choose an account</option>
                  {ledgers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium md:sr-only">Party</span>
                <select className={inputClass} aria-label={`Line ${n} party`} {...register(`lines.${i}.partyId`)}>
                  <option value="">No party</option>
                  {partyChoices.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium md:sr-only">Project</span>
                <select className={inputClass} aria-label={`Line ${n} project`} {...register(`lines.${i}.projectId`)}>
                  <ProjectOptions projects={projects} />
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium md:sr-only">Debit</span>
                <Controller
                  control={control}
                  name={`lines.${i}.debitPaise`}
                  render={({ field }) => <MoneyInput aria-label={`Line ${n} debit`} value={field.value} onChange={field.onChange} />}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium md:sr-only">Credit</span>
                <Controller
                  control={control}
                  name={`lines.${i}.creditPaise`}
                  render={({ field }) => <MoneyInput aria-label={`Line ${n} credit`} value={field.value} onChange={field.onChange} />}
                />
              </label>
              <button type="button" className={btnSmall} disabled={fields.length <= 2} onClick={() => remove(i)} aria-label={`Remove line ${n}`}>
                Remove
              </button>
              {rowError && (
                <p role="alert" className="text-sm text-red-700 md:col-span-6">
                  {rowError}
                </p>
              )}
            </fieldset>
          );
        })}
        <button type="button" className={btnSecondary} onClick={() => append(blankLine())}>
          Add line
        </button>
      </div>

      <div className="rounded-lg bg-slate-100 p-3 tabular-nums" aria-live="polite">
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <span>Total debit: <strong>{formatINR(totals.debit)}</strong></span>
          <span>Total credit: <strong>{formatINR(totals.credit)}</strong></span>
        </div>
        {!ready && (
          <p className="mt-1 text-sm text-slate-700">
            {orphans
              ? 'Every amount needs an account.'
              : filled < 2
              ? 'Fill in at least two lines.'
              : totals.debit !== totals.credit
                ? `Debits and credits differ by ${formatINR(Math.abs(totals.debit - totals.credit))}.`
                : 'Enter the amounts.'}
          </p>
        )}
      </div>

      <button type="submit" className={btnPrimary} disabled={!ready || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save draft'}
      </button>
    </form>
  );
}
