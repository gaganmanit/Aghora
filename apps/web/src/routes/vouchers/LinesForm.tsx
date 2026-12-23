import { formatINR, RETENTION_PAYABLE_ACCOUNT, SITE_IMPREST_ACCOUNT, type VoucherType } from '@aghora/shared';
import { useMemo } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { CircleAlert, CircleCheck, Plus, Trash2 } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, cn, Field as FormField, FormSection, IconButton, Input, Select, Textarea } from '../../components/ui';
import { accountLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import { instrumentError, instrumentOf, InstrumentField, ProjectOptions, type Refs } from './fields';
import { buildGridLines, gridRowError, gridTotals, orphanAmountError, type GridLine } from './lines';
import type { VoucherDetail } from './types';
import { fieldError, headerErrors, resolverFrom, useSaveVoucher } from './useSaveVoucher';

interface LinesValues {
  date: string;
  narration: string;
  instrumentRef?: string;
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
  initialNarration,
  allowCashBank,
  refs,
  onSaved,
}: {
  type: VoucherType;
  voucher?: VoucherDetail;
  initialLines?: GridLine[];
  initialNarration?: string;
  allowCashBank: boolean;
  refs: Refs;
  onSaved: (v: VoucherDetail) => void;
}) {
  const { accounts, parties, projects } = refs;
  // A journal has no cash or bank lines, except site cash moved between sites or onto a site (I-1).
  const ledgers = accounts.filter((a) => !a.isGroup && a.active && (allowCashBank || !a.isCashBank || a.systemKey === SITE_IMPREST_ACCOUNT));
  const siteCashId = accounts.find((a) => a.systemKey === SITE_IMPREST_ACCOUNT)?.id;

  const resolver = useMemo(
    () =>
      resolverFrom<LinesValues>((v) => {
        const e: Record<string, unknown> = headerErrors(v);
        const instrument = instrumentError(v.instrumentRef);
        if (instrument) e.instrumentRef = fieldError(instrument);
        const filled = v.lines.filter((r) => r.accountId);
        const allSiteCash = filled.length > 0 && filled.every((r) => r.accountId === siteCashId);
        const rowErrors = v.lines.map((r) => {
          let msg = gridRowError(r, accounts, parties);
          // Review I-1: a site cash line names its site; only a move of unassigned cash credits none.
          if (!msg && siteCashId && r.accountId === siteCashId && !r.projectId && !(allSiteCash && (r.creditPaise ?? 0) > 0)) {
            msg = 'Choose the site this cash is for';
          }
          return msg ? { accountId: fieldError(msg) } : undefined;
        });
        if (rowErrors.some(Boolean)) e.lines = rowErrors;
        return e as FieldErrors<LinesValues>;
      }),
    [accounts, parties, siteCashId],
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
      narration: voucher?.narration ?? initialNarration ?? '',
      instrumentRef: voucher?.instrumentRef ?? '',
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

  const header = useWatch({ control });
  const save = useSaveVoucher(voucher, onSaved, {
    type,
    date: header.date ?? '',
    narration: header.narration ?? '',
    projectId: voucher?.projectId ?? null,
    ...(type === 'journal' ? {} : { instrumentRef: instrumentOf(header.instrumentRef) }),
    lines: buildGridLines(rows),
  });
  const onSubmit = handleSubmit((v) =>
    save.mutate({
      type,
      date: v.date,
      narration: v.narration.trim(),
      projectId: voucher?.projectId ?? null,
      ...(type === 'journal' ? {} : { instrumentRef: instrumentOf(v.instrumentRef) }),
      lines: buildGridLines(v.lines),
    }),
  );

  const diff = totals.debit - totals.credit;
  const hint = orphans
    ? 'Every amount needs an account.'
    : filled < 2
      ? 'Fill in at least two lines.'
      : diff !== 0
        ? `Debits and credits differ by ${formatINR(Math.abs(diff))}.`
        : 'Enter the amounts.';

  if (save.hidden) return null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <fieldset disabled={!!voucher && save.isPending} className="contents">
        <ErrorBanner error={save.error} />
        <FormSection title="Voucher details" gridClassName="sm:grid-cols-[13rem_minmax(0,1fr)]">
          <FormField label="Date" error={errors.date?.message}>
            <Input type="date" aria-invalid={!!errors.date} {...register('date')} />
          </FormField>
          <FormField label="Narration" error={errors.narration?.message}>
            <Textarea
              rows={1}
              className="min-h-11 md:min-h-9 md:py-[7px] md:leading-5"
              placeholder="What is this entry for?"
              aria-invalid={!!errors.narration}
              {...register('narration')}
            />
          </FormField>
          {type !== 'journal' && <InstrumentField {...register('instrumentRef')} error={errors.instrumentRef?.message} />}
        </FormSection>

        <fieldset className="min-w-0 border-t border-slate-200 pt-5">
          <legend className="sr-only">Lines</legend>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <p aria-hidden="true" className="text-sm font-semibold text-slate-900">
                Lines
              </p>
              <p className="mt-0.5 text-label text-slate-500">Each line debits or credits one ledger. Debits must equal credits.</p>
            </div>
          </div>
          <div className="overflow-hidden rounded-lg border border-slate-200 md:bg-white">
            <div
              aria-hidden="true"
              className="hidden grid-cols-[2rem_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_8.5rem_8.5rem_2.5rem] gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium tracking-wide text-slate-500 uppercase md:grid"
            >
              <span>#</span>
              <span>Account</span>
              <span>Party</span>
              <span>Project</span>
              <span className="text-right">Debit</span>
              <span className="text-right">Credit</span>
              <span />
            </div>
            <ul className="divide-y divide-slate-200 md:divide-slate-100">
              {fields.map((f, i) => {
                const row = rows[i] ?? blankLine();
                const account = accounts.find((a) => a.id === row.accountId);
                const allowed = account?.controlPartyType?.split(',');
                const partyChoices = parties.filter((p) => p.id === row.partyId || (p.active && (!allowed || allowed.includes(p.type))));
                const rowError = orphanAmountError(row) ?? errors.lines?.[i]?.accountId?.message;
                const n = i + 1;
                return (
                  <li key={f.id} className={cn('relative bg-white px-3 py-3 md:py-2', rowError && 'bg-red-50/40')}>
                    <fieldset className="grid grid-cols-2 gap-2 md:grid-cols-[2rem_minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_8.5rem_8.5rem_2.5rem] md:items-center">
                      <legend className="sr-only">Line {n}</legend>
                      <span className="col-span-2 flex items-center justify-between text-xs font-semibold text-slate-500 md:col-span-1 md:block md:text-sm md:font-normal md:tabular-nums md:text-slate-400">
                        <span>
                          <span className="md:hidden">Line </span>
                          {n}
                        </span>
                        <IconButton
                          icon={Trash2}
                          label={`Remove line ${n}`}
                          size="sm"
                          className="md:hidden"
                          disabled={fields.length <= 2}
                          onClick={() => remove(i)}
                        />
                      </span>
                      <label className="col-span-2 block md:col-span-1">
                        <span className="mb-1 block text-label font-medium text-slate-600 md:sr-only">Account</span>
                        <Select aria-label={`Line ${n} account`} aria-invalid={!!rowError} {...register(`lines.${i}.accountId`)}>
                          <option value="">Choose an account</option>
                          {ledgers.map((a) => (
                            <option key={a.id} value={a.id}>
                              {accountLabel(a)}
                            </option>
                          ))}
                        </Select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-label font-medium text-slate-600 md:sr-only">Party</span>
                        <Select aria-label={`Line ${n} party`} {...register(`lines.${i}.partyId`)}>
                          <option value="">No party</option>
                          {partyChoices.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                              {!p.active && ' (inactive)'}
                            </option>
                          ))}
                        </Select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-label font-medium text-slate-600 md:sr-only">Project</span>
                        <Select aria-label={`Line ${n} project`} {...register(`lines.${i}.projectId`)}>
                          <ProjectOptions
                            projects={projects}
                            includeClosed={account?.systemKey === RETENTION_PAYABLE_ACCOUNT}
                            selected={row.projectId}
                          />
                        </Select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-label font-medium text-slate-600 md:sr-only">Debit</span>
                        <Controller
                          control={control}
                          name={`lines.${i}.debitPaise`}
                          render={({ field }) => (
                            <MoneyInput align="right" aria-label={`Line ${n} debit`} value={field.value} onChange={field.onChange} />
                          )}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-label font-medium text-slate-600 md:sr-only">Credit</span>
                        <Controller
                          control={control}
                          name={`lines.${i}.creditPaise`}
                          render={({ field }) => (
                            <MoneyInput align="right" aria-label={`Line ${n} credit`} value={field.value} onChange={field.onChange} />
                          )}
                        />
                      </label>
                      <IconButton
                        icon={Trash2}
                        label={`Remove line ${n}`}
                        size="sm"
                        className="hidden md:inline-flex"
                        disabled={fields.length <= 2}
                        onClick={() => remove(i)}
                      />
                      {rowError && (
                        <p
                          role="alert"
                          className="col-span-2 flex items-center gap-1.5 text-label font-medium text-red-700 md:col-span-6 md:col-start-2"
                        >
                          <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                          {rowError}
                        </p>
                      )}
                    </fieldset>
                    {row.narration && <p className="mt-1 break-words text-label text-slate-600">{row.narration}</p>}
                  </li>
                );
              })}
            </ul>
            <div className="border-t border-slate-200 bg-slate-50/60 px-3 py-2">
              <Button
                variant="ghost"
                size="sm"
                icon={Plus}
                className="text-blue-700 hover:text-blue-800"
                onClick={() => append(blankLine())}
              >
                Add line
              </Button>
            </div>
          </div>
        </fieldset>

        <div className="sticky bottom-0 z-10 -mx-4 -mb-5 mt-auto border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md md:-mx-6 md:px-6">
          <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:gap-x-6 md:gap-y-2" aria-live="polite">
            <dl className="grid flex-1 grid-cols-3 gap-x-4 tabular-nums md:flex md:gap-x-8">
              <div>
                <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Total debit</dt>
                <dd className="text-sm font-semibold text-slate-900 md:text-base">{formatINR(totals.debit)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Total credit</dt>
                <dd className="text-sm font-semibold text-slate-900 md:text-base">{formatINR(totals.credit)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-slate-500 uppercase">Difference</dt>
                <dd
                  className={cn(
                    'flex items-center gap-1 text-sm font-semibold md:gap-1.5 md:text-base',
                    balanced ? 'text-emerald-700' : diff !== 0 ? 'text-red-700' : 'text-slate-400',
                  )}
                >
                  {balanced ? (
                    <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    diff !== 0 && <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  )}
                  {balanced ? 'Balanced' : formatINR(Math.abs(diff))}
                </dd>
              </div>
            </dl>
            {!ready && <p className="text-label text-slate-500 md:order-last md:basis-full">{hint}</p>}
            <Button type="submit" className="w-full md:w-auto" disabled={!ready || save.isPending || save.blocked} loading={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save draft'}
            </Button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
