import { formatINR, normalizeBillNo, TDS_SECTIONS, type TdsSection } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { MoneyInput } from '../../components/MoneyInput';
import { btnPrimary, btnSecondary, btnSmall, inputClass } from '../../components/ui';
import { accountLabel, bpsLabel, docSettings, useAccounts, useParties, useProjects, useSettings, type DocSettings } from '../../masterData';
import { StateOptions, stateLabel } from '../../states';
import { todayIst } from '../../workflow';
import type { Account, Party, Project } from '../masters/types';
import { ProjectOptions } from '../vouchers/fields';
import { needsProject } from '../vouchers/lines';
import { amountError, fieldError, resolverFrom } from '../vouchers/useSaveVoucher';
import { billFormAmounts, billInterState, billLineAccounts, validQty, type BillFormValues, type BillLineValues } from './billMath';
import { BillTotals } from './BillTotals';
import { BILL_LISTS_KEY, billKey, formatQty, type BillDetail } from './types';

/** API error codes shown on a field instead of the banner. */
const FIELD_OF_CODE: Record<string, keyof BillFormValues> = {
  DUPLICATE_BILL_NO: 'billNo',
  PARTY_STATE_REQUIRED: 'partyId',
  TDS_EXCEEDS_PAYABLE: 'tdsSection',
};

const defaultGst = (rates: number[]) => String(rates.includes(1800) ? 1800 : (rates[0] ?? 0));

const blankLine = (rates: number[]): BillLineValues => ({
  description: '',
  hsnSac: '',
  accountId: '',
  projectId: '',
  qty: '',
  unit: '',
  ratePaise: null,
  gstBps: defaultGst(rates),
  itcEligible: true,
});

function initialValues(bill: BillDetail | undefined, s: DocSettings): BillFormValues {
  if (!bill) {
    return {
      partyId: '',
      billNo: '',
      billDate: todayIst(),
      projectId: '',
      placeOfSupply: s.companyState,
      tdsSection: '',
      notes: '',
      lines: [blankLine(s.gstRates)],
    };
  }
  return {
    partyId: bill.partyId,
    billNo: bill.billNo,
    billDate: bill.billDate,
    projectId: bill.projectId ?? '',
    placeOfSupply: bill.placeOfSupply,
    tdsSection: bill.tdsSection ?? '',
    notes: bill.notes ?? '',
    lines: bill.lines.map((l) => ({
      description: l.description,
      hsnSac: l.hsnSac ?? '',
      accountId: l.accountId,
      projectId: l.projectId ?? '',
      qty: formatQty(l.qty),
      unit: l.unit,
      ratePaise: l.ratePaise ?? null,
      gstBps: String(l.gstBps),
      itcEligible: l.itcEligible,
    })),
  };
}

/** The API body (create, or the full replacement of a draft). */
function billPayload(v: BillFormValues) {
  return {
    partyId: v.partyId,
    billNo: v.billNo.trim(),
    billDate: v.billDate,
    projectId: v.projectId || null,
    placeOfSupply: v.placeOfSupply,
    tdsSection: v.tdsSection || null,
    notes: v.notes.trim() || null,
    lines: v.lines.map((l) => ({
      description: l.description.trim(),
      hsnSac: l.hsnSac.trim() || null,
      accountId: l.accountId,
      projectId: l.projectId || null,
      qty: l.qty.trim(),
      unit: l.unit.trim(),
      ratePaise: l.ratePaise!,
      gstBps: Number(l.gstBps),
      itcEligible: l.itcEligible,
    })),
  };
}

type Errors = Record<string, unknown>;

