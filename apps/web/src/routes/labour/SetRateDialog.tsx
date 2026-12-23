import { can, LABOUR_SKILL_LABEL, rupeesToPaise, type LabourSkill } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IndianRupee } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, Field, formatDate, Input, toast } from '../../components/ui';

interface RateToSet {
  id: string;
  name: string;
  phone: string | null;
  skill: LabourSkill | null;
  createdAt: string;
}

export const RATE_TO_SET_KEY = ['labourers', 'rate-to-set'] as const;

function rupeesOrNull(text: string): number | null {
  try {
    const p = rupeesToPaise(text);
    return p > 0 ? p : null;
  } catch {
    return null;
  }
}

/** Pass 9, 4.1: the office sets the daily rate of a labourer added on site. */
export function SetRateDialog({ labourer, onClose }: { labourer: RateToSet; onClose: () => void }) {
  const qc = useQueryClient();
  const [rate, setRate] = useState('');
  const paise = rupeesOrNull(rate);
  const save = useMutation({
    mutationFn: () => api(`/api/labourers/${labourer.id}/rate`, { method: 'PUT', body: { dailyRatePaise: paise } }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: RATE_TO_SET_KEY }), qc.invalidateQueries({ queryKey: ['parties'] })]);
      toast.success(`Daily rate of ${labourer.name} saved`);
      onClose();
    },
  });
  return (
    <Dialog
      title={`Set the daily rate of ${labourer.name}`}
      description="His wage sheet waits for this rate."
      onClose={onClose}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={paise === null} onClick={() => save.mutate()}>
            Save rate
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Daily rate (₹)" required hint={labourer.skill ? `Skill: ${LABOUR_SKILL_LABEL[labourer.skill]}` : undefined}>
          <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Pass 9, 4.1: "New on site, rate to set", with Set rate, for whoever makes wage sheets. Never a supervisor. */
export function RateToSetPanel() {
  const me = useMe().data;
  const allowed = !!me && me.role !== 'supervisor' && can(me.role, 'wages.create');
  const q = useQuery({ queryKey: RATE_TO_SET_KEY, queryFn: () => api<RateToSet[]>('/api/labourers/rate-to-set'), enabled: allowed });
  const [setting, setSetting] = useState<RateToSet | null>(null);
  if (!allowed || !q.data?.length) return <ErrorBanner error={allowed ? q.error : null} />;
  return (
    <Callout tone="warning" title="New on site, rate to set">
      <p>Wage sheets wait until each new labourer has a daily rate.</p>
      <ul className="mt-2 divide-y divide-amber-200/70">
        {q.data.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="font-medium">{l.name}</span>
              <span className="text-label text-amber-900/80">
                {' '}
                · {l.skill ? LABOUR_SKILL_LABEL[l.skill] : 'Skill not given'} · added {formatDate(l.createdAt.slice(0, 10))}
              </span>
            </span>
            <Button size="sm" variant="secondary" icon={IndianRupee} aria-label={`Set rate for ${l.name}`} onClick={() => setSetting(l)}>
              Set rate
            </Button>
          </li>
        ))}
      </ul>
      {setting && <SetRateDialog labourer={setting} onClose={() => setSetting(null)} />}
    </Callout>
  );
}
