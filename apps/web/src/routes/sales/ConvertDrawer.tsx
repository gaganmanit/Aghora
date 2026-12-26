import { agreementAmounts, bpsPct, can, formatINR, leadConvertSchema, splitByStages, TIER_LABEL, worksProjectName, type AgreementState, type QuoteTier } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarDays, FolderKanban, Handshake, ListChecks, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Drawer, Field, FormSection, Input, Select } from '../../components/ui';
import { GST_STATES } from '../../states';
import { todayIst } from '../../workflow';
import { clientBody, clientDraft, ClientFields, type ClientDraft } from './ClientFields';
import { fieldErrors } from './form';
import { usePartners } from './parts';
import { ProjectSetupPanel } from './ProjectSetup';
import { bookingBlockReason, isWorksQuote, leadKey, quoteKey, SALES_ROOT, type BookingDetail, type LeadDetail, type QuoteDetail } from './types';

/** Suggests a project code from the client's name: "Dinesh Gupta" → "TK-GUPTA". */
const codeFor = (name: string) => `TK-${(name.trim().split(/\s+/).at(-1) ?? 'NEW').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'NEW'}`;

/**
 * Won turnkey lead → client + project + booking. The accepted tier's value (before GST) and
 * the quotation's payment schedule become the contract. A signed copy is recorded from the booking.
 */
