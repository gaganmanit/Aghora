import { coordinates } from '../../geolocation';
import { zodResolver } from '@hookform/resolvers/zod';
import { PROJECT_TYPES, projectCreateSchema } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Building2, LocateFixed, MapPin } from 'lucide-react';
import { Button, Callout, Field as FormField, FormActions, FormSection, Input, Select, Textarea, toast } from '../../components/ui';
import type { Party, Project } from './types';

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
    },
  });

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

  return (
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
  );
}
