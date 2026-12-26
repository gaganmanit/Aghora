import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Checkbox, Dialog, formatDate } from '../../components/ui';
import { SALES_ROOT, type BookingStageRow } from './types';

export interface SiteMilestone {
  name: string;
  doneOn: string | null;
}

const MAX = 5;

/** "Done when: …" under a stage: its linked milestones, or the name match. */
export function DoneWhen({ stage, onEdit }: { stage: BookingStageRow; onEdit?: () => void }) {
  const linked = stage.siteMilestones?.length ? stage.siteMilestones.join(', ') : null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-label text-slate-500">
      <span>Done when: {linked ?? 'the stage name matches a site milestone'}</span>
      {onEdit && (
        <button type="button" className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline" aria-label={`Set Done when for ${stage.name}`} onClick={onEdit}>
          <Link2 className="size-3" aria-hidden="true" />
          Change
        </button>
      )}
    </p>
  );
}

/**
 * Pass 9, 2.3: pick the site milestones (work-order milestones and inspection keys of this site)
 * that finish a client stage, at most five; the stage is done on site when all of them are.
 * "Match by name" goes back to matching the stage's own name.
 */
export function StageSiteLinkDialog({ bookingId, projectId, stage, onClose }: { bookingId: string; projectId: string; stage: BookingStageRow; onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['sales', 'site-milestones', projectId], queryFn: () => api<SiteMilestone[]>(`/api/projects/${projectId}/site-milestones`) });
  const [picked, setPicked] = useState<string[]>(stage.siteMilestones ?? []);
  const save = useMutation({
    mutationFn: (siteMilestones: string[] | null) => api(`/api/bookings/${bookingId}/stages/${stage.id}/site-link`, { method: 'PUT', body: { siteMilestones } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      onClose();
    },
  });
  const toggle = (name: string) => setPicked((p) => (p.includes(name) ? p.filter((x) => x !== name) : p.length >= MAX ? p : [...p, name]));
  return (
    <Dialog
      title={`${stage.name}: done when`}
      description="Choose the site milestones that finish this stage. It counts as done on site when all of them are."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={() => save.mutate(null)} loading={save.isPending && save.variables === null}>
            Match by name
          </Button>
          <Button disabled={picked.length === 0} loading={save.isPending && save.variables !== null} onClick={() => save.mutate(picked)}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <ErrorBanner error={list.error ?? save.error} />
        {list.data && list.data.length === 0 && (
          <p className="text-sm text-slate-600">This site has no work-order milestones or inspections yet. Until it has, the stage is matched by its name.</p>
        )}
        {list.data?.map((m) => (
          <Checkbox
            key={m.name}
            label={m.name}
            description={m.doneOn ? `Done ${formatDate(m.doneOn)}` : 'Not done yet'}
            checked={picked.includes(m.name)}
            disabled={!picked.includes(m.name) && picked.length >= MAX}
            onChange={() => toggle(m.name)}
          />
        ))}
        {picked.length >= MAX && <p className="text-label text-slate-500">At most five milestones.</p>}
      </div>
    </Dialog>
  );
}
