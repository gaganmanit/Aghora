import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Printer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { buttonClass, Callout, Card, Checkbox, LoadingState } from '../../components/ui';

/** GET /api/work-orders/:id/final-account (Pass 10, 3.3; the office only). */
export interface WoFinalAccountData {
  id: string;
  docNo: string | null;
  title: string;
  workStatus: 'open' | 'closed';
  contractorId: string;
  contractorName: string;
  contractorPan: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  woDate: string;
  asOf: string;
  contractValuePaise: number;
  workValuePaise: number;
  billedPaise: number;
  billCount: number;
  tdsPaise: number;
  /** The section(s) with the section 393 note. */
  tdsLabel: string;
  paidPaise: number;
  payablePaise: number;
  retentionHeldPaise: number;
  retentionNote: string;
  advanceAgreedPaise: number;
  advanceGivenPaise: number;
  advanceRecoveredPaise: number;
  advanceOutstandingPaise: number;
  unlinkedAdvance: boolean;
  unlinkedAdvancePaise: number;
  advanceNote: string | null;
  openRecoveries: Array<{ id: string; description: string; sourceNo: string | null; amountPaise: number }>;
  openRecoveriesPaise: number;
  openSnags: Array<{ id: string; docNo: string; unit: string; location: string }>;
  materialOverNorm: Array<{ itemId: string; itemName: string; uom: string; allowedQty: string; issuedQty: string; excessQty: string; excessValuePaise: number; unrecoveredPaise?: number }>;
  /** Review M-9: material over the norm not yet deducted on an RA bill; part of the figure to tick. */
  materialUnrecoveredPaise?: number;
  ledger: { payablePaise: number; retentionPaise: number; advancePaise: number; netPaise: number; differencePaise: number };
  toAcknowledgePaise: number;
  closeReason: string | null;
  closedAt: string | null;
  closeAckPaise: number | null;
  /** Pass 11, 3.4: work settled before the ERP and the TDS deducted then (not in the quarter's TDS). */
  beforeErp?: { settledPaise: number; tdsPaise: number; text: string; tdsLabel: string };
}

export const finalAccountKey = (id: string) => ['work-orders', id, 'final-account'] as const;
export function useFinalAccount(id: string, enabled = true) {
  return useQuery({ queryKey: finalAccountKey(id), queryFn: () => api<WoFinalAccountData>(`/api/work-orders/${id}/final-account`), enabled, refetchOnWindowFocus: 'always' });
}

/** The figures in order, as the card and the print show them. The advance lines go when they cannot be checked (ruling 9). */
export function finalAccountRows(f: WoFinalAccountData): Array<{ label: string; paise: number; strong?: boolean }> {
  return [
    { label: 'Work measured at the order rates', paise: f.workValuePaise },
    { label: `Billed on ${f.billCount} RA ${f.billCount === 1 ? 'bill' : 'bills'} (gross)`, paise: f.billedPaise },
    { label: 'TDS deducted', paise: f.tdsPaise },
    { label: 'Paid', paise: f.paidPaise },
    { label: 'Payable on the bills', paise: f.payablePaise, strong: true },
    { label: 'Retention held', paise: f.retentionHeldPaise },
    ...(f.unlinkedAdvance
      ? []
      : [
          { label: 'Advance given', paise: f.advanceGivenPaise },
          { label: 'Advance recovered', paise: f.advanceRecoveredPaise },
          { label: 'Advance outstanding', paise: f.advanceOutstandingPaise, strong: f.advanceOutstandingPaise > 0 },
        ]),
    { label: 'Recoveries open', paise: f.openRecoveriesPaise },
  ];
}

/**
 * Pass 10, 3.3 (research C1): the final account on the work order page, for the office: the
 * figures, what still holds money (snags, material over the norm), and the ledger tie. Links to
 * the print for the contractor to sign.
 */
export function FinalAccountCard({ woId }: { woId: string }) {
  const q = useFinalAccount(woId);
  const f = q.data;
  return (
    <Card
      title="Final account"
      aria-label="Final account"
      actions={
        <Link to="/work-orders/$id/final-account" params={{ id: woId }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
          <Printer className="size-4" aria-hidden="true" />
          Print
        </Link>
      }
    >
      {q.error && <ErrorBanner error={q.error} />}
      {!f && !q.error && <LoadingState />}
      {f && (
        <div className="space-y-3 text-sm">
          <dl className="divide-y divide-slate-100">
            {finalAccountRows(f).map((r) => (
              <div key={r.label} className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className={r.strong ? 'font-medium text-slate-900' : 'text-slate-600'}>{r.label}</dt>
                <dd className={`tabular-nums ${r.strong ? 'font-semibold text-slate-900' : 'text-slate-800'}`}>{formatINR(r.paise)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-label text-slate-500">TDS: {f.tdsLabel}</p>
          {f.beforeErp?.text && (
            <p className="text-label text-slate-600">
              {f.beforeErp.text}. TDS then: {f.beforeErp.tdsLabel}
            </p>
          )}
          {f.advanceNote && <Callout tone="warning">{f.advanceNote}</Callout>}
          {f.openSnags.length > 0 && <p className="text-amber-800">{f.openSnags.length} open {f.openSnags.length === 1 ? 'snag' : 'snags'} assigned to the contractor here.</p>}
          {f.materialOverNorm.length > 0 && (
            <p className="text-amber-800">Material over the norm: {f.materialOverNorm.map((m) => `${m.itemName} ${Number(m.excessQty)} ${m.uom}`).join(', ')}.</p>
          )}
          {!f.unlinkedAdvance && f.ledger.differencePaise !== 0 && (
            <p className="text-amber-800">The contractor's ledger on this site differs by {formatINR(f.ledger.differencePaise)}. Check it before the final payment.</p>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * Inside the Close dialog: with an advance or a recovery outstanding, only the owner closes, and
 * ticks the exact figure. `ack` is the figure ticked, or null.
 */
export function CloseAcknowledge({ woId, role, ack, onAck }: { woId: string; role: string; ack: number | null; onAck: (paise: number | null) => void }) {
  const q = useFinalAccount(woId);
  const f = q.data;
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!f) return <LoadingState />;
  if (f.unlinkedAdvance) return <Callout tone="warning">{f.advanceNote}</Callout>;
  if (f.toAcknowledgePaise <= 0) return null;
  const figure = formatINR(f.toAcknowledgePaise);
  const parts = [
    f.advanceOutstandingPaise > 0 && `advance ${formatINR(f.advanceOutstandingPaise)}`,
    f.openRecoveriesPaise > 0 && `recoveries ${formatINR(f.openRecoveriesPaise)}`,
    (f.materialUnrecoveredPaise ?? 0) > 0 && `material over the norm ${formatINR(f.materialUnrecoveredPaise!)}`,
  ]
    .filter(Boolean)
    .join(', ');
  if (role !== 'owner') return <Callout tone="warning">{figure} is still outstanding ({parts}). Only the owner can close this order.</Callout>;
  return (
    <Checkbox
      label={`${figure} is still outstanding (${parts})`}
      description="Tick to close the order with it. The figure and your reason are kept."
      checked={ack === f.toAcknowledgePaise}
      onChange={(e) => onAck(e.target.checked ? f.toAcknowledgePaise : null)}
    />
  );
}
