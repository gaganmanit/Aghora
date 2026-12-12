import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, MapPin, MapPinOff } from 'lucide-react';
import { useId } from 'react';
import { api } from '../../api';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Card, Spinner } from '../../components/ui';
import type { AttendanceDayRecord } from './types';

const dayKey = (projectId: string, date: string) => ['attendance-day', projectId, date] as const;

/** The phone's position within 5 seconds, or nothing. */
function position(): Promise<{ lat: number; lng: number } | undefined> {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
  if (!geo) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), 5500);
    try {
      geo.getCurrentPosition(
        (p) => {
          clearTimeout(t);
          resolve({ lat: p.coords.latitude, lng: p.coords.longitude });
        },
        () => {
          clearTimeout(t);
          resolve(undefined);
        },
        { timeout: 5000, maximumAge: 60_000 },
      );
    } catch {
      clearTimeout(t);
      resolve(undefined);
    }
  });
}

/**
 * The day's group photo of the labour at a site (optional): opening the day records the
 * phone's position (flagged when outside the site's geofence), then the photos attach to it.
 */
export function GroupPhoto({ projectId, date, canMark }: { projectId: string; date: string; canMark: boolean }) {
  const qc = useQueryClient();
  const inputId = useId();
  const q = useQuery({
    queryKey: dayKey(projectId, date),
    queryFn: () =>
      api<{
        day:
          | (AttendanceDayRecord & {
              outsideGeofence?: boolean;
              distanceM?: number | null;
            })
          | null;
      }>(`/api/projects/${projectId}/attendance/${date}/day`),
  });
  const day = q.data?.day ?? null;
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      let id = day?.id;
      if (!id) {
        const pos = await position();
        id = (await api<{ day: AttendanceDayRecord }>(`/api/projects/${projectId}/attendance/${date}/day`, { method: 'POST', body: pos ?? {} })).day.id;
      }
      for (const f of files) await uploadAttachment('attendance_day', id, f);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: dayKey(projectId, date) }),
  });
  const open = day ? day.open : true;
  const photos = day?.attachments ?? [];
  if (q.isPending) return null;
  if (!canMark && photos.length === 0) return null;
  return (
    <Card
      title="Group photo"
      description={photos.length ? undefined : 'Optional: one photo of the day’s labour at the site.'}
      actions={
        day?.outsideGeofence ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-micro font-semibold text-amber-900">
            <MapPinOff className="size-3" aria-hidden="true" /> Taken outside the site{day.distanceM != null ? ` (${day.distanceM} m)` : ''}
          </span>
        ) : day?.lat != null ? (
          <span className="inline-flex items-center gap-1 text-label text-slate-500">
            <MapPin className="size-3.5" aria-hidden="true" /> At the site
          </span>
        ) : undefined
      }
      bodyClassName="space-y-3 p-4 md:p-5"
    >
      <ErrorBanner error={q.error ?? upload.error} />
      {photos.length > 0 && <AttachmentList files={photos} />}
      {canMark && open && (
        <label
          htmlFor={inputId}
          className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15"
        >
          <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
            {upload.isPending ? <Spinner /> : <Camera className="size-4" aria-hidden="true" />}
          </span>
          <span className="text-sm">
            <span className="block font-medium text-slate-900">{upload.isPending ? 'Uploading…' : photos.length ? 'Add another photo' : 'Take the group photo'}</span>
            <span className="block text-label text-slate-500">Your position is recorded with it</span>
          </span>
          <input
            id={inputId}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            disabled={upload.isPending}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) upload.mutate(files);
            }}
          />
        </label>
      )}
      {!open && photos.length === 0 && <p className="text-sm text-slate-500">No photo was taken this day.</p>}
    </Card>
  );
}
