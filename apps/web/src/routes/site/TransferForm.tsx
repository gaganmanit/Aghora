import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, Plus, Send, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';
import { SiteSelect } from './parts';
import { docKey, listKey, QTY_RE, qtyUnit, STOCK_CONTROL_PATH, type TransferDetail } from './types';

interface Site {
  id: string;
  code: string;
  name: string;
}
const useAllSites = () => useQuery({ queryKey: ['site', 'sites'], queryFn: () => api<Site[]>('/api/site/sites'), staleTime: 5 * 60_000 });

export function NewTransferPage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={`${STOCK_CONTROL_PATH}/transfers`}>Transfers</BackLink>} title="New transfer" description="Material leaves one site for another. It moves in the books when a manager approves." />
      <TransferForm onDone={(t) => void navigate({ to: '/stock-control/transfers/$id', params: { id: t.id } })} />
    </div>
  );
}

interface Line {
  key: number;
  itemId: string;
  qty: string;
}

export function TransferForm({ onDone }: { onDone: (t: TransferDetail) => void }) {
  const qc = useQueryClient();
  const sites = useAllSites();
  const [fromProjectId, setFrom] = useState('');
  const [toProjectId, setTo] = useState('');
  const [transferDate, setDate] = useState(todayIst());
  const [vehicleNo, setVehicle] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([{ key: 1, itemId: '', qty: '' }]);
  const [tried, setTried] = useState(false);
  const stock = useQuery({
    queryKey: ['stock', 'balances', fromProjectId],
    queryFn: () => api<StockBalance[]>(`/api/stock/balances?projectId=${fromProjectId}`),
    enabled: !!fromProjectId,
  });
  const onHand = useMemo(() => (stock.data ?? []).filter((b) => Number(b.qty) > 0), [stock.data]);
  const bal = (itemId: string) => onHand.find((b) => b.itemId === itemId);
  const setLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const lineError = (l: Line) => {
    if (!l.itemId) return 'Choose the material';
    const b = bal(l.itemId);
    if (!QTY_RE.test(l.qty.trim()) || Number(l.qty) <= 0) return 'Enter the quantity';
    if (b && Number(l.qty) > Number(b.qty)) return `Only ${qtyUnit(b.qty, b.uom)} at the site`;
    return undefined;
  };
  const errors = {
    from: !fromProjectId ? 'Choose the sending site' : undefined,
    to: !toProjectId ? 'Choose the receiving site' : toProjectId === fromProjectId ? 'Choose another site' : undefined,
    lines: lines.some((l) => lineError(l)),
  };
  const valid = !errors.from && !errors.to && !errors.lines;

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const t = await api<TransferDetail>('/api/stock-transfers', {
        method: 'POST',
        body: { fromProjectId, toProjectId, transferDate, vehicleNo: vehicleNo.trim() || null, note: note.trim() || null, lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim() })) },
      });
      return submit ? api<TransferDetail>(`/api/stock-transfers/${t.id}/submit`, { method: 'POST', body: {} }) : t;
    },
    onSuccess: async (t, submit) => {
      qc.setQueryData(docKey('stock_transfer', t.id), t);
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('stock_transfer') }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(submit ? 'Transfer sent for approval' : 'Draft saved');
      onDone(t);
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (valid) save.mutate(submit);
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <Card title="Route">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-end">
          <Field label="From site" error={tried ? errors.from : undefined}>
            <SiteSelect
              value={fromProjectId}
              onChange={(id) => {
                setFrom(id);
                setLines([{ key: Date.now(), itemId: '', qty: '' }]);
              }}
            />
          </Field>
          <ArrowRight className="mx-auto hidden size-5 text-slate-400 sm:mb-2.5 sm:block" aria-hidden="true" />
          <Field label="To site" error={tried ? errors.to : undefined}>
            <Select value={toProjectId} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose the receiving site</option>
              {(sites.data ?? [])
                .filter((p) => p.id !== fromProjectId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Date sent">
            <Input type="date" value={transferDate} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Vehicle no. (optional)">
            <Input value={vehicleNo} maxLength={20} className="uppercase placeholder:normal-case" placeholder="e.g. MP 04 GH 2211" onChange={(e) => setVehicle(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card title="Material" description={fromProjectId ? 'Only what is in stock at the sending site can be sent.' : 'Choose the sending site first.'}>
        {fromProjectId && stock.data && onHand.length === 0 ? (
          <EmptyState compact title="No stock at this site" description="There is nothing here to send." />
        ) : (
          <div className="space-y-3">
            {lines.map((l, i) => {
              const b = bal(l.itemId);
              const e = tried ? lineError(l) : undefined;
              return (
                <div key={l.key} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-start sm:border-0 sm:p-0">
                  <Field label={`Item ${i + 1}`} compact>
                    <Select value={l.itemId} disabled={!fromProjectId} onChange={(ev) => setLine(l.key, { itemId: ev.target.value })}>
                      <option value="">Choose the material</option>
                      {onHand
                        .filter((x) => x.itemId === l.itemId || !lines.some((o) => o.itemId === x.itemId))
                        .map((x) => (
                          <option key={x.itemId} value={x.itemId}>
                            {x.itemName} · {qtyUnit(x.qty, x.uom)} at site
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <Field label={`Quantity${b ? ` (${b.uom})` : ''}`} compact error={e}>
                    <Input inputMode="decimal" className="text-right tabular-nums" value={l.qty} aria-invalid={!!e} onChange={(ev) => setLine(l.key, { qty: ev.target.value })} />
                  </Field>
                  <div className="flex justify-end sm:pt-6">
                    <IconButton icon={Trash2} label={`Remove item ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                  </div>
                </div>
              );
            })}
            <Button variant="secondary" size="sm" icon={Plus} disabled={!fromProjectId} onClick={() => setLines((ls) => [...ls, { key: Date.now(), itemId: '', qty: '' }])}>
              Add item
            </Button>
          </div>
        )}
      </Card>

      <Card title="Note (optional)">
        <Textarea rows={2} aria-label="Note" maxLength={500} value={note} placeholder="e.g. Surplus after slab casting" onChange={(e) => setNote(e.target.value)} />
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className="flex items-center justify-end gap-3">
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Send for approval
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
