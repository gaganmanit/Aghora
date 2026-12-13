import {
  BOOKING_STAGE_LABEL,
  LEAD_STAGE_LABEL,
  LEAD_STAGES,
  QUOTE_TIERS,
  TIER_LABEL,
  UNIT_STATUS_LABEL,
  type BookingStage,
  type CommissionStatus,
  type LeadStage,
  type QuoteTier,
  type UnitStatus,
} from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import { Badge, cn, type BadgeTone } from '../../components/ui';
import { todayIst } from '../../workflow';
import {
  compactINR,
  PARTNERS_KEY,
  quoteDisplayStatus,
  SUMMARY_KEY,
  TIERS_KEY,
  type PartnerRow,
  type Person,
  type QuoteDisplayStatus,
  type QuoteRow,
  type RateTier,
  type SalesSummary,
} from './types';

export const useTiers = () => useQuery({ queryKey: TIERS_KEY, queryFn: () => api<RateTier[]>('/api/quote-tiers') });
export const usePeople = () => useQuery({ queryKey: ['sales', 'people'], queryFn: () => api<Person[]>('/api/sales/people'), staleTime: 300_000 });
export const usePartners = () => useQuery({ queryKey: PARTNERS_KEY, queryFn: () => api<PartnerRow[]>('/api/channel-partners') });
export const useSalesSummary = () => useQuery({ queryKey: SUMMARY_KEY, queryFn: () => api<SalesSummary>('/api/sales/summary') });

export const LEAD_STAGE_TONE: Record<LeadStage, BadgeTone> = {
  new: 'blue',
  contacted: 'slate',
  site_visit: 'violet',
  quoted: 'amber',
  negotiation: 'amber',
  won: 'green',
  lost: 'red',
};

export function LeadStageBadge({ stage, size }: { stage: LeadStage; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={LEAD_STAGE_TONE[stage]} dot size={size}>
      {LEAD_STAGE_LABEL[stage]}
    </Badge>
  );
}

const QUOTE: Record<QuoteDisplayStatus, { tone: BadgeTone; label: string }> = {
  draft: { tone: 'slate', label: 'Draft' },
  submitted: { tone: 'amber', label: 'Awaiting approval' },
  rejected: { tone: 'red', label: 'Rejected' },
  approved: { tone: 'blue', label: 'Approved, not sent' },
  sent: { tone: 'violet', label: 'Sent to client' },
  accepted: { tone: 'green', label: 'Accepted' },
  declined: { tone: 'red', label: 'Declined' },
  superseded: { tone: 'slate', label: 'Revised' },
  expired: { tone: 'slate', label: 'Expired' },
  cancelled: { tone: 'red', label: 'Cancelled' },
};

export function QuoteStatusBadge({ quote, size }: { quote: Pick<QuoteRow, 'status' | 'outcome' | 'sentAt' | 'validUntil'>; size?: 'sm' | 'md' }) {
  const s = QUOTE[quoteDisplayStatus(quote, todayIst())];
  return (
    <Badge tone={s.tone} dot size={size}>
      {s.label}
    </Badge>
  );
}

const UNIT_TONE: Record<UnitStatus, BadgeTone> = { available: 'green', held: 'amber', booked: 'blue', sold: 'violet' };
export function UnitStatusBadge({ status, size }: { status: UnitStatus; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={UNIT_TONE[status]} dot size={size}>
      {UNIT_STATUS_LABEL[status]}
    </Badge>
  );
}

/** A unit tile's colours on the inventory grid (fill and edge), one per status. */
export const UNIT_TILE: Record<UnitStatus, string> = {
  available: 'border-emerald-200 bg-emerald-50/70 hover:border-emerald-400 text-emerald-900',
  held: 'border-amber-200 bg-amber-50 hover:border-amber-400 text-amber-900',
  booked: 'border-blue-200 bg-blue-50 hover:border-blue-400 text-blue-900',
  sold: 'border-violet-200 bg-violet-50 hover:border-violet-400 text-violet-900',
};
export const UNIT_DOT: Record<UnitStatus, string> = { available: 'bg-emerald-500', held: 'bg-amber-500', booked: 'bg-blue-500', sold: 'bg-violet-500' };

export function BookingStageBadge({ stage, holdUntil, registeredOn, size }: { stage: BookingStage; holdUntil?: string | null; registeredOn?: string | null; size?: 'sm' | 'md' }) {
  if (stage === 'booked' && registeredOn)
    return (
      <Badge tone="violet" dot size={size}>
        Sale registered
      </Badge>
    );
  if (stage === 'pre_booking' && holdUntil && holdUntil < todayIst())
    return (
      <Badge tone="red" dot size={size}>
        Hold expired
      </Badge>
    );
  const tone: Record<BookingStage, BadgeTone> = { pre_booking: 'amber', booked: 'green', cancelled: 'red' };
  return (
    <Badge tone={tone[stage]} dot size={size}>
      {BOOKING_STAGE_LABEL[stage]}
    </Badge>
  );
}

const COMMISSION: Record<CommissionStatus, { tone: BadgeTone; label: string }> = {
  accrued: { tone: 'slate', label: 'Accrued' },
  eligible: { tone: 'amber', label: 'Eligible' },
  approved: { tone: 'blue', label: 'Approved, unpaid' },
  paid: { tone: 'green', label: 'Paid' },
  cancelled: { tone: 'red', label: 'Cancelled' },
};
export function CommissionBadge({ status, size }: { status: CommissionStatus; size?: 'sm' | 'md' }) {
  const c = COMMISSION[status];
  return (
    <Badge tone={c.tone} dot size={size}>
      {c.label}
    </Badge>
  );
}

