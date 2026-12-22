import { WEATHER_LABEL, type AlignmentFlag, type DocStatus, type DocType, type Weather } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CloudDrizzle, Cloudy, CloudRain, Minus, Plus, Snowflake, Sun, ThermometerSun, Trash2, Wind, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { Badge, Card, cn, IconButton, Select, StatusBadge, type SelectProps } from '../../components/ui';
import { useProjects } from '../../masterData';
import type { Attachment } from '../../workflow';
import { DPR_SUMMARY_KEY, type Contractor, type DprKpis, type Person } from './types';
import { shrinkPhoto } from '../../components/shrinkPhoto';

// Site screens of two modules share this folder: daily progress reports (first half) and site
// stock control and assets (second half).

export const WEATHER_ICON: Record<Weather, LucideIcon> = {
  clear: Sun,
  hot: ThermometerSun,
  cloudy: Cloudy,
  light_rain: CloudDrizzle,
  heavy_rain: CloudRain,
  cold: Snowflake,
  windy: Wind,
};

export const useDprSummary = () =>
  useQuery({
    queryKey: DPR_SUMMARY_KEY,
    refetchOnWindowFocus: 'always',
    queryFn: () => api<DprKpis>('/api/dpr/summary'),
  });

/** "Sunny" etc. with its icon. */
export function WeatherChip({ weather, className }: { weather: Weather; className?: string }) {
  const Icon = WEATHER_ICON[weather];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-slate-700', className)}>
      <Icon className="size-4 text-slate-500" aria-hidden="true" />
      {WEATHER_LABEL[weather]}
    </span>
  );
}

/** A DPR's status: posted reads "Reviewed". */
export const dprDisplayStatus = (s: DocStatus) => (s === 'posted' ? 'reviewed' : s);
export const DprStatusBadge = ({ status, size }: { status: DocStatus; size?: 'sm' | 'md' }) => <StatusBadge status={dprDisplayStatus(status)} size={size} />;

const FLAG: Record<AlignmentFlag, { tone: 'green' | 'red' | 'amber' | 'slate'; label: string }> = {
  ok: { tone: 'green', label: 'Within norm' },
  over: { tone: 'red', label: 'Over norm' },
  under: { tone: 'amber', label: 'Under norm' },
  no_issue: { tone: 'slate', label: 'Nothing issued' },
};

/** A check's verdict. Material issued to work that no norm covers is shown as such, never as "within norm". */
export function AlignmentBadge({ flag, hasNorm = true, size = 'sm' }: { flag: AlignmentFlag; hasNorm?: boolean; size?: 'sm' | 'md' }) {
  const f = hasNorm ? FLAG[flag] : { tone: 'slate' as const, label: 'No norm set' };
  return (
    <Badge tone={f.tone} size={size} dot>
      {f.label}
    </Badge>
  );
}

/** "+12.5%" / "−8%" from basis points; "—" when nothing was expected. */
export function varianceText(bps: number | null): string {
  if (bps === null) return '—';
  const pct = bps / 100;
  const s = Math.abs(pct).toLocaleString('en-IN', { maximumFractionDigits: 1 });
  return pct > 0 ? `+${s}%` : pct < 0 ? `−${s}%` : '0%';
}

/** Hours lost as "3.5 h", or nothing. */
export const hoursText = (h: string | number | null | undefined) => (h == null || Number(h) === 0 ? null : `${Number(h).toLocaleString('en-IN', { maximumFractionDigits: 1 })} h lost`);

// --- site stock control and assets ----------------------------------------------------------

/** Active contractors (any role; supervisors cannot read the party master). */
export const useContractors = () => useQuery({ queryKey: ['site', 'contractors'], queryFn: () => api<Contractor[]>('/api/site/contractors'), staleTime: 5 * 60_000 });

/** People a tool or a snag can be given to: owners, managers and those on the site. */
export const usePeople = (projectId: string) =>
  useQuery({ queryKey: ['site', 'people', projectId], queryFn: () => api<Person[]>(`/api/site/people?projectId=${projectId}`), enabled: !!projectId, staleTime: 5 * 60_000 });

/** Active sites the user may work on (a supervisor's own; everyone's for the office). */
export function useSites() {
  const q = useProjects();
  return { ...q, data: q.data?.filter((p) => p.status === 'active') };
}

/** Whether the signed-in user sees money (supervisors do not). */
export function useSeesMoney() {
  const me = useMe().data;
  return !!me && me.role !== 'supervisor';
}

/** Site picker; the only site is chosen for the user (most supervisors have one). */
export function SiteSelect({ value, onChange, placeholder = 'Choose the site', exclude, ...rest }: Omit<SelectProps, 'onChange' | 'value'> & { value: string; onChange: (id: string) => void; placeholder?: string; exclude?: string }) {
  const sites = (useSites().data ?? []).filter((p) => p.id !== exclude);
  useEffect(() => {
    if (!value && sites.length === 1) onChange(sites[0]!.id);
  }, [value, sites, onChange]);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder}</option>
      {sites.map((p) => (
        <option key={p.id} value={p.id}>
          {p.code} · {p.name}
        </option>
      ))}
    </Select>
  );
}

export function ContractorSelect({ value, onChange, placeholder = 'No contractor', ...rest }: Omit<SelectProps, 'onChange' | 'value'> & { value: string; onChange: (id: string) => void; placeholder?: string }) {
  const list = useContractors().data ?? [];
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder}</option>
      {list.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
          {c.trade ? ` · ${c.trade}` : ''}
        </option>
      ))}
    </Select>
  );
}

