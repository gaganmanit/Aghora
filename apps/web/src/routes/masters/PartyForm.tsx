import { zodResolver } from '@hookform/resolvers/zod';
import { formatINR, GST_PORTAL_SEARCH_URL, GSTIN_RE, gstinCheckCharacterOk, GST_STATE_CODES, LABOUR_SKILL_LABEL, LABOUR_SKILLS, PARTY_STATE_NOTE, MIN_WAGE_NOTE, MSME_TYPE_LABEL, MSME_TYPES, partyCreateSchema, partyEditSchema, gstinPanMismatch, ERROR_MESSAGES, type LabourSkill, type PartyLanguage, type MinDailyWage, type MsmeType, type PartyType } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Controller, useForm, useWatch, type Control, type Resolver } from 'react-hook-form';
import { useSettings } from '../../masterData';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { CopyPlus, Landmark, Phone, UserRound } from 'lucide-react';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, Callout, Dialog, Field as FormField, formatDate, FormActions, FormSection, Input, Select, Textarea, toast } from '../../components/ui';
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
  /** Labour: '' when not set (Pass 8, 4.2). */
  skill: LabourSkill | '';
  profitShareBps: number | null;
  /** Typed text; sent as whole days. */
  creditDays: string;
  /** '' when the supplier is not registered under MSME. */
  msmeType: MsmeType | '';
  udyamNo: string | null;
  /** Pass 13, 1.7: the language WhatsApp messages go out in. */
  language: PartyLanguage;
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
    skill: v.type === 'labour' && v.skill ? v.skill : null,
    profitShareBps: v.type === 'partner' ? v.profitShareBps : null,
    creditDays: isSupplier(v.type) && v.creditDays.trim() !== '' ? Number(v.creditDays.trim()) : null,
    msmeType: isSupplier(v.type) && v.msmeType ? v.msmeType : null,
    udyamNo: isSupplier(v.type) ? blank(v.udyamNo) : null,
    ...(v.type === 'partner' ? {} : { language: v.language }),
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
const editResolver = zodResolver(partyEditSchema) as unknown as Resolver<Record<string, unknown>>;
const same = (a: string | null | undefined, b: string | null | undefined) => (a?.trim().toUpperCase() || null) === (b?.trim().toUpperCase() || null);

/**
 * MoneyInput/PercentInput emit NaN for unparseable text; report it instead of letting the schema see a stale number.
 * Review I-3: editing a saved party without changing its PAN or GSTIN skips the PAN-against-GSTIN rule, as the API does.
 */
