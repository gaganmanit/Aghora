import {
  LEAD_SOURCE_LABEL,
  LEAD_SOURCES,
  leadCreateSchema,
  QUOTE_TIERS,
  TIER_LABEL,
  type LeadSource,
  type QuoteTier,
  type SalePath, RECOVERY } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Home, Phone, UserRound } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Checkbox, Drawer, Field, FormSection, Input, SegmentedTabs, Select, Textarea } from '../../components/ui';
import { projectLabel, useParties, useProjects } from '../../masterData';
import { areaText, fieldErrors, orNull } from './form';
import { usePartners, usePeople } from './parts';
import { leadKey, SALES_ROOT, type LeadDetail, type LeadRow } from './types';

interface LeadFormProps {
  lead?: LeadRow;
  existingLeads?: LeadRow[];
  readFailed?: boolean;
  checkSaved?: () => Promise<boolean>;
  onDenied?: (error: ApiError) => void;
  onClose: () => void;
  onSaved: (l: LeadDetail) => void;
}

// Only normalise the Indian mobile prefix. A shared phone suggests a review, never an automatic merge.
const contactNumber = (raw: string) =>
  raw
    .replace(/\s/g, '')
    .replace(/^\+/, '')
    .replace(/^91(?=[6-9]\d{9}$)/, '');

export function LeadForm(props: LeadFormProps) {
  const session = useMe();
  const [operator] = useState(session.data?.id);
  const [basis, setBasis] = useState({ lead: props.lead, notes: props.lead?.notes ?? '' });
  if ((operator && session.data?.id !== operator) || session.data?.role === 'supervisor') return null;
  return (
    <LeadFields
      key={basis.lead?.updatedAt ?? 'new'}
      {...props}
      operator={operator ?? session.data?.id}
      latest={props.lead}
      lead={basis.lead}
      initialNotes={basis.notes}
      replace={(row, notes) => setBasis({ lead: row, notes })}
    />
  );
}

