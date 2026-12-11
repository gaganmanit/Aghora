import { zodResolver } from '@hookform/resolvers/zod';
import { partyCreateSchema, type PartyType } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { MoneyInput } from '../../components/MoneyInput';
import { btnPrimary, inputClass } from '../../components/ui';
import type { Party } from './types';

/** Form state in the same shape the API takes: money in paise, profit share in bps, blanks as null. */
interface PartyValues {
  type: PartyType;
  name: string;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  trade: string | null;
  dailyRatePaise: number | null;
  profitShareBps: number | null;
  bank: { accountName: string; accountNo: string; ifsc: string; bankName: string };
}

const blank = (v: string | null | undefined) => (v == null || v.trim() === '' ? null : v.trim());

/** Turns form state into the API payload: blanks become null, an untouched bank block is dropped. */
export function toPartyPayload(v: PartyValues) {
  const b = v.bank;
  const bankUsed = [b.accountName, b.accountNo, b.ifsc, b.bankName].some((x) => x.trim() !== '');
  return {
    type: v.type,
    name: v.name,
    gstin: blank(v.gstin),
    pan: blank(v.pan),
    stateCode: blank(v.stateCode),
    phone: blank(v.phone),
    address: blank(v.address),
    trade: blank(v.trade),
    dailyRatePaise: v.type === 'labour' ? v.dailyRatePaise : null,
    profitShareBps: v.type === 'partner' ? v.profitShareBps : null,
    bank: bankUsed
      ? {
          ...(blank(b.accountName) ? { accountName: b.accountName.trim() } : {}),
          accountNo: b.accountNo,
          ifsc: b.ifsc,
          ...(blank(b.bankName) ? { bankName: b.bankName.trim() } : {}),
        }
      : null,
  };
}

const resolver: Resolver<PartyValues> = (values, ctx, opts) =>
  (zodResolver(partyCreateSchema) as unknown as Resolver<Record<string, unknown>>)(
    toPartyPayload(values) as Record<string, unknown>,
    ctx,
    opts as never,
  ) as never;

/** Percent text box (e.g. "12.5") that emits whole basis points. */
function PercentInput({ value, onChange, invalid, id }: { value: number | null; onChange: (bps: number | null) => void; invalid?: boolean; id?: string }) {
  const [text, setText] = useState(value == null ? '' : String(value / 100));
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        inputMode="decimal"
        className={inputClass}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          if (t.trim() === '') return onChange(null);
          const n = Number(t);
          if (Number.isFinite(n) && n >= 0) onChange(Math.round(n * 100));
        }}
      />
      <span aria-hidden className="text-slate-700">%</span>
    </div>
  );
}

export function PartyForm({ type, party, onDone }: { type: PartyType; party?: Party; onDone: () => void }) {
  const qc = useQueryClient();
  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<PartyValues>({
    resolver,
    defaultValues: {
      type,
      name: party?.name ?? '',
      gstin: party?.gstin ?? '',
      pan: party?.pan ?? '',
      stateCode: party?.stateCode ?? '',
      phone: party?.phone ?? '',
      address: party?.address ?? '',
      trade: party?.trade ?? '',
      dailyRatePaise: party?.dailyRatePaise ?? null,
      profitShareBps: party?.profitShareBps ?? null,
      bank: {
        accountName: party?.bank?.accountName ?? '',
        accountNo: party?.bank?.accountNo ?? '',
        ifsc: party?.bank?.ifsc ?? '',
        bankName: party?.bank?.bankName ?? '',
      },
    },
  });

  const save = useMutation({
    mutationFn: (payload: ReturnType<typeof toPartyPayload>) => {
      if (!party) return api<Party>('/api/parties', { method: 'POST', body: payload });
      const { type: _type, ...patch } = payload;
      return api<Party>(`/api/parties/${party.id}`, { method: 'PATCH', body: patch });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['parties'] });
      if (type === 'partner') await qc.invalidateQueries({ queryKey: ['accounts'] });
      onDone();
    },
  });

  // The resolver hands back the parsed (uppercased, state-derived) payload.
  const onSubmit = handleSubmit((data) => save.mutate(data as unknown as ReturnType<typeof toPartyPayload>));
  const err = (name: string) => (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormField label="Name" error={errors.name?.message}>
        <input className={inputClass} aria-invalid={!!errors.name} {...register('name')} />
      </FormField>
      {type !== 'labour' && (
        <>
          <FormField label="GSTIN" error={errors.gstin?.message}>
            <input className={inputClass} aria-invalid={!!errors.gstin} {...register('gstin')} />
          </FormField>
          <FormField label="PAN" error={errors.pan?.message}>
            <input className={inputClass} aria-invalid={!!errors.pan} {...register('pan')} />
          </FormField>
          <FormField label="State code" hint="2 digits, filled from the GSTIN if left blank" error={errors.stateCode?.message}>
            <input className={inputClass} inputMode="numeric" aria-invalid={!!errors.stateCode} {...register('stateCode')} />
          </FormField>
        </>
      )}
      <FormField label="Phone" error={errors.phone?.message}>
        <input className={inputClass} inputMode="tel" aria-invalid={!!errors.phone} {...register('phone')} />
      </FormField>
      <FormField label="Address" error={errors.address?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.address} {...register('address')} />
      </FormField>
      {type === 'labour' && (
        <>
          <FormField label="Trade" error={errors.trade?.message}>
            <input className={inputClass} {...register('trade')} />
          </FormField>
          <FormField label="Daily rate" error={err('dailyRatePaise')}>
            <Controller
              control={control}
              name="dailyRatePaise"
              render={({ field }) => <MoneyInput value={field.value} onChange={field.onChange} invalid={!!err('dailyRatePaise')} />}
            />
          </FormField>
        </>
      )}
      {type === 'partner' && (
        <FormField label="Profit share" error={err('profitShareBps')}>
          <Controller
            control={control}
            name="profitShareBps"
            render={({ field }) => <PercentInput value={field.value} onChange={field.onChange} invalid={!!err('profitShareBps')} />}
          />
        </FormField>
      )}
      <fieldset className="space-y-3 rounded-lg border border-slate-300 p-3">
        <legend className="px-1 text-sm font-medium">Bank details (optional)</legend>
        <FormField label="Account holder name">
          <input className={inputClass} {...register('bank.accountName')} />
        </FormField>
        <FormField label="Account number" error={errors.bank?.accountNo?.message}>
          <input className={inputClass} inputMode="numeric" {...register('bank.accountNo')} />
        </FormField>
        <FormField label="IFSC" error={errors.bank?.ifsc?.message}>
          <input className={inputClass} {...register('bank.ifsc')} />
        </FormField>
        <FormField label="Bank name">
          <input className={inputClass} {...register('bank.bankName')} />
        </FormField>
      </fieldset>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>
        {save.isPending ? 'Saving…' : party ? 'Save changes' : 'Create'}
      </button>
    </form>
  );
}