const resolverFor = (party?: Party): Resolver<PartyValues> => async (values, ctx, opts) => {
  const keepsIdentity = !!party && same(values.pan, party.pan) && same(values.gstin, party.gstin);
  const result = await (keepsIdentity ? editResolver : schemaResolver)(toPartyPayload(values) as Record<string, unknown>, ctx, opts as never);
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
    setValue,
    getValues,
    formState: { errors },
  } = useForm<PartyValues>({
    resolver: resolverFor(party),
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
      skill: party?.skill ?? '',
      profitShareBps: party?.profitShareBps ?? null,
      creditDays: party?.creditDays != null ? String(party.creditDays) : '',
      msmeType: party?.msmeType ?? '',
      udyamNo: party?.udyamNo ?? '',
      language: party?.language ?? 'en',
      bank: {
        accountName: party?.bank?.accountName ?? '',
        accountNo: party?.bank?.accountNo ?? '',
        ifsc: party?.bank?.ifsc ?? '',
        bankName: party?.bank?.bankName ?? '',
      },
    },
  });

  // Pass 11, 1.5: a new vendor, contractor or client starts in the firm's own state; a GSTIN sets it.
  const ownState = useSettings(!party && type !== 'labour' && type !== 'partner').data?.get('company.state_code');
  useEffect(() => {
    if (!party && typeof ownState === 'string' && !getValues('stateCode') && !getValues('gstin')) setValue('stateCode', ownState);
  }, [party, ownState, getValues, setValue]);
  const typedGstin = (useWatch({ control, name: 'gstin' }) ?? '').trim().toUpperCase();
  useEffect(() => {
    if (GSTIN_RE.test(typedGstin)) setValue('stateCode', typedGstin.slice(0, 2));
  }, [typedGstin, setValue]);

  type Payload = ReturnType<typeof toPartyPayload> & { confirmDuplicate?: true };
  // A likely duplicate (same GSTIN or PAN) is a question, not an error: the dialog asks once.
  const [duplicate, setDuplicate] = useState<{ message: string; payload: Payload } | null>(null);
  const save = useMutation({
    mutationFn: (payload: Payload) => {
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
    onError: (e, payload) => {
      if (e instanceof ApiError && e.code === 'PARTY_POSSIBLE_DUPLICATE') setDuplicate({ message: e.message, payload });
    },
  });

  // The resolver hands back the parsed (uppercased, state-derived) payload.
  const onSubmit = handleSubmit((data) => save.mutate(data as unknown as Payload));
  const err = (name: string) => (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  const kind = { client: 'Client', vendor: 'Vendor', contractor: 'Contractor', labour: 'Labourer', partner: 'Partner' }[type];

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} setError={setError as never} shownBelow={['PARTY_POSSIBLE_DUPLICATE']} />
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
            <GstinNote control={control} party={party} />
            {party && gstinPanMismatch(party) && (
              <div className="sm:col-span-2">
                <Callout tone="warning">{ERROR_MESSAGES.GSTIN_PAN_MISMATCH_SAVED(gstinPanMismatch(party)!)}</Callout>
              </div>
            )}
            <FormField label="PAN" error={errors.pan?.message}>
              <Input className="uppercase" aria-invalid={!!errors.pan} {...register('pan')} />
            </FormField>
            <FormField label="State" hint={GSTIN_RE.test(typedGstin) ? 'From the GSTIN' : PARTY_STATE_NOTE} error={errors.stateCode?.message}>
              <Select aria-invalid={!!errors.stateCode} {...register('stateCode')}>
                <option value="">Not set</option>
                {GST_STATE_CODES.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.code} {st.name}
                  </option>
                ))}
              </Select>
            </FormField>
            {isSupplier(type) && (
              <>
                <FormField label="Credit days" hint="Days allowed to pay a bill (optional)" error={err('creditDays')}>
                  <Input inputMode="numeric" className="tabular-nums" aria-invalid={!!err('creditDays')} {...register('creditDays')} />
                </FormField>
                <FormField label="MSME type" hint="Micro and small suppliers must be paid within 45 days">
                  <Select {...register('msmeType')}>
                    <option value="">Not registered</option>
                    {MSME_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {MSME_TYPE_LABEL[t]}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Udyam number" hint="As on the Udyam certificate (optional)" error={err('udyamNo')} className="sm:col-span-2">
                  <Input className="uppercase" placeholder="UDYAM-MP-12-0012345" aria-invalid={!!err('udyamNo')} {...register('udyamNo')} />
                </FormField>
              </>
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
            <FormField label="Skill" hint="Checked against the minimum daily wage in Settings.">
              <Select {...register('skill')}>
                <option value="">Not set</option>
                {LABOUR_SKILLS.map((k) => (
                  <option key={k} value={k}>
                    {LABOUR_SKILL_LABEL[k]}
                  </option>
                ))}
              </Select>
            </FormField>
            <MinimumWageWarning control={control} />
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
        {type !== 'partner' && (
          <FormField label="Messages in" hint="The language of WhatsApp messages from the app. Each share screen can switch one message." error={err('language')}>
            <Select {...register('language')}>
              <option value="en">English</option>
              <option value="hi" lang="hi">हिंदी (Hindi)</option>
            </Select>
          </FormField>
        )}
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
      {duplicate && (
        <Dialog
          title="This may be a party you already have"
          icon={CopyPlus}
          onClose={() => setDuplicate(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDuplicate(null)}>
                Go back
              </Button>
              <Button
                loading={save.isPending}
                onClick={() => {
                  const payload = { ...duplicate.payload, confirmDuplicate: true as const };
                  setDuplicate(null);
                  save.mutate(payload);
                }}
              >
                Create anyway
              </Button>
            </>
          }
        >
          <Callout tone="warning" role="status">
            {duplicate.message}
          </Callout>
        </Dialog>
      )}
    </form>
  );
}

/**
 * Pass 8, 4.2: "Below the minimum for skilled (₹500)" when the daily rate is under the minimum the
 * owner entered for the skill. A warning only: the labourer is saved at the agreed rate.
 */
function MinimumWageWarning({ control }: { control: import('react-hook-form').Control<PartyValues> }) {
  const [rate, skill] = useWatch({ control, name: ['dailyRatePaise', 'skill'] });
  const minimum = useSettings().data?.get('labour.min_daily_wage') as MinDailyWage | null | undefined;
  const floor = skill && minimum ? minimum[skill] : null;
  if (floor == null || rate == null || Number.isNaN(rate) || rate >= floor) return null;
  return (
    <Callout tone="warning" className="sm:col-span-2" title={`Below the minimum for ${LABOUR_SKILL_LABEL[skill as LabourSkill].toLowerCase()} (${formatINR(floor).replace(/\.00$/, '')})`}>
      {MIN_WAGE_NOTE}
    </Callout>
  );
}

/**
 * Pass 9, 1.8: a GSTIN whose last character does not fit the rest is probably mistyped. It is
 * a warning with a link to the portal's taxpayer search, never a refusal. A saved GSTIN can be
 * marked as checked active on the portal; a new GSTIN clears that mark.
 */
function GstinNote({ control, party }: { control: Control<PartyValues>; party?: Party }) {
  const qc = useQueryClient();
  const typed = (useWatch({ control, name: 'gstin' }) ?? '').trim().toUpperCase();
  const [checkedOn, setCheckedOn] = useState(party?.gstinCheckedOn ?? null);
  const check = useMutation({
    mutationFn: () => api<Party>(`/api/parties/${party!.id}/gstin-checked`, { method: 'POST', body: {} }),
    onSuccess: async (saved) => {
      setCheckedOn(saved.gstinCheckedOn ?? null);
      await qc.invalidateQueries({ queryKey: ['parties'] });
    },
  });
  const suspect = GSTIN_RE.test(typed) && !gstinCheckCharacterOk(typed);
  const saved = !!party?.gstin && typed === party.gstin;
  if (!suspect && !saved) return null;
  return (
    <div className="space-y-2 sm:col-span-2">
      {suspect && (
        <section role="status" aria-label="GSTIN check">
          <Callout tone="warning" title="Check this GSTIN on the GST portal">
            <p>
              The last character does not fit the rest, so a character may be mistyped. You can still save it.{' '}
              <a href={GST_PORTAL_SEARCH_URL} target="_blank" rel="noopener noreferrer" aria-label="GST portal taxpayer search" className="font-medium underline">
                Search the taxpayer on the GST portal
              </a>
            </p>
          </Callout>
        </section>
      )}
      {saved && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>{checkedOn ? `Checked active on ${formatDate(checkedOn)}` : 'Not checked on the GST portal yet'}</span>
          <Button type="button" size="sm" variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>
            Checked active today
          </Button>
          <ErrorBanner error={check.error} />
        </div>
      )}
    </div>
  );
}