export function ConvertDrawer({ lead, quote, onClose }: { lead: LeadDetail; quote: QuoteDetail; onClose: () => void }) {
  // Pass 11, 2.4: held here, so the agreement fetched again after the booking cannot reset the form over it.
  const [created, setCreated] = useState<BookingDetail | null>(null);
  // Pass 11, 2b.6: a works quotation has no in-app agreement; the client signs the priced quotation.
  const works = isWorksQuote(quote);
  const agreement = useQuery({
    queryKey: [...SALES_ROOT, 'agreement', quote.id],
    queryFn: () => api<AgreementState>(`/api/quotations/${quote.id}/agreement`),
    enabled: !works,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  if (created) return <CreatedView created={created} onClose={onClose} />;
  if (works) return <ConversionForm lead={lead} quote={quote} agreement={NO_AGREEMENT} onClose={onClose} onCreated={setCreated} />;
  if (agreement.isFetching || agreement.error || !agreement.data) {
    return (
      <Drawer width="lg" title="Convert to a booking" onClose={onClose}>
        {agreement.error ? (
          <div className="space-y-3">
            <ErrorBanner error={agreement.error} />
            <Button variant="secondary" onClick={() => void agreement.refetch()}>Retry</Button>
          </div>
        ) : <p role="status" className="text-sm text-slate-600">Checking the agreement…</p>}
      </Drawer>
    );
  }
  return <ConversionForm key={`${agreement.data.revision}-${agreement.data.basis}`} lead={lead} quote={quote} agreement={agreement.data} onClose={onClose} onCreated={setCreated} />;
}

const NO_AGREEMENT: AgreementState = { basis: '', editable: false, stale: false, revision: 0, draft: null, savedAt: null, savedBy: null, history: [] };

/** Pass 11, 2.4: the drawer ends on the new project's setup list. */
function CreatedView({ created, onClose }: { created: BookingDetail; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <Drawer
      width="lg"
      title={`Booking ${created.bookingNo} created`}
      description="The new project still needs these. Each ticks itself once it is done."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
          <Button onClick={() => void navigate({ to: '/bookings/$id', params: { id: created.id } })}>Go to the booking</Button>
        </>
      }
    >
      <div className="space-y-4">
        <ProjectSetupPanel projectId={created.projectId} />
        <Link to="/bookings/$id" params={{ id: created.id }} className="text-sm font-medium text-blue-700 hover:underline">
          Open booking {created.bookingNo}
        </Link>
      </div>
    </Drawer>
  );
}

function ConversionForm({ lead, quote, agreement, onClose, onCreated }: { lead: LeadDetail; quote: QuoteDetail; agreement: AgreementState; onClose: () => void; onCreated: (b: BookingDetail) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const partners = (usePartners().data ?? []).filter((p) => p.active);
  // Pass 11, 2b.6: a works quotation's contract value is its total before GST, with no tier.
  const tier: { tier: QuoteTier | null; taxablePaise: number } = isWorksQuote(quote) ? { tier: null, taxablePaise: quote.works.taxablePaise } : quote.tiers.find((t) => t.tier === quote.acceptedTier)!;
  const quotedAs = tier.tier ? `${TIER_LABEL[tier.tier]} tier` : 'trade works';
  const negotiated = agreement.draft;
  let agreedValue: number | null = null;
  if (negotiated) {
    try {
      agreedValue = agreementAmounts(tier.taxablePaise, quote.gstBps, negotiated.items).taxablePaise;
    } catch {
      // A changed basis can make a saved credit exceed the current price.
      // Review the draft before it becomes the booking's contract value.
    }
  }
  const needsReview = !!negotiated && (agreement.stale || negotiated.tier !== tier.tier || agreedValue === null);
  const replacing = quote.booking?.stage === 'cancelled';
  // These are initial suggestions from the accepted document, never a live CRM rebase.
  const acceptedClient = quote.documentContacts?.client ?? lead;
  const contactsDiffer = !!quote.documentContacts && (['name', 'phone', 'email', 'location'] as const).some(field => acceptedClient[field] !== lead[field]);
  const contactLine = (contact: Pick<QuoteDetail['lead'], 'name' | 'phone' | 'email' | 'location'>) =>
    [contact.name, contact.phone, contact.email ?? 'Email not recorded', contact.location ?? 'Location not recorded'].join(' · ');
  const [client, setClient] = useState<ClientDraft>(clientDraft({ mode: replacing ? 'existing' : 'new', name: acceptedClient.name, phone: acceptedClient.phone, address: negotiated?.details.clientAddress || acceptedClient.location || '' }));
  const me = useMe().data;
  // Pass 12, 2.6: the first free code from the client's surname (TK-SHARMA-2 when TK-SHARMA is taken),
  // proposed and never changed silently; and the supervisor of the last works project, for the owner.
  const base = replacing ? null : codeFor(acceptedClient.name);
  const nextCode = useQuery({
    queryKey: ['project-codes', 'next', base],
    queryFn: () => api<{ code: string; usualSupervisorId: string | null }>(`/api/project-codes/next?${new URLSearchParams({ base: base! })}`),
    enabled: !!base,
    retry: false,
    staleTime: Infinity,
  });
  const [typedCode, setCode] = useState<string | null>(null);
  const code = typedCode ?? (base ? (nextCode.data?.code ?? base) : '');
  const [projectName, setProjectName] = useState(isWorksQuote(quote) ? worksProjectName(acceptedClient.name, (quote.lines ?? []).map((l) => l.trade)) : `${acceptedClient.name.trim().split(/\s+/).at(-1)} Residence`);
  const assigns = !!me && can(me.role, 'users.manage');
  const people = useQuery({ queryKey: ['users'], queryFn: () => api<Array<{ id: string; name: string; role: string; active: boolean }>>('/api/users'), enabled: assigns, retry: false });
  const supervisors = (people.data ?? []).filter((u) => u.role === 'supervisor' && u.active).sort((a, b) => a.name.localeCompare(b.name));
  const [pickedSupervisor, setSupervisor] = useState<string | null>(null);
  const usual = isWorksQuote(quote) ? nextCode.data?.usualSupervisorId : null;
  const supervisorId = pickedSupervisor ?? (usual && supervisors.some((u) => u.id === usual) ? usual : '');
  const [siteAddress, setSite] = useState(negotiated?.details.site || quote.siteLocation || acceptedClient.location || '');
  const [stateCode, setState] = useState('23');
  const [bookingDate, setBookingDate] = useState(todayIst());
  // Pass 13, 2.1: the optional lines the client took join the contract value; the rest stay out.
  const options = (quote.lines ?? []).filter((l) => l.optional && l.id);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const quotedPaise = tier.taxablePaise + options.filter((l) => chosen.has(l.id!)).reduce((s, l) => s + l.amountPaise, 0);
  const [typedValue, setValue] = useState<number | null | undefined>(undefined);
  const quotedValue = typedValue === undefined ? quotedPaise : typedValue;
  const value = negotiated ? agreedValue : quotedValue;
  const [token, setToken] = useState<number | null>(null);
  const [partnerId, setPartnerId] = useState(lead.channelPartnerId ?? '');
  const [tried, setTried] = useState(false);

  // Pass 12, 3.3: a land owner's works job is booked in the unit's project; no project is made.
  const forUnit = (quote as { forUnit?: { unitNo: string; projectName: string } | null }).forUnit ?? null;
  const body = {
    quotationId: quote.id,
    ...(tier.tier ? { tier: tier.tier } : {}),
    client: clientBody(client),
    ...(forUnit ? {} : { project: { code: code.trim().toUpperCase(), name: projectName.trim(), siteAddress: siteAddress.trim(), stateCode } }),
    channelPartnerId: partnerId || null,
    bookingDate,
    agreementValuePaise: value,
    agreementRevision: negotiated ? agreement.revision : undefined,
    tokenAmountPaise: token,
    agreementDate: null,
    ...(assigns && supervisorId ? { supervisorUserId: supervisorId } : {}),
    ...(chosen.size ? { chosenOptionalLineIds: [...chosen] } : {}),
  };
  const parsed = leadConvertSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  if (tried && client.mode === 'new' && !client.name.trim()) errors['client.name'] = 'Enter the client’s name';
  if (tried && client.mode === 'existing' && !client.partyId) errors['client.partyId'] = 'Choose the client';
  const ok = parsed.success && !needsReview;
  const parts = value && value > 0 ? splitByStages(value, quote.stages) : [];

  // A lost response can follow a committed transaction. Look up this exact quotation
  // before offering a retry. A competing booking can also be the one we find.
  const result = useRef<HTMLDivElement>(null);
  const check = useMutation({
    networkMode: 'always',
    mutationFn: () => api<QuoteDetail>('/api/quotations/' + quote.id),
    onSuccess: (fresh) => {
      qc.setQueryData(quoteKey(quote.id), fresh);
      if (fresh.booking && fresh.booking.stage !== 'cancelled') {
        for (const queryKey of [SALES_ROOT, ['projects'], ['parties']]) {
          void qc.invalidateQueries({ queryKey, refetchType: 'none' });
        }
      }
    },
  });
  const active = check.data?.booking?.stage !== 'cancelled' ? check.data?.booking : null;
  const retryBlock = check.data && (bookingBlockReason(check.data) ||
    (check.data.acceptedTier !== quote.acceptedTier ? 'The accepted package has changed.' : null));
  const blocked = check.isPending || check.isError || !!retryBlock;
  const close = () => {
    // Refresh the lead after closing so a failed background read cannot dismiss the result.
    onClose();
    if (check.isSuccess) void qc.invalidateQueries({ queryKey: leadKey(lead.id) });
  };
  const convert = useMutation({
    networkMode: 'always',
    mutationFn: () => api<BookingDetail>(`/api/leads/${lead.id}/convert`, { method: 'POST', body }),
    onError: (error) => {
      if (!(error instanceof ApiError) || error.code === 'ALREADY_BOOKED' || error.status >= 500 || error.status === 408) check.mutate();
    },
    onSuccess: async (b) => {
      // Pass 11, 2.4: the drawer ends on the new project's setup list, shown before the refetches.
      onCreated(b);
      await qc.invalidateQueries({ queryKey: quoteKey(quote.id) });
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['parties'] });
    },
  });

  useEffect(() => {
    if (!check.isIdle) {
      result.current?.focus({ preventScroll: true });
      result.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [check.status]);

  return (
    <Drawer
      width="lg"
      title="Convert to a booking"
      description={`${tier.tier ? `${TIER_LABEL[tier.tier]} tier` : 'Trade works'} of ${quote.docNo}${quote.version > 1 ? ` v${quote.version}` : ''}, accepted by ${acceptedClient.name}.`}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {active ? 'Done' : 'Cancel'}
          </Button>
          {!blocked && <Button
            type="submit"
            form="convert-form"
            icon={Handshake}
            disabled={needsReview}
            loading={convert.isPending}
          >
            Create booking
          </Button>}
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
          if (!blocked && !convert.isPending && ok && (client.mode === 'new' ? client.name.trim() : client.partyId)) {
            check.reset();
            convert.mutate();
          }
        }}
      >
        {check.isIdle ? <ErrorBanner error={convert.error} /> : (
          <div ref={result} tabIndex={-1} className="outline-none">
            {check.isPending ? (
              <Callout role="status">Checking whether this quotation has a booking…</Callout>
            ) : check.isError ? (
              <Callout tone="warning" role="alert" title="Could not confirm the booking"
                action={<Button variant="secondary" onClick={() => check.mutate()}>Check booking again</Button>}>
                Your entries are still here. Check again before submitting.
              </Callout>
            ) : active ? (
              <Callout role="status" tone="success" title="Booking found for this quotation"
                action={<Link to="/bookings/$id" params={{ id: active.id }} className="font-semibold underline">Open booking {active.bookingNo}</Link>}>
                Review the saved details before continuing.
              </Callout>
            ) : retryBlock ? (
              <Callout tone="warning" role="alert" title="Booking unavailable">
                {retryBlock}
              </Callout>
            ) : (
              <Callout tone="warning" role="alert" title="No active booking found">
                Check the entries below. You can submit again when ready.
              </Callout>
            )}
          </div>
        )}
        {!active && (
          <>
            {replacing && (
              <Callout title="New pre-booking">
                Choose the existing client and enter a new project code. The cancelled booking stays on file. The new booking starts unsigned.
              </Callout>
            )}
            {negotiated && (
              <Callout tone={needsReview ? 'warning' : 'info'} title={needsReview ? 'Review the agreement before booking' : `Agreement revision ${agreement.revision}`}>
                <p>{needsReview ? 'The quotation or selected package has changed. Review and save the agreement again.' : 'The saved agreement sets the contract value and payment amounts.'}</p>
                <Link to="/quotations/$id/agreement" params={{ id: quote.id }} className="font-medium underline">{needsReview ? 'Review agreement' : 'View agreement'}</Link>
              </Callout>
            )}
            {contactsDiffer && <Callout title="Approved quotation contacts">
              <p>Initial suggestions use the saved quotation contacts. Current CRM details differ.</p>
              <dl className="mt-2 space-y-2 text-sm [overflow-wrap:anywhere]">
                <div><dt className="font-medium">Quotation v{quote.version}</dt><dd>{contactLine(acceptedClient)}</dd></div>
                <div><dt className="font-medium">Current CRM</dt><dd>{contactLine(lead)}</dd></div>
              </dl>
              <p className="mt-2">Review the booking client and project details before saving.</p>
            </Callout>}
            <FormSection title="Client" icon={UserRound} description="Becomes a client in Masters; the stage demands are invoiced to them.">
              <ClientFields value={client} onChange={setClient} errors={errors} />
            </FormSection>

            {forUnit ? (
              <FormSection title="Project" icon={FolderKanban} description="No new project is opened.">
                <p className="text-sm text-slate-700 sm:col-span-2">
                  Work for the land owner in unit {forUnit.unitNo} of {forUnit.projectName}. The job is booked on {forUnit.projectName}, so its costs land there; the unit stays the land owner's and is never offered for sale. How the work is taxed: CA to confirm.
                </p>
              </FormSection>
            ) : (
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
              {assigns ? (
                <Field label="Assign supervisor" hint="They see this site in the app from the start">
                  <Select aria-label="Assign supervisor" value={supervisorId} onChange={(e) => setSupervisor(e.target.value)}>
                    <option value="">None for now</option>
                    {supervisors.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <p className="text-sm text-slate-600 sm:col-span-2">Ask the owner to assign a supervisor. The project’s setup list shows it until then.</p>
              )}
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
            )}

            {options.length > 0 && (
              <FormSection title="Options the client took" icon={ListChecks} description="Tick only what the client asked for. A ticked option joins the contract value and becomes a line of the job; the rest stay out. An option asked for later is an agreed extra.">
                <ul className="space-y-2 sm:col-span-2" aria-label="Optional lines">
                  {options.map((l) => (
                    <li key={l.id}>
                      <label className="flex items-start gap-2 text-sm text-slate-800">
                        <input
                          type="checkbox"
                          className="mt-0.5 size-4"
                          checked={chosen.has(l.id!)}
                          onChange={(e) => setChosen((c) => {
                            const next = new Set(c);
                            if (e.target.checked) next.add(l.id!);
                            else next.delete(l.id!);
                            return next;
                          })}
                        />
                        <span className="min-w-0 flex-1 wrap-anywhere">{l.description}</span>
                        <span className="tabular-nums text-slate-700">{formatINR(l.amountPaise)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </FormSection>
            )}

            <FormSection title="Contract" icon={CalendarDays}>
              <Field label="Contract value (before GST)" required error={errors.agreementValuePaise} hint={negotiated ? `From agreement revision ${agreement.revision}. Edit the agreement to change this value.` : value !== quotedPaise ? `Quoted ${formatINR(quotedPaise)}` : `As quoted: ${quotedAs}${chosen.size ? ` with ${chosen.size} ${chosen.size === 1 ? 'option' : 'options'}` : ''}`}>
                <MoneyInput value={value} readOnly={!!negotiated} invalid={!!errors.agreementValuePaise} onChange={setValue} />
              </Field>
              <Field label="Booking amount received (optional)" hint="Record the receipt from the booking page" error={errors.tokenAmountPaise}>
                <MoneyInput value={token} onChange={setToken} />
              </Field>
              <Field label="Booking date" error={errors.bookingDate}>
                <Input type="date" value={bookingDate} onChange={(e) => setBookingDate(e.target.value)} />
              </Field>
              <p className="text-sm text-slate-600">
                This saves a pre-booking. An owner or manager records the agreement from the booking page after both parties sign.
              </p>
              {me?.role !== 'owner' && value !== quotedPaise && (
                <p className="text-xs text-amber-700">{tier.tier ? 'A contract value other than the quoted tier needs the owner to record the signed agreement.' : 'A contract value other than the quoted total needs the owner to record the signed agreement.'}</p>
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
            <Callout tone="info" title="Starts as a pre-booking">
              <p>Record the signed agreement from the booking page. A partner’s commission becomes payable only then.</p>
            </Callout>
          </>
        )}
      </form>
    </Drawer>
  );
}
