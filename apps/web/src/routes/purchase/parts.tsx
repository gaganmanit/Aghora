import { aggregateQtyToMilli, milliToQty, qtyToMilli, type VerificationStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '../../api';
import { Badge, cn, StatusBadge } from '../../components/ui';
import {
  fmtQty,
  indentDisplayStatus,
  ITEMS_KEY,
  poDisplayStatus,
  VENDOR_ITEMS_KEY,
  VENDORS_KEY,
  type IndentSummary,
  type Item,
  type PoSummary,
  type VendorItem,
  type VendorRow,
} from './types';

export const useItems = () => useQuery({ queryKey: ITEMS_KEY, queryFn: () => api<Item[]>('/api/items') });
export const useVendors = (enabled = true) => useQuery({ queryKey: VENDORS_KEY, queryFn: () => api<VendorRow[]>('/api/vendors'), enabled });
export const useVendorItems = (enabled = true) =>
  useQuery({ queryKey: VENDOR_ITEMS_KEY, queryFn: () => api<VendorItem[]>('/api/vendor-items'), enabled });

const VERIFICATION: Record<VerificationStatus, { tone: 'green' | 'amber' | 'red'; label: string; icon: typeof ShieldCheck }> = {
  verified: { tone: 'green', label: 'Verified', icon: ShieldCheck },
  unverified: { tone: 'amber', label: 'Not verified', icon: ShieldAlert },
  rejected: { tone: 'red', label: 'Rejected', icon: ShieldX },
};

/** A vendor's physical-verification state as a pill with a shield. */
export function VerificationBadge({ status, size = 'md' }: { status: VerificationStatus; size?: 'sm' | 'md' }) {
  const v = VERIFICATION[status];
  return (
    <Badge tone={v.tone} size={size}>
      <v.icon className={size === 'sm' ? 'size-3' : 'size-3.5'} aria-hidden="true" />
      {v.label}
    </Badge>
  );
}

export const PoStatusBadge = ({ po, size }: { po: Pick<PoSummary, 'status' | 'receiptStatus'>; size?: 'sm' | 'md' }) => (
  <StatusBadge status={poDisplayStatus(po)} size={size} />
);

export const IndentStatusBadge = ({ indent, size }: { indent: Pick<IndentSummary, 'status' | 'orderStatus'>; size?: 'sm' | 'md' }) => (
  <StatusBadge status={indentDisplayStatus(indent)} size={size} />
);

/**
 * A thin bar for "how much of this has arrived". `done` (accepted) fills blue, reaching
 * green when complete; `extra` (e.g. rejected) shows as an amber tail.
 */
export function ProgressBar({ pct, extraPct = 0, label, className }: { pct: number; extraPct?: number; label: string; className?: string }) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const x = Math.max(0, Math.min(100 - p, Math.round(extraPct)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p}
      className={cn('flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100', className)}
    >
      <div className={cn('h-full transition-[width]', p >= 100 ? 'bg-emerald-500' : 'bg-blue-500')} style={{ width: `${p}%` }} />
      {x > 0 && <div className="h-full bg-amber-400" style={{ width: `${x}%` }} />}
    </div>
  );
}

/** Share (0-100) of `part` in `whole`, both decimal strings. */
export const pctOf = (part: string, whole: string) => {
  const w = Number(whole);
  return w > 0 ? (Number(part) / w) * 100 : 0;
};

/** "40 of 100 bag" with the first figure emphasised. */
export function QtyOf({ part, whole, unit }: { part: string; whole: string; unit: string }) {
  return (
    <span className="tabular-nums">
      <span className="font-medium text-slate-900">{Number(part).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</span>
      <span className="text-slate-500">
        {' '}
        of {Number(whole).toLocaleString('en-IN', { maximumFractionDigits: 3 })} {unit}
      </span>
    </span>
  );
}

/** Keeps a decimal string to 3 places, without trailing zeros. */
export const cleanQty = (n: number) => fmtQty(n.toFixed(3));

/** Subtract the database quantities exactly before trimming display zeros. */
export function remainingQuantity(requested: string, committed: string): string {
  const difference = qtyToMilli(requested) - aggregateQtyToMilli(committed);
  return difference <= 0n ? '0' : fmtQty(milliToQty(difference));
}