export function PersonSelect({ projectId, value, onChange, placeholder = 'Choose a person', ...rest }: Omit<SelectProps, 'onChange' | 'value'> & { projectId: string; value: string; onChange: (id: string) => void; placeholder?: string }) {
  const list = usePeople(projectId).data ?? [];
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{placeholder}</option>
      {list.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name} · {p.role}
        </option>
      ))}
    </Select>
  );
}

function StepButton({ icon: Icon, label, disabled, onClick }: { icon: LucideIcon; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-14 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-xs ring-1 ring-slate-300 transition-colors ring-inset hover:bg-slate-50 active:bg-slate-100 disabled:opacity-40"
    >
      <Icon className="size-5" aria-hidden="true" strokeWidth={2.2} />
    </button>
  );
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

/** A big quantity box for phones, with − / + steps of one unit and the unit inside the box. */
export function QtyStepper({ label, value, onChange, unit, invalid, step = 1 }: { label: string; value: string; onChange: (v: string) => void; unit: string; invalid?: boolean; step?: number }) {
  const n = Number(value || 0);
  return (
    <div className="flex items-stretch gap-2">
      <StepButton icon={Minus} label={`One less ${unit}`} disabled={!(n > 0)} onClick={() => onChange(fmt(Math.max(0, n - step)))} />
      <div className="relative flex-1">
        <input
          aria-label={label}
          inputMode="decimal"
          placeholder="0"
          value={value}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value)}
          className="block h-14 w-full rounded-xl border border-slate-300 bg-white pr-16 pl-4 text-right text-2xl font-semibold text-slate-900 tabular-nums shadow-xs placeholder:text-slate-300 focus:border-blue-500 focus:ring-3 focus:ring-blue-500/15 focus:outline-none aria-[invalid=true]:border-red-500"
        />
        <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-sm font-medium text-slate-500">{unit}</span>
      </div>
      <StepButton icon={Plus} label={`One more ${unit}`} onClick={() => onChange(fmt((Number.isFinite(n) ? n : 0) + step))} />
    </div>
  );
}

function usePreviews(files: File[]) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const made = files.map((f) => URL.createObjectURL(f));
    setUrls(made);
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);
  return urls;
}

/**
 * Photos taken while filling a form, uploaded after the document is saved. Opens the camera on
 * a phone; already-uploaded photos (after a failed submit) cannot be removed here.
 */
export function PhotoPicker({
  files,
  onChange,
  uploaded = 0,
  required,
  invalid,
  hint = 'Opens the camera on a phone',
}: {
  files: File[];
  onChange: (files: File[]) => void;
  uploaded?: number;
  required?: boolean;
  invalid?: boolean;
  hint?: string;
}) {
  const id = useId();
  const previews = usePreviews(files);
  return (
    <div className="space-y-3">
      {previews.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {previews.map((p, i) => (
            <li key={p} className="relative">
              <img src={p} alt={`Photo ${i + 1}`} className="size-24 rounded-lg object-cover ring-1 ring-slate-200" />
              {i >= uploaded && (
                <IconButton
                  icon={Trash2}
                  size="sm"
                  label={`Remove photo ${i + 1}`}
                  className="absolute top-1 right-1 bg-white/90 shadow-sm ring-1 ring-slate-200 backdrop-blur-sm"
                  onClick={() => onChange(files.filter((_, j) => j !== i))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <label
        htmlFor={id}
        className={cn(
          'flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed bg-slate-50/60 px-4 py-3 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15',
          invalid ? 'border-red-400' : 'border-slate-300',
        )}
      >
        <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
          <Camera className="size-4" aria-hidden="true" />
        </span>
        <span className="text-sm">
          <span className="block font-medium text-slate-900">
            {files.length ? 'Take another photo' : 'Take a photo'}
            {required && !files.length && <span className="font-normal text-slate-500"> (needed)</span>}
          </span>
          <span className="block text-label text-slate-500">{hint}</span>
        </span>
        <input
          id={id}
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          className="sr-only"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = '';
            // Phone photos are shrunk before they are kept, so a site upload stays small.
            void Promise.all(picked.map((f) => shrinkPhoto(f))).then((small) => onChange([...files, ...small]));
          }}
        />
      </label>
      {invalid && (
        <p role="alert" className="text-label font-medium text-red-700">
          Add at least one photo.
        </p>
      )}
    </div>
  );
}

/** The photos card of a document: thumbnails, and the camera while it is a draft the user may change. */
export function PhotosCard({
  docType,
  docId,
  files,
  canAdd,
  inputId,
  queryKey,
  title = 'Photos',
  empty = 'No photos yet.',
}: {
  docType: DocType;
  docId: string;
  files: Attachment[];
  canAdd: boolean;
  inputId: string;
  queryKey: readonly unknown[];
  title?: string;
  empty?: string;
}) {
  const qc = useQueryClient();
  const headingId = useId();
  return (
    <Card title={<span id={headingId}>{title}</span>} aria-labelledby={headingId} bodyClassName="space-y-4 p-4 md:p-5">
      <AttachmentList files={files} empty={empty} />
      {canAdd && <FileCapture docType={docType} docId={docId} inputId={inputId} onUploaded={() => void qc.invalidateQueries({ queryKey })} />}
    </Card>
  );
}

/** A labelled figure in a row of small summary tiles (detail pages). */
export function Figure({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'red' | 'green' | 'amber' }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
      <p className="text-label font-medium text-slate-500">{label}</p>
      <p className={cn('mt-0.5 text-lg font-semibold tabular-nums', tone === 'red' ? 'text-red-700' : tone === 'green' ? 'text-emerald-700' : tone === 'amber' ? 'text-amber-800' : 'text-slate-900')}>{value}</p>
      {sub && <p className="mt-0.5 text-label text-slate-500">{sub}</p>}
    </div>
  );
}
