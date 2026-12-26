import { coordinates } from '../../geolocation';
import { zodResolver } from '@hookform/resolvers/zod';
import { GST_SCHEME_LABEL, GST_SCHEMES, PROJECT_TYPES, projectCreateSchema, type GstScheme } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { useMe } from '../../auth';
import { useAccounts } from '../../masterData';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Building2, Landmark, LocateFixed, MapPin } from 'lucide-react';
import { Button, Callout, Field as FormField, FormActions, FormSection, Input, Select, Textarea, toast } from '../../components/ui';
import type { Account, Party, Project } from './types';

interface ProjectValues {
  code: string;
  name: string;
  type: 'turnkey' | 'development';
  clientPartyId: string | null;
  siteAddress: string;
  stateCode: string;
  geofenceLat: number | null;
  geofenceLng: number | null;
  geofenceRadiusM: number | null;
  gstScheme: GstScheme | null;
}

/** Number input text -> number, blank -> null. */
const num = (v: unknown) => (v === '' || v == null ? null : Number(v));
const resolver = zodResolver(projectCreateSchema) as unknown as Resolver<ProjectValues>;

export function ProjectForm({ project, onDone }: { project?: Project; onDone: () => void }) {
  const qc = useQueryClient();
  const [locError, setLocError] = useState<string | null>(null);
  const clients = useQuery({ queryKey: ['parties', 'client'], queryFn: () => api<Party[]>('/api/parties?type=client') });
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors },
  } = useForm<ProjectValues>({
    resolver,
    defaultValues: {
      code: project?.code ?? '',
      name: project?.name ?? '',
      type: project?.type ?? 'turnkey',
      clientPartyId: project?.clientPartyId ?? null,
      siteAddress: project?.siteAddress ?? '',
      stateCode: project?.stateCode ?? '',
      geofenceLat: project?.geofenceLat ?? null,
      geofenceLng: project?.geofenceLng ?? null,
      geofenceRadiusM: project?.geofenceRadiusM ?? null,
      gstScheme: project?.gstScheme ?? null,
    },
  });
  const type = watch('type');

  const save = useMutation({
    mutationFn: (body: ProjectValues) =>
      project
        ? api<Project>(`/api/projects/${project.id}`, { method: 'PATCH', body })
        : api<Project>('/api/projects', { method: 'POST', body }),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success(project ? 'Project saved' : 'Project created', `${saved.code} ${saved.name}`);
      onDone();
    },
  });

  const useMyLocation = () => {
    setLocError(null);
    if (!navigator.geolocation) return setLocError('Location is not available on this device.');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const point = coordinates(pos.coords);
        if (!point) return setLocError('Could not get your location. Try again or type the values.');
        setValue('geofenceLat', Number(point.lat.toFixed(6)), { shouldDirty: true });
        setValue('geofenceLng', Number(point.lng.toFixed(6)), { shouldDirty: true });
        setValue('geofenceRadiusM', 200, { shouldDirty: true });
      },
      () => setLocError('Could not get your location. Allow location access or type the values.'),
    );
  };

  const owner = useMe().data?.role === 'owner';
  return (
    <>
    <form onSubmit={handleSubmit((d) => save.mutate(d))} noValidate className="flex flex-col gap-6">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormSection title="Project" description="How the project appears on vouchers, bills and reports." icon={Building2}>
        <FormField label="Project code" hint="Short, e.g. RV-01" error={errors.code?.message}>
          <Input aria-invalid={!!errors.code} {...register('code')} />
        </FormField>
        <FormField label="Type" error={errors.type?.message}>
          <Select {...register('type')}>
            {PROJECT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t === 'turnkey' ? 'Turnkey' : 'Development'}
              </option>
            ))}
          </Select>
        </FormField>
        {/* Pass 13, 2.7 (research J1): the office picks the scheme; the CA confirms it. */}
        <FormField
          label="GST scheme (CA to confirm)"
          hint="Once the project has an approved invoice, only the owner changes it."
          error={errors.gstScheme?.message}
          className="sm:col-span-2"
        >
          <Select {...register('gstScheme', { setValueAs: (v) => v || null })}>
            <option value="">{type === 'turnkey' ? `Not set: ${GST_SCHEME_LABEL.works_with_credit.toLowerCase()}` : 'Not set: GST at the unit rate in Settings'}</option>
            {GST_SCHEMES.map((g) => (
              <option key={g} value={g}>
                {GST_SCHEME_LABEL[g]}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Project name" error={errors.name?.message} className="sm:col-span-2">
          <Input aria-invalid={!!errors.name} {...register('name')} />
        </FormField>
        <FormField label="Client" error={errors.clientPartyId?.message} className="sm:col-span-2">
          <Select {...register('clientPartyId', { setValueAs: (v) => v || null })}>
            <option value="">No client</option>
            {clients.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </FormField>
      </FormSection>

      <FormSection title="Site" description="The state code decides CGST/SGST or IGST on invoices." icon={MapPin}>
        <FormField label="Site address" error={errors.siteAddress?.message} className="sm:col-span-2">
          <Textarea rows={2} aria-invalid={!!errors.siteAddress} {...register('siteAddress')} />
        </FormField>
        <FormField label="State code" hint="2 digits, e.g. 27" error={errors.stateCode?.message}>
          <Input inputMode="numeric" aria-invalid={!!errors.stateCode} {...register('stateCode')} />
        </FormField>
      </FormSection>

      <FormSection
        title="Site geofence for attendance (optional)"
        description="Attendance marked outside this circle is flagged for review."
        icon={LocateFixed}
        gridClassName="grid gap-4 sm:grid-cols-3"
      >
        <FormField label="Latitude" error={errors.geofenceLat?.message}>
          <Input inputMode="decimal" aria-invalid={!!errors.geofenceLat} {...register('geofenceLat', { setValueAs: num })} />
        </FormField>
        <FormField label="Longitude" error={errors.geofenceLng?.message}>
          <Input inputMode="decimal" {...register('geofenceLng', { setValueAs: num })} />
        </FormField>
        <FormField label="Radius (metres)" error={errors.geofenceRadiusM?.message}>
          <Input inputMode="numeric" {...register('geofenceRadiusM', { setValueAs: num })} />
        </FormField>
        <div className="sm:col-span-3">
          <Button type="button" variant="secondary" size="sm" icon={LocateFixed} onClick={useMyLocation}>
            Use my location
          </Button>
        </div>
        {locError && (
          <Callout tone="danger" role="alert" className="sm:col-span-3">
            {locError}
          </Callout>
        )}
      </FormSection>

      <FormActions>
        <Button type="button" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? 'Saving…' : project ? 'Save changes' : 'Create'}
        </Button>
      </FormActions>
    </form>
    {project?.type === 'development' && owner && <ReraSettings project={project} />}
    </>
  );
}

/** Pass 8, 2.5: bank ledgers under Bank Accounts (1120), the only ones that can be the RERA account. */
export const reraBankAccounts = (accounts: Account[]) => {
  const banks = new Set(accounts.filter((a) => a.systemKey === '1120').map((a) => a.id));
  return accounts.filter((a) => a.isCashBank && !a.isGroup && a.active && !!a.parentId && banks.has(a.parentId));
};

/** Pass 8, 2.5: the owner names the RERA registration and the separate bank account holding 70% of collections. */
function ReraSettings({ project }: { project: Project & { reraNo?: string | null; reraAccountId?: string | null; reraAccountFrom?: string | null } }) {
  const qc = useQueryClient();
  const banks = reraBankAccounts(useAccounts().data ?? []);
  const [reraNo, setReraNo] = useState(project.reraNo ?? '');
  const [accountId, setAccountId] = useState(project.reraAccountId ?? '');
  // Pass 9, 2.6: money counts from this day (blank: today when the account is saved). Changing the
  // date of the same account needs a reason.
  const [from, setFrom] = useState(project.reraAccountFrom ?? '');
  const [reason, setReason] = useState('');
  const sameAccount = !!accountId && accountId === project.reraAccountId;
  const fromChanged = !!from && from !== (sameAccount ? project.reraAccountFrom : null);
  const needsReason = sameAccount && !!project.reraAccountFrom && fromChanged;
  const save = useMutation({
    mutationFn: () =>
      api<Project>(`/api/projects/${project.id}/rera`, {
        method: 'PUT',
        body: {
          reraNo: reraNo.trim() || null,
          reraAccountId: accountId || null,
          ...(accountId && fromChanged ? { reraAccountFrom: from } : {}),
          ...(needsReason ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success('RERA account saved', `${project.code} ${project.name}`);
    },
  });
  return (
    <section aria-labelledby="project-rera" className="mt-6 flex flex-col gap-4 border-t border-slate-200 pt-6">
      <div className="flex items-start gap-3">
        <Landmark className="mt-0.5 size-5 text-slate-500" aria-hidden />
        <div>
          <h3 id="project-rera" className="text-sm font-semibold text-slate-900">RERA account</h3>
          <p className="text-label text-slate-500">70% of the money from buyers must be held in a separate bank account. Only the owner changes this.</p>
        </div>
      </div>
      <ErrorBanner error={save.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="RERA registration number">
          <Input value={reraNo} maxLength={60} onChange={(e) => setReraNo(e.target.value)} />
        </FormField>
        <FormField label="RERA bank account" hint="A bank ledger under Bank Accounts (1120)">
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Not chosen</option>
            {banks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </Select>
        </FormField>
        {accountId && (
          <FormField label="Counted from" hint="The day the bank designated the account. Money before it is shown apart, not counted. Blank: today.">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </FormField>
        )}
        {needsReason && (
          <FormField label="Why does the date change?" hint="At least 5 characters; kept in the audit log">
            <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </FormField>
        )}
      </div>
      <div>
        <Button type="button" variant="secondary" loading={save.isPending} disabled={needsReason && reason.trim().length < 5} onClick={() => save.mutate()}>
          Save RERA account
        </Button>
      </div>
    </section>
  );
}