function lineErrors(l: BillLineValues, headerProjectId: string, accounts: Account[]): Errors | undefined {
  const e: Errors = {};
  const description = l.description.trim();
  if (!description) e.description = fieldError('Enter a description');
  else if (description.length > 300) e.description = fieldError('Keep it under 300 characters');
  if (l.hsnSac.trim() && !/^[0-9]{4,8}$/.test(l.hsnSac.trim())) e.hsnSac = fieldError('HSN/SAC must be 4 to 8 digits');
  const account = accounts.find((a) => a.id === l.accountId);
  if (!account) e.accountId = fieldError('Choose an account');
  else if (needsProject(account) && !l.projectId && !headerProjectId) e.projectId = fieldError(`${account.name} needs a project`);
  if (!validQty(l.qty)) e.qty = fieldError('Enter a quantity above zero, up to 3 decimals');
  const unit = l.unit.trim();
  if (!unit) e.unit = fieldError('Enter the unit');
  else if (unit.length > 20) e.unit = fieldError('Keep the unit to 20 characters');
  const rate = amountError(l.ratePaise);
  if (rate) e.ratePaise = fieldError(rate);
  if (l.gstBps === '') e.gstBps = fieldError('Choose the GST rate');
  return Object.keys(e).length > 0 ? e : undefined;
}

/**
 * Purchase bill entry: supplier, bill number and date, project, place of supply, TDS
 * section and a line grid (description, HSN/SAC, expense or fixed-asset ledger, project,
 * quantity, unit, rate, GST rate, input credit). Totals are worked out live with the same
 * shared maths the server posts. Saves a draft (POST, or PATCH of an existing draft).
 */
