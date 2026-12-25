import { formatINR, lateBillYearNote, normalizeBillNo, TDS_SECTION_LABEL, TDS_SECTIONS, TDS_SECTIONS_CA_TO_CONFIRM, TDS_2025_NOTE, type TdsSection, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { api, ApiError } from '../../api';
import { Plus, Trash2 } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, Field as FormField, formatDate, IconButton, Input, LoadingState, Select, StickyBar, Textarea } from '../../components/ui';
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
import type { PoBillable, PoSummary } from '../purchase/types';
import { SetPartyStateButton } from '../masters/PartyQuickEdit';

/** The ledger a purchase-order line posts to: goods received at site, not yet billed (the API's rule). */
const GRNI_CODE = '2170';

/** API error codes shown on a field instead of the banner. */
const FIELD_OF_CODE: Record<string, keyof BillFormValues> = {
  DUPLICATE_BILL_NO: 'billNo',
  PARTY_STATE_REQUIRED: 'partyId',
  TDS_EXCEEDS_PAYABLE: 'tdsSection',
  OPEN_GRNS_UNBILLED: 'openGrnNote',
};

/** A vendor's goods received on a project and not yet billed, per order (GET /api/purchase-bills/open-grns). */
interface OpenGrn {
  purchaseOrderId: string;
  poNo: string | null;
  projectId: string;
  valuePaise: number;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 2026-12-20 → December 2026. */
const monthName = (date: string) => `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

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
  poLineId: null,
});

function initialValues(bill: BillDetail | undefined, s: DocSettings): BillFormValues {
  if (!bill) {
    return {
      purchaseOrderId: '',
      partyId: '',
      billNo: '',
      billDate: todayIst(),
      postingDate: '',
      projectId: '',
      placeOfSupply: s.companyState,
      tdsSection: '',
      notes: '',
      openGrnNote: '',
      lines: [blankLine(s.gstRates)],
    };
  }
  return {
    purchaseOrderId: bill.purchaseOrderId ?? '',
    partyId: bill.partyId,
    billNo: bill.billNo,
    billDate: bill.billDate,
    postingDate: bill.postingDate && bill.postingDate !== bill.billDate ? bill.postingDate : '',
    projectId: bill.projectId ?? '',
    placeOfSupply: bill.placeOfSupply,
    tdsSection: bill.tdsSection ?? '',
    notes: bill.notes ?? '',
    openGrnNote: bill.openGrnNote ?? '',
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
      poLineId: l.poLineId ?? null,
    })),
  };
}

/** The API body (create, or the full replacement of a draft). */
function billPayload(v: BillFormValues) {
  return {
    purchaseOrderId: v.purchaseOrderId || null,
    partyId: v.partyId,
    billNo: v.billNo.trim(),
    billDate: v.billDate,
    ...(v.postingDate && v.postingDate !== v.billDate ? { postingDate: v.postingDate } : {}),
    projectId: v.projectId || null,
    placeOfSupply: v.placeOfSupply,
    tdsSection: v.tdsSection || null,
    notes: v.notes.trim() || null,
    openGrnNote: v.openGrnNote.trim() || null,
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
      poLineId: l.poLineId || null,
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
export function BillForm({ bill, poId, onSaved, onCancel }: { bill?: BillDetail; poId?: string; onSaved: (b: BillDetail) => void; onCancel?: () => void }) {
  const accounts = useAccounts();
  const parties = useParties();
  const projects = useProjects();
  const settings = useSettings();
  const error = accounts.error ?? parties.error ?? projects.error ?? settings.error;
  if (error) return <ErrorBanner error={error} />;
  if (!accounts.data || !parties.data || !projects.data || !settings.data) return <LoadingState />;
  return (
    <BillFormInner
      bill={bill}
      startPoId={bill ? undefined : poId}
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
  startPoId,
  accounts,
  parties,
  projects,
  settings,
  onSaved,
  onCancel,
}: {
  bill?: BillDetail;
  /** Pass 9, 1.6: opened from an order or a delivery; the order's supplier, project and open lines fill in. */
  startPoId?: string;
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
        else if (v.postingDate && v.postingDate < v.billDate) e.postingDate = fieldError('Post on the bill date or a later day');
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
    setValue,
    getValues,
    formState: { errors },
  } = useForm<BillFormValues>({ resolver, defaultValues: initialValues(bill, settings) });
  const { fields, append, remove, replace } = useFieldArray({ control, name: 'lines' });
  const values = useWatch({ control }) as BillFormValues;
  const grni = accounts.find((a) => a.systemKey === GRNI_CODE);

  // Against a purchase order: the vendor's issued orders, and what each line has received but not billed.
  const isVendor = parties.find((p) => p.id === values.partyId)?.type === 'vendor';
  const orders = useQuery({
    queryKey: ['docs', 'purchase_order', { vendorId: values.partyId }],
    queryFn: () => api<PoSummary[]>(`/api/purchase-orders?vendorId=${values.partyId}&status=posted`),
    enabled: !!values.partyId && isVendor,
  });
  const billable = useQuery({
    queryKey: ['po-billable', values.purchaseOrderId, bill?.id ?? ''],
    queryFn: () => api<PoBillable>(`/api/purchase-orders/${values.purchaseOrderId}/billable${bill ? `?excludeBillId=${bill.id}` : ''}`),
    enabled: !!values.purchaseOrderId,
    refetchOnWindowFocus: 'always',
  });
  const billableLine = (id: string | null | undefined) => (id ? billable.data?.lines.find((l) => l.poLineId === id) : undefined);
  const [poNotice, setPoNotice] = useState<string | null>(null);
  const pickOrder = async (poId: string) => {
    setValue('purchaseOrderId', poId);
    setPoNotice(null);
    const manualLines = () => getValues('lines').filter(l => !l.poLineId && (l.description.trim() || l.hsnSac.trim() || l.accountId || l.projectId || l.qty.trim() || l.unit.trim() || l.ratePaise !== null || !l.itcEligible || l.gstBps !== defaultGst(settings.gstRates)));
    const others = manualLines();
    if (!poId) {
      replace(others.length ? others : [blankLine(settings.gstRates)]);
      return;
    }
    try {
    const b = await qc.fetchQuery({
      queryKey: ['po-billable', poId, bill?.id ?? ''],
      queryFn: () => api<PoBillable>(`/api/purchase-orders/${poId}/billable${bill ? `?excludeBillId=${bill.id}` : ''}`),
    });
    if (getValues('purchaseOrderId') !== poId) return;
    if (b.purchaseOrderId !== poId) throw new Error(RECOVERY.unexpectedReply('purchase order'));
    const previousProject = getValues('projectId');
    const retained = manualLines().map(line => ({ ...line, projectId: line.projectId || previousProject }));
    const open = b.lines.filter((l) => Number(l.billableQty) > 0);
    const po = orders.data?.find((o) => o.id === poId);
    setValue('projectId', b.projectId);
    if (po) setValue('placeOfSupply', po.placeOfSupply);
    replace([
      ...open.map((l) => ({
        description: l.description,
        hsnSac: l.hsnSac ?? '',
        accountId: grni?.id ?? '',
        projectId: '',
        qty: formatQty(l.billableQty),
        unit: l.unit,
        ratePaise: l.ratePaise,
        gstBps: String(l.gstBps),
        itcEligible: true,
        poLineId: l.poLineId,
      })),
      ...retained,
    ]);
    setPoNotice(
      open.length
        ? `${open.length} ${open.length === 1 ? 'line' : 'lines'} filled with what was received and not yet billed, at the order rates. Change quantity or rate to match the supplier's bill.`
        : 'Nothing received on this order is left to bill.',
    );
    } catch {
      if (getValues('purchaseOrderId') === poId) setPoNotice('Order could not be checked. Your existing lines and project are kept.');
    }
  };
  // Pass 9, 1.6: opened from the order or delivery page, the bill starts against that order.
  const started = useRef(false);
  useEffect(() => {
    if (!startPoId || started.current) return;
    started.current = true;
    void (async () => {
      try {
        const b = await qc.fetchQuery({ queryKey: ['po-billable', startPoId, ''], queryFn: () => api<PoBillable>(`/api/purchase-orders/${startPoId}/billable`) });
        if (getValues('partyId') || getValues('purchaseOrderId')) return;
        setValue('partyId', b.vendorId);
        await pickOrder(startPoId);
      } catch {
        setPoNotice('Order could not be checked. Choose the supplier and the order.');
      }
    })();
    // Runs once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startPoId]);
  // The order list loads after the supplier is set; take the order's place of supply from it once.
  const placed = useRef(false);
  useEffect(() => {
    if (!startPoId || placed.current || values.purchaseOrderId !== startPoId) return;
    const po = orders.data?.find((o) => o.id === startPoId);
    if (!po) return;
    placed.current = true;
    setValue('placeOfSupply', po.placeOfSupply);
  }, [startPoId, orders.data, values.purchaseOrderId, setValue]);
  // Deliveries of this vendor on the bill's project that no bill has cleared yet: billing the
  // same material to an expense ledger instead would charge it twice.
  const openGrns = useQuery({
    queryKey: ['open-grns', values.partyId, values.projectId, bill?.id ?? ''],
    queryFn: () => api<OpenGrn[]>(`/api/purchase-bills/open-grns?partyId=${values.partyId}&projectId=${values.projectId}${bill ? `&excludeBillId=${bill.id}` : ''}`),
    enabled: !!values.partyId && !!values.projectId && isVendor && !values.purchaseOrderId,
  });
  const unbilled = values.purchaseOrderId ? [] : (openGrns.data ?? []);
  const lines = values.lines ?? [];
  const orderProject = !billable.error && billable.data?.purchaseOrderId === values.purchaseOrderId ? billable.data.projectId : undefined;
  const orderChecked = !!orderProject && !billable.isFetching;
  const projectLabel = (id: string | null | undefined) => { const project = projects.find(p => p.id === id); return project ? `${project.code} ${project.name}` : id || 'No project'; };
  const headerConflict = !!orderProject && values.projectId !== orderProject;
  const rowConflict = (line: BillLineValues) => !!line.poLineId && !!orderProject && (line.projectId || values.projectId) !== orderProject;
  const projectBlocked = !!values.purchaseOrderId && (!orderChecked || headerConflict || lines.some(rowConflict));
  const useOrderProjectForBill = () => {
    if (!orderChecked || !orderProject) return;
    const previous = getValues('projectId');
    // Keep unlinked rows at their existing effective site when the shared header changes.
    getValues('lines').forEach((line, index) => {
      if (!line.poLineId && !line.projectId && previous) setValue(`lines.${index}.projectId`, previous, { shouldDirty: true });
    });
    setValue('projectId', orderProject, { shouldDirty: true, shouldValidate: true });
  };
  const party = parties.find((p) => p.id === values.partyId);
  const interState = billInterState(party, settings.companyState);
  const amounts = billFormAmounts({ lines, tdsSection: values.tdsSection ?? '' }, { interState, tdsSections: settings.tdsSections });
  const stateMissing = !!party && !party.stateCode && lines.some((l) => Number(l.gstBps) > 0);

  // Pass 10, 1.1: a bill dated in a locked month is posted on the first open day.
  const billDateOk = /^\d{4}-\d{2}-\d{2}$/.test(values.billDate ?? '');
  const firstOpen = useQuery({
    queryKey: ['first-open', values.billDate],
    queryFn: () => api<{ date: string }>(`/api/periods/first-open?date=${values.billDate}`),
    enabled: billDateOk,
    staleTime: 60_000,
  });
  useEffect(() => {
    const open = firstOpen.data?.date;
    const current = getValues('postingDate');
    if (!open || !billDateOk) return;
    if (open !== values.billDate && (!current || current < open)) setValue('postingDate', open);
    else if (open === values.billDate && current && current <= values.billDate) setValue('postingDate', '');
  }, [firstOpen.data, values.billDate, billDateOk, getValues, setValue]);
  const postingDate = values.postingDate && values.postingDate !== values.billDate ? values.postingDate : '';
  const lockedMonth = firstOpen.data && firstOpen.data.date !== values.billDate ? monthName(values.billDate) : null;

  const save = useMutation({
    mutationFn: (body: ReturnType<typeof billPayload>) =>
      bill
        ? api<BillDetail>(`/api/purchase-bills/${bill.id}`, { method: 'PATCH', body: { postingDate: null, ...body } })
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

  const onSubmit = handleSubmit((v) => { if (!projectBlocked) save.mutate(billPayload(v)); });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      <ErrorBanner error={fieldCode ? null : save.error} setError={setError} />
      <input type="hidden" {...register('purchaseOrderId')} />

      <Card title="Bill details" description="As printed on the supplier's bill.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <FormField
            label="Supplier"
            className="sm:col-span-2 lg:col-span-1"
            error={errors.partyId?.message}
            hint={party ? `${party.gstin ? `GSTIN ${party.gstin}` : 'No GSTIN'} · ${party.stateCode ? `State ${stateLabel(party.stateCode)}` : 'State not set'}` : undefined}
          >
            <Select
              aria-invalid={!!errors.partyId}
              {...register('partyId', {
                onChange: () => {
                  if (getValues('purchaseOrderId')) void pickOrder('');
                },
              })}
            >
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
            </Select>
          </FormField>
          {isVendor && (
            <FormField
              label="Against purchase order"
              className="sm:col-span-2 lg:col-span-1"
              hint={values.purchaseOrderId ? 'Matched with the order and the deliveries' : (orders.data?.length ?? 0) > 0 ? 'Fills the lines from what was received' : 'No issued orders for this vendor'}
            >
              <Select value={values.purchaseOrderId} disabled={!orders.data?.length && !values.purchaseOrderId} onChange={(e) => void pickOrder(e.target.value)}>
                <option value="">Not against an order</option>
                {(orders.data ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.docNo} · {o.projectCode} · {formatINR(o.totalPaise ?? 0)}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          <FormField label="Bill number" error={errors.billNo?.message}>
            <Input placeholder="e.g. SCT/2611/0458" aria-invalid={!!errors.billNo} {...register('billNo')} />
          </FormField>
          <FormField label="Bill date" error={errors.billDate?.message}>
            <Input type="date" aria-invalid={!!errors.billDate} {...register('billDate')} />
          </FormField>
          {postingDate && (
            <div>
              <FormField label="Posting date" error={errors.postingDate?.message} hint={`Bill date ${formatDate(values.billDate)} · posted ${formatDate(postingDate)}`}>
                <Input type="date" aria-invalid={!!errors.postingDate} {...register('postingDate')} />
              </FormField>
              <p className="mt-1 text-xs text-amber-800">
                {lockedMonth ? `${lockedMonth} is locked. ` : ''}CA to confirm which month the input tax and TDS fall in.
              </p>
              {lateBillYearNote(values.billDate, postingDate) && <p className="mt-1 text-xs text-amber-800">{lateBillYearNote(values.billDate, postingDate)}</p>}
            </div>
          )}
          <FormField label="Project" error={errors.projectId?.message} hint={values.purchaseOrderId ? 'Order-linked rows post to the order project. Other rows can choose their own project.' : 'Lines can name another project'}>
            {values.purchaseOrderId ? <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
              <input type="hidden" {...register('projectId')} />
              <p>Bill project: {projectLabel(values.projectId)}</p>
              {headerConflict && <><p className="text-red-700">Order project: {projectLabel(orderProject)}</p>
                {!values.projectId && lines.map((line,index) => !line.poLineId && !line.projectId ? <p key={index}>Unlinked line {index + 1} ({line.description || 'unfinished entry'}) has no project and will inherit {projectLabel(orderProject)}.</p> : null)}<Button size="sm" variant="secondary" aria-label="Use order project for bill" disabled={!orderChecked} onClick={useOrderProjectForBill}>Use order project for bill</Button></>}
            </div> : <Select {...register('projectId')}><ProjectOptions projects={projects} /></Select>}
          </FormField>
          <FormField label="Place of supply" error={errors.placeOfSupply?.message}>
            <Select aria-invalid={!!errors.placeOfSupply} {...register('placeOfSupply')}>
              <StateOptions />
            </Select>
          </FormField>
          <FormField
            label="TDS section"
            error={errors.tdsSection?.message}
            hint={values.tdsSection && TDS_SECTIONS_CA_TO_CONFIRM.includes(values.tdsSection) ? 'CA to confirm rate' : undefined}
          >
            <Select aria-invalid={!!errors.tdsSection} {...register('tdsSection')}>
              <option value="">No TDS</option>
              {tdsChoices.map((t: TdsSection) => (
                <option key={t} value={t}>
                  {TDS_SECTION_LABEL[t]} ({bpsLabel(settings.tdsSections[t]!)})
                </option>
              ))}
            </Select>
            {values.tdsSection && <p className="mt-1 text-xs text-amber-800">{TDS_2025_NOTE}</p>}
          </FormField>
        </div>
      </Card>

      {values.purchaseOrderId && <>
        <ErrorBanner error={billable.error} />
        {(!orderChecked || headerConflict || lines.some(rowConflict)) && <Callout tone="warning" title={billable.error ? 'Order project needs checking' : !orderChecked ? 'Checking order project' : 'Correct the order-linked project'} action={billable.error ? <Button variant="secondary" size="sm" onClick={() => void billable.refetch()}>Retry order check</Button> : undefined}>
          Linked rows must post to the order project. Existing project choices are kept until you correct them.
        </Callout>}
      </>}
      {unbilled.length > 0 && (
        <Callout tone="warning" role="status" title={`${party?.name ?? 'This vendor'} has deliveries on this project that are not billed yet`}>
          <ul className="mt-1 space-y-1">
            {unbilled.map((o) => (
              <li key={o.purchaseOrderId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="tabular-nums">
                  {o.poNo ?? 'Order'} · {formatINR(o.valuePaise)} received, not billed
                </span>
                <Button variant="secondary" size="sm" onClick={() => void pickOrder(o.purchaseOrderId)}>
                  Bill against {o.poNo ?? 'this order'}
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-2">
            If this bill is for those goods, bill it against the order so they are not charged to the project twice. If it is a separate charge, say why below.
          </p>
          <FormField label="Why these lines are not billed against the order" className="mt-2" error={errors.openGrnNote?.message}>
            <Textarea rows={2} placeholder="e.g. Cutting and bending charged separately" aria-invalid={!!errors.openGrnNote} {...register('openGrnNote')} />
          </FormField>
        </Callout>
      )}

      {poNotice && (
        <Callout tone="info" role="status">
          {poNotice}
        </Callout>
      )}

      {stateMissing && (
        <Callout tone="warning" role="alert">
          <p>{party!.name} has no state or GSTIN, so the GST split cannot be worked out. Set the state, or use 0% GST.</p>
          <div className="mt-2">
            <SetPartyStateButton party={party!} />
          </div>
        </Callout>
      )}

      <Card
        flush
        title={<span id="bill-lines-h">Items</span>}
        description={`${fields.length} ${fields.length === 1 ? 'line' : 'lines'} · ${interState ? 'inter-state: IGST' : 'intra-state: CGST + SGST'}`}
        aria-labelledby="bill-lines-h"
      >
        <fieldset className="min-w-0">
          <legend className="sr-only">Lines</legend>
          <ol className="divide-y divide-slate-200">
            {fields.map((f, i) => {
              const n = i + 1;
              const e = errors.lines?.[i];
              const tax = amounts.lines[i];
              const gst = (tax?.cgstPaise ?? 0) + (tax?.sgstPaise ?? 0) + (tax?.igstPaise ?? 0);
              return (
                <li key={f.id} className="px-4 py-4 md:px-5">
                  <fieldset className="grid gap-3 md:grid-cols-[1.75rem_minmax(0,1fr)]">
                    <legend className="sr-only">Line {n}</legend>
                    <div className="flex items-center justify-between md:flex-col md:justify-start md:gap-2 md:pt-6">
                      <span className="flex size-7 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 tabular-nums">{n}</span>
                      <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="lg:hidden" disabled={fields.length <= 1} onClick={() => remove(i)} />
                    </div>
                    <div className="grid min-w-0 gap-3">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2.2fr)_7.5rem_minmax(0,1.5fr)_minmax(0,1.5fr)_2.25rem]">
                        <FormField
                          compact
                          label="Description"
                          error={e?.description?.message}
                          className="sm:col-span-2 lg:col-span-1"
                          hint={(() => {
                            const bl = billableLine(lines[i]?.poLineId);
                            return bl ? `PO: ordered ${formatQty(bl.orderedQty)}, received ${formatQty(bl.receivedQty)}, billed ${formatQty(bl.billedQty)} ${bl.unit} · rate ${formatINR(bl.ratePaise)}` : undefined;
                          })()}
                        >
                          <Input placeholder="e.g. Cement OPC 53 grade" aria-label={`Line ${n} description`} aria-invalid={!!e?.description} {...register(`lines.${i}.description`)} />
                        </FormField>
                        <FormField compact label="HSN/SAC" error={e?.hsnSac?.message}>
                          <Input inputMode="numeric" aria-label={`Line ${n} HSN/SAC`} aria-invalid={!!e?.hsnSac} {...register(`lines.${i}.hsnSac`)} />
                        </FormField>
                        <FormField compact label="Account" error={e?.accountId?.message}>
                          {lines[i]?.poLineId ? (
                            <div className="flex min-h-11 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-600 md:min-h-9" title="Goods received at site, cleared by this bill">
                              {grni ? accountLabel(grni) : GRNI_CODE}
                            </div>
                          ) : (
                          <Select aria-label={`Line ${n} account`} aria-invalid={!!e?.accountId} {...register(`lines.${i}.accountId`)}>
                            <option value="">Choose an account</option>
                            {lineAccounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {accountLabel(a)}
                              </option>
                            ))}
                          </Select>
                          )}
                        </FormField>
                        <FormField compact label="Project" error={e?.projectId?.message} className="sm:col-span-2 lg:col-span-1">
                          {lines[i]?.poLineId ? <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
                            <input type="hidden" {...register(`lines.${i}.projectId`)} />
                            {rowConflict(lines[i]!) ? <>
                              <p className="text-red-700">Current project: {projectLabel(lines[i]!.projectId || values.projectId)}</p>
                              <p>Order project: {projectLabel(orderProject)}</p>
                              <Button size="sm" variant="secondary" aria-label={`Use order project for line ${n}`} disabled={!orderChecked} onClick={() => { if (orderChecked && orderProject) setValue(`lines.${i}.projectId`, orderProject, { shouldDirty: true, shouldValidate: true }); }}>Use order project for line {n}</Button>
                            </> : <p>{orderProject ? `Posts to ${projectLabel(orderProject)}` : `Current project: ${projectLabel(lines[i]!.projectId || values.projectId)}`}</p>}
                          </div> : <Select aria-label={`Line ${n} project`} aria-invalid={!!e?.projectId} {...register(`lines.${i}.projectId`)}>
                            <option value="">Same as the bill</option>
                            {projects.filter(p => p.status === 'active' || p.id === lines[i]?.projectId).map(p => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                          </Select>}
                        </FormField>
                        <div className="hidden lg:block">
                          <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="mt-6" disabled={fields.length <= 1} onClick={() => remove(i)} />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-[7rem_6rem_9rem_7rem_auto_minmax(0,1fr)] lg:items-start">
                        <FormField compact label="Quantity" error={e?.qty?.message}>
                          <Input inputMode="decimal" className="text-right tabular-nums" aria-label={`Line ${n} quantity`} aria-invalid={!!e?.qty} {...register(`lines.${i}.qty`)} />
                        </FormField>
                        <FormField compact label="Unit" error={e?.unit?.message}>
                          <Input placeholder="bag, kg, m³" aria-label={`Line ${n} unit`} aria-invalid={!!e?.unit} {...register(`lines.${i}.unit`)} />
                        </FormField>
                        <FormField compact label="Rate" error={e?.ratePaise?.message}>
                          <Controller
                            control={control}
                            name={`lines.${i}.ratePaise`}
                            render={({ field }) => (
                              <MoneyInput align="right" aria-label={`Line ${n} rate`} invalid={!!e?.ratePaise} value={field.value} onChange={field.onChange} />
                            )}
                          />
                        </FormField>
                        <FormField compact label="GST rate" error={e?.gstBps?.message}>
                          <Select aria-label={`Line ${n} GST rate`} aria-invalid={!!e?.gstBps} {...register(`lines.${i}.gstBps`)}>
                            {settings.gstRates.map((r) => (
                              <option key={r} value={String(r)}>
                                {bpsLabel(r)}
                              </option>
                            ))}
                          </Select>
                        </FormField>
                        <label className="col-span-2 flex min-h-11 items-center gap-2 self-end text-sm text-slate-700 sm:col-span-4 md:min-h-9 lg:col-span-1">
                          <input type="checkbox" className="size-4 rounded" aria-label={`Line ${n} ITC eligible`} {...register(`lines.${i}.itcEligible`)} />
                          <span aria-hidden="true">ITC eligible</span>
                        </label>
                        <dl className="col-span-2 grid grid-cols-3 gap-2 self-end rounded-lg bg-slate-50 px-3 py-1.5 text-right text-label tabular-nums sm:col-span-4 lg:col-span-1">
                          <div>
                            <dt className="text-micro tracking-wide text-slate-500 uppercase">Taxable</dt>
                            <dd className="font-medium text-slate-900">{formatINR(tax?.taxablePaise ?? 0)}</dd>
                          </div>
                          <div>
                            <dt className="text-micro tracking-wide text-slate-500 uppercase">GST</dt>
                            <dd className="font-medium text-slate-900">{formatINR(gst)}</dd>
                          </div>
                          <div>
                            <dt className="text-micro tracking-wide text-slate-500 uppercase">Amount</dt>
                            <dd className="font-semibold text-slate-900">{formatINR((tax?.taxablePaise ?? 0) + gst)}</dd>
                          </div>
                        </dl>
                      </div>
                    </div>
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
        <Card title="Notes" description="Anything the approver should know (optional).">
          <Textarea rows={3} aria-label="Notes" aria-invalid={!!errors.notes} {...register('notes')} />
          {errors.notes?.message && (
            <span role="alert" className="mt-1.5 block text-label font-medium text-red-700">
              {errors.notes.message}
            </span>
          )}
        </Card>
        <BillTotals
          className="md:max-w-none"
          totals={amounts.totals}
          interState={interState}
          tdsSection={values.tdsSection || null}
          tdsBps={values.tdsSection ? settings.tdsSections[values.tdsSection] : undefined}
          live
        />
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto text-sm text-slate-500">
            <span className="hidden sm:inline">Payable to supplier </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amounts.totals.payablePaise)}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={projectBlocked} loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
