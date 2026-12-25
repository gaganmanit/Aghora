import type { PartyType, VoucherType } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { Controller, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { formatINR, RETENTION_PAYABLE_ACCOUNT, SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { ArrowRight, BookOpen, Users } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, cn, Field as FormField, FormActions, FormSection, Input, LoadingState, Select, Textarea } from '../../components/ui';
import { accountLabel, useAccounts, useParties, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts, instrumentError, instrumentOf, InstrumentField, ProjectOptions, type Refs } from './fields';
import { RetentionPreview } from './RetentionPreview';
import { AddBankButton, hasBankLedger } from '../masters/AddBankDialog';
import { VoucherEdit } from './VoucherEdit';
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

const PARTY_GROUP: Record<PartyType, string> = {
  vendor: 'Vendors',
  contractor: 'Contractors',
  labour: 'Labour',
  client: 'Clients',
  partner: 'Partners',
};

/**
 * Create (no `voucher`) or edit a draft voucher of `type`. Payment, receipt and contra use
 * simple forms that build the lines; journal (and any draft the simple forms cannot
 * represent) uses the free lines grid.
 */
export function VoucherForm({
  type,
  voucher,
  currentVoucher,
  readError,
  reading,
  onChecked,
  onConceal,
  onSaved,
  siteCashToAssign,
}: {
  type: VoucherType;
  voucher?: VoucherDetail;
  currentVoucher?: VoucherDetail;
  /** I-1: start a journal that moves site cash not assigned to a site onto `projectId`. */
  siteCashToAssign?: SiteCashToAssign;
  readError?: unknown;
  reading?: boolean;
  onChecked?: () => void;
  onConceal?: () => void;
  onSaved: (v: VoucherDetail) => void;
}) {
  const accounts = useAccounts(),
    parties = useParties(),
    projects = useProjects();
  const error = readError ?? accounts.error ?? parties.error ?? projects.error;
  const cached = useRef<Refs | null>(null);
  if (accounts.data && parties.data && projects.data)
    cached.current = { accounts: accounts.data, parties: parties.data, projects: projects.data };
  const refs = cached.current;
  if (voucher)
    return (
      <VoucherEdit
        voucher={voucher}
        currentVoucher={currentVoucher ?? voucher}
        readError={error}
        reading={reading}
        onChecked={onChecked}
        onConceal={onConceal}
      >
        {(base, generation) =>
          refs ? <VoucherFields key={generation} type={type} voucher={base} refs={refs} onSaved={onSaved} /> : <LoadingState />
        }
      </VoucherEdit>
    );
  if (error) return <ErrorBanner error={error} />;
  return refs ? <VoucherFields type={type} refs={refs} onSaved={onSaved} siteCashToAssign={siteCashToAssign} /> : <LoadingState />;
}

export interface SiteCashToAssign {
  accountId: string;
  amountPaise: number;
  projectId: string;
}

function VoucherFields({
  type,
  voucher,
  refs,
  onSaved,
  siteCashToAssign,
}: {
  type: VoucherType;
  voucher?: VoucherDetail;
  refs: Refs;
  onSaved: (v: VoucherDetail) => void;
  siteCashToAssign?: SiteCashToAssign;
}) {
  const siteCashId = refs.accounts.find((a) => a.systemKey === SITE_IMPREST_ACCOUNT)?.id;
  const [shape] = useState(() => ({
    simple:
      (type === 'payment' || type === 'receipt') && voucher ? simpleFromVoucher(type, voucher, refs.accounts, refs.parties) : undefined,
    contra: type === 'contra' && voucher ? contraFromVoucher(voucher, siteCashId) : undefined,
  }));
  if (type === 'payment' || type === 'receipt') {
    const initial = shape.simple;
    if (initial !== null) return <SimpleVoucherForm kind={type} initial={initial} voucher={voucher} refs={refs} onSaved={onSaved} />;
  }
  if (type === 'contra') {
    const initial = shape.contra;
    if (initial !== null) return <ContraForm initial={initial} voucher={voucher} refs={refs} onSaved={onSaved} />;
  }
  const assign = !voucher && type === 'journal' ? siteCashToAssign : undefined;
  return (
    <LinesForm
      type={type}
      voucher={voucher}
      initialLines={
        voucher
          ? gridFromVoucher(voucher)
          : assign && [
              { accountId: assign.accountId, partyId: '', projectId: assign.projectId, debitPaise: assign.amountPaise, creditPaise: null },
              { accountId: assign.accountId, partyId: '', projectId: '', debitPaise: null, creditPaise: assign.amountPaise },
            ]
      }
      initialNarration={assign ? 'Site cash not assigned to a site, moved to the site where it is' : undefined}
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
  const counterparties = parties.filter((p) => (p.active || p.id === initial?.partyId) && partyTypes.includes(p.type));

  const resolver = useMemo(
    () =>
      resolverFrom<SimpleValues>((v) => {
        const e: Record<string, { type: string; message: string }> = headerErrors(v);
        if (!v.cashAccountId) e.cashAccountId = fieldError('Choose the cash or bank account');
        if (v.counter === 'party' && !v.partyId) e.partyId = fieldError('Choose a party');
        if (v.counter === 'account' && !v.accountId) e.accountId = fieldError('Choose an account');
        const target = counterAccount(kind, v, accounts, parties);
        if (!e.partyId && !e.accountId && !target)
          e[v.counter === 'party' ? 'partyId' : 'accountId'] = fieldError('No ledger in the chart of accounts for this choice');
        if (target && (needsProject(target) || (kind === 'payment' && target.systemKey === RETENTION_PAYABLE_ACCOUNT)) && !v.projectId)
          e.projectId = fieldError(`${target.name} needs a project`);
        // Review I-1: site cash is kept per site.
        else if (!v.projectId && accounts.find((a) => a.id === v.cashAccountId)?.systemKey === SITE_IMPREST_ACCOUNT)
          e.projectId = fieldError('Choose the site this cash is for');
        const amount = amountError(v.amountPaise);
        if (amount) e.amountPaise = fieldError(amount);
        const instrument = instrumentError(v.instrumentRef);
        if (instrument) e.instrumentRef = fieldError(instrument);
        return e as FieldErrors<SimpleValues>;
      }),
    [kind, accounts, parties],
  );

  const {
    register,
    setValue,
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
      releaseRetention: false,
      accountId: '',
      projectId: '',
      amountPaise: null,
      instrumentRef: '',
    },
  });
  const values = useWatch({ control }) as SimpleValues;
  const party = parties.find((p) => p.id === values.partyId);
  const target = counterAccount(kind, values, accounts, parties);

  const save = useSaveVoucher(voucher, onSaved, {
    type: kind,
    date: values.date,
    narration: values.narration,
    projectId: values.projectId || null,
    instrumentRef: instrumentOf(values.instrumentRef),
    lines: target ? buildSimpleLines(kind, values, target) : [],
  });
  const onSubmit = handleSubmit((v) => {
    const t = counterAccount(kind, v, accounts, parties)!;
    save.mutate({
      type: kind,
      date: v.date,
      narration: v.narration.trim(),
      projectId: v.projectId || null,
      instrumentRef: instrumentOf(v.instrumentRef),
      lines: buildSimpleLines(kind, v, t),
    });
  });

  const isPayment = kind === 'payment';
  const retention = isPayment && target?.systemKey === RETENTION_PAYABLE_ACCOUNT;
  const closedSite = retention && projects.find((p) => p.id === values.projectId && p.status === 'closed');
  const siteCash = accounts.find((a) => a.id === values.cashAccountId)?.systemKey === SITE_IMPREST_ACCOUNT;
  const projectHint = closedSite
    ? `Closed project · ${closedSite.name}`
    : retention
      ? 'Required for retention'
      : target && needsProject(target)
        ? 'Required for project costs'
        : siteCash
          ? 'Required for site cash'
          : 'Optional';
  const resetRelease = () => setValue('releaseRetention', false);
  // Pass 11, 1.2: a bank added from here is picked once the refreshed chart has it.
  const [newBankId, setNewBankId] = useState<string | null>(null);
  useEffect(() => {
    if (newBankId && cashAccounts.some((a) => a.id === newBankId)) {
      setValue('cashAccountId', newBankId, { shouldValidate: true });
      setNewBankId(null);
    }
  }, [newBankId, cashAccounts, setValue]);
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
  if (save.hidden) return null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <fieldset disabled={!!voucher && save.isPending} className="contents">
        <ErrorBanner error={save.error} />
        <FormSection
          title="Voucher details"
          description={isPayment ? 'When and from where the money went out.' : 'When and where the money came in.'}
        >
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
          {!hasBankLedger(accounts) && (
            <div className="flex items-end">
              <AddBankButton onCreated={(a) => setNewBankId(a.id)} />
            </div>
          )}
        </FormSection>

        <FormSection
          title={isPayment ? 'Paid to' : 'Received from'}
          description="A party, or a ledger such as an expense or income account."
          columns={1}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <ChoiceCard
              icon={Users}
              label="A party"
              hint={isPayment ? 'Supplier, contractor or labourer' : 'Client or partner'}
              {...register('counter', { onChange: resetRelease })}
              value="party"
            />
            <ChoiceCard
              icon={BookOpen}
              label={isPayment ? 'An expense or other account' : 'An income or other account'}
              hint="Pick a ledger directly"
              {...register('counter', { onChange: resetRelease })}
              value="account"
            />
          </div>
          {values.counter === 'party' ? (
            <div className="space-y-3">
              <FormField label="Party" error={errors.partyId?.message}>
                <Select aria-invalid={!!errors.partyId} {...register('partyId', { onChange: resetRelease })}>
                  <option value="">Choose a party</option>
                  {partyTypes.map((t) => {
                    const group = counterparties.filter((p) => p.type === t);
                    return group.length === 0 ? null : (
                      <optgroup key={t} label={PARTY_GROUP[t]}>
                        {group.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {!p.active && ' (inactive)'}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </Select>
              </FormField>
              {isPayment && (party?.type === 'vendor' || party?.type === 'contractor') && <WaitingForParty partyId={party.id} excludeId={voucher?.id} />}
              {isPayment &&
                party?.type === 'contractor' &&
                accounts.some((a) => a.systemKey === RETENTION_PAYABLE_ACCOUNT && (a.active || values.releaseRetention)) && (
                  <label className="flex min-h-11 items-center gap-2.5 text-sm font-medium text-slate-700 md:min-h-9">
                    <input type="checkbox" className="size-4 rounded" {...register('releaseRetention')} /> Release retention
                  </label>
                )}
              {party && advanceApplies(kind, party.type) && (
                <label className="flex min-h-11 items-center gap-2.5 text-sm text-slate-700 md:min-h-9">
                  <input type="checkbox" className="size-4 rounded" {...register('advance')} />{' '}
                  {isPayment ? 'Advance (not against wages due)' : 'Advance (not against a bill)'}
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
          {retention && values.counter === 'account' && (
            <p className="text-sm text-slate-600">
              This entry uses only unassigned retention. To release a contractor’s balance, choose A party, select the contractor and tick
              Release retention.
            </p>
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
              render={({ field }) => (
                <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} className="font-medium" />
              )}
            />
          </FormField>
          <FormField label="Project" hint={projectHint} error={errors.projectId?.message}>
            <Select aria-invalid={!!errors.projectId} {...register('projectId')}>
              <ProjectOptions projects={projects} includeClosed={retention} selected={values.projectId} />
            </Select>
          </FormField>
          <InstrumentField {...register('instrumentRef')} error={errors.instrumentRef?.message} />
          {retention && values.counter === 'party' && party?.type === 'contractor' && (
            <RetentionPreview contractorId={party.id} projectId={values.projectId} date={values.date} amountPaise={values.amountPaise} />
          )}
          <FormField label="Narration" error={errors.narration?.message} className="sm:col-span-2">
            <Textarea rows={2} placeholder="What was it for?" aria-invalid={!!errors.narration} {...register('narration')} />
          </FormField>
        </FormSection>

        {preview && <PostingPreview lines={preview} />}

        <FormActions>
          <p className="mr-auto hidden text-label text-slate-500 sm:block">
            Saved as a draft. Attach the receipt and submit it from its page.
          </p>
          <Button type="submit" disabled={save.blocked} loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </FormActions>
      </fieldset>
    </form>
  );
}

/**
 * Review M-1: what payment vouchers not yet approved already pay this supplier or contractor
 * (a Pay draft from a bill, say), so the same bill is not paid twice.
 */
function WaitingForParty({ partyId, excludeId }: { partyId: string; excludeId?: string }) {
  const q = useQuery({
    queryKey: ['payments-waiting', partyId, excludeId ?? null],
    queryFn: () => api<{ waitingPaise: number }>(`/api/parties/${partyId}/payments-waiting${excludeId ? `?exclude=${excludeId}` : ''}`),
  });
  if (!q.data?.waitingPaise) return null;
  return (
    <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      {`${formatINR(q.data.waitingPaise)} is already waiting for approval for this party. Check it is not the same bill before you pay again.`}
    </p>
  );
}

/** A radio option drawn as a card (icon, label, hint); the radio stays the real control. */
function ChoiceCard({
  icon: Icon,
  label,
  hint,
  ...input
}: { icon: typeof Users; label: string; hint: string } & React.InputHTMLAttributes<HTMLInputElement> & {
    ref?: React.Ref<HTMLInputElement>;
  }) {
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
        <span className="hidden gap-8 sm:flex">
          <span className="w-24 text-right">Debit</span>
          <span className="w-24 text-right">Credit</span>
        </span>
      </div>
      <ul className="divide-y divide-slate-100 text-sm">
        {lines.map((l, i) => (
          <li key={i} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className={cn('min-w-0 text-slate-700 [overflow-wrap:anywhere]', l.credit > 0 && 'sm:pl-5')}>
              {l.account}
              {l.party && <span className="text-slate-500"> · {l.party}</span>}
            </span>
            <span className="flex items-baseline justify-between gap-2 font-medium tabular-nums sm:hidden">
              <span className="text-label text-slate-500">{l.debit > 0 ? 'Debit' : 'Credit'}</span>
              <span className="text-right text-slate-900 [overflow-wrap:anywhere]">{formatINR(l.debit || l.credit)}</span>
            </span>
            <span className="hidden shrink-0 gap-8 text-right text-slate-900 tabular-nums [overflow-wrap:anywhere] sm:flex">
              <span className="w-24">{l.debit > 0 ? formatINR(l.debit) : ''}</span>
              <span className="w-24">{l.credit > 0 ? formatINR(l.credit) : ''}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ContraForm({
  initial,
  voucher,
  refs,
  onSaved,
}: {
  initial?: ContraValues;
  voucher?: VoucherDetail;
  refs: Refs;
  onSaved: (v: VoucherDetail) => void;
}) {
  const cashAccounts = cashBankAccounts(refs.accounts);
  const siteCashId = refs.accounts.find((a) => a.systemKey === SITE_IMPREST_ACCOUNT)?.id;
  const resolver = useMemo(
    () =>
      resolverFrom<ContraValues>((v) => {
        const e: Record<string, { type: string; message: string }> = headerErrors(v);
        if (!v.fromAccountId) e.fromAccountId = fieldError('Choose the account the money leaves');
        if (!v.toAccountId) e.toAccountId = fieldError('Choose the account the money goes to');
        else if (v.toAccountId === v.fromAccountId && v.toAccountId !== siteCashId) e.toAccountId = fieldError('Choose a different account');
        // Review I-1: site cash is kept per site, so each site cash side names its site.
        if (siteCashId && v.fromAccountId === siteCashId && !v.fromProjectId) e.fromProjectId = fieldError('Choose the site this cash is for');
        if (siteCashId && v.toAccountId === siteCashId && !v.toProjectId) e.toProjectId = fieldError('Choose the site this cash is for');
        if (siteCashId && v.toAccountId === siteCashId && v.fromAccountId === siteCashId && v.toProjectId && v.toProjectId === v.fromProjectId)
          e.toProjectId = fieldError('Choose a different site');
        const amount = amountError(v.amountPaise);
        if (amount) e.amountPaise = fieldError(amount);
        const instrument = instrumentError(v.instrumentRef);
        if (instrument) e.instrumentRef = fieldError(instrument);
        return e as FieldErrors<ContraValues>;
      }),
    [siteCashId],
  );
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<ContraValues>({
    resolver,
    defaultValues: initial ?? {
      date: todayIst(),
      narration: '',
      fromAccountId: '',
      toAccountId: '',
      fromProjectId: '',
      toProjectId: '',
      amountPaise: null,
      instrumentRef: '',
    },
  });
  const values = useWatch({ control }) as ContraValues;
  const save = useSaveVoucher(voucher, onSaved, {
    type: 'contra',
    date: values.date,
    narration: values.narration,
    projectId: null,
    instrumentRef: instrumentOf(values.instrumentRef),
    lines: buildContraLines(values, siteCashId),
  });
  const onSubmit = handleSubmit((v) =>
    save.mutate({
      type: 'contra',
      date: v.date,
      narration: v.narration.trim(),
      projectId: null,
      instrumentRef: instrumentOf(v.instrumentRef),
      lines: buildContraLines(v, siteCashId),
    }),
  );
  const fromSite = !!siteCashId && values.fromAccountId === siteCashId;
  const toSite = !!siteCashId && values.toAccountId === siteCashId;
  const options = cashAccounts.map((a) => (
    <option key={a.id} value={a.id}>
      {accountLabel(a)}
    </option>
  ));
  if (save.hidden) return null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <fieldset disabled={!!voucher && save.isPending} className="contents">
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
          {fromSite && (
            <FormField label={toSite ? 'From site' : 'Site'} hint="Site cash is kept per site" error={errors.fromProjectId?.message}>
              <Select aria-invalid={!!errors.fromProjectId} {...register('fromProjectId')}>
                <ProjectOptions projects={refs.projects} selected={values.fromProjectId} />
              </Select>
            </FormField>
          )}
          {toSite && (
            <FormField label={fromSite ? 'To site' : 'Site'} hint="Site cash is kept per site" error={errors.toProjectId?.message}>
              <Select aria-invalid={!!errors.toProjectId} {...register('toProjectId')}>
                <ProjectOptions projects={refs.projects} selected={values.toProjectId} />
              </Select>
            </FormField>
          )}
          <FormField label="Date" error={errors.date?.message}>
            <Input type="date" aria-invalid={!!errors.date} {...register('date')} />
          </FormField>
          <FormField label="Amount" error={errors.amountPaise?.message}>
            <Controller
              control={control}
              name="amountPaise"
              render={({ field }) => (
                <MoneyInput value={field.value} onChange={field.onChange} invalid={!!errors.amountPaise} className="font-medium" />
              )}
            />
          </FormField>
          <InstrumentField {...register('instrumentRef')} error={errors.instrumentRef?.message} />
          <FormField label="Narration" error={errors.narration?.message} className="sm:col-span-2">
            <Textarea
              rows={2}
              placeholder="e.g. Cash withdrawn for site expenses"
              aria-invalid={!!errors.narration}
              {...register('narration')}
            />
          </FormField>
        </FormSection>
        <FormActions>
          <p className="mr-auto hidden text-label text-slate-500 sm:block">Saved as a draft for approval.</p>
          <Button type="submit" disabled={save.blocked} loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </FormActions>
      </fieldset>
    </form>
  );
}
