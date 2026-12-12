import { CONTRACT_MODEL_LABEL, MEASURE_DIMENSIONS, type ContractorModel, type MeasureType } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '../../api';
import { Badge, cn, StatusBadge } from '../../components/ui';
import { fmtQty, qtyUnit } from '../purchase/types';
import {
  CONTRACTORS_KEY,
  CONTRACTS_SUMMARY_KEY,
  mbDisplayStatus,
  NORMS_KEY,
  RATE_CARDS_KEY,
  woDisplayStatus,
  type ContractorRow,
  type ContractsSummary,
  type MbSummary,
  type Norm,
  type RateCard,
  type WoSummary,
} from './types';

export { fmtQty, qtyUnit };

export const useContractors = () =>
  useQuery({
    queryKey: CONTRACTORS_KEY,
    queryFn: () => api<ContractorRow[]>('/api/contractors'),
  });
export const useNorms = () => useQuery({ queryKey: NORMS_KEY, queryFn: () => api<Norm[]>('/api/norms') });
export const useRateCards = (enabled = true) =>
  useQuery({
    queryKey: RATE_CARDS_KEY,
    queryFn: () => api<RateCard[]>('/api/rate-cards'),
    enabled,
  });
export const useContractsSummary = (enabled = true) =>
  useQuery({
    queryKey: CONTRACTS_SUMMARY_KEY,
    queryFn: () => api<ContractsSummary>('/api/contracts/summary'),
    enabled,
  });

const MODEL_TONE: Record<ContractorModel, 'blue' | 'violet' | 'slate'> = {
  sqft_rate: 'blue',
  labour_only: 'violet',
  both: 'slate',
};

/** How a contractor is paid: item rates with material by us, labour only, or either. */
export function ModelBadge({ model, size = 'sm' }: { model: ContractorModel | null | undefined; size?: 'sm' | 'md' }) {
  if (!model) return <span className="text-label text-slate-400">No profile</span>;
  return (
    <Badge tone={MODEL_TONE[model]} size={size}>
      {CONTRACT_MODEL_LABEL[model]}
    </Badge>
  );
}

export const WoStatusBadge = ({ wo, size }: { wo: Pick<WoSummary, 'status' | 'workStatus'>; size?: 'sm' | 'md' }) => <StatusBadge status={woDisplayStatus(wo)} size={size} />;
export const MbStatusBadge = ({ mb, size }: { mb: Pick<MbSummary, 'status' | 'raBillId' | 'raBillNo'>; size?: 'sm' | 'md' }) => <StatusBadge status={mbDisplayStatus(mb)} size={size} />;

const num = (q: string | null | undefined) => (q ? Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '');

/** "4 × 5.4 × 3" for a measurement row (nos first when more than one), per the item's measure type. */
export function dimsText(
  measureType: MeasureType,
  l: {
    nos: string;
    length: string | null;
    breadth: string | null;
    height: string | null;
    qty?: string | null;
  },
): string {
  if (measureType === 'direct') return 'Direct quantity';
  if (measureType === 'count') return `${num(l.nos)} nos`;
  const dims = (measureType === 'area' ? (['length', 'breadth', 'height'] as const).filter((d) => !!l[d]) : (MEASURE_DIMENSIONS[measureType] as Array<'length' | 'breadth' | 'height'>)).map((d) =>
    num(l[d]),
  );
  return [Number(l.nos) !== 1 ? num(l.nos) : null, ...dims].filter(Boolean).join(' × ');
}

/** A signed quantity: deductions in red with a minus. */
export function SignedQty({ qty, unit, className }: { qty: string; unit: string; className?: string }) {
  const n = Number(qty);
  return <span className={cn('tabular-nums', n < 0 ? 'text-red-700' : 'text-slate-900', className)}>{n < 0 ? `− ${qtyUnit(String(-n), unit)}` : qtyUnit(qty, unit)}</span>;
}

/** Percent of `part` in `whole` (decimal strings), whole number. */
/** An RA bill's name before approval numbers it: "RA 2 (draft)" while a draft, plain "RA 2" once submitted. */
export const raBillName = (b: { docNo: string | null; raSeq: number; status: string }) => b.docNo ?? (b.status === 'draft' ? `RA ${b.raSeq} (draft)` : `RA ${b.raSeq}`);

export const pct = (part: string | number, whole: string | number) => {
  const w = Number(whole);
  return w > 0 ? Math.round((Number(part) / w) * 100) : 0;
};

/** A slim stacked bar: billed (green), verified not billed (blue), awaiting (amber), of the contract quantity. */
export function ScopeBar({ billed, verified, pending, whole, label, className }: { billed: string; verified: string; pending: string; whole: string; label: string; className?: string }) {
  const w = Number(whole);
  const part = (x: number) => (w > 0 ? Math.max(0, Math.min(100, (x / w) * 100)) : 0);
  const b = part(Number(billed));
  const v = Math.min(100 - b, part(Number(verified) - Number(billed)));
  const p = Math.min(100 - b - v, part(Number(pending)));
  return (
    <div role="img" aria-label={`${label}: ${pct(verified, whole)}% measured and verified`} className={cn('flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100', className)}>
      <div className="h-full bg-emerald-500" style={{ width: `${b}%` }} />
      <div className="h-full bg-blue-500" style={{ width: `${v}%` }} />
      <div className="h-full bg-amber-400" style={{ width: `${p}%` }} />
    </div>
  );
}

/** Legend dots for ScopeBar. */
export function ScopeLegend({ className }: { className?: string }) {
  const dot = (c: string, t: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('size-2 rounded-full', c)} aria-hidden="true" />
      {t}
    </span>
  );
  return (
    <span className={cn('flex flex-wrap gap-x-4 gap-y-1 text-label text-slate-500', className)}>
      {dot('bg-emerald-500', 'Billed')}
      {dot('bg-blue-500', 'Verified, not billed')}
      {dot('bg-amber-400', 'Awaiting verification')}
    </span>
  );
}

/** A small "label: value" fact used in mobile cards and side panels. */
export function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-micro font-medium tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-medium text-slate-900 tabular-nums">{children}</dd>
    </div>
  );
}
