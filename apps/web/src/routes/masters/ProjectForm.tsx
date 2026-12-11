import { zodResolver } from '@hookform/resolvers/zod';
import { PROJECT_TYPES, projectCreateSchema } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { btnPrimary, btnSecondary, inputClass } from '../../components/ui';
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
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      onDone();
    },
  });

  const useMyLocation = () => {
    setLocError(null);
    if (!navigator.geolocation) return setLocError('Location is not available on this device.');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setValue('geofenceLat', Number(pos.coords.latitude.toFixed(6)), { shouldDirty: true });
        setValue('geofenceLng', Number(pos.coords.longitude.toFixed(6)), { shouldDirty: true });
        setValue('geofenceRadiusM', 200, { shouldDirty: true });
      },
      () => setLocError('Could not get your location. Allow location access or type the values.'),
    );
  };

  return (
    <form onSubmit={handleSubmit((d) => save.mutate(d))} noValidate className="space-y-4">
      <ErrorBanner error={save.error} setError={setError as never} />
      <FormField label="Project code" error={errors.code?.message}>
        <input className={inputClass} aria-invalid={!!errors.code} {...register('code')} />
      </FormField>
      <FormField label="Project name" error={errors.name?.message}>
        <input className={inputClass} aria-invalid={!!errors.name} {...register('name')} />
      </FormField>
      <FormField label="Type" error={errors.type?.message}>
        <select className={inputClass} {...register('type')}>
          {PROJECT_TYPES.map((t) => (
            <option key={t} value={t}>{t === 'turnkey' ? 'Turnkey' : 'Development'}</option>
          ))}
        </select>
      </FormField>
      <FormField label="Client" error={errors.clientPartyId?.message}>
        <select className={inputClass} {...register('clientPartyId', { setValueAs: (v) => v || null })}>
          <option value="">No client</option>
          {clients.data?.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </FormField>
      <FormField label="Site address" error={errors.siteAddress?.message}>
        <textarea className={inputClass} rows={2} aria-invalid={!!errors.siteAddress} {...register('siteAddress')} />
      </FormField>
      <FormField label="State code" hint="2 digits, e.g. 27" error={errors.stateCode?.message}>
        <input className={inputClass} inputMode="numeric" aria-invalid={!!errors.stateCode} {...register('stateCode')} />
      </FormField>
      <fieldset className="space-y-3 rounded-lg border border-slate-300 p-3">
        <legend className="px-1 text-sm font-medium">Site geofence for attendance (optional)</legend>
        <FormField label="Latitude" error={errors.geofenceLat?.message}>
          <input className={inputClass} inputMode="decimal" aria-invalid={!!errors.geofenceLat} {...register('geofenceLat', { setValueAs: num })} />
        </FormField>
        <FormField label="Longitude" error={errors.geofenceLng?.message}>
          <input className={inputClass} inputMode="decimal" {...register('geofenceLng', { setValueAs: num })} />
        </FormField>
        <FormField label="Radius (metres)" error={errors.geofenceRadiusM?.message}>
          <input className={inputClass} inputMode="numeric" {...register('geofenceRadiusM', { setValueAs: num })} />
        </FormField>
        <button type="button" className={btnSecondary} onClick={useMyLocation}>Use my location</button>
        {locError && <p role="alert" className="text-sm text-red-700">{locError}</p>}
      </fieldset>
      <button type="submit" className={btnPrimary} disabled={save.isPending}>
        {save.isPending ? 'Saving…' : project ? 'Save changes' : 'Create'}
      </button>
    </form>
  );
}