const TIER_STYLE: Record<QuoteTier, { chip: string; ring: string; head: string; accent: string }> = {
  essential: { chip: 'bg-slate-100 text-slate-700 ring-slate-300/60', ring: 'ring-slate-200', head: 'bg-slate-50', accent: 'text-slate-700' },
  smart: { chip: 'bg-blue-50 text-blue-700 ring-blue-300/60', ring: 'ring-blue-200', head: 'bg-blue-50/70', accent: 'text-blue-700' },
  premium: { chip: 'bg-amber-50 text-amber-800 ring-amber-300/70', ring: 'ring-amber-200', head: 'bg-amber-50/70', accent: 'text-amber-800' },
};
export const tierStyle = (t: QuoteTier) => TIER_STYLE[t];

export function TierChip({ tier, className }: { tier: QuoteTier; className?: string }) {
  return <span className={cn('inline-flex items-center rounded-md px-1.5 py-0.5 text-micro font-semibold tracking-wide uppercase ring-1 ring-inset', TIER_STYLE[tier].chip, className)}>{TIER_LABEL[tier]}</span>;
}

/**
 * A quotation's offered tiers as small tiles, cheapest first: the accepted one green, the
 * recommended one starred while no tier is accepted. Tiers not offered are left out.
 */
export function OfferedTierTiles({ tiers, acceptedTier, recommendedTier, compact }: { tiers: Partial<Record<QuoteTier, number>>; acceptedTier: QuoteTier | null; recommendedTier: QuoteTier; compact?: boolean }) {
  const offered = QUOTE_TIERS.filter((t) => tiers[t] !== undefined);
  return (
    <div className={cn('grid', compact ? 'gap-1.5' : 'gap-2', offered.length === 1 ? 'grid-cols-1 sm:max-w-[50%]' : offered.length === 2 ? 'grid-cols-2' : 'grid-cols-3')}>
      {offered.map((t) => {
        const isAccepted = acceptedTier === t;
        const isRec = !acceptedTier && recommendedTier === t && offered.length > 1;
        return (
          <div key={t} className={cn('rounded-lg border', compact ? 'px-2 py-1' : 'px-2.5 py-1.5', isAccepted ? 'border-emerald-300 bg-emerald-50' : isRec ? 'border-blue-300 bg-blue-50/60' : 'border-slate-200 bg-slate-50/60')}>
            <span className="flex items-center gap-1">
              <TierChip tier={t} className={compact ? 'px-1 py-0 text-[10px]' : undefined} />
              {isRec && <Star className="size-3 fill-blue-600 text-blue-600" aria-label="Recommended" />}
            </span>
            <p className={cn('font-semibold text-slate-900 tabular-nums', compact ? 'mt-0.5 text-sm' : 'mt-1 text-sm')}>{compactINR(tiers[t]!)}</p>
          </div>
        );
      })}
    </div>
  );
}

/** The pipeline as a stepper: done stages ticked, the current one ringed; lost shows its own end. */
export function StageStepper({ stage }: { stage: LeadStage }) {
  const steps = LEAD_STAGES.filter((s) => s !== 'lost');
  const at = stage === 'lost' ? -1 : steps.indexOf(stage);
  return (
    <ol aria-label="Lead stage" className="flex w-full items-center gap-0 overflow-x-auto pb-1">
      {steps.map((s, i) => {
        const done = at > i;
        const current = at === i;
        return (
          <li key={s} className="flex min-w-0 flex-1 items-center last:flex-none">
            <span className="flex shrink-0 items-center gap-2" aria-current={current ? 'step' : undefined}>
              <span
                className={cn(
                  'flex size-6 items-center justify-center rounded-full text-micro font-semibold ring-1 ring-inset',
                  done && 'bg-blue-600 text-white ring-blue-600',
                  current && (s === 'won' ? 'bg-emerald-600 text-white ring-emerald-600' : 'bg-white text-blue-700 ring-2 ring-blue-600'),
                  !done && !current && 'bg-white text-slate-400 ring-slate-300',
                )}
              >
                {done || (current && s === 'won') ? <Check className="size-3.5" aria-hidden="true" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn('text-label whitespace-nowrap', current ? 'font-semibold text-slate-900' : done ? 'text-slate-700' : 'text-slate-400')}>{LEAD_STAGE_LABEL[s]}</span>
            </span>
            {i < steps.length - 1 && <span aria-hidden="true" className={cn('mx-2 h-px min-w-4 flex-1', done ? 'bg-blue-600' : 'bg-slate-200')} />}
          </li>
        );
      })}
    </ol>
  );
}

/** A label/value pair for dense side panels. */
export function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 py-1.5 text-sm', className)}>
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-900 tabular-nums">{children}</dd>
    </div>
  );
}

/** Thin progress bar for collected vs total, scheduled vs paid. */
export function Meter({ value, total, tone = 'blue', label }: { value: number; total: number; tone?: 'blue' | 'green' | 'amber'; label: string }) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;
  const fill = { blue: 'bg-blue-500', green: 'bg-emerald-500', amber: 'bg-amber-500' }[tone];
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={cn('h-full rounded-full', fill)} style={{ width: `${pct}%` }} />
    </div>
  );
}
