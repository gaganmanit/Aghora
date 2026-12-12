import { bpsPct, DEFAULT_PAYMENT_STAGES, formatINR, unitBookingCreateSchema, type PaymentStage } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, CalendarDays, ListOrdered, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, Callout, Drawer, Field, FormSection, Input, Select, Textarea } from '../../components/ui';
import { useSettings } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { clientBody, clientDraft, ClientFields, type ClientDraft } from './ClientFields';
import { fieldErrors, orNull } from './form';
import { usePartners } from './parts';
import { fromDrafts, StagesEditor, stagesProblem, toDrafts } from './StagesEditor';
import { leadKey, SALES_ROOT, sqft, UNITS_KEY, type BookingDetail, type LeadDetail, type UnitRow } from './types';

/**
 * Pre-book an available unit: the buyer, token amount and hold period, the agreement value
 * (list price by default) with GST, and the construction-linked payment plan.
 */
export function BookUnitDrawer({ unit, leadId, onClose }: { unit: UnitRow; leadId?: string; onClose: () => void }) {
  const settings = useSettings();
  const lead = useQuery({ queryKey: leadKey(leadId ?? ''), queryFn: () => api<LeadDetail>(`/api/leads/${leadId}`), enabled: !!leadId });
  // A failed lookup must never detach a booking from its chosen lead.
  if (!settings.data || (leadId && !lead.data)) {
    const query = !settings.data ? settings : lead;
    return (
      <Drawer width="lg" title={`Book unit ${unit.unitNo}`} onClose={onClose}>
        {query.error ? (
          <div className="space-y-3">
            <ErrorBanner error={query.error} />
            <Button variant="secondary" loading={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
          </div>
        ) : <p role="status">Loading booking details…</p>}
      </Drawer>
    );
  }
  return <Inner key={unit.id} unit={unit} lead={lead.data} settings={settings.data} onClose={onClose} />;
}

function Inner({ unit, lead, settings, onClose }: { unit: UnitRow; lead?: LeadDetail; settings: Map<string, unknown>; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const partners = (usePartners().data ?? []).filter((p) => p.active);
  const holdDays = (settings.get('sales.hold_days') as number | undefined) ?? 15;
  const [client, setClient] = useState<ClientDraft>(clientDraft(lead ? { name: lead.name, phone: lead.phone, address: lead.location ?? '' } : {}));
  const [bookingDate, setBookingDate] = useState(todayIst());
  const [holdUntil, setHoldUntil] = useState(shiftDays(todayIst(), holdDays));
  const [value, setValue] = useState<number | null>(unit.listPricePaise);
  const [gstBps, setGstBps] = useState<number | null>((settings.get('sales.unit_gst_bps') as number | undefined) ?? 500);
  const [token, setToken] = useState<number | null>(null);
  const [partnerId, setPartnerId] = useState(lead?.channelPartnerId ?? '');
  const [notes, setNotes] = useState('');
  const [stages, setStages] = useState(() => toDrafts((settings.get('sales.payment_stages') as PaymentStage[] | undefined) ?? DEFAULT_PAYMENT_STAGES));
  const [tried, setTried] = useState(false);

  const body = {
    unitId: unit.id,
    client: clientBody(client),
    leadId: lead?.id ?? null,
    channelPartnerId: partnerId || null,
    bookingDate,
    agreementValuePaise: value ?? 0,
    gstBps: gstBps ?? 0,
    tokenAmountPaise: token,
    holdUntil: holdUntil || null,
    stages: fromDrafts(stages),
    notes: orNull(notes),
  };
  const parsed = unitBookingCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  if (tried && client.mode === 'new' && !client.name.trim()) errors['client.name'] = 'Enter the buyer’s name';
  if (tried && client.mode === 'existing' && !client.partyId) errors['client.partyId'] = 'Choose the buyer';
  if (tried && holdUntil && holdUntil < bookingDate) errors.holdUntil = 'Cannot end before the booking date';
  const stageProblem = stagesProblem(stages);
  const ok = parsed.success && !errors.holdUntil && !stageProblem && !errors['client.name'] && !errors['client.partyId'];
  const below = value != null && value < unit.listPricePaise;

  // A hold on this unit may belong to someone else. Read the server's allocation
  // without guessing from a buyer name or the unit number shared by other projects.
  const result = useRef<HTMLDivElement>(null);
  const lookup = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async () => {
      const rows = await api<UnitRow[]>('/api/units?projectId=' + unit.projectId, { cache: 'no-store' });
      const current = rows.find(row => row.id === unit.id && row.projectId === unit.projectId);
      const consistent = current && (current.status === 'available'
        ? current.bookingId === null && current.bookingNo === null
        : !!current.bookingId && !!current.bookingNo);
      if (!current || !consistent) throw new Error('Unit information is incomplete');
      return { rows, current };
    },
    onSuccess: ({ rows }) => {
      qc.setQueryData([...UNITS_KEY, unit.projectId], rows);
      for (const queryKey of [SALES_ROOT, ['parties']]) void qc.invalidateQueries({ queryKey, refetchType: 'none' });
    },
  });
  const current = lookup.data?.current;
  const linked = current?.bookingId;
  const changed = current && (['unitNo', 'unitType', 'block', 'floor', 'areaSqft', 'carpetAreaSqft', 'facing',
    'ratePaise', 'otherChargesPaise', 'listPricePaise'] as const).some(field => current[field] !== unit[field]);
  const blocked = lookup.isPending || lookup.isError || !!linked || changed;
  useEffect(() => {
    if (!lookup.isIdle) {
      result.current?.focus({ preventScroll: true });
      result.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [lookup.status]);

  const book = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: () => api<BookingDetail>('/api/bookings', { method: 'POST', body }),
    onError: error => {
      if (!(error instanceof ApiError) || error.status === 408 || error.status >= 500 || error.code === 'UNIT_NOT_AVAILABLE') {
        lookup.mutate();
      }
    },
    onSuccess: async (b) => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      await qc.invalidateQueries({ queryKey: ['parties'] });
      void navigate({ to: '/bookings/$id', params: { id: b.id } });
    },
  });

  return (
    <Drawer
      width="lg"
      title={`Book unit ${unit.unitNo}`}
      description={`${unit.unitType} · ${sqft(unit.areaSqft)} · ${unit.projectName}${lead ? ` · for ${lead.name}` : ''}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {linked ? 'Done' : 'Cancel'}
          </Button>
          {!blocked && (
            <Button type="submit" form="book-unit-form" icon={Building2} loading={book.isPending}>
              Pre-book unit
            </Button>
          )}
        </>
      }
    >
      {!lookup.isIdle && (
        <div ref={result} tabIndex={-1} className="mb-5 outline-none">
          {lookup.isPending ? (
            <Callout role="status">Checking the booking for unit {unit.unitNo}…</Callout>
          ) : lookup.isError ? (
            <Callout role="alert" tone="warning" title="Could not confirm the unit status"
              action={<Button variant="secondary" onClick={() => lookup.mutate()}>Check unit again</Button>}>
              Your entries are still here. Check availability before submitting again.
            </Callout>
          ) : linked ? (
            <Callout role="status" title="This unit has a booking"
              action={<Link className="font-semibold underline" to="/bookings/$id" params={{ id: linked }}>Open booking {current.bookingNo}</Link>}>
              Confirm the buyer and amount before continuing. Another operator may have booked this unit.
            </Callout>
          ) : changed ? (
            <Callout role="alert" tone="warning" title="Unit details changed">
              Check the updated unit and price in the inventory. Reopen the unit to start with its current details.
            </Callout>
          ) : (
            <Callout role="status" title="Unit is available">Review your entries and submit again when ready.</Callout>
          )}
        </div>
      )}
      <form
        hidden={!!linked}
        id="book-unit-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (ok && !blocked && !book.isPending) {
            lookup.reset();
            book.mutate();
          }
        }}
      >
        {lookup.isIdle && <ErrorBanner error={book.error} />}
        <FormSection title="Buyer" icon={UserRound} description="Becomes a client in Masters; stage demands are invoiced to them.">
          <ClientFields value={client} onChange={setClient} errors={errors} />
        </FormSection>

        <FormSection title="Price and hold" icon={CalendarDays}>
          <Field
            label="Agreement value (before GST)"
            required
            error={errors.agreementValuePaise}
            hint={below ? `${formatINR(unit.listPricePaise - (value ?? 0))} below the list price` : `List price ${formatINR(unit.listPricePaise)}`}
          >
            <MoneyInput value={value} invalid={!!errors.agreementValuePaise} onChange={setValue} />
          </Field>
          <Field label="GST on the unit" error={errors.gstBps} hint="5% for residential units, 1% if affordable housing">
            <PercentInput value={gstBps} onChange={setGstBps} />
          </Field>
          <Field label="Booking date" error={errors.bookingDate}>
            <Input type="date" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} />
          </Field>
          <Field label="Hold until" error={errors.holdUntil} hint={`Default ${holdDays} days; sign the agreement before then`}>
            <Input type="date" value={holdUntil} onChange={(e) => setHoldUntil(e.target.value)} />
          </Field>
          <Field label="Token amount (optional)" hint="Record the receipt on the booking once the money arrives" error={errors.tokenAmountPaise}>
            <MoneyInput value={token} onChange={setToken} />
          </Field>
          <Field label="Channel partner">
            <Select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
              <option value="">None</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.firmName ? ` · ${p.firmName}` : ''}
                  {p.commissionBps != null ? ` (${bpsPct(p.commissionBps)})` : ''}
                </option>
              ))}
            </Select>
          </Field>
        </FormSection>

        <FormSection title="Payment plan" icon={ListOrdered} description="Construction-linked stages; each becomes a demand note when the stage is reached." columns={1}>
          <StagesEditor value={stages} onChange={setStages} amountPaise={value ?? undefined} defaults={DEFAULT_PAYMENT_STAGES} showError={tried} />
        </FormSection>

        <Field label="Notes">
          <Textarea rows={2} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Callout tone="info" title="Starts as a pre-booking">
          <p>The unit shows as held until the agreement is executed from the booking page. If the hold lapses, extend it or cancel the booking to free the unit.</p>
        </Callout>
      </form>
    </Drawer>
  );
}
