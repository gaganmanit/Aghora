import { DEFAULT_SAC, formatINR, salesInvoiceAmounts } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { api } from '../../api';
import { Plus, Trash2 } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Card, Field as FormField, IconButton, Input, LoadingState, Select, StickyBar, Textarea } from '../../components/ui';
import { bpsLabel, docSettings, projectLabel, useParties, useProjects, useSettings, type DocSettings } from '../../masterData';
import { StateOptions, stateLabel } from '../../states';
import { todayIst } from '../../workflow';
import type { Party, Project } from '../masters/types';
import { amountError, fieldError, resolverFrom } from '../vouchers/useSaveVoucher';
import { MilestoneInput, QualityGateCallout } from '../quality/MilestoneField';
import { InvoiceTotals } from './InvoiceTotals';
import { INVOICE_LISTS_KEY, invoiceKey, type InvoiceDetail } from './types';

interface InvoiceLineValues {
  description: string;
  sac: string;
  taxablePaise: number | null;
  /** Select value: basis points as a string. */
  gstBps: string;
}

export interface InvoiceFormValues {
  partyId: string;
  projectId: string;
  invoiceDate: string;
  placeOfSupply: string;
  /** Billing milestone (e.g. "Plinth"); approval waits while quality holds it. */
  milestone: string;
  notes: string;
  lines: InvoiceLineValues[];
}

const defaultGst = (rates: number[]) => String(rates.includes(1800) ? 1800 : (rates[0] ?? 0));
const blankLine = (rates: number[]): InvoiceLineValues => ({ description: '', sac: DEFAULT_SAC, taxablePaise: null, gstBps: defaultGst(rates) });

/**
 * Live amounts with the shared maths the server posts (`salesInvoiceAmounts`); a line whose
 * taxable value is not valid yet counts as zero. Inter-state = place of supply ≠ company state.
 */
export function invoiceFormAmounts(lines: InvoiceLineValues[], interState: boolean) {
  return salesInvoiceAmounts(
    lines.map((l) => {
      const t = l.taxablePaise;
      const ok = t != null && Number.isSafeInteger(t) && t > 0 && l.gstBps !== '';
      return ok ? { taxablePaise: t, gstBps: Number(l.gstBps) } : { taxablePaise: 0, gstBps: 0 };
    }),
    { interState },
  );
}

function initialValues(invoice: InvoiceDetail | undefined, s: DocSettings): InvoiceFormValues {
  if (!invoice) {
    return { partyId: '', projectId: '', invoiceDate: todayIst(), placeOfSupply: s.companyState, milestone: '', notes: '', lines: [blankLine(s.gstRates)] };
  }
  return {
    partyId: invoice.partyId,
    projectId: invoice.projectId,
    invoiceDate: invoice.invoiceDate,
    placeOfSupply: invoice.placeOfSupply,
    milestone: invoice.milestone ?? '',
    notes: invoice.notes ?? '',
    lines: invoice.lines.map((l) => ({ description: l.description, sac: l.sac, taxablePaise: l.taxablePaise ?? null, gstBps: String(l.gstBps) })),
  };
}

function invoicePayload(v: InvoiceFormValues) {
  return {
    partyId: v.partyId,
    projectId: v.projectId,
    invoiceDate: v.invoiceDate,
    placeOfSupply: v.placeOfSupply,
    milestone: v.milestone.trim() || null,
    notes: v.notes.trim() || null,
    lines: v.lines.map((l) => ({ description: l.description.trim(), sac: l.sac.trim(), taxablePaise: l.taxablePaise!, gstBps: Number(l.gstBps) })),
  };
}

function validate(v: InvoiceFormValues): FieldErrors<InvoiceFormValues> {
  const e: Record<string, unknown> = {};
  if (!v.partyId) e.partyId = fieldError('Choose the client');
  if (!v.projectId) e.projectId = fieldError('Choose the project');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.invoiceDate)) e.invoiceDate = fieldError('Choose the invoice date');
  if (!/^[0-9]{2}$/.test(v.placeOfSupply)) e.placeOfSupply = fieldError('Choose the place of supply');
  if (v.milestone.trim().length > 100) e.milestone = fieldError('Keep the milestone under 100 characters');
  if (v.notes.trim().length > 500) e.notes = fieldError('Keep the notes under 500 characters');
  const rows = v.lines.map((l) => {
    const r: Record<string, unknown> = {};
    const d = l.description.trim();
    if (!d) r.description = fieldError('Enter a description');
    else if (d.length > 300) r.description = fieldError('Keep it under 300 characters');
    if (!/^[0-9]{4,8}$/.test(l.sac.trim())) r.sac = fieldError('SAC must be 4 to 8 digits');
    const t = amountError(l.taxablePaise);
    if (t) r.taxablePaise = fieldError(t);
    if (l.gstBps === '') r.gstBps = fieldError('Choose the GST rate');
    return Object.keys(r).length > 0 ? r : undefined;
  });
  if (rows.some(Boolean)) e.lines = rows;
  return e as FieldErrors<InvoiceFormValues>;
}