export function BillForm({ bill, onSaved, onCancel }: { bill?: BillDetail; onSaved: (b: BillDetail) => void; onCancel?: () => void }) {
  const accounts = useAccounts();
  const parties = useParties();
  const projects = useProjects();
  const settings = useSettings();
  const error = accounts.error ?? parties.error ?? projects.error ?? settings.error;
  if (error) return <ErrorBanner error={error} />;
  if (!accounts.data || !parties.data || !projects.data || !settings.data) return <p>Loading…</p>;
  return (
    <BillFormInner
      bill={bill}
      accounts={accounts.data}
      parties={parties.data}
      projects={projects.data}
      settings={docSettings(settings.data)}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function BillFormInner({
  bill,
  accounts,
  parties,
  projects,
  settings,
  onSaved,
  onCancel,
}: {
  bill?: BillDetail;
  accounts: Account[];
  parties: Party[];
  projects: Project[];
  settings: DocSettings;
  onSaved: (b: BillDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const suppliers = parties.filter((p) => (p.type === 'vendor' || p.type === 'contractor') && (p.active || p.id === bill?.partyId));
  const lineAccounts = billLineAccounts(accounts);
  const tdsChoices = TDS_SECTIONS.filter((t) => typeof settings.tdsSections[t] === 'number');

  const resolver = useMemo(
    () =>
      resolverFrom<BillFormValues>((v) => {
        const e: Errors = {};
        if (!v.partyId) e.partyId = fieldError('Choose the supplier');
        const billNo = v.billNo.trim();
        if (!billNo) e.billNo = fieldError('Enter the bill number');
        else if (billNo.length > 50) e.billNo = fieldError('Keep the bill number to 50 characters');
        else if (!normalizeBillNo(billNo)) e.billNo = fieldError('The bill number needs a letter or digit');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v.billDate)) e.billDate = fieldError('Choose the bill date');
        if (!/^[0-9]{2}$/.test(v.placeOfSupply)) e.placeOfSupply = fieldError('Choose the place of supply');
        if (v.notes.trim().length > 500) e.notes = fieldError('Keep the notes under 500 characters');
        const rows = v.lines.map((l) => lineErrors(l, v.projectId, accounts));
        if (rows.some(Boolean)) e.lines = rows;
        const party = parties.find((p) => p.id === v.partyId);
        const { totals } = billFormAmounts(v, { interState: billInterState(party, settings.companyState), tdsSections: settings.tdsSections });
        if (totals.payablePaise < 0) e.tdsSection = fieldError('The TDS is more than the bill total');
        return e as FieldErrors<BillFormValues>;
      }),
    [accounts, parties, settings],
  );

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<BillFormValues>({ resolver, defaultValues: initialValues(bill, settings) });
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const values = useWatch({ control }) as BillFormValues;
  const lines = values.lines ?? [];
  const party = parties.find((p) => p.id === values.partyId);
  const interState = billInterState(party, settings.companyState);
  const amounts = billFormAmounts({ lines, tdsSection: values.tdsSection ?? '' }, { interState, tdsSections: settings.tdsSections });
  const stateMissing = !!party && !party.stateCode && lines.some((l) => Number(l.gstBps) > 0);

  const save = useMutation({
    mutationFn: (body: ReturnType<typeof billPayload>) =>
      bill
        ? api<BillDetail>(`/api/purchase-bills/${bill.id}`, { method: 'PATCH', body })
        : api<BillDetail>('/api/purchase-bills', { method: 'POST', body }),
    onSuccess: async (saved) => {
      qc.setQueryData(billKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: BILL_LISTS_KEY });
      onSaved(saved);
    },
  });
  const fieldCode = save.error instanceof ApiError ? FIELD_OF_CODE[save.error.code] : undefined;
  useEffect(() => {
    if (fieldCode && save.error instanceof ApiError) setError(fieldCode, { type: 'server', message: save.error.message });
  }, [fieldCode, save.error, setError]);

  const onSubmit = handleSubmit((v) => save.mutate(billPayload(v)));

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      <ErrorBanner error={fieldCode ? null : save.error} setError={setError} />

      <div className="grid gap-4 md:grid-cols-2">
        <FormField
          label="Supplier"
          error={errors.partyId?.message}
          hint={party ? `${party.gstin ? `GSTIN ${party.gstin}` : 'No GSTIN'} · ${party.stateCode ? `State ${stateLabel(party.stateCode)}` : 'State not set'}` : undefined}
        >
          <select className={inputClass} aria-invalid={!!errors.partyId} {...register('partyId')}>
            <option value="">Choose a vendor or contractor</option>
            {(['vendor', 'contractor'] as const).map((type) => (
              <optgroup key={type} label={type === 'vendor' ? 'Vendors' : 'Contractors'}>
                {suppliers
                  .filter((p) => p.type === type)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </FormField>
        <FormField label="Bill number" error={errors.billNo?.message}>
          <input className={inputClass} aria-invalid={!!errors.billNo} {...register('billNo')} />
        </FormField>
        <FormField label="Bill date" error={errors.billDate?.message}>
          <input type="date" className={inputClass} aria-invalid={!!errors.billDate} {...register('billDate')} />
        </FormField>
        <FormField label="Project" error={errors.projectId?.message} hint="Lines can name another project">
          <select className={inputClass} {...register('projectId')}>
            <ProjectOptions projects={projects} />
          </select>
        </FormField>
        <FormField label="Place of supply" error={errors.placeOfSupply?.message}>
          <select className={inputClass} aria-invalid={!!errors.placeOfSupply} {...register('placeOfSupply')}>
            <StateOptions />
          </select>
        </FormField>
        <FormField label="TDS section" error={errors.tdsSection?.message}>
          <select className={inputClass} aria-invalid={!!errors.tdsSection} {...register('tdsSection')}>
            <option value="">No TDS</option>
            {tdsChoices.map((t: TdsSection) => (
              <option key={t} value={t}>
                {t} ({bpsLabel(settings.tdsSections[t]!)})
              </option>
            ))}
          </select>
        </FormField>
      </div>

      {stateMissing && (
        <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-amber-950">
          {party!.name} has no state or GSTIN, so the GST split cannot be worked out. Set it in Masters, or use 0% GST.
        </div>
      )}

      <fieldset className="space-y-3">
        <legend className="mb-2 text-lg font-bold">Lines</legend>
        {fields.map((f, i) => {
          const n = i + 1;
          const e = errors.lines?.[i];
          const tax = amounts.lines[i];
          return (
            <fieldset key={f.id} className="grid gap-2 rounded-lg border border-slate-300 p-3 md:grid-cols-6">
              <legend className="px-1 text-sm font-medium">Line {n}</legend>
              <div className="md:col-span-3">
                <FormField label="Description" error={e?.description?.message}>
                  <input className={inputClass} aria-label={`Line ${n} description`} aria-invalid={!!e?.description} {...register(`lines.${i}.description`)} />
                </FormField>
              </div>
              <FormField label="HSN/SAC" error={e?.hsnSac?.message}>
                <input className={inputClass} inputMode="numeric" aria-label={`Line ${n} HSN/SAC`} aria-invalid={!!e?.hsnSac} {...register(`lines.${i}.hsnSac`)} />
              </FormField>
              <div className="md:col-span-2">
                <FormField label="Account" error={e?.accountId?.message}>
                  <select className={inputClass} aria-label={`Line ${n} account`} aria-invalid={!!e?.accountId} {...register(`lines.${i}.accountId`)}>
                    <option value="">Choose an account</option>
                    {lineAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {accountLabel(a)}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
              <div className="md:col-span-2">
                <FormField label="Project" error={e?.projectId?.message}>
                  <select className={inputClass} aria-label={`Line ${n} project`} aria-invalid={!!e?.projectId} {...register(`lines.${i}.projectId`)}>
                    <option value="">Same as the bill</option>
                    {projects
                      .filter((p) => p.status === 'active')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code} {p.name}
                        </option>
                      ))}
                  </select>
                </FormField>
              </div>
              <FormField label="Quantity" error={e?.qty?.message}>
                <input className={inputClass} inputMode="decimal" aria-label={`Line ${n} quantity`} aria-invalid={!!e?.qty} {...register(`lines.${i}.qty`)} />
              </FormField>
              <FormField label="Unit" error={e?.unit?.message}>
                <input className={inputClass} aria-label={`Line ${n} unit`} aria-invalid={!!e?.unit} {...register(`lines.${i}.unit`)} />
              </FormField>
              <div className="md:col-span-2">
                <FormField label="Rate" error={e?.ratePaise?.message}>
                  <Controller
                    control={control}
                    name={`lines.${i}.ratePaise`}
                    render={({ field }) => (
                      <MoneyInput aria-label={`Line ${n} rate`} invalid={!!e?.ratePaise} value={field.value} onChange={field.onChange} />
                    )}
                  />
                </FormField>
              </div>
              <FormField label="GST rate" error={e?.gstBps?.message}>
                <select className={inputClass} aria-label={`Line ${n} GST rate`} aria-invalid={!!e?.gstBps} {...register(`lines.${i}.gstBps`)}>
                  {settings.gstRates.map((r) => (
                    <option key={r} value={String(r)}>
                      {bpsLabel(r)}
                    </option>
                  ))}
                </select>
              </FormField>
              <label className="flex min-h-11 items-center gap-2 self-end">
                <input type="checkbox" className="h-5 w-5" aria-label={`Line ${n} ITC eligible`} {...register(`lines.${i}.itcEligible`)} />
                <span>ITC eligible</span>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-6">
                <span className="text-sm tabular-nums text-slate-700">
                  Taxable {formatINR(tax?.taxablePaise ?? 0)} + GST {formatINR((tax?.cgstPaise ?? 0) + (tax?.sgstPaise ?? 0) + (tax?.igstPaise ?? 0))}
                </span>
                <button type="button" className={btnSmall} disabled={fields.length <= 1} onClick={() => remove(i)} aria-label={`Remove line ${n}`}>
                  Remove
                </button>
              </div>
            </fieldset>
          );
        })}
        <button type="button" className={btnSecondary} onClick={() => append(blankLine(settings.gstRates))}>
          Add line
        </button>
      </fieldset>

      <FormField label="Notes" error={errors.notes?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.notes} {...register('notes')} />
      </FormField>

      <BillTotals totals={amounts.totals} interState={interState} tdsSection={values.tdsSection || null} tdsBps={values.tdsSection ? settings.tdsSections[values.tdsSection] : undefined} live />

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save draft'}
        </button>
        {onCancel && (
          <button type="button" className={btnSecondary} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
