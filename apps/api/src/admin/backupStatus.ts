import { readFile } from 'node:fs/promises';

/**
 * Pass 11, 4.8 (research D3): is the data backed up? `deploy/backup.sh` writes a status file at the
 * end of every run, through the api container, to the files volume. This reads it. It never reads
 * Done from the schedule: no file, or an unreadable one, is "not reported". The file holds no
 * remote name, key, recipient or path, and only its allowed keys are ever passed on.
 */
export const BACKUP_STATUS_DEFAULT = '/data/files/_system/backup-status.json';
/** A backup older than this is stale: one missed night is allowed before the owner is told. */
export const BACKUP_STALE_HOURS = 36;

export type BackupState = 'ok' | 'local_only' | 'stale' | 'failed' | 'not_reported';

export interface BackupStatus {
  state: BackupState;
  /** Plain words for the state. */
  label: string;
  finishedAt: string | null;
  sizeBytes: number | null;
  offsite: 'copied' | 'failed' | 'not_set' | null;
  /** The step a failed run stopped at. */
  step: string | null;
  ageHours: number | null;
}

const STEP_LABEL: Record<string, string> = {
  start: 'starting',
  database: 'copying the database',
  files: 'copying the uploaded files',
  check: 'checking the copies',
  save: 'saving the copies',
};

export function backupStatusFile(): string {
  return process.env.BACKUP_STATUS_FILE || BACKUP_STATUS_DEFAULT;
}

/** The four allowed keys (and `step` on a failure), checked; anything else in the file is dropped. */
function parse(text: string): { finishedAt: string; ok: boolean; sizeBytes: number | null; offsite: BackupStatus['offsite']; step: string | null } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.finishedAt !== 'string' || Number.isNaN(Date.parse(r.finishedAt)) || typeof r.ok !== 'boolean') return null;
  const offsite = r.offsite === 'copied' || r.offsite === 'failed' || r.offsite === 'not_set' ? r.offsite : null;
  const sizeBytes = typeof r.sizeBytes === 'number' && Number.isFinite(r.sizeBytes) && r.sizeBytes >= 0 ? r.sizeBytes : null;
  const step = typeof r.step === 'string' && r.step in STEP_LABEL ? r.step : r.ok ? null : 'start';
  return { finishedAt: new Date(r.finishedAt).toISOString(), ok: r.ok, sizeBytes, offsite, step };
}

export async function backupStatus(now: Date, file = backupStatusFile()): Promise<BackupStatus> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    text = '';
  }
  const s = text ? parse(text) : null;
  if (!s) {
    return { state: 'not_reported', label: 'Not reported: no backup has said how it went yet', finishedAt: null, sizeBytes: null, offsite: null, step: null, ageHours: null };
  }
  const ageHours = Math.max(0, Math.floor((now.getTime() - Date.parse(s.finishedAt)) / 3_600_000));
  const base = { finishedAt: s.finishedAt, sizeBytes: s.ok ? s.sizeBytes : null, offsite: s.offsite, step: s.ok ? null : s.step, ageHours };
  if (!s.ok) return { ...base, state: 'failed', label: `Last backup failed while ${STEP_LABEL[s.step ?? 'start']}` };
  if (ageHours > BACKUP_STALE_HOURS) return { ...base, state: 'stale', label: `No backup for ${ageHours} hours` };
  if (s.offsite !== 'copied') return { ...base, state: 'local_only', label: 'On this server only: the copy off the server was not made' };
  return { ...base, state: 'ok', label: 'Backed up and copied off the server' };
}
