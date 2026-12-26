import { formatINR, TRADE_GST_NOTE, TRADE_LABEL, TRADE_UNIT_LABEL, TRADES, type TradeRate } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Calculator, EyeOff, Hammer, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, BackLink, Button, Callout, Card, cn, EmptyState, IconButton, LoadingState, PageHeader, toast } from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { RateAnalysisPanel } from './RateAnalysisPanel';
import { TradeRateDialog } from './TradeRateDialog';
import { TradeRateListButtons } from './TradeRateList';
import { marginText, TRADE_RATES_KEY, useTradeRates } from './tradeRateParts';
import { QUOTATIONS_PATH } from './types';

const rupees = (paise: number | null) => (paise == null ? null : formatINR(paise).replace(/\.00$/, ''));

/** The words on an empty list (Pass 11, 2b.2). */
export const TRADE_RATES_EMPTY = 'No trade rates yet. Load the starter list and enter your rates, or add the lines you quote.';

/**
 * Pass 11, 2b.1: the trade rate list. Each trade's lines with our cost, the selling rate and the
 * margin. The owner and the accountant add, edit and retire lines; the manager reads.
 * Quotations copy the selling rate and may change it there; this list stays as it is.
 */
export function TradeRatesPage() {
  const me = useMe().data;
  const list = useTradeRates();
  const [editing, setEditing] = useState<TradeRate | 'new' | null>(null);
  const [analysing, setAnalysing] = useState<string | null>(null);
  const canEdit = me?.role === 'owner' || me?.role === 'accountant';
  // Pass 13, 2.2: our cost worked out, for the owner and the manager.
  const seesAnalysis = me?.role === 'owner' || me?.role === 'manager';
  const rows = list.data ?? [];
  const trades = TRADES.filter((t) => rows.some((r) => r.trade === t));

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={QUOTATIONS_PATH}>Quotations</BackLink>}
        title="Trade rates"
        description="Our cost and our selling rate for each kind of work. A trade works quotation copies the selling rate, and the rate can be changed on the quotation without changing this list."
        actions={
          <>
            {canEdit && rows.length > 0 && <TradeRateListButtons />}
            {canEdit && (
              <Button icon={Plus} onClick={() => setEditing('new')}>
                Add a line
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-4">
        <ErrorBanner error={list.error} />
        <Callout tone="info">{TRADE_GST_NOTE} Our cost and the margin are never printed.</Callout>
        {list.isPending ? (
          <LoadingState />
        ) : rows.length === 0 ? (
          <EmptyState bordered icon={Hammer} title="No trade rates yet" description={TRADE_RATES_EMPTY.replace('No trade rates yet. ', '')} action={canEdit ? <div className="flex flex-wrap justify-center gap-2"><TradeRateListButtons /></div> : undefined} />
        ) : (
          trades.map((t) => (
            <Card key={t} flush title={TRADE_LABEL[t]} description={`${rows.filter((r) => r.trade === t && r.active).length} in use`}>
              <ul className="divide-y divide-slate-100">
                {rows
                  .filter((r) => r.trade === t)
                  .map((r) => (
                    <TradeRateRow key={r.id} rate={r} canEdit={canEdit} onEdit={() => setEditing(r)} onAnalyse={seesAnalysis ? () => setAnalysing(r.id) : undefined} />
                  ))}
              </ul>
            </Card>
          ))
        )}
      </div>
      {editing && <TradeRateDialog rate={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {analysing && <RateAnalysisPanel tradeRateId={analysing} onClose={() => setAnalysing(null)} />}
    </div>
  );
}

function TradeRateRow({ rate: r, canEdit, onEdit, onAnalyse }: { rate: TradeRate; canEdit: boolean; onEdit: () => void; onAnalyse?: () => void }) {
  const qc = useQueryClient();
  const unit = TRADE_UNIT_LABEL[r.unit];
  const toggle = useMutation({
    mutationFn: () => api<TradeRate>(`/api/trade-rates/${r.id}`, { method: 'PATCH', body: { active: !r.active, expectedUpdatedAt: r.updatedAt } }),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: TRADE_RATES_KEY });
      toast.success(saved.active ? 'Back in use' : 'Made inactive', saved.active ? undefined : 'New quotations no longer offer it. Quotations already made keep it.');
    },
  });
  return (
    <li className={cn('grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8rem_8rem_9rem_auto] sm:items-center md:px-5', !r.active && 'bg-slate-50/70 text-slate-500')}>
      <div className="min-w-0">
        <p className="font-medium text-slate-900 wrap-anywhere">
          {r.description}
          {!r.active && (
            <Badge tone="slate" size="sm" className="ml-2">
              Inactive
            </Badge>
          )}
        </p>
        <p className="text-label text-slate-500">
          per {unit}
          {r.sac ? ` · SAC ${r.sac}` : ''}
          {r.gstBps != null ? ` · GST ${bpsLabel(r.gstBps)}` : ''}
        </p>
      </div>
      <p className="text-sm tabular-nums sm:text-right">
        <span className="text-label text-slate-500 sm:hidden">Our cost </span>
        {rupees(r.costRatePaise) ?? <span className="text-slate-400">Cost not entered</span>}
        {r.costMayBeOld && <span className="block text-label font-medium text-amber-800">Cost may be out of date</span>}
      </p>
      <p className="text-sm font-semibold text-slate-900 tabular-nums sm:text-right">
        <span className="text-label font-normal text-slate-500 sm:hidden">Selling </span>
        {rupees(r.sellRatePaise) ?? <span className="font-normal text-amber-700">Rate not entered</span>}
      </p>
      <p className={cn('text-label tabular-nums sm:text-right', r.marginBps != null && r.marginBps < 0 ? 'font-medium text-red-700' : 'text-slate-600')}>
        {r.sellRatePaise == null ? '' : marginText(r.marginBps)}
      </p>
      {canEdit || onAnalyse ? (
        <div className="flex gap-1 sm:justify-end">
          {onAnalyse && <IconButton icon={Calculator} label={`Rate analysis of ${r.description}`} size="sm" onClick={onAnalyse} />}
          {canEdit && <>
          <IconButton icon={Pencil} label={`Edit ${r.description}`} size="sm" onClick={onEdit} />
          <IconButton icon={r.active ? EyeOff : RotateCcw} label={r.active ? `Make ${r.description} inactive` : `Use ${r.description} again`} size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate()} />
          {toggle.error && <ErrorBanner error={toggle.error} />}
          </>}
        </div>
      ) : (
        <span />
      )}
    </li>
  );
}
