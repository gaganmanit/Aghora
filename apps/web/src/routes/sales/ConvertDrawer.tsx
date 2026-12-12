import { bpsPct, can, formatINR, leadConvertSchema, splitByStages, TIER_LABEL } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarDays, FolderKanban, Handshake, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Checkbox, Drawer, Field, FormSection, Input, Select } from '../../components/ui';
import { GST_STATES } from '../../states';
import { todayIst } from '../../workflow';
import { clientBody, clientDraft, ClientFields, type ClientDraft } from './ClientFields';
import { fieldErrors } from './form';
import { usePartners } from './parts';
import { SALES_ROOT, type BookingDetail, type LeadDetail, type QuoteDetail } from './types';

/** Suggests a project code from the client's name: "Dinesh Gupta" → "TK-GUPTA". */
const codeFor = (name: string) => `TK-${(name.trim().split(/\s+/).at(-1) ?? 'NEW').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'NEW'}`;

/**
 * Won turnkey lead → client + project + booking. The accepted tier's value (before GST) and
 * the quotation's payment schedule become the contract; the agreement may be signed now or later.
 */
export function ConvertDrawer({ lead, quote, onClose }: { lead: LeadDetail; quote: QuoteDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const partners = (usePartners().data ?? []).filter((p) => p.active);
  const tier = quote.tiers.find((t) => t.tier === quote.acceptedTier)!;
  const [client, setClient] = useState<ClientDraft>(clientDraft({ name: lead.name, phone: lead.phone, address: lead.location ?? '' }));
  const [code, setCode] = useState(codeFor(lead.name));
  const [projectName, setProjectName] = useState(`${lead.name.trim().split(/\s+/).at(-1)} Residence`);
  const [siteAddress, setSite] = useState(quote.siteLocation ?? lead.location ?? '');
  const [stateCode, setState] = useState('23');
  const [bookingDate, setBookingDate] = useState(todayIst());
  const me = useMe().data;
  // Executing the agreement is an approval: an owner or manager signs it off (the API refuses others).
  const canApprove = !!me && can(me.role, 'bookings.approve');
  const [signedChoice, setSigned] = useState(true);
  const signed = canApprove && signedChoice;
  const [agreementDate, setAgreementDate] = useState(todayIst());
  const [value, setValue] = useState<number | null>(tier.taxablePaise);
  const [token, setToken] = useState<number | null>(null);
  const [partnerId, setPartnerId] = useState(lead.channelPartnerId ?? '');
  const [tried, setTried] = useState(false);

  const body = {
    quotationId: quote.id,
    tier: tier.tier,
    client: clientBody(client),
    project: { code: code.trim().toUpperCase(), name: projectName.trim(), siteAddress: siteAddress.trim(), stateCode },
    channelPartnerId: partnerId || null,
    bookingDate,
    agreementValuePaise: value,
    tokenAmountPaise: token,
    agreementDate: signed ? agreementDate : null,
  };
  const parsed = leadConvertSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  if (tried && client.mode === 'new' && !client.name.trim()) errors['client.name'] = 'Enter the client’s name';
  if (tried && client.mode === 'existing' && !client.partyId) errors['client.partyId'] = 'Choose the client';
  if (tried && signed && agreementDate < bookingDate) errors.agreementDate = 'Cannot be before the booking';
  const ok = parsed.success && !errors.agreementDate;
  const parts = value && value > 0 ? splitByStages(value, quote.stages) : [];

  const convert = useMutation({
    mutationFn: () => api<BookingDetail>(`/api/leads/${lead.id}/convert`, { method: 'POST', body }),
    onSuccess: async (b) => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['parties'] });
      void navigate({ to: '/bookings/$id', params: { id: b.id } });
    },
  });

  return (
    <Drawer
      width="lg"
      title="Convert to a booking"
      description={`${TIER_LABEL[tier.tier]} tier of ${quote.docNo}${quote.version > 1 ? ` v${quote.version}` : ''}, accepted by ${lead.name}.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="convert-form"
            icon={Handshake}
            loading={convert.isPending}
          >
            Create booking
          </Button>
        </>
      }
    >
      <form
        id="convert-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (ok && (client.mode === 'new' ? client.name.trim() : client.partyId)) convert.mutate();
        }}
      >
        <ErrorBanner error={convert.error} />
        <FormSection title="Client" icon={UserRound} description="Becomes a client in Masters; the stage demands are invoiced to them.">
          <ClientFields value={client} onChange={setClient} errors={errors} />
        </FormSection>

        <FormSection title="Project" icon={FolderKanban} description="A turnkey project is opened for the site; costs and bills book to it.">
          <Field label="Project code" required error={errors['project.code']}>
            <Input value={code} className="uppercase" maxLength={30} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <Field label="Project name" required error={errors['project.name']}>
            <Input value={projectName} onChange={(e) => setProjectName(e.target.value)} />
          </Field>
          <Field label="Site address" required className="sm:col-span-2" error={errors['project.siteAddress']}>
            <Input value={siteAddress} onChange={(e) => setSite(e.target.value)} />
          </Field>
          <Field label="State (place of supply)">
            <Select value={stateCode} onChange={(e) => setState(e.target.value)}>
              {GST_STATES.map(([c, n]) => (
                <option key={c} value={c}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Channel partner" hint="1% commission accrues on the contract value">
            <Select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
              <option value="">None</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.firmName ? ` · ${p.firmName}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        </FormSection>

        <FormSection title="Contract" icon={CalendarDays}>
          <Field label="Contract value (before GST)" required error={errors.agreementValuePaise} hint={value !== tier.taxablePaise ? `Quoted ${formatINR(tier.taxablePaise)}` : `As quoted: ${TIER_LABEL[tier.tier]} tier`}>
            <MoneyInput value={value} invalid={!!errors.agreementValuePaise} onChange={setValue} />
          </Field>
          <Field label="Booking amount received (optional)" hint="Record the receipt from the booking page" error={errors.tokenAmountPaise}>
            <MoneyInput value={token} onChange={setToken} />
          </Field>
          <Field label="Booking date" error={errors.bookingDate}>
            <Input type="date" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} />
          </Field>
          {canApprove ? (
            <div className="space-y-2">
              <Checkbox label="Construction agreement signed" checked={signed} onChange={(e) => setSigned(e.target.checked)} />
              {signed && (
                <Field label="Agreement date" error={errors.agreementDate}>
                  <Input type="date" value={agreementDate} onChange={(e) => setAgreementDate(e.target.value)} />
                </Field>
              )}
              {signed && me?.role !== 'owner' && value !== tier.taxablePaise && (
                <p className="text-xs text-amber-700">A contract value other than the quoted tier needs the owner to execute the agreement.</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-600">This saves a pre-booking. An owner or manager executes the agreement from the booking page.</p>
          )}
        </FormSection>

        <div className="rounded-xl border border-slate-200 bg-slate-50/70">
          <p className="border-b border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-900">Payment schedule from the quotation</p>
          <ol className="divide-y divide-slate-100 text-sm">
            {quote.stages.map((s, i) => (
              <li key={i} className="flex items-center justify-between gap-3 px-4 py-2">
                <span className="text-slate-700">
                  <span className="mr-2 text-slate-400 tabular-nums">{i + 1}.</span>
                  {s.name}
                </span>
                <span className="flex items-center gap-4 tabular-nums">
                  <span className="text-slate-500">{bpsPct(s.bps)}</span>
                  <span className="w-28 text-right font-medium text-slate-900">{parts[i] !== undefined ? formatINR(parts[i]!) : '—'}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        {!signed && (
          <Callout tone="info" title="Starts as a pre-booking">
            <p>Record the agreement from the booking page once it is signed; a partner’s commission becomes payable only then.</p>
          </Callout>
        )}
      </form>
    </Drawer>
  );
}
