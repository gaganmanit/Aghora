import { formatINR, TRADE_UNIT_LABEL, type TradeUnit } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Badge, Button, Callout, Drawer, Field, Input, LoadingState, toast } from '../../components/ui';
import { TRADE_RATES_KEY } from './tradeRateParts';

/** Pass 13, 2.2: what GET /api/trade-rates/:id/analysis returns. */
export interface RateAnalysis {
  tradeRateId: string;
  description: string;
  unit: TradeUnit;
  costRatePaise: number | null;
  costWorkedAt: string | null;
  labourPerUnitPaise: number | null;
  sundriesBps: number | null;
  rows: Array<{ normId: string; name: string; itemId: string; itemName: string; uom: string; qtyPerUnit: string; ratePaise: number | null; priceDate: string | null; poNo: string | null; priceText: string; amountPaise: number | null }>;
  materialPaise: number;
  labourPaise: number;
  sundriesPaise: number;
  workedPaise: number | null;
  status: 'complete' | 'incomplete';
  noNorms: boolean;
  costMayBeOld: boolean;
}

const rupees = (paise: number) => formatINR(paise);
const qtyText = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const pctText = (bps: number | null) => (bps == null ? '' : String(bps / 100));

/**
 * Pass 13, 2.2 (research Q2): a line's cost worked out from its norms at the last price paid, the
 * owner's labour per unit and sundries. The owner and the manager read it; only the owner changes
 * labour and sundries, or presses Use as cost rate. Shown, never printed; margin never blocks.
 */
export function RateAnalysisPanel({ tradeRateId, onClose }: { tradeRateId: string; onClose: () => void }) {
  const key = [...TRADE_RATES_KEY, 'analysis', tradeRateId];
  const q = useQuery({ queryKey: key, queryFn: () => api<RateAnalysis>(`/api/trade-rates/${tradeRateId}/analysis`) });
  return (
    <Drawer width="lg" title="Rate analysis" description={q.data ? `${q.data.description}, per ${TRADE_UNIT_LABEL[q.data.unit]}. Our cost from the norms at the last price paid. Never printed.` : undefined} onClose={onClose}>
      {q.error ? <ErrorBanner error={q.error} /> : !q.data ? <LoadingState /> : <Body a={q.data} queryKey={key} />}
    </Drawer>
  );
}