/**
 * Sales (tax) invoice entry: client, project, date, place of supply and lines (description,
 * SAC, taxable value, GST rate), with live totals from the shared maths. Saves a draft.
 */
export function InvoiceForm({ invoice, onSaved, onCancel }: { invoice?: InvoiceDetail; onSaved: (i: InvoiceDetail) => void; onCancel?: () => void }) {
  const parties = useParties();
  const projects = useProjects();
  const settings = useSettings();
  const error = parties.error ?? projects.error ?? settings.error;
  if (error) return <ErrorBanner error={error} />;
  if (!parties.data || !projects.data || !settings.data) return <LoadingState />;
  return (
    <InvoiceFormInner
      invoice={invoice}
      parties={parties.data}
      projects={projects.data}
      settings={docSettings(settings.data)}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function InvoiceFormInner({
  invoice,
  parties,
  projects,
  settings,
  onSaved,
  onCancel,
}: {
  invoice?: InvoiceDetail;
  parties: Party[];
  projects: Project[];
  settings: DocSettings;
  onSaved: (i: InvoiceDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const clients = parties.filter((p) => p.type === 'client' && (p.active || p.id === invoice?.partyId));
  const projectChoices = projects.filter((p) => p.status === 'active' || p.id === invoice?.projectId);
  const resolver = useMemo(() => resolverFrom<InvoiceFormValues>(validate), []);
  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    formState: { errors, dirtyFields },
  } = useForm<InvoiceFormValues>({ resolver, defaultValues: initialValues(invoice, settings) });
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  const values = useWatch({ control }) as InvoiceFormValues;
  const lines = values.lines ?? [];
  const interState = values.placeOfSupply !== settings.companyState;
  const amounts = invoiceFormAmounts(lines, interState);
  const client = parties.find((p) => p.id === values.partyId);

  // Construction services: the place of supply is where the property is, so choosing a
  // project sets it to the project's state (company state when it has none), until the
  // user picks one themselves.
  const projectField = register('projectId');
  const onProjectChange: typeof projectField.onChange = (e) => {
    const stateCode = projects.find((p) => p.id === e.target.value)?.stateCode;
    if (!dirtyFields.placeOfSupply) setValue('placeOfSupply', stateCode || settings.companyState);
    return projectField.onChange(e);
  };

  const save = useMutation({
    mutationFn: (body: ReturnType<typeof invoicePayload>) =>
      invoice
        ? api<InvoiceDetail>(`/api/sales-invoices/${invoice.id}`, { method: 'PATCH', body })
        : api<InvoiceDetail>('/api/sales-invoices', { method: 'POST', body }),
    onSuccess: async (saved) => {
      qc.setQueryData(invoiceKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: INVOICE_LISTS_KEY });
      onSaved(saved);
    },
  });

  const COLS = 'md:grid-cols-[1.75rem_minmax(0,1fr)_6.5rem_10rem_6.5rem_7.5rem_8.5rem_2.25rem]';
  return (
    <form onSubmit={handleSubmit((v) => save.mutate(invoicePayload(v)))} noValidate className="space-y-5">
      <ErrorBanner error={save.error} setError={setError} />
      <Card title="Invoice details" description="Who is billed, for which project, and where the work is.">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Client"
            error={errors.partyId?.message}
            hint={client ? `${client.gstin ? `GSTIN ${client.gstin}` : 'No GSTIN (unregistered)'}${client.stateCode ? ` · ${stateLabel(client.stateCode)}` : ''}` : undefined}
          >
            <Select aria-invalid={!!errors.partyId} {...register('partyId')}>
              <option value="">Choose a client</option>
              {clients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Project" error={errors.projectId?.message}>
            <Select aria-invalid={!!errors.projectId} {...projectField} onChange={onProjectChange}>
              <option value="">Choose a project</option>
              {projectChoices.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Invoice date" error={errors.invoiceDate?.message}>
            <Input type="date" aria-invalid={!!errors.invoiceDate} {...register('invoiceDate')} />
          </FormField>
          <FormField
            label="Place of supply"
            error={errors.placeOfSupply?.message}
            hint={interState ? 'Outside the company state: IGST' : 'Within the company state: CGST + SGST'}
          >
            <Select aria-invalid={!!errors.placeOfSupply} {...register('placeOfSupply')}>
              <StateOptions />
            </Select>
          </FormField>
          <FormField label="Billing milestone" error={errors.milestone?.message} hint="The stage this bill is for. It cannot be approved while a failed quality check holds it.">
            <MilestoneInput projectId={values.projectId ?? ''} aria-invalid={!!errors.milestone} {...register('milestone')} />
          </FormField>
        </div>
        <QualityGateCallout projectId={values.projectId} milestone={values.milestone} className="mt-4" />
      </Card>

      <Card flush title={<span id="inv-lines-h">Items</span>} description={`${fields.length} ${fields.length === 1 ? 'line' : 'lines'} · construction services`} aria-labelledby="inv-lines-h">
        <fieldset className="min-w-0">
          <legend className="sr-only">Lines</legend>
          <div
            aria-hidden="true"
            className={`hidden gap-3 border-b border-slate-200 bg-slate-50 px-5 py-2 text-xs font-medium tracking-wide text-slate-500 uppercase md:grid ${COLS}`}
          >
            <span>#</span>
            <span>Description</span>
            <span>SAC</span>
            <span className="text-right">Taxable value</span>
            <span>GST rate</span>
            <span className="text-right">GST</span>
            <span className="text-right">Amount</span>
            <span />
          </div>
          <ol className="divide-y divide-slate-200 md:divide-slate-100">
            {fields.map((f, i) => {
              const n = i + 1;
              const e = errors.lines?.[i];
              const tax = amounts.lines[i];
              const gst = (tax?.cgstPaise ?? 0) + (tax?.sgstPaise ?? 0) + (tax?.igstPaise ?? 0);
              const lineLabel = 'mb-1 block text-label font-medium text-slate-500 md:sr-only';
              return (
                <li key={f.id} className="px-4 py-4 md:px-5 md:py-2.5">
                  <fieldset className={`grid grid-cols-2 gap-3 md:items-start ${COLS}`}>
                    <legend className="sr-only">Line {n}</legend>
                    <div className="col-span-2 flex items-center justify-between md:col-span-1 md:block md:pt-2">
                      <span className="text-xs font-semibold text-slate-500 tabular-nums md:text-sm md:font-normal md:text-slate-400">
                        <span className="md:hidden">Line </span>
                        {n}
                      </span>
                      <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="md:hidden" disabled={fields.length <= 1} onClick={() => remove(i)} />
                    </div>
                    <FormFieldInline label="Description" labelClass={lineLabel} error={e?.description?.message} className="col-span-2 md:col-span-1">
                      <Input placeholder="e.g. Running bill 2: slab casting, 2nd floor" aria-label={`Line ${n} description`} aria-invalid={!!e?.description} {...register(`lines.${i}.description`)} />
                    </FormFieldInline>
                    <FormFieldInline label="SAC" labelClass={lineLabel} error={e?.sac?.message}>
                      <Input inputMode="numeric" aria-label={`Line ${n} SAC`} aria-invalid={!!e?.sac} {...register(`lines.${i}.sac`)} />
                    </FormFieldInline>
                    <FormFieldInline label="Taxable value" labelClass={lineLabel} error={e?.taxablePaise?.message}>
                      <Controller
                        control={control}
                        name={`lines.${i}.taxablePaise`}
                        render={({ field }) => (
                          <MoneyInput align="right" aria-label={`Line ${n} taxable value`} invalid={!!e?.taxablePaise} value={field.value} onChange={field.onChange} />
                        )}
                      />
                    </FormFieldInline>
                    <FormFieldInline label="GST rate" labelClass={lineLabel} error={e?.gstBps?.message}>
                      <Select aria-label={`Line ${n} GST rate`} aria-invalid={!!e?.gstBps} {...register(`lines.${i}.gstBps`)}>
                        {settings.gstRates.map((r) => (
                          <option key={r} value={String(r)}>
                            {bpsLabel(r)}
                          </option>
                        ))}
                      </Select>
                    </FormFieldInline>
                    <p className="flex items-center justify-between text-sm tabular-nums md:block md:pt-2 md:text-right">
                      <span className="text-label text-slate-500 md:sr-only">GST </span>
                      <span className="text-slate-700">{formatINR(gst)}</span>
                    </p>
                    <p className="flex items-center justify-between text-sm tabular-nums md:block md:pt-2 md:text-right">
                      <span className="text-label text-slate-500 md:sr-only">Amount </span>
                      <span className="font-semibold text-slate-900">{formatINR((tax?.taxablePaise ?? 0) + gst)}</span>
                    </p>
                    <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="hidden md:inline-flex" disabled={fields.length <= 1} onClick={() => remove(i)} />
                  </fieldset>
                </li>
              );
            })}
          </ol>
          <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
            <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => append(blankLine(settings.gstRates))}>
              Add line
            </Button>
          </div>
        </fieldset>
      </Card>

      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-start">
        <Card title="Notes" description="Printed on the invoice (optional).">
          <Textarea rows={3} aria-label="Notes" aria-invalid={!!errors.notes} {...register('notes')} />
          {errors.notes?.message && (
            <span role="alert" className="mt-1.5 block text-label font-medium text-red-700">
              {errors.notes.message}
            </span>
          )}
        </Card>
        <InvoiceTotals className="md:max-w-none" totals={amounts.totals} interState={interState} live />
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto text-sm text-slate-500">
            <span className="hidden sm:inline">Invoice total </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amounts.totals.totalPaise)}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

/** A lines-table cell: its label is visible on phones only (the column header names it on wider screens). */
function FormFieldInline({ label, labelClass, error, className, children }: { label: string; labelClass: string; error?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <label className="block">
        <span className={labelClass}>{label}</span>
        {children}
      </label>
      {error && (
        <span role="alert" className="mt-1 block text-label font-medium text-red-700">
          {error}
        </span>
      )}
    </div>
  );
}
