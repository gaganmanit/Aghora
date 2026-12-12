import { LEAD_SOURCE_LABEL, LEAD_SOURCES, leadCreateSchema, QUOTE_TIERS, TIER_LABEL, type LeadSource, type QuoteTier, type SalePath } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Home, Phone, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Drawer, Field, FormSection, Input, SegmentedTabs, Select, Textarea } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { areaText, fieldErrors, orNull } from './form';
import { usePartners, usePeople } from './parts';
import { leadKey, SALES_ROOT, type LeadDetail, type LeadRow } from './types';

/** New lead or edit of one: who, how they found us, what they want (turnkey house or a unit) and who follows up. */
export function LeadForm({ lead, onClose, onSaved }: { lead?: LeadRow; onClose: () => void; onSaved: (l: LeadDetail) => void }) {
  const qc = useQueryClient();
  const people = usePeople().data ?? [];
  const partners = (usePartners().data ?? []).filter((p) => p.active || p.id === lead?.channelPartnerId);
  const developments = (useProjects().data ?? []).filter((p) => p.type === 'development' && (p.status === 'active' || p.id === lead?.projectId));

  const [name, setName] = useState(lead?.name ?? '');
  const [phone, setPhone] = useState(lead?.phone ?? '');
  const [email, setEmail] = useState(lead?.email ?? '');
  const [path, setPath] = useState<SalePath>(lead?.path ?? 'turnkey');
  const [source, setSource] = useState<LeadSource>(lead?.source ?? 'walk_in');
  const [channelPartnerId, setPartner] = useState(lead?.channelPartnerId ?? '');
  const [location, setLocation] = useState(lead?.location ?? '');
  const [plotArea, setPlotArea] = useState(lead?.plotAreaSqft ? String(Number(lead.plotAreaSqft)) : '');
  const [plotDimensions, setDims] = useState(lead?.plotDimensions ?? '');
  const [projectId, setProjectId] = useState(lead?.projectId ?? '');
  const [budgetPaise, setBudget] = useState<number | null>(lead?.budgetPaise ?? null);
  const [tierInterest, setTier] = useState<QuoteTier | ''>(lead?.tierInterest ?? '');
  const [assignedTo, setAssigned] = useState(lead?.assignedTo ?? '');
  const [notes, setNotes] = useState(lead?.notes ?? '');
  const [tried, setTried] = useState(false);

  const body = {
    name: name.trim(),
    phone: phone.replace(/\s/g, ''),
    email: orNull(email),
    path,
    source,
    channelPartnerId: source === 'channel_partner' ? channelPartnerId || null : null,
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

  const save = useMutation({
    mutationFn: () => (lead ? api<LeadDetail>(`/api/leads/${lead.id}`, { method: 'PATCH', body }) : api<LeadDetail>('/api/leads', { method: 'POST', body })),
    onSuccess: async (saved) => {
      qc.setQueryData(leadKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      onSaved(saved);
    },
  });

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
          <Button type="submit" form="lead-form" loading={save.isPending}>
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
          if (parsed.success) save.mutate();
        }}
      >
        <ErrorBanner error={save.error} />
        <FormSection title="Contact" icon={UserRound}>
          <Field label="Name" required error={errors.name} className="sm:col-span-2">
            <Input value={name} autoComplete="off" aria-invalid={!!errors.name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Phone" required error={errors.phone}>
            <Input type="tel" inputMode="tel" icon={Phone} value={phone} aria-invalid={!!errors.phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input type="email" value={email} aria-invalid={!!errors.email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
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
        </FormSection>

        <FormSection title="What they want" icon={path === 'turnkey' ? Home : Building2} description="Build on their own plot, or buy a unit in one of our developments.">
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
                <Input inputMode="decimal" className="tabular-nums" value={plotArea} aria-invalid={!!errors.plotAreaSqft} onChange={(e) => setPlotArea(e.target.value)} />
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
