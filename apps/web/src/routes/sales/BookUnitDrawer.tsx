import { bpsPct, DEFAULT_PAYMENT_STAGES, formatINR, unitBookingCreateSchema, type PaymentStage } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Building2, CalendarDays, ListOrdered, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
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
import { leadKey, SALES_ROOT, sqft, type BookingDetail, type LeadDetail, type UnitRow } from './types';

/**
 * Pre-book an available unit: the buyer, token amount and hold period, the agreement value
 * (list price by default) with GST, and the construction-linked payment plan.
 */
export function BookUnitDrawer({ unit, leadId, onClose }: { unit: UnitRow; leadId?: string; onClose: () => void }) {
  const settings = useSettings().data;
  const lead = useQuery({ queryKey: leadKey(leadId ?? ''), queryFn: () => api<LeadDetail>(`/api/leads/${leadId}`), enabled: !!leadId });
  if (!settings || (leadId && !lead.data && !lead.error)) return null;
  return <Inner unit={unit} lead={lead.data} settings={settings} onClose={onClose} />;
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

  const book = useMutation({
    mutationFn: () => api<BookingDetail>('/api/bookings', { method: 'POST', body }),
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
            Cancel
          </Button>
          <Button type="submit" form="book-unit-form" icon={Building2} loading={book.isPending}>
            Pre-book unit
          </Button>
        </>
      }
    >
      <form
        id="book-unit-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (ok) book.mutate();
        }}
      >
        <ErrorBanner error={book.error} />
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
