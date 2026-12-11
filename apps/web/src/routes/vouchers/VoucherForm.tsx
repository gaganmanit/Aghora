import type { PartyType, VoucherType } from '@aghora/shared';
import { useMemo } from 'react';
import { Controller, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { MoneyInput } from '../../components/MoneyInput';
import { btnPrimary, inputClass } from '../../components/ui';
import { accountLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts, ProjectOptions, type Refs } from './fields';
import { LinesForm } from './LinesForm';
import {
  advanceApplies,
  buildContraLines,
  buildSimpleLines,
  contraFromVoucher,
  COUNTERPARTY_TYPES,
  counterAccount,
  gridFromVoucher,
  needsProject,
  simpleFromVoucher,
  type ContraValues,
  type SimpleKind,
  type SimpleValues,
} from './lines';
import type { VoucherDetail } from './types';
import { amountError, fieldError, headerErrors, resolverFrom, useSaveVoucher } from './useSaveVoucher';

const PARTY_GROUP: Record<PartyType, string> = { vendor: 'Vendors', contractor: 'Contractors', labour: 'Labour', client: 'Clients', partner: 'Partners' };

/**
 * Create (no `voucher`) or edit a draft voucher of `type`. Payment, receipt and contra use
 * simple forms that build the lines; journal (and any draft the simple forms cannot
 * represent) uses the free lines grid.
 */
export function VoucherForm({ type, voucher, onSaved }: { type: VoucherType; voucher?: VoucherDetail; onSaved: (v: VoucherDetail) => void }) {
  const accounts = useAccounts();
  const parties = useParties();
  const projects = useProjects();
  const error = accounts.error ?? parties.error ?? projects.error;
  if (error) return <ErrorBanner error={error} />;
  if (!accounts.data || !parties.data || !projects.data) return <p>Loading…</p>;
  const refs = { accounts: accounts.data, parties: parties.data, projects: projects.data };

  if (type === 'payment' || type === 'receipt') {
    const initial = voucher ? simpleFromVoucher(type, voucher, refs.accounts, refs.parties) : undefined;
    if (initial !== null) return <SimpleVoucherForm kind={type} initial={initial} voucher={voucher} refs={refs} onSaved={onSaved} />;
  }
  if (type === 'contra') {
    const initial = voucher ? contraFromVoucher(voucher) : undefined;
    if (initial !== null) return <ContraForm initial={initial} voucher={voucher} refs={refs} onSaved={onSaved} />;
  }
  return (
    <LinesForm
      type={type}
      voucher={voucher}
      initialLines={voucher ? gridFromVoucher(voucher) : undefined}
      allowCashBank={type !== 'journal'}
      refs={refs}
      onSaved={onSaved}
    />
  );
}

function SimpleVoucherForm({
  kind,
  initial,
  voucher,
  refs,
  onSaved,
}: {
  kind: SimpleKind;
  initial?: SimpleValues;
  voucher?: VoucherDetail;
  refs: Refs;
  onSaved: (v: VoucherDetail) => void;
}) {
  const { accounts, parties, projects } = refs;
  const cashAccounts = cashBankAccounts(accounts);
  // Ledgers picked directly: not cash/bank, and not control accounts (those go through a party).
  const ledgers = accounts.filter((a) => !a.isGroup && a.active && !a.isCashBank && !a.controlPartyType);
  const partyTypes = COUNTERPARTY_TYPES[kind];
  const counterparties = parties.filter((p) => p.active && partyTypes.includes(p.type));

  const resolver = useMemo(
    () =>
      resolverFrom<SimpleValues>((v) => {
        const e: Record<string, { type: string; message: string }> = headerErrors(v);
        if (!v.cashAccountId) e.cashAccountId = fieldError('Choose the cash or bank account');
        if (v.counter === 'party' && !v.partyId) e.partyId = fieldError('Choose a party');
        if (v.counter === 'account' && !v.accountId) e.accountId = fieldError('Choose an account');
        const target = counterAccount(kind, v, accounts, parties);
        if (!e.partyId && !e.accountId && !target) e[v.counter === 'party' ? 'partyId' : 'accountId'] = fieldError('No ledger in the chart of accounts for this choice');
        if (target && needsProject(target) && !v.projectId) e.projectId = fieldError(`${target.name} needs a project`);
        const amount = amountError(v.amountPaise);
        if (amount) e.amountPaise = fieldError(amount);
        return e as FieldErrors<SimpleValues>;
      }),
    [kind, accounts, parties],
  );

  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<SimpleValues>({
    resolver,
    defaultValues: initial ?? {
      date: todayIst(),
      narration: '',
      cashAccountId: cashAccounts.length === 1 ? cashAccounts[0]!.id : '',
      counter: 'party',
      partyId: '',
      advance: false,
      accountId: '',
      projectId: '',
      amountPaise: null,
    },
  });
  const values = useWatch({ control }) as SimpleValues;
  const party = parties.find((p) => p.id === values.partyId);
  const target = counterAccount(kind, values, accounts, parties);

  const save = useSaveVoucher(voucher, onSaved);
  const onSubmit = handleSubmit((v) => {
    const t = counterAccount(kind, v, accounts, parties)!;
    save.mutate({ type: kind, date: v.date, narration: v.narration.trim(), projectId: v.projectId || null, lines: buildSimpleLines(kind, v, t) });
  });

  const isPayment = kind === 'payment';
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <ErrorBanner error={save.error} />
      <FormField label="Date" error={errors.date?.message}>
        <input type="date" className={inputClass} aria-invalid={!!errors.date} {...register('date')} />
      </FormField>
      <FormField label={isPayment ? 'Paid from' : 'Received into'} error={errors.cashAccountId?.message}>
        <select className={inputClass} aria-invalid={!!errors.cashAccountId} {...register('cashAccountId')}>
          <option value="">Choose cash or bank</option>
          {cashAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {accountLabel(a)}
            </option>
          ))}
        </select>
      </FormField>
      <fieldset className="space-y-3 rounded-lg border border-slate-300 p-3">
        <legend className="px-1 text-sm font-medium">{isPayment ? 'Paid to' : 'Received from'}</legend>
        <div className="flex gap-4">
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" value="party" {...register('counter')} /> A party
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" value="account" {...register('counter')} /> {isPayment ? 'An expense or other account' : 'An income or other account'}
          </label>
        </div>
        {values.counter === 'party' ? (
          <>
            <FormField label="Party" error={errors.partyId?.message}>
              <select className={inputClass} aria-invalid={!!errors.partyId} {...register('partyId')}>
                <option value="">Choose a party</option>
                {partyTypes.map((t) => {
                  const group = counterparties.filter((p) => p.type === t);
                  return group.length === 0 ? null : (
                    <optgroup key={t} label={PARTY_GROUP[t]}>
                      {group.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </FormField>
            {party && advanceApplies(kind, party.type) && (
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" {...register('advance')} /> {isPayment ? 'Advance (not against wages due)' : 'Advance (not against a bill)'}
              </label>
            )}
          </>
        ) : (
          <FormField label="Account" error={errors.accountId?.message}>
            <select className={inputClass} aria-invalid={!!errors.accountId} {...register('accountId')}>
              <option value="">Choose an account</option>
              {ledgers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </select>
          </FormField>
        )}
        {target && <p className="text-sm text-slate-700">Posts to {accountLabel(target)}</p>}
      </fieldset>
      <FormField
        label="Project"
        hint={target && needsProject(target) ? 'Required for project costs' : 'Optional'}
        error={errors.projectId?.message}
      >
        <select className={inputClass} aria-invalid={!!errors.projectId} {...register('projectId')}>
          <ProjectOptions projects={projects} />
        </select>
      </FormField>
      <FormField label="Amount" error={errors.amountPaise?.message}>
        <Controller
          control={control}
          name="amountPaise"
          render={({ field }) => <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} />}
        />
      </FormField>
      <FormField label="Narration" error={errors.narration?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.narration} {...register('narration')} />
      </FormField>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save draft'}
      </button>
    </form>
  );
}

function ContraForm({ initial, voucher, refs, onSaved }: { initial?: ContraValues; voucher?: VoucherDetail; refs: Refs; onSaved: (v: VoucherDetail) => void }) {
  const cashAccounts = cashBankAccounts(refs.accounts);
  const resolver = useMemo(
    () =>
      resolverFrom<ContraValues>((v) => {
        const e: Record<string, { type: string; message: string }> = headerErrors(v);
        if (!v.fromAccountId) e.fromAccountId = fieldError('Choose the account the money leaves');
        if (!v.toAccountId) e.toAccountId = fieldError('Choose the account the money goes to');
        else if (v.toAccountId === v.fromAccountId) e.toAccountId = fieldError('Choose a different account');
        const amount = amountError(v.amountPaise);
        if (amount) e.amountPaise = fieldError(amount);
        return e as FieldErrors<ContraValues>;
      }),
    [],
  );
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<ContraValues>({
    resolver,
    defaultValues: initial ?? { date: todayIst(), narration: '', fromAccountId: '', toAccountId: '', amountPaise: null },
  });
  const save = useSaveVoucher(voucher, onSaved);
  const onSubmit = handleSubmit((v) =>
    save.mutate({ type: 'contra', date: v.date, narration: v.narration.trim(), projectId: null, lines: buildContraLines(v) }),
  );
  const options = cashAccounts.map((a) => (
    <option key={a.id} value={a.id}>
      {accountLabel(a)}
    </option>
  ));
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <ErrorBanner error={save.error} />
      <FormField label="Date" error={errors.date?.message}>
        <input type="date" className={inputClass} aria-invalid={!!errors.date} {...register('date')} />
      </FormField>
      <FormField label="From (cash or bank)" error={errors.fromAccountId?.message}>
        <select className={inputClass} aria-invalid={!!errors.fromAccountId} {...register('fromAccountId')}>
          <option value="">Choose cash or bank</option>
          {options}
        </select>
      </FormField>
      <FormField label="To (cash or bank)" error={errors.toAccountId?.message}>
        <select className={inputClass} aria-invalid={!!errors.toAccountId} {...register('toAccountId')}>
          <option value="">Choose cash or bank</option>
          {options}
        </select>
      </FormField>
      <FormField label="Amount" error={errors.amountPaise?.message}>
        <Controller
          control={control}
          name="amountPaise"
          render={({ field }) => <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} />}
        />
      </FormField>
      <FormField label="Narration" error={errors.narration?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.narration} {...register('narration')} />
      </FormField>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save draft'}
      </button>
    </form>
  );
}
