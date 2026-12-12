import { WEATHER_LABEL, type AlignmentFlag, type DocStatus, type Weather } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { CloudDrizzle, Cloudy, CloudRain, Snowflake, Sun, ThermometerSun, Wind, type LucideIcon } from 'lucide-react';
import { api } from '../../api';
import { Badge, cn, StatusBadge } from '../../components/ui';
import { DPR_SUMMARY_KEY, type DprKpis } from './types';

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
