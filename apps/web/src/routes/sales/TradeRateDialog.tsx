import { TRADE_GST_NOTE, TRADE_LABEL, TRADE_UNIT_LABEL, TRADE_UNITS, TRADES, tradeMarginBps, tradeRateCreateSchema, type TradeRate, type Trade, type TradeUnit } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListPlus, Pencil } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Dialog, Field, Input, Select, toast } from '../../components/ui';
import { bpsLabel, useSettings } from '../../masterData';
import { fieldErrors } from './form';
import { TRADE_RATES_KEY, marginText } from './tradeRateParts';

/**
 * Pass 11, 2b.1: add or edit one line of the trade rate list: the trade, what the work is, the
 * unit, our cost and our selling rate per unit, and the SAC and GST rate for the record.
 */
export function TradeRateDialog({ rate, onClose }: { rate?: TradeRate; onClose: () => void }) {
  const qc = useQueryClient();
  const gstRates = (useSettings().data?.get('gst.rates') as number[] | undefined) ?? [0, 500, 1200, 1800, 2800];
  const [trade, setTrade] = useState<Trade>(rate?.trade ?? 'painting');
  const [description, setDescription] = useState(rate?.description ?? '');
  const [unit, setUnit] = useState<TradeUnit>(rate?.unit ?? 'sqft');
  const [cost, setCost] = useState<number | null>(rate?.costRatePaise ?? null);
  const [sell, setSell] = useState<number | null>(rate?.sellRatePaise ?? null);
  const [sac, setSac] = useState(rate?.sac ?? '');
  const [gst, setGst] = useState(rate?.gstBps == null ? '' : String(rate.gstBps));
  const [tried, setTried] = useState(false);
  const body = { trade, description: description.trim(), unit, costRatePaise: cost, sellRatePaise: sell, sac: sac.trim() || null, gstBps: gst === '' ? null : Number(gst) };
  const parsed = tradeRateCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const margin = tradeMarginBps(sell, cost);
  const save = useMutation({
    mutationFn: () =>
      rate
        ? api<TradeRate>(`/api/trade-rates/${rate.id}`, { method: 'PATCH', body: { ...body, expectedUpdatedAt: rate.updatedAt } })
        : api<TradeRate>('/api/trade-rates', { method: 'POST', body }),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: TRADE_RATES_KEY });
      toast.success(rate ? 'Trade rate saved' : 'Trade rate added', `${TRADE_LABEL[saved.trade]}: ${saved.description}`);
      onClose();
    },
  });
  return (
    <Dialog
      title={rate ? 'Edit trade rate' : 'Add a trade rate'}
      icon={rate ? Pencil : ListPlus}
      size="md"
      description="Quotations copy the selling rate and may change it there. Quotations already made keep their own rates."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (parsed.success) save.mutate();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Trade" required>
            <Select value={trade} onChange={(e) => setTrade(e.target.value as Trade)}>
              {TRADES.map((t) => (
                <option key={t} value={t}>
                  {TRADE_LABEL[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Unit" required>
            <Select value={unit} onChange={(e) => setUnit(e.target.value as TradeUnit)}>
              {TRADE_UNITS.map((u) => (
                <option key={u} value={u}>
                  {TRADE_UNIT_LABEL[u]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="What the work is" required className="sm:col-span-2" error={errors.description}>
            <Input value={description} maxLength={200} placeholder="Plastic emulsion, 2 coats on putty" aria-invalid={!!errors.description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label={`Our cost per ${TRADE_UNIT_LABEL[unit]}`} hint="Never printed. Shown to the owner and the manager on a quotation." error={errors.costRatePaise}>
            <MoneyInput align="right" value={cost} onChange={setCost} />
          </Field>
          <Field label={`Selling rate per ${TRADE_UNIT_LABEL[unit]}`} hint={sell == null ? 'Rate not entered' : marginText(margin)} error={errors.sellRatePaise}>
            <MoneyInput align="right" value={sell} onChange={setSell} />
          </Field>
          <Field label="SAC" error={errors.sac}>
            <Input value={sac} maxLength={8} inputMode="numeric" placeholder="9954" onChange={(e) => setSac(e.target.value)} />
          </Field>
          <Field label="GST rate">
            <Select value={gst} onChange={(e) => setGst(e.target.value)}>
              <option value="">Not set</option>
              {gstRates.map((r) => (
                <option key={r} value={String(r)}>
                  {bpsLabel(r)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Callout tone="info">{TRADE_GST_NOTE}</Callout>
      </div>
    </Dialog>
  );
}
