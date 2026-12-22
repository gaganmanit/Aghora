import { formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FilePen, Hash, Handshake, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Badge, Button, Callout, Card, DataTable, DetailList, Dialog, DocPageSkeleton, Field, Input, PageHeader, Select, StatusBadge, Textarea, toast, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { qtyUnit } from './parts';
import { CONTRACT_KEYS, woKey, woVariationKey, type RateCard, type WoDetail, type WoVariation, type WoVariationDetail, type WoVariationLine } from './types';

const OPEN = ['draft', 'submitted', 'verified'];
const same = (a: string, b: string) => a.trim() !== '' && Number(a) === Number(b);
/** The change in the order's value one line makes, in paise. */
const lineChange = (l: WoVariationLine) => Math.round((Number(l.qty) - Number(l.isNew ? 0 : (l.prevQty ?? l.orderQty ?? l.qty))) * l.ratePaise);

/** A variation of the order is open: only one at a time. */
export const openVariation = (wo: WoDetail) => wo.variations?.find((v) => OPEN.includes(v.status));

/** The order's variations, oldest first, each linked to its page. */
export function VariationsCard({ variations }: { variations: WoVariation[] }) {
  return (
    <Card title="Variations" titleId="wo-variations-h" aria-labelledby="wo-variations-h" bodyClassName="p-0">
      <ul className="divide-y divide-slate-100">
        {variations.map((v) => (
          <li key={v.id}>
            <Link to="/wo-variations/$id" params={{ id: v.id }} className="flex items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
              <span className="min-w-0 text-sm">
                <span className="block font-medium text-slate-900">{`Variation ${v.variationNo}: ${v.reason}`}</span>
                <span className="block text-label text-slate-500">
                  {v.lines.length} {v.lines.length === 1 ? 'line' : 'lines'}
                  {v.docNo ? ` · ${v.docNo}` : ''}
                </span>
              </span>
              <StatusBadge status={v.status} size="sm" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

interface NewLine {
  rateItemId: string;
  description: string;
  uom: string;
  cardRatePaise: number;
  qty: string;
  ratePaise: number | null;
}

/**
 * Drafts a variation of an issued order: a reason, new quantities for order items, and items
 * from the order's rate card not yet on it. Nothing on the order changes until it is approved.
 */
export function VaryOrderDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [reason, setReason] = useState('');
  const [qtys, setQtys] = useState<Record<string, string>>(() => Object.fromEntries(wo.items.map((i) => [i.id, String(Number(i.qty))])));
  const [added, setAdded] = useState<NewLine[]>([]);
  const [tried, setTried] = useState(false);
  const card = useQuery({ queryKey: ['rate-cards', wo.rateCardId], queryFn: () => api<RateCard>(`/api/rate-cards/${wo.rateCardId}`) });
  const onOrder = new Set(wo.items.map((i) => i.rateItemId));
  const addable = (card.data?.items ?? []).filter((r) => r.active && !onOrder.has(r.id) && !added.some((a) => a.rateItemId === r.id));
  const changed = wo.items.filter((i) => !same(qtys[i.id] ?? '', i.qty));
  const lines = [
    ...changed.map((i) => ({ woItemId: i.id, qty: (qtys[i.id] ?? '').trim() })),
    ...added.map((a) => ({ rateItemId: a.rateItemId, qty: a.qty.trim(), ...(a.ratePaise !== null && a.ratePaise !== a.cardRatePaise ? { ratePaise: a.ratePaise } : {}) })),
  ];
  const problem =
    reason.trim().length < 5
      ? 'Say why the order changes, in a few words.'
      : lines.length === 0
        ? 'Change a quantity or add an item from the rate card.'
        : lines.some((l) => !(Number(l.qty) > 0))
          ? 'Give a quantity above zero on each changed or added line.'
          : null;
  const save = useMutation({
    mutationFn: () => api<WoVariationDetail>(`/api/work-orders/${wo.id}/variations`, { method: 'POST', body: { reason: reason.trim(), lines } }),
    onSuccess: async (v) => {
      qc.setQueryData(woVariationKey(v.id), v);
      await Promise.all([qc.invalidateQueries({ queryKey: woKey(wo.id) }), ...CONTRACT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k }))]);
      toast.success(`Variation ${v.variationNo} saved as a draft`);
      onClose();
      void navigate({ to: '/wo-variations/$id', params: { id: v.id } });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!problem) save.mutate();
  };
  return (
    <Dialog
      title="Vary work order"
      description={`${wo.docNo ?? wo.title}: the order changes only when the variation is approved.`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="vary-order" loading={save.isPending}>
            Save variation
          </Button>
        </>
      }
    >
      <form id="vary-order" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Why does the order change?" required>
          <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: client added chajjas on the east face" />
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">Quantities on the order</legend>
          {wo.items.map((i) => (
            <div key={i.id} className="flex flex-wrap items-end justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
              <div className="min-w-0 flex-[1_1_12rem] text-sm">
                <p className="font-medium text-slate-900">{i.description}</p>
                <p className="text-label text-slate-500">
                  Now {qtyUnit(i.qty, i.uom)} · {qtyUnit(i.verifiedQty, i.uom)} verified
                </p>
              </div>
              <Input
                aria-label={`New quantity for ${i.description}`}
                inputMode="decimal"
                className="w-32 text-right"
                value={qtys[i.id] ?? ''}
                onChange={(e) => setQtys((q) => ({ ...q, [i.id]: e.target.value }))}
              />
            </div>
          ))}
        </fieldset>
        {added.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">New items</legend>
            {added.map((a, n) => (
              <div key={a.rateItemId} className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-lg border border-slate-200 px-3 py-2 sm:grid-cols-[1fr_8rem_10rem_auto]">
                <p className="col-span-2 text-sm font-medium text-slate-900 sm:col-span-1">
                  {a.description} <span className="text-label font-normal text-slate-500">({a.uom})</span>
                </p>
                <Input aria-label={`Quantity for ${a.description}`} inputMode="decimal" className="text-right" value={a.qty} onChange={(e) => setAdded((xs) => xs.map((x, k) => (k === n ? { ...x, qty: e.target.value } : x)))} />
                <MoneyInput
                  aria-label={`Agreed rate for ${a.description}`}
                  value={a.ratePaise}
                  onChange={(p) => setAdded((xs) => xs.map((x, k) => (k === n ? { ...x, ratePaise: p } : x)))}
                />
                <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Remove ${a.description}`} onClick={() => setAdded((xs) => xs.filter((_, k) => k !== n))} />
              </div>
            ))}
          </fieldset>
        )}
        {addable.length > 0 && (
          <Field label="Add an item from the rate card" hint="Its rate comes from the rate card; a different rate needs the approver's reason.">
            <Select
              value=""
              onChange={(e) => {
                const r = addable.find((x) => x.id === e.target.value);
                if (r) setAdded((xs) => [...xs, { rateItemId: r.id, description: r.description, uom: r.uom, cardRatePaise: r.ratePaise, qty: '', ratePaise: r.ratePaise }]);
              }}
            >
              <option value="">Choose an item…</option>
              {addable.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.description} ({r.uom}, {formatINR(r.ratePaise)})
                </option>
              ))}
            </Select>
          </Field>
        )}
        {tried && problem && (
          <Callout tone="warning" role="status">
            {problem}
          </Callout>
        )}
        <ErrorBanner error={save.error} />
      </form>
    </Dialog>
  );
}

/** One variation: the order quantity against the new one, approval through the order's approvers. */
export function WoVariationPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: woVariationKey(id), queryFn: () => api<WoVariationDetail>(`/api/wo-variations/${id}`, { cache: 'no-store' }) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo="/work-orders" backLabel="All work orders" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <VariationView v={q.data} />;
}

function VariationView({ v }: { v: WoVariationDetail }) {
  const qc = useQueryClient();
  const delta = v.lines.reduce((s, l) => s + lineChange(l), 0);
  const posted = v.status === 'posted';
  const offCard = v.lines.filter((l) => l.cardRatePaise !== null && l.cardRatePaise !== l.ratePaise).map((l) => l.description);
  const workflow = useWorkflowActions({
    docType: 'wo_variation',
    doc: { ...v, amountPaise: delta },
    only: ['submit', 'verify', 'approve', 'reject', 'discard'],
    labels: { approve: 'Approve variation' },
    dialogs: {
      approve: offCard.length
        ? {
            title: 'Approve this variation?',
            description: `The order takes the new quantities and items at once. ${offCard.join(', ')}: the rate differs from the rate card.`,
            label: 'Why is this rate agreed?',
            confirm: 'Approve variation',
            comment: true,
          }
        : { title: 'Approve this variation?', description: 'The order takes the new quantities and items at once.', confirm: 'Approve variation', comment: false },
    },
    onDone: () => {
      void qc.invalidateQueries({ queryKey: woKey(v.workOrderId) });
      void qc.invalidateQueries({ queryKey: woVariationKey(v.id) });
    },
  });
  const was = (l: WoVariationLine) => (l.isNew ? null : (l.prevQty ?? l.orderQty));
  const columns: Column<WoVariationLine>[] = [
    { header: 'Item', cell: (l) => <span className="font-medium text-slate-900">{l.description}</span> },
    { header: posted ? 'Was' : 'On the order', numeric: true, cell: (l) => (l.isNew ? <Badge tone="blue" size="sm">New item</Badge> : <span className="whitespace-nowrap">{qtyUnit(was(l) ?? '0', l.unit)}</span>) },
    { header: posted ? 'Now' : 'New quantity', numeric: true, cell: (l) => <span className="font-medium whitespace-nowrap text-slate-900">{qtyUnit(l.qty, l.unit)}</span> },
    { header: 'Rate', numeric: true, cell: (l) => formatINR(l.ratePaise) },
    { header: 'Change in value', numeric: true, cell: (l) => <span className="whitespace-nowrap">{signed(lineChange(l))}</span> },
  ];
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={`/work-orders/${v.workOrderId}`}>{`Work order ${v.woNo ?? v.woTitle}`}</BackLink>}
        title={`Variation ${v.variationNo} of ${v.woNo ?? v.woTitle}`}
        badge={<StatusBadge status={v.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">{v.contractorName}</span>
            <span aria-hidden="true">·</span>
            <span>{v.projectCode}</span>
          </>
        }
        actions={workflow.buttons}
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Contractor', icon: Handshake, value: v.contractorName },
                v.docNo && { label: 'Number', icon: Hash, value: v.docNo },
                { label: 'Change in order value', icon: FilePen, value: signed(delta), sub: 'Before GST' },
                { label: 'Reason', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{v.reason}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title="Lines">
            <DataTable
              bare
              label="Variation lines"
              columns={columns}
              rows={v.lines}
              rowKey={(l) => String(l.lineNo)}
              mobileCard={(l) => (
                <div className="flex items-start justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{l.description}</p>
                    <p className="text-label text-slate-500">
                      {l.isNew ? 'New item' : `${qtyUnit(was(l) ?? '0', l.unit)} to`} {qtyUnit(l.qty, l.unit)} @ {formatINR(l.ratePaise)}
                    </p>
                  </div>
                  <span className="shrink-0 font-medium tabular-nums">{signed(lineChange(l))}</span>
                </div>
              )}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <DocHistory history={v.history} created={{ at: v.createdAt, by: v.createdByName ?? null }} stepLabels={{ approve: 'Approved; order changed' }} />
        </div>
      </div>
    </div>
  );
}

const signed = (p: number) => (p > 0 ? `+${formatINR(p)}` : p < 0 ? `−${formatINR(-p)}` : formatINR(0));

/** Header button: vary an issued, open order while no variation is waiting. */
export function VaryOrderButton({ wo }: { wo: WoDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={Plus} onClick={() => setOpen(true)}>
        Vary order
      </Button>
      {open && <VaryOrderDialog wo={wo} onClose={() => setOpen(false)} />}
    </>
  );
}