function Body({ a, queryKey }: { a: RateAnalysis; queryKey: readonly unknown[] }) {
  const qc = useQueryClient();
  const isOwner = useMe().data?.role === 'owner';
  const unit = TRADE_UNIT_LABEL[a.unit];
  const [labour, setLabour] = useState<number | null>(a.labourPerUnitPaise);
  const [sundries, setSundries] = useState(pctText(a.sundriesBps));
  const sundriesOk = sundries.trim() === '' || /^\d{1,3}(\.\d{1,2})?$/.test(sundries.trim());
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey });
    await qc.invalidateQueries({ queryKey: TRADE_RATES_KEY });
  };
  const save = useMutation({
    mutationFn: () => api<RateAnalysis>(`/api/trade-rates/${a.tradeRateId}/analysis`, { method: 'PUT', body: { labourPerUnitPaise: labour, sundriesBps: sundries.trim() === '' ? null : Math.round(Number(sundries) * 100) } }),
    onSuccess: async (fresh) => {
      qc.setQueryData(queryKey, fresh);
      await refresh();
      toast.success('Labour and sundries saved');
    },
  });
  const use = useMutation({
    mutationFn: () => api(`/api/trade-rates/${a.tradeRateId}/use-worked-cost`, { method: 'POST', body: { workedPaise: a.workedPaise } }),
    onSuccess: async () => {
      await refresh();
      toast.success('Our cost updated', 'New quotations take it from now. Quotations already made keep theirs.');
    },
    onError: () => void qc.invalidateQueries({ queryKey }),
  });
  const changed = labour !== a.labourPerUnitPaise || sundries.trim() !== pctText(a.sundriesBps);
  return (
    <div className="space-y-4">
      <ErrorBanner error={save.error ?? use.error} />
      {a.noNorms ? (
        <Callout tone="info" title="No norms on this line">Link the material norms of this line first (Works, Norms). Labour and sundries alone are not a cost.</Callout>
      ) : (
        <ul aria-label="Materials per unit" className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {a.rows.map((r) => (
            <li key={r.normId} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline">
              <div className="min-w-0">
                <p className="font-medium text-slate-900 wrap-anywhere">{r.itemName}</p>
                <p className="text-label text-slate-500">
                  {qtyText(r.qtyPerUnit)} {r.uom} per {unit} ·{' '}
                  {r.ratePaise == null ? <span className="font-medium text-amber-800">No price yet</span> : <>{rupees(r.ratePaise)} per {r.uom}, {r.priceText.replace(/^Last/, 'last')}{r.poNo ? ` (${r.poNo})` : ''}</>}
                </p>
              </div>
              <p className="tabular-nums sm:text-right">{r.amountPaise == null ? <span className="text-amber-800">Not counted</span> : rupees(r.amountPaise)}</p>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={`Labour per ${unit}`} hint={isOwner ? "The owner's figure" : undefined}>
          {isOwner ? <MoneyInput aria-label={`Labour per ${unit}`} value={labour} onChange={setLabour} /> : <p className="pt-2 text-sm tabular-nums">{a.labourPerUnitPaise == null ? 'Not entered' : rupees(a.labourPerUnitPaise)}</p>}
        </Field>
        <Field label="Sundries (%)" hint="Of materials and labour" error={sundriesOk ? undefined : 'Enter 0 to 100'}>
          {isOwner ? <Input aria-label="Sundries (%)" inputMode="decimal" value={sundries} onChange={(e) => setSundries(e.target.value)} /> : <p className="pt-2 text-sm tabular-nums">{a.sundriesBps == null ? 'None' : `${a.sundriesBps / 100}%`}</p>}
        </Field>
      </div>
      {isOwner && changed && (
        <Button variant="secondary" loading={save.isPending} disabled={!sundriesOk} onClick={() => save.mutate()}>
          Save labour and sundries
        </Button>
      )}
      <dl className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-sm tabular-nums [&_dd]:text-right">
        <div className="flex justify-between gap-3 text-slate-600"><dt>Materials</dt><dd>{rupees(a.materialPaise)}</dd></div>
        <div className="flex justify-between gap-3 text-slate-600"><dt>Labour</dt><dd>{rupees(a.labourPaise)}</dd></div>
        <div className="flex justify-between gap-3 text-slate-600"><dt>Sundries</dt><dd>{rupees(a.sundriesPaise)}</dd></div>
        <div className="flex justify-between gap-3 border-t border-slate-200 pt-1 font-semibold text-slate-900">
          <dt>Worked cost per {unit}</dt>
          <dd>{a.workedPaise == null ? <Badge tone="amber" size="sm">Incomplete</Badge> : rupees(a.workedPaise)}</dd>
        </div>
        <div className="flex justify-between gap-3 text-slate-600">
          <dt>Our cost on the list</dt>
          <dd>{a.costRatePaise == null ? 'Not entered' : rupees(a.costRatePaise)}{a.costWorkedAt ? ' (worked out)' : ''}</dd>
        </div>
      </dl>
      {a.status === 'incomplete' && !a.noNorms && (
        <p className="text-sm text-amber-800">An item was never bought, so the worked cost is incomplete. It is never shown lower than it is.</p>
      )}
      {a.costMayBeOld && <Callout tone="warning" title="Cost may be out of date">The worked cost is more than 5% above our cost on the list. Margins on new quotations may be lower than they look.</Callout>}
      {isOwner && a.workedPaise != null && a.workedPaise !== a.costRatePaise && (
        <Button loading={use.isPending} disabled={changed} onClick={() => use.mutate()}>
          Use {rupees(a.workedPaise)} as cost rate
        </Button>
      )}
    </div>
  );
}
