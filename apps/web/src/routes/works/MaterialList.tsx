import { can, TRADE_LABEL, TRADE_UNIT_LABEL, type MaterialListStatus, type Trade, type TradeUnit } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ClipboardList, Ruler } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { BackLink, Button, Card, Checkbox, Dialog, DocPageSkeleton, Field, Input, PageHeader, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { SALES_ROOT } from '../sales/types';
import { qtyUnitText } from './parts';

/**
 * Pass 12, 3.6: the job's material list. Each line's open quantity (agreed less measured) times the
 * norms of its list line, summed by item. **Draft indent** turns it into a draft indent for the job's
 * project, which the office checks and edits: the list is never an order. A list line's norms are set
 * in "Norms for this list line" (owner and manager).
 */

interface ListNorm { normId: string; name: string; itemId: string; itemName: string; uom: string; qtyPerUnit: string; qty: string; warning: string | null }
interface ListLine { jobLineId: string; lineNo: number; tradeRateId: string | null; trade: Trade; description: string; unit: TradeUnit; openQty: string; status: MaterialListStatus; statusText: string; norms: ListNorm[] }
interface ListItem { itemId: string; itemCode: string; itemName: string; uom: string; qty: string }
interface MaterialListData { bookingId: string; bookingNo: string; projectId: string; lines: ListLine[]; items: ListItem[] }
interface Norm { id: string; name: string; activityUom: string; itemName: string; itemUom: string; qtyPerUnit: string; active: boolean }
interface RateNorms { tradeRateId: string; description: string; unit: TradeUnit; norms: Array<{ normId: string }>; warnings: string[] }

const listKey = (bookingId: string) => [...SALES_ROOT, 'material-list', bookingId];
const num = (q: string) => Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export function MaterialListPage({ id }: { id: string }) {
  const me = useMe().data;
  const list = useQuery({ queryKey: listKey(id), queryFn: () => api<MaterialListData>(`/api/bookings/${id}/material-list`) });
  const [normsOf, setNormsOf] = useState<ListLine | null>(null);
  const [drafting, setDrafting] = useState(false);
  if (list.error && !list.data) return <DocLoadError error={list.error} backTo={`/bookings/${id}`} backLabel="Booking" />;
  if (!list.data || !me) return <DocPageSkeleton />;
  const m = list.data;
  const setsNorms = can(me.role, 'norms.manage');
  const raises = (me.role === 'owner' || me.role === 'manager') && can(me.role, 'indents.create');
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={`/bookings/${id}`}>{`Booking ${m.bookingNo}`}</BackLink>}
        title="Material list"
        description="Open work (agreed less measured) times each line's norms. A draft for the office to check, never an order."
        actions={raises && m.items.length > 0 ? <Button icon={ClipboardList} onClick={() => setDrafting(true)}>Draft indent</Button> : undefined}
      />
      <div className="space-y-5">
        <Card title="Material to order" flush>
          {m.items.length === 0 ? (
            <p className="px-4 py-3 text-sm text-slate-600 md:px-5">
              {m.lines.some((l) => l.status === 'norms') ? 'The lines with norms are all measured, so nothing is left to order.' : 'No line has a norm yet, so there is nothing to order from this list.'}
            </p>
          ) : (
            <ul className="divide-y divide-slate-100" aria-label="Material to order">
              {m.items.map((i) => (
                <li key={i.itemId} className="flex items-baseline justify-between gap-3 px-4 py-2.5 md:px-5">
                  <span className="text-slate-900">{i.itemName}</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{num(i.qty)} {i.uom}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="The job's lines" flush>
          <ul className="divide-y divide-slate-100" aria-label="The job's lines">
            {m.lines.map((l) => (
              <li key={l.jobLineId} className="px-4 py-3 md:px-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-medium text-slate-900">
                    <span className="text-slate-500">Line {l.lineNo} · </span>
                    {TRADE_LABEL[l.trade]}: {l.description}
                  </p>
                  <span className="text-sm text-slate-600 tabular-nums">Open {qtyUnitText(l.openQty, l.unit)}</span>
                </div>
                {l.status === 'norms' ? (
                  <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
                    {l.norms.map((n) => (
                      <li key={n.normId}>
                        {n.itemName}: {num(n.qtyPerUnit)} {n.uom} per {TRADE_UNIT_LABEL[l.unit]} = <span className="font-medium tabular-nums">{num(n.qty)} {n.uom}</span>
                        {n.warning && <span className="block text-label text-amber-800">{n.warning}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-sm text-slate-500">{l.statusText}</p>
                )}
                {setsNorms && l.tradeRateId && (
                  <Button className="mt-2" size="sm" variant="secondary" icon={Ruler} onClick={() => setNormsOf(l)}>
                    Norms for this list line
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {normsOf?.tradeRateId && <NormsDialog bookingId={id} line={normsOf} tradeRateId={normsOf.tradeRateId} onClose={() => setNormsOf(null)} />}
      {drafting && <DraftIndentDialog bookingId={id} count={m.items.length} onClose={() => setDrafting(false)} />}
    </div>
  );
}

function NormsDialog({ bookingId, line, tradeRateId, onClose }: { bookingId: string; line: ListLine; tradeRateId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const norms = useQuery({ queryKey: ['norms'], queryFn: () => api<Norm[]>('/api/norms') });
  const current = useQuery({ queryKey: [...SALES_ROOT, 'trade-rate-norms', tradeRateId], queryFn: () => api<RateNorms>(`/api/trade-rates/${tradeRateId}/norms`) });
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = picked ?? current.data?.norms.map((n) => n.normId) ?? [];
  const save = useMutation({
    mutationFn: () => api<RateNorms>(`/api/trade-rates/${tradeRateId}/norms`, { method: 'PUT', body: { normIds: chosen } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      if (r.warnings.length > 0) toast.success(`Norms saved. ${r.warnings.join(' ')}`);
      else toast.success('Norms saved.');
      onClose();
    },
  });
  const shown = (norms.data ?? []).filter((n) => n.active || chosen.includes(n.id));
  return (
    <Dialog
      title="Norms for this list line"
      description={`${line.description}, per ${TRADE_UNIT_LABEL[line.unit]}. Every job that uses this list line takes these norms.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!current.data} onClick={() => save.mutate()}>Save norms</Button>
        </>
      }
    >
      <div className="space-y-2">
        <ErrorBanner error={save.error ?? norms.error ?? current.error} />
        {norms.data && shown.length === 0 && <p className="text-sm text-slate-600">No material norms yet. Add them under Contracts, Norms.</p>}
        {shown.map((n) => (
          <Checkbox
            key={n.id}
            label={n.name}
            description={`${n.qtyPerUnit} ${n.itemUom} of ${n.itemName} per ${n.activityUom}`}
            checked={chosen.includes(n.id)}
            onChange={(e) => setPicked(e.target.checked ? [...chosen, n.id] : chosen.filter((x) => x !== n.id))}
          />
        ))}
      </div>
    </Dialog>
  );
}

function DraftIndentDialog({ bookingId, count, onClose }: { bookingId: string; count: number; onClose: () => void }) {
  const navigate = useNavigate();
  const [requiredBy, setRequiredBy] = useState(todayIst());
  const requestId = useRequestId({ bookingId, requiredBy });
  const save = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/bookings/${bookingId}/material-list/indent`, { method: 'POST', body: { requiredBy, requestId } }),
    onSuccess: async (indent) => {
      toast.success('Draft indent made. Check the quantities, then submit it.');
      onClose();
      await navigate({ to: '/indents/$id', params: { id: indent.id } });
    },
  });
  return (
    <Dialog
      title="Draft indent"
      description={`${count} ${count === 1 ? 'item goes' : 'items go'} on a draft indent for this job's site. Nothing is ordered until the indent is approved and a purchase order is raised.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!requiredBy} onClick={() => save.mutate()}>Make the draft</Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Needed on site by">
          <Input aria-label="Needed on site by" type="date" value={requiredBy} onChange={(e) => setRequiredBy(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
