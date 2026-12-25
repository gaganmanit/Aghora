import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, Field, IconButton, Input, Select, Skeleton } from '../../components/ui';

/** Pass 11, 4.4 (research QA1): one name for each place on a site. */
export interface Place {
  id: string;
  projectId: string;
  name: string;
  floor: string | null;
  sort: number;
  active: boolean;
}

export const placesKey = (projectId: string) => ['quality', 'places', projectId];

export function usePlaces(projectId: string) {
  return useQuery({ queryKey: placesKey(projectId), queryFn: () => api<Place[]>(`/api/projects/${projectId}/places`), enabled: !!projectId });
}

const OTHER = 'other';

/**
 * Picks a place from the site's list, or Other with typed text. A picked place sends its id,
 * and the server fills the location with its name. With no list, it is the typed box alone.
 */
export function PlacePicker({
  projectId,
  placeId,
  location,
  onChange,
  label,
  placeholder,
  error,
}: {
  projectId: string;
  placeId: string | null;
  location: string;
  onChange: (v: { placeId: string | null; location: string }) => void;
  label: string;
  placeholder: string;
  error?: string;
}) {
  const places = usePlaces(projectId);
  const list = places.data ?? [];
  const [other, setOther] = useState(!placeId && location.trim() !== '');
  if (list.length === 0) {
    return (
      <Field label={label} error={error}>
        <Input value={location} maxLength={120} placeholder={placeholder} onChange={(e) => onChange({ placeId: null, location: e.target.value })} />
      </Field>
    );
  }
  const value = placeId ?? (other ? OTHER : '');
  return (
    <div className="space-y-2">
      <Field label={label} error={value === OTHER ? undefined : error}>
        <Select
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (v === OTHER) {
              setOther(true);
              onChange({ placeId: null, location: '' });
            } else {
              setOther(false);
              onChange({ placeId: v || null, location: list.find((p) => p.id === v)?.name ?? '' });
            }
          }}
        >
          <option value="">Choose the place</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={OTHER}>Other (type it)</option>
        </Select>
      </Field>
      {value === OTHER && (
        <Field label="Where, in your words" error={error}>
          <Input value={location} maxLength={120} placeholder={placeholder} onChange={(e) => onChange({ placeId: null, location: e.target.value })} />
        </Field>
      )}
    </div>
  );
}

/** The site's list of places. The owner and a manager fill it from the booked floors, add and retire places. */
export function PlacesCard({ projectId }: { projectId: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const titleId = useId();
  const [name, setName] = useState('');
  const editor = me?.role === 'owner' || me?.role === 'manager';
  const places = usePlaces(projectId);
  const done = () => qc.invalidateQueries({ queryKey: placesKey(projectId) });
  const fill = useMutation({ mutationFn: () => api<{ added: number }>(`/api/projects/${projectId}/places/fill`, { method: 'POST', body: {} }), onSuccess: done });
  const add = useMutation({
    mutationFn: () => api(`/api/projects/${projectId}/places`, { method: 'POST', body: { name: name.trim() } }),
    onSuccess: async () => {
      setName('');
      await done();
    },
  });
  const retire = useMutation({ mutationFn: (id: string) => api(`/api/places/${id}`, { method: 'PATCH', body: { active: false } }), onSuccess: done });
  const list = places.data ?? [];
  return (
    <Card aria-labelledby={titleId} titleId={titleId} title="Places on this site" description="Snags and inspections pick a place from this list, so the same room has one name." className="mb-5">
      <div className="space-y-3">
        {places.isPending ? (
          <Skeleton className="h-7 w-48" />
        ) : places.isError ? (
          // The plan card above says why a read failed; once is enough.
          <p className="text-sm text-slate-500">The places could not be loaded.</p>
        ) : list.length === 0 ? (
          <p className="text-sm text-slate-500">No places yet. Snags and inspections type where they are.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Places on this site">
            {list.map((p) => (
              <li key={p.id}>
                <Badge tone="slate">
                  <MapPin className="size-3" aria-hidden="true" />
                  <span>{p.name}</span>
                  {editor && <IconButton icon={X} size="sm" label={`Remove ${p.name}`} className="-mr-1 size-5" disabled={retire.isPending} onClick={() => retire.mutate(p.id)} />}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {editor && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="secondary" loading={fill.isPending} onClick={() => fill.mutate()}>
              Fill from the booked floors
            </Button>
            <form
              className="flex flex-1 flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim().length >= 2) add.mutate();
              }}
            >
              <Input aria-label="Place name" placeholder="e.g. Ground floor, Pooja room" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className="sm:w-72" />
              <Button type="submit" variant="secondary" icon={Plus} loading={add.isPending} disabled={name.trim().length < 2}>
                Add place
              </Button>
            </form>
          </div>
        )}
        <ErrorBanner error={fill.error ?? add.error ?? retire.error} />
      </div>
    </Card>
  );
}
