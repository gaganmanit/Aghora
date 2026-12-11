import type { PartyType, VoucherType } from '@aghora/shared';
import { useMemo } from 'react';
import { Controller, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { formatINR } from '@aghora/shared';
import { ArrowRight, BookOpen, Users } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, cn, Field as FormField, FormActions, FormSection, Input, LoadingState, Select, Textarea } from '../../components/ui';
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
  if (!accounts.data || !parties.data || !projects.data) return <LoadingState />;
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
  const amountOk = typeof values.amountPaise === 'number' && values.amountPaise > 0;
  const cash = accounts.find((a) => a.id === values.cashAccountId);
  const preview =
    target && cash && amountOk
      ? buildSimpleLines(kind, values, target).map((l) => ({
          account: accountLabel(accounts.find((a) => a.id === l.accountId) ?? target),
          party: l.partyId ? parties.find((p) => p.id === l.partyId)?.name : undefined,
          debit: l.debitPaise ?? 0,
          credit: l.creditPaise ?? 0,
        }))
      : null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} />
      <FormSection title="Voucher details" description={isPayment ? 'When and from where the money went out.' : 'When and where the money came in.'}>
        <FormField label="Date" error={errors.date?.message}>
          <Input type="date" aria-invalid={!!errors.date} {...register('date')} />
        </FormField>
        <FormField label={isPayment ? 'Paid from' : 'Received into'} error={errors.cashAccountId?.message}>
          <Select aria-invalid={!!errors.cashAccountId} {...register('cashAccountId')}>
            <option value="">Choose cash or bank</option>
            {cashAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
        </FormField>
      </FormSection>

      <FormSection title={isPayment ? 'Paid to' : 'Received from'} description="A party, or a ledger such as an expense or income account." columns={1}>
        <div className="grid gap-2 sm:grid-cols-2">
          <ChoiceCard icon={Users} label="A party" hint={isPayment ? 'Supplier, contractor or labourer' : 'Client or partner'} {...register('counter')} value="party" />
          <ChoiceCard
            icon={BookOpen}
            label={isPayment ? 'An expense or other account' : 'An income or other account'}
            hint="Pick a ledger directly"
            {...register('counter')}
            value="account"
          />
        </div>
        {values.counter === 'party' ? (
          <div className="space-y-3">
            <FormField label="Party" error={errors.partyId?.message}>
              <Select aria-invalid={!!errors.partyId} {...register('partyId')}>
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
              </Select>
            </FormField>
            {party && advanceApplies(kind, party.type) && (
              <label className="flex min-h-11 items-center gap-2.5 text-sm text-slate-700 md:min-h-9">
                <input type="checkbox" className="size-4 rounded" {...register('advance')} /> {isPayment ? 'Advance (not against wages due)' : 'Advance (not against a bill)'}
              </label>
            )}
          </div>
        ) : (
          <FormField label="Account" error={errors.accountId?.message}>
            <Select aria-invalid={!!errors.accountId} {...register('accountId')}>
              <option value="">Choose an account</option>
              {ledgers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {target && (
          <p className="flex items-center gap-1.5 text-label text-slate-500">
            <ArrowRight className="size-3.5" aria-hidden="true" />
            Posts to {accountLabel(target)}
          </p>
        )}
      </FormSection>

      <FormSection title="Amount and narration">
        <FormField label="Amount" error={errors.amountPaise?.message}>
          <Controller
            control={control}
            name="amountPaise"
            render={({ field }) => <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} className="font-medium" />}
          />
        </FormField>
        <FormField label="Project" hint={target && needsProject(target) ? 'Required for project costs' : 'Optional'} error={errors.projectId?.message}>
          <Select aria-invalid={!!errors.projectId} {...register('projectId')}>
            <ProjectOptions projects={projects} />
          </Select>
        </FormField>
        <FormField label="Narration" error={errors.narration?.message} className="sm:col-span-2">
          <Textarea rows={2} placeholder="What was it for?" aria-invalid={!!errors.narration} {...register('narration')} />
        </FormField>
      </FormSection>

      {preview && <PostingPreview lines={preview} />}

      <FormActions>
        <p className="mr-auto hidden text-label text-slate-500 sm:block">Saved as a draft. Attach the receipt and submit it from its page.</p>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save draft'}
        </Button>
      </FormActions>
    </form>
  );
}

/** A radio option drawn as a card (icon, label, hint); the radio stays the real control. */
function ChoiceCard({ icon: Icon, label, hint, ...input }: { icon: typeof Users; label: string; hint: string } & React.InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return (
    <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 transition-colors hover:border-slate-300 has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50/50 has-[:checked]:ring-1 has-[:checked]:ring-blue-500 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/20">
      <input type="radio" className="size-4 shrink-0" {...input} />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-900">{label}</span>
        <span aria-hidden="true" className="block text-label text-slate-500">
          {hint}
        </span>
      </span>
    </label>
  );
}

/** The double entry the form will save, as a small read-only table. */
function PostingPreview({ lines }: { lines: { account: string; party?: string; debit: number; credit: number }[] }) {
  return (
    <section aria-label="Posting preview" className="overflow-hidden rounded-lg border border-slate-200">
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-medium tracking-wide text-slate-500 uppercase">
        <span>Posting preview</span>
        <span className="flex gap-8">
          <span className="w-24 text-right">Debit</span>
          <span className="w-24 text-right">Credit</span>
        </span>
      </div>
      <ul className="divide-y divide-slate-100 text-sm">
        {lines.map((l, i) => (
          <li key={i} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <span className={cn('min-w-0 truncate text-slate-700', l.credit > 0 && 'pl-5')}>
              {l.account}
              {l.party && <span className="text-slate-500"> · {l.party}</span>}
            </span>
            <span className="flex shrink-0 gap-8 tabular-nums">
              <span className="w-24 text-right text-slate-900">{l.debit > 0 ? formatINR(l.debit) : ''}</span>
              <span className="w-24 text-right text-slate-900">{l.credit > 0 ? formatINR(l.credit) : ''}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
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
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} />
      <FormSection title="Transfer" description="Cash deposited in the bank, cash withdrawn, or a move between two bank accounts.">
        <FormField label="From (cash or bank)" error={errors.fromAccountId?.message}>
          <Select aria-invalid={!!errors.fromAccountId} {...register('fromAccountId')}>
            <option value="">Choose cash or bank</option>
            {options}
          </Select>
        </FormField>
        <FormField label="To (cash or bank)" error={errors.toAccountId?.message}>
          <Select aria-invalid={!!errors.toAccountId} {...register('toAccountId')}>
            <option value="">Choose cash or bank</option>
            {options}
          </Select>
        </FormField>
        <FormField label="Date" error={errors.date?.message}>
          <Input type="date" aria-invalid={!!errors.date} {...register('date')} />
        </FormField>
        <FormField label="Amount" error={errors.amountPaise?.message}>
          <Controller
            control={control}
            name="amountPaise"
            render={({ field }) => <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} className="font-medium" />}
          />
        </FormField>
        <FormField label="Narration" error={errors.narration?.message} className="sm:col-span-2">
          <Textarea rows={2} placeholder="e.g. Cash withdrawn for site expenses" aria-invalid={!!errors.narration} {...register('narration')} />
        </FormField>
      </FormSection>
      <FormActions>
        <p className="mr-auto hidden text-label text-slate-500 sm:block">Saved as a draft for approval.</p>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save draft'}
        </Button>
      </FormActions>
    </form>
  );
}
