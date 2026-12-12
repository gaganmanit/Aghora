import { zodResolver } from '@hookform/resolvers/zod';
import { partyCreateSchema, type PartyType } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Landmark, Phone, UserRound } from 'lucide-react';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, Field as FormField, FormActions, FormSection, Input, Textarea, toast } from '../../components/ui';
import type { Party } from './types';

/** Form state in the same shape the API takes: money in paise, profit share in bps, blanks as null. */
interface PartyValues {
  type: PartyType;
  name: string;
  tradeName: string | null;
  gstin: string | null;
  pan: string | null;
  stateCode: string | null;
  phone: string | null;
  address: string | null;
  trade: string | null;
  dailyRatePaise: number | null;
  profitShareBps: number | null;
  /** Typed text; sent as whole days. */
  creditDays: string;
  bank: { accountName: string; accountNo: string; ifsc: string; bankName: string };
}

const isSupplier = (t: PartyType) => t === 'vendor' || t === 'contractor';

const blank = (v: string | null | undefined) => (v == null || v.trim() === '' ? null : v.trim());

/** Turns form state into the API payload: blanks become null, an untouched bank block is dropped. */
export function toPartyPayload(v: PartyValues) {
  const b = v.bank;
  const bankUsed = [b.accountName, b.accountNo, b.ifsc, b.bankName].some((x) => x.trim() !== '');
  return {
    type: v.type,
    name: v.name,
    tradeName: v.type === 'labour' ? null : blank(v.tradeName),
    gstin: blank(v.gstin),
    pan: blank(v.pan),
    stateCode: blank(v.stateCode),
    phone: blank(v.phone),
    address: blank(v.address),
    trade: blank(v.trade),
    dailyRatePaise: v.type === 'labour' ? v.dailyRatePaise : null,
    profitShareBps: v.type === 'partner' ? v.profitShareBps : null,
    creditDays: isSupplier(v.type) && v.creditDays.trim() !== '' ? Number(v.creditDays.trim()) : null,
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

const schemaResolver = zodResolver(partyCreateSchema) as unknown as Resolver<Record<string, unknown>>;

/** MoneyInput/PercentInput emit NaN for unparseable text; report it instead of letting the schema see a stale number. */
const resolver: Resolver<PartyValues> = async (values, ctx, opts) => {
  const result = await schemaResolver(toPartyPayload(values) as Record<string, unknown>, ctx, opts as never);
  const bad: Record<string, { type: string; message: string }> = {};
  if (values.type === 'labour' && Number.isNaN(values.dailyRatePaise)) bad.dailyRatePaise = { type: 'validate', message: 'Enter a valid amount' };
  if (values.type === 'partner' && Number.isNaN(values.profitShareBps)) bad.profitShareBps = { type: 'validate', message: 'Enter a valid percentage' };
  if (isSupplier(values.type) && values.creditDays.trim() !== '' && !/^\d{1,3}$/.test(values.creditDays.trim()))
    bad.creditDays = { type: 'validate', message: 'Enter whole days, 0 to 365' };
  if (Object.keys(bad).length === 0) return result as never;
  return { values: {}, errors: { ...(('errors' in result ? result.errors : {}) as object), ...bad } } as never;
};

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
      tradeName: party?.tradeName ?? '',
      gstin: party?.gstin ?? '',
      pan: party?.pan ?? '',
      stateCode: party?.stateCode ?? '',
      phone: party?.phone ?? '',
      address: party?.address ?? '',
      trade: party?.trade ?? '',
      dailyRatePaise: party?.dailyRatePaise ?? null,
      profitShareBps: party?.profitShareBps ?? null,
      creditDays: party?.creditDays != null ? String(party.creditDays) : '',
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
    onSuccess: async (saved) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['parties'] }), qc.invalidateQueries({ queryKey: ['vendors'] })]);
      toast.success(party ? 'Changes saved' : 'Party added', saved.name);
      if (type === 'partner') await qc.invalidateQueries({ queryKey: ['accounts'] });
      onDone();
    },
  });

  // The resolver hands back the parsed (uppercased, state-derived) payload.
  const onSubmit = handleSubmit((data) => save.mutate(data as unknown as ReturnType<typeof toPartyPayload>));
  const err = (name: string) => (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  const kind = { client: 'Client', vendor: 'Vendor', contractor: 'Contractor', labour: 'Labourer', partner: 'Partner' }[type];

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormSection title={kind} description={type === 'labour' ? 'Name, trade and the daily wage used on wage sheets.' : 'Legal name and tax registration as printed on documents.'} icon={UserRound}>
        <FormField label="Name" error={errors.name?.message} className="sm:col-span-2">
          <Input aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        {type !== 'labour' && (
          <>
            <FormField label="Trade name" hint="Shop or brand name, if different (optional)" error={err('tradeName')} className="sm:col-span-2">
              <Input aria-invalid={!!err('tradeName')} {...register('tradeName')} />
            </FormField>
            <FormField label="GSTIN" hint="15 characters; leave blank if unregistered" error={errors.gstin?.message} className="sm:col-span-2">
              <Input className="uppercase" aria-invalid={!!errors.gstin} {...register('gstin')} />
            </FormField>
            <FormField label="PAN" error={errors.pan?.message}>
              <Input className="uppercase" aria-invalid={!!errors.pan} {...register('pan')} />
            </FormField>
            <FormField label="State code" hint="2 digits, filled from the GSTIN if left blank" error={errors.stateCode?.message}>
              <Input inputMode="numeric" aria-invalid={!!errors.stateCode} {...register('stateCode')} />
            </FormField>
            {isSupplier(type) && (
              <FormField label="Credit days" hint="Days allowed to pay a bill (optional)" error={err('creditDays')}>
                <Input inputMode="numeric" className="tabular-nums" aria-invalid={!!err('creditDays')} {...register('creditDays')} />
              </FormField>
            )}
          </>
        )}
        {type === 'labour' && (
          <>
            <FormField label="Trade" error={errors.trade?.message}>
              <Input placeholder="e.g. Mason" {...register('trade')} />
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
      </FormSection>

      <FormSection title="Contact" icon={Phone}>
        <FormField label="Phone" error={errors.phone?.message}>
          <Input inputMode="tel" aria-invalid={!!errors.phone} {...register('phone')} />
        </FormField>
        <FormField label="Address" error={errors.address?.message} className="sm:col-span-2">
          <Textarea rows={2} aria-invalid={!!errors.address} {...register('address')} />
        </FormField>
      </FormSection>

      <FormSection
        title="Bank details (optional)"
        description={
          party?.verificationStatus === 'verified'
            ? 'Used when paying by bank transfer. Changing the account or the GSTIN marks the vendor not verified until the next visit.'
            : 'Used when paying by bank transfer.'
        }
        icon={Landmark}
      >
        <FormField label="Account holder name" className="sm:col-span-2">
          <Input {...register('bank.accountName')} />
        </FormField>
        <FormField label="Account number" error={errors.bank?.accountNo?.message}>
          <Input inputMode="numeric" {...register('bank.accountNo')} />
        </FormField>
        <FormField label="IFSC" error={errors.bank?.ifsc?.message}>
          <Input className="uppercase" {...register('bank.ifsc')} />
        </FormField>
        <FormField label="Bank name" className="sm:col-span-2">
          <Input {...register('bank.bankName')} />
        </FormField>
      </FormSection>

      <FormActions>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : party ? 'Save changes' : 'Create'}
        </Button>
      </FormActions>
    </form>
  );
}