function LeadFields({
  lead,
  latest,
  initialNotes,
  existingLeads,
  operator,
  replace,
  readFailed,
  checkSaved,
  onDenied,
  onClose,
  onSaved,
}: LeadFormProps & {
  latest?: LeadRow;
  initialNotes: string;
  operator?: string;
  replace: (row: LeadRow, notes: string) => void;
}) {
  const qc = useQueryClient();
  const people = usePeople().data ?? [];
  const partners = (usePartners().data ?? []).filter((p) => p.active || p.id === lead?.channelPartnerId);
  const developments = (useProjects().data ?? []).filter(
    (p) => p.type === 'development' && (p.status === 'active' || p.id === lead?.projectId),
  );

  const [name, setName] = useState(lead?.name ?? '');
  const [phone, setPhone] = useState(lead?.phone ?? '');
  const [email, setEmail] = useState(lead?.email ?? '');
  const [path, setPath] = useState<SalePath>(lead?.path ?? 'turnkey');
  const [source, setSource] = useState<LeadSource>(lead?.source ?? 'walk_in');
  const [channelPartnerId, setPartner] = useState(lead?.channelPartnerId ?? '');
  // Pass 13, 2.6: the client who sent a referral lead.
  const [referredBy, setReferredBy] = useState(lead?.referredByPartyId ?? '');
  const clients = (useParties().data ?? []).filter((p) => p.type === 'client' && (p.active || p.id === lead?.referredByPartyId));
  const [location, setLocation] = useState(lead?.location ?? '');
  const [plotArea, setPlotArea] = useState(lead?.plotAreaSqft ? String(Number(lead.plotAreaSqft)) : '');
  const [plotDimensions, setDims] = useState(lead?.plotDimensions ?? '');
  const [projectId, setProjectId] = useState(lead?.projectId ?? '');
  const [budgetPaise, setBudget] = useState<number | null>(lead?.budgetPaise ?? null);
  const [tierInterest, setTier] = useState<QuoteTier | ''>(lead?.tierInterest ?? '');
  const [assignedTo, setAssigned] = useState(lead?.assignedTo ?? '');
  const [notes, setNotes] = useState(initialNotes);
  const [reviewed, setReviewed] = useState('');
  const [checking, setChecking] = useState(false);
  const submitting = useRef(false);
  const [tried, setTried] = useState(false);

  const body = {
    name: name.trim(),
    phone: phone.replace(/\s/g, ''),
    email: orNull(email),
    path,
    source,
    channelPartnerId: source === 'channel_partner' ? channelPartnerId || null : null,
    referredByPartyId: source === 'referral' ? referredBy || null : null,
    location: orNull(location),
    plotAreaSqft: path === 'turnkey' && plotArea.trim() ? areaText(plotArea) : null,
    plotDimensions: path === 'turnkey' ? orNull(plotDimensions) : null,
    projectId: path === 'unit' ? projectId || null : null,
    budgetPaise,
    tierInterest: path === 'turnkey' ? tierInterest || null : null,
    assignedTo: assignedTo || null,
    notes: orNull(notes),
  };
  const parsed = leadCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};

  const number = contactNumber(body.phone);
  const address = body.email?.toLowerCase();
  const matches = lead
    ? []
    : (existingLeads ?? []).filter(
        (row) => (!!number && contactNumber(row.phone) === number) || (!!address && row.email?.toLowerCase() === address),
      );
  const matchKey = matches.length ? JSON.stringify([number, address, matches.map((row) => [row.id, row.updatedAt])]) : '';
  const changed = lead && latest && lead.updatedAt !== latest.updatedAt;
  const keepNotes = lead && latest && lead.notes === latest.notes && notes !== (lead.notes ?? '');
  const sameAccount = () => {
    const current = qc.getQueryData<SessionUser>(ME_KEY);
    return current?.id === operator && current?.active && current.role !== 'supervisor';
  };
  const save = useMutation({
    mutationFn: () => {
      if (!operator || !sameAccount()) throw new ApiError(409, 'LEAD_OPERATOR_CHANGED', RECOVERY.otherLogin('lead'));
      const headers = { 'x-expected-operator-id': operator };
      return lead
        ? api<LeadDetail>(`/api/leads/${lead.id}`, {
            method: 'PATCH',
            body,
            headers: { ...headers, 'if-match': JSON.stringify(lead.updatedAt) },
          })
        : api<LeadDetail>('/api/leads', { method: 'POST', body, headers });
    },
    onSettled: () => {
      submitting.current = false;
    },
    onError: (error) => {
      if (error instanceof ApiError && ([401, 403, 404].includes(error.status) || error.code === 'LEAD_OPERATOR_CHANGED'))
        onDenied?.(error);
    },
    onSuccess: async (saved) => {
      if (!sameAccount() || (lead && saved.id !== lead.id)) return;
      qc.setQueryData(leadKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      if (sameAccount()) onSaved(saved);
    },
  });
  const needsCheck =
    readFailed || (save.isError && (!(save.error instanceof ApiError) || save.error.status >= 500 || save.error.code === 'LEAD_CHANGED'));
  const blocked =
    !operator || checking || save.isPending || changed || !!(needsCheck && checkSaved) || (!!matchKey && reviewed !== matchKey);
  const check = async () => {
    if (!checkSaved || checking) return;
    setChecking(true);
    try {
      if (await checkSaved()) {
        save.reset();
        setReviewed('');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <Drawer
      title={lead ? `Edit ${lead.leadNo}` : 'New lead'}
      description={lead ? lead.name : 'Someone interested in building with us or buying a unit.'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="lead-form" disabled={blocked} loading={save.isPending}>
            {lead ? 'Save changes' : 'Add lead'}
          </Button>
        </>
      }
    >
      <form
        id="lead-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!parsed.success || blocked || submitting.current) return;
          submitting.current = true;
          save.mutate();
        }}
      >
        <ErrorBanner error={save.error} shownBelow={needsCheck && checkSaved ? ['LEAD_CHANGED'] : undefined} />
        {needsCheck && checkSaved && (
          <Callout
            tone="warning"
            role="alert"
            title={lead ? 'Check the saved lead before editing' : 'Check existing enquiries before trying again'}
            action={
              <Button variant="secondary" size="sm" loading={checking} onClick={() => void check()}>
                {lead ? 'Check saved lead' : 'Check existing leads'}
              </Button>
            }
          >
            {save.error instanceof ApiError && save.error.code === 'LEAD_CHANGED' ? (
              <>
                <p className="recovery">{save.error.message}</p>
                <p>Checking does not submit them.</p>
              </>
            ) : (
              'Your entries are still here. Checking does not submit them.'
            )}
          </Callout>
        )}
        {changed && !readFailed && (
          <Callout tone="warning" role="alert" title="Saved lead changed">
            <p>
              Saved contact: {latest.name} · {latest.phone}. Using the saved version replaces the fields below. Copy any changes you need
              first.
            </p>
            {latest.notes !== lead.notes && <p className="mt-1 break-words">Saved notes: {latest.notes || 'None'}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {keepNotes && (
                <Button disabled={save.isPending} size="sm" onClick={() => replace(latest, notes)}>
                  Use saved details and keep my notes
                </Button>
              )}
              <Button variant="secondary" disabled={save.isPending} size="sm" onClick={() => replace(latest, latest.notes ?? '')}>
                Use saved version
              </Button>
            </div>
          </Callout>
        )}
        <FormSection title="Contact" icon={UserRound}>
          <Field label="Name" required error={errors.name} className="sm:col-span-2">
            <Input value={name} autoComplete="off" aria-invalid={!!errors.name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Phone" required error={errors.phone}>
            <Input
              type="tel"
              inputMode="tel"
              icon={Phone}
              value={phone}
              aria-invalid={!!errors.phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input type="email" value={email} aria-invalid={!!errors.email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {!!matchKey && (
            <Callout className="sm:col-span-2" title="Existing enquiries with this phone or email" role="status">
              <ul className="mb-3 max-h-36 space-y-1 overflow-auto">
                {matches.map((row) => (
                  <li key={row.id}>
                    <a target="_blank" rel="noopener noreferrer" className="font-medium underline" href={`/leads/${row.id}`}>
                      {row.leadNo} · {row.name}
                    </a>
                    {row.location && <span> · {row.location}</span>}
                  </li>
                ))}
              </ul>
              <Checkbox
                label="This is a separate enquiry"
                checked={reviewed === matchKey}
                onChange={(e) => setReviewed(e.target.checked ? matchKey : '')}
              />
            </Callout>
          )}
          <Field label="Source" error={errors.source}>
            <Select value={source} onChange={(e) => setSource(e.target.value as LeadSource)}>
              {LEAD_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {LEAD_SOURCE_LABEL[s]}
                </option>
              ))}
            </Select>
          </Field>
          {source === 'channel_partner' ? (
            <Field label="Channel partner" required error={errors.channelPartnerId}>
              <Select value={channelPartnerId} aria-invalid={!!errors.channelPartnerId} onChange={(e) => setPartner(e.target.value)}>
                <option value="">Choose the partner</option>
                {partners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.firmName ? ` · ${p.firmName}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Location" hint="Area or colony" error={errors.location}>
              <Input value={location} onChange={(e) => setLocation(e.target.value)} />
            </Field>
          )}
          {source === 'channel_partner' && (
            <Field label="Location" hint="Area or colony" error={errors.location} className="sm:col-span-2">
              <Input value={location} onChange={(e) => setLocation(e.target.value)} />
            </Field>
          )}
          {source === 'referral' && (
            <Field label="Referred by (optional)" hint="If one of our clients sent them" className="sm:col-span-2">
              <Select aria-label="Referred by (optional)" value={referredBy} onChange={(e) => setReferredBy(e.target.value)}>
                <option value="">Not one of our clients</option>
                {clients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </FormSection>

        <FormSection
          title="What they want"
          icon={path === 'turnkey' ? Home : Building2}
          description="Build on their own plot, or buy a unit in one of our developments."
        >
          <div className="sm:col-span-2">
            <SegmentedTabs
              label="Interest"
              value={path}
              onChange={setPath}
              tabs={[
                { id: 'turnkey', label: 'Build on their plot', icon: Home },
                { id: 'unit', label: 'Buy a unit', icon: Building2 },
              ]}
            />
          </div>
          {path === 'turnkey' ? (
            <>
              <Field label="Plot area (sq ft)" error={errors.plotAreaSqft}>
                <Input
                  inputMode="decimal"
                  className="tabular-nums"
                  value={plotArea}
                  aria-invalid={!!errors.plotAreaSqft}
                  onChange={(e) => setPlotArea(e.target.value)}
                />
              </Field>
              <Field label="Plot size" hint="e.g. 30 x 50" error={errors.plotDimensions}>
                <Input value={plotDimensions} onChange={(e) => setDims(e.target.value)} />
              </Field>
              <Field label="Tier of interest">
                <Select value={tierInterest} onChange={(e) => setTier(e.target.value as QuoteTier | '')}>
                  <option value="">Not sure yet</option>
                  {QUOTE_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {TIER_LABEL[t]}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          ) : (
            <Field label="Development" error={errors.projectId}>
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Any development</option>
                {developments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Budget" error={errors.budgetPaise}>
            <MoneyInput value={budgetPaise} invalid={!!errors.budgetPaise} onChange={setBudget} />
          </Field>
        </FormSection>

        <FormSection title="Follow-up" icon={UserRound}>
          <Field label="Assigned to" hint="Who calls them back">
            <Select value={assignedTo} onChange={(e) => setAssigned(e.target.value)}>
              <option value="">{lead ? 'Nobody' : 'Me'}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Notes" className="sm:col-span-2" error={errors.notes}>
            <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </FormSection>
      </form>
    </Drawer>
  );
}
