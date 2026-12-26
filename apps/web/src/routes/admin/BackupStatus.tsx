import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, DatabaseBackup } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Field, formatIstDate, Input, type BadgeTone } from '../../components/ui';
import { todayIst } from '../../workflow';

/** Pass 11, 4.8 (research D3): is the data backed up? Read from the backup's own status file. */
export type BackupState = 'ok' | 'local_only' | 'stale' | 'failed' | 'not_reported';
export interface BackupStatusBody {
  state: BackupState;
  label: string;
  finishedAt: string | null;
  sizeBytes: number | null;
  offsite: 'copied' | 'failed' | 'not_set' | null;
  step: string | null;
  ageHours: number | null;
  restoreDrillOn: string | null;
}

export const backupStatusKey = ['admin', 'backup-status'] as const;
const TONE: Record<BackupState, BadgeTone> = { ok: 'green', local_only: 'amber', stale: 'red', failed: 'red', not_reported: 'slate' };
const WORD: Record<BackupState, string> = { ok: 'Good', local_only: 'On this server only', stale: 'Old', failed: 'Failed', not_reported: 'Not reported' };
const ADVICE: Partial<Record<BackupState, string>> = {
  local_only: 'If the server is lost, this copy is lost with it. Ask whoever runs the server to set up the copy off the server.',
  stale: 'The nightly backup has not run for more than 36 hours. Ask whoever runs the server to check it.',
  failed: 'Ask whoever runs the server to look at the backup log tonight.',
  not_reported: 'The backup has not reported yet. It reports after its next nightly run.',
};

const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function useBackupStatus(enabled = true) {
  return useQuery({ queryKey: backupStatusKey, queryFn: () => api<BackupStatusBody>('/api/admin/backup-status'), enabled });
}

/** The owner's backup card in Settings, with the day of the last restore drill. */
export function BackupStatus() {
  const qc = useQueryClient();
  const status = useBackupStatus();
  const [drill, setDrill] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (status.data) setDrill(status.data.restoreDrillOn ?? '');
  }, [status.data]);
  const save = useMutation({
    mutationFn: () => api('/api/settings/backup.restore_drill_on', { method: 'PUT', body: { value: drill || null } }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: backupStatusKey });
    },
  });
  const s = status.data;
  return (
    <section id="backup" aria-labelledby="settings-backup" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <DatabaseBackup className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-backup" className="text-base font-semibold text-slate-900">
              Backup
            </h2>
            <p className="mt-0.5 text-label text-slate-500">What the last nightly backup said about itself. Only the owner sees this.</p>
          </div>
        </div>
        <div className="space-y-4">
          {/* A failed read is said in this card's own words, so a page-wide "No connection" is not said twice. */}
          {status.isError && !s && (
            <p className="text-sm text-slate-600">
              Cannot read the backup status just now.{' '}
              <button type="button" className="font-medium text-blue-700 hover:underline" onClick={() => void status.refetch()}>
                Retry
              </button>
            </p>
          )}
          <ErrorBanner error={save.error} />
          {s && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={TONE[s.state]} dot>
                  {WORD[s.state]}
                </Badge>
                <span className="text-sm text-slate-700">{s.label}</span>
              </div>
              {s.finishedAt && (
                <p className="text-sm text-slate-600">
                  Last run {formatIstDate(s.finishedAt)}
                  {s.ageHours !== null ? ` (${s.ageHours} hours ago)` : ''}
                  {s.sizeBytes !== null ? ` · ${size(s.sizeBytes)}` : ''}
                </p>
              )}
              {ADVICE[s.state] && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{ADVICE[s.state]}</p>}
              <p className="text-label text-slate-500">A backup is only proven by restoring it. Record the day of the last restore drill.</p>
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSaved(false);
                  save.mutate();
                }}
              >
                <Field label="Last restore drill" className="sm:w-56">
                  <Input type="date" max={todayIst()} value={drill} onChange={(e) => { setDrill(e.target.value); setSaved(false); }} />
                </Field>
                <Button type="submit" variant="secondary" loading={save.isPending} disabled={drill === (s.restoreDrillOn ?? '')}>
                  Save drill date
                </Button>
                {saved && (
                  <span role="status" className="inline-flex items-center gap-1 text-sm text-green-700">
                    <CircleCheck className="size-4" aria-hidden="true" /> Saved
                  </span>
                )}
              </form>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
