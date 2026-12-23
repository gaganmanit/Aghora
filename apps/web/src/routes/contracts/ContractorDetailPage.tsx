import { can, CONTRACT_MODEL_LABEL, formatINR, MEASURE_TYPE_LABEL, MEASURE_TYPES, tdsSectionLabel, type MeasureType } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BadgePercent, Calculator, FileSignature, IdCard, Landmark, MapPin, Pencil, Phone, Plus, ShieldCheck, Tags, Trash2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { PartyBalance } from '../reports/PartyStatementPage';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  BackLink,
  Badge,
  Button,
  buttonClass,
  Callout,
  Card,
  Checkbox,
  DataTable,
  DetailList,
  DocPageSkeleton,
  Drawer,
  Field,
  formatDate,
  IconButton,
  Input,
  PageHeader,
  Select,
  StatCard,
  StatusBadge,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { ContractorDrawer } from './ContractorsPage';
import { ModelBadge, raBillName, useNorms, WoStatusBadge } from './parts';
import { CONTRACTORS_KEY, CONTRACTORS_PATH, contractorKey, RATE_CARDS_KEY, type ContractorDetail, type RateCard, type RateItem } from './types';

/** One contractor: profile, balances, rate cards (editable), work orders and RA bills. */
export function ContractorDetailPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: contractorKey(id),
    queryFn: () => api<ContractorDetail>(`/api/contractors/${id}`),
  });
  if (q.error) return <DocLoadError error={q.error} backTo={CONTRACTORS_PATH} backLabel="All contractors" />;
  if (!q.data) return <DocPageSkeleton />;
  return <ContractorView c={q.data} />;
}

function ContractorView({ c }: { c: ContractorDetail }) {
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const [card, setCard] = useState<RateCard | 'new' | null>(null);
  const canManage = can(me.role, 'contracts.manage');
  // Pass 8, 3.5: "We owe ₹x" and the statement, as on a supplier's page (1.8).
  const seesBalance = can(me.role, 'reports.view') || can(me.role, 'vouchers.create');
  const p = c.profile;

  const woColumns: Column<ContractorDetail['workOrders'][number]>[] = [
    {
      header: 'Order',
      cell: (w) => (
        <div className="min-w-48">
          <Link to="/work-orders/$id" params={{ id: w.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {w.title}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">
            {w.docNo ?? 'Not issued'} · {w.projectCode} · {formatDate(w.woDate)}
          </p>
        </div>
      ),
    },
    {
      header: 'Model',
      hideOnSmall: true,
      cell: (w) => <span className="text-slate-600">{CONTRACT_MODEL_LABEL[w.contractModel]}</span>,
    },
    { header: 'Value', numeric: true, cell: (w) => formatINR(w.valuePaise) },
    { header: 'Status', cell: (w) => <WoStatusBadge wo={w} size="sm" /> },
  ];
  const raColumns: Column<ContractorDetail['raBills'][number]>[] = [
    {
      header: 'Bill',
      cell: (b) => (
        <Link to="/ra-bills/$id" params={{ id: b.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {raBillName(b)}
        </Link>
      ),
    },
    {
      header: 'Order',
      hideOnSmall: true,
      cell: (b) => <span className="text-slate-600 tabular-nums">{b.woNo}</span>,
    },
    {
      header: 'Date',
      cell: (b) => <span className="whitespace-nowrap tabular-nums">{formatDate(b.billDate)}</span>,
    },
    { header: 'Gross', numeric: true, cell: (b) => formatINR(b.grossPaise) },
    {
      header: 'Net payable',
      numeric: true,
      cell: (b) => <span className="font-medium text-slate-900">{formatINR(b.netPayablePaise)}</span>,
    },
    {
      header: 'Status',
      cell: (b) => <StatusBadge status={b.status} size="sm" />,
    },
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={CONTRACTORS_PATH}>All contractors</BackLink>}
        title={c.name}
        badge={<ModelBadge model={p?.model} size="md" />}
        meta={
          <>
            <span>{p?.trades ?? c.trade ?? 'Contractor'}</span>
            <span aria-hidden="true">·</span>
            <span>{c.gstin ? `GSTIN ${c.gstin}` : 'Not GST registered'}</span>
            {!c.active && (
              <>
                <span aria-hidden="true">·</span>
                <StatusBadge status="inactive" size="sm" />
              </>
            )}
          </>
        }
        actions={
          (canManage || seesBalance) && (
            <>
              {seesBalance && <PartyBalance partyId={c.id} />}
              {canManage && (
                <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                  {p ? 'Edit profile' : 'Set up profile'}
                </Button>
              )}
              {canManage && p && (
                <Link to="/work-orders/new" search={{ contractorId: c.id }} className={buttonClass()}>
                  <FileSignature className="size-4" aria-hidden="true" />
                  New work order
                </Link>
              )}
            </>
          )
        }
      />
      {!p && (
        <Callout tone="warning" title="No contract profile yet" className="mb-5">
          <p>Set how this contractor is engaged (rates or labour only), their retention and TDS before raising a work order.</p>
        </Callout>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard label="Payable now" icon={Wallet} tone="amber" value={formatINR(c.payablePaise)} sub="Posted RA bills less payments" />
        <StatCard label="Retention held" icon={ShieldCheck} tone="violet" value={formatINR(c.retentionHeldPaise)} sub={p ? `${bpsLabel(p.defaultRetentionBps)} default` : undefined} />
        <StatCard label="Advance to recover" icon={Landmark} tone="blue" value={formatINR(c.advanceOutstandingPaise)} sub="On the advances ledger" />
        <StatCard
          label="Billed to date"
          icon={Calculator}
          tone="green"
          value={formatINR(c.billedGrossPaise)}
          sub={`${c.openWorkOrders} open ${c.openWorkOrders === 1 ? 'order' : 'orders'} · ${formatINR(c.workOrderValuePaise)}`}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card
            flush
            title="Rate cards"
            description="Item-wise rates agreed with the contractor. Work orders take their scope and rates from a card."
            actions={
              canManage && (
                <Button size="sm" variant="secondary" icon={Plus} onClick={() => setCard('new')}>
                  New rate card
                </Button>
              )
            }
          >
            {c.rateCards.length === 0 ? (
              <p className="px-4 py-5 text-sm text-slate-500 md:px-5">No rate card yet.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {c.rateCards.map((rc) => (
                  <RateCardBlock key={rc.id} card={rc} onEdit={canManage ? () => setCard(rc) : undefined} />
                ))}
              </div>
            )}
          </Card>
          <Card flush title="Work orders" description={c.workOrders.length ? undefined : 'None yet.'}>
            {c.workOrders.length > 0 && <DataTable bare label="Work orders" columns={woColumns} rows={c.workOrders} rowKey={(w) => w.id} />}
          </Card>
          <Card flush title="RA bills" description={c.raBills.length ? undefined : 'None yet.'}>
            {c.raBills.length > 0 && <DataTable bare label="RA bills" columns={raColumns} rows={c.raBills} rowKey={(b) => b.id} />}
          </Card>
        </div>
        <Card flush title="Details">
          <DetailList
            columns={2}
            className="[&_dl]:sm:grid-cols-1"
            items={[
              {
                label: 'Phone',
                icon: Phone,
                value: c.phone ?? <span className="text-slate-400">Not given</span>,
              },
              {
                label: 'PAN',
                icon: IdCard,
                value: c.pan ?? <span className="text-slate-400">Not given</span>,
              },
              {
                label: 'TDS',
                icon: BadgePercent,
                value: (p?.tdsSection ?? c.suggestedTdsSection) ? tdsSectionLabel((p?.tdsSection ?? c.suggestedTdsSection)!) : 'No TDS',
                sub: p?.tdsSection ? 'Section 194C, on the gross of each bill' : undefined,
              },
              {
                label: 'Default retention',
                icon: ShieldCheck,
                value: p ? bpsLabel(p.defaultRetentionBps) : '—',
              },
              {
                label: 'Address',
                icon: MapPin,
                value: c.address ?? <span className="text-slate-400">Not given</span>,
              },
              p?.notes && {
                label: 'Notes',
                icon: Tags,
                value: <span className="font-normal whitespace-pre-wrap text-slate-700">{p.notes}</span>,
              },
            ]}
          />
        </Card>
      </div>

      {editing && <ContractorDrawer contractor={c} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {card && <RateCardDrawer contractorId={c.id} card={card === 'new' ? undefined : card} onClose={() => setCard(null)} />}
    </div>
  );
}

function RateCardBlock({ card, onEdit }: { card: RateCard; onEdit?: () => void }) {
  const norms = useNorms().data ?? [];
  const columns: Column<RateItem>[] = [
    {
      header: 'Item',
      cell: (i) => (
        <div className="min-w-52">
          <p className={i.active ? 'font-medium text-slate-900' : 'font-medium text-slate-400 line-through'}>{i.description}</p>
          <p className="mt-0.5 text-label text-slate-500">
            {[MEASURE_TYPE_LABEL[i.measureType], i.sac && `SAC ${i.sac}`, i.normId && norms.find((n) => n.id === i.normId)?.name].filter(Boolean).join(' · ')}
          </p>
        </div>
      ),
    },
    {
      header: 'Rate',
      numeric: true,
      cell: (i) => (
        <span className="whitespace-nowrap">
          {formatINR(i.ratePaise)} <span className="text-slate-500">/ {i.uom}</span>
        </span>
      ),
    },
    { header: 'GST', numeric: true, cell: (i) => bpsLabel(i.gstBps) },
  ];
  return (
    <div>
      <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-2 md:px-5">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">
            {card.title}{' '}
            {!card.active && (
              <Badge tone="slate" size="sm">
                Inactive
              </Badge>
            )}
          </p>
          <p className="text-label text-slate-500">
            From {formatDate(card.validFrom)}
            {card.notes ? ` · ${card.notes}` : ''}
          </p>
        </div>
        {onEdit && <IconButton icon={Pencil} label={`Edit ${card.title}`} size="sm" onClick={onEdit} />}
      </div>
      <DataTable bare label={card.title} columns={columns} rows={card.items} rowKey={(i) => i.id} />
    </div>
  );
}

interface ItemState {
  key: number;
  id: string | null;
  description: string;
  uom: string;
  measureType: MeasureType;
  ratePaise: number | null;
  gstBps: string;
  sac: string;
  normId: string;
  active: boolean;
  savedRate: number | null;
}
let k = 1;
const blankItem = (): ItemState => ({
  key: k++,
  id: null,
  description: '',
  uom: '',
  measureType: 'area',
  ratePaise: null,
  gstBps: '1800',
  sac: '995454',
  normId: '',
  active: true,
  savedRate: null,
});
const UOM_HINT: Record<MeasureType, string> = {
  area: 'sqft',
  volume: 'cum',
  length: 'rmt',
  count: 'nos',
  direct: 'job',
};

/**
 * New rate card or edit one: item-wise description, unit, how it is measured, rate, GST, SAC
 * and the material norm the daily report checks it against. Changing an agreed rate is the
 * owner's call (the server refuses others).
 */
function RateCardDrawer({ contractorId, card, onClose }: { contractorId: string; card?: RateCard; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const norms = useNorms().data ?? [];
  const gstRates = docSettings(useSettings().data).gstRates;
  const [title, setTitle] = useState(card?.title ?? '');
  const [validFrom, setValidFrom] = useState(card?.validFrom ?? todayIst());
  const [notes, setNotes] = useState(card?.notes ?? '');
  const [items, setItems] = useState<ItemState[]>(() =>
    card
      ? card.items.map((i) => ({
          key: k++,
          id: i.id,
          description: i.description,
          uom: i.uom,
          measureType: i.measureType,
          ratePaise: i.ratePaise,
          gstBps: String(i.gstBps),
          sac: i.sac ?? '',
          normId: i.normId ?? '',
          active: i.active,
          savedRate: i.ratePaise,
        }))
      : [blankItem()],
  );
  const [tried, setTried] = useState(false);
  const set = (key: number, patch: Partial<ItemState>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const itemErr = (i: ItemState) => ({
    description: !i.description.trim() ? 'Describe the work' : undefined,
    uom: !i.uom.trim() ? 'Unit' : undefined,
    ratePaise: !i.ratePaise || i.ratePaise <= 0 ? 'Enter the rate' : undefined,
    sac: i.sac.trim() && !/^[0-9]{4,8}$/.test(i.sac.trim()) ? '4 to 8 digits' : undefined,
  });
  const invalid = !title.trim() || items.some((i) => Object.values(itemErr(i)).some(Boolean));
  const rateChanged = items.some((i) => i.id && i.savedRate !== i.ratePaise);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: title.trim(),
        validFrom,
        notes: notes.trim() || null,
        items: items.map((i) => ({
          ...(i.id ? { id: i.id } : {}),
          description: i.description.trim(),
          uom: i.uom.trim(),
          measureType: i.measureType,
          ratePaise: i.ratePaise!,
          gstBps: Number(i.gstBps),
          sac: i.sac.trim() || null,
          normId: i.normId || null,
          active: i.active,
        })),
      };
      return card
        ? api<RateCard>(`/api/rate-cards/${card.id}`, { method: 'PATCH', body })
        : api<RateCard>('/api/rate-cards', {
            method: 'POST',
            body: { contractorId, ...body },
          });
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: contractorKey(contractorId) }), qc.invalidateQueries({ queryKey: RATE_CARDS_KEY }), qc.invalidateQueries({ queryKey: CONTRACTORS_KEY })]);
      toast.success(card ? 'Rate card saved' : 'Rate card added');
      onClose();
    },
  });

  return (
    <Drawer
      width="xl"
      title={card ? 'Edit rate card' : 'New rate card'}
      description="Rates are per unit of work. A work order takes its scope lines from these items."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!invalid) save.mutate();
            }}
          >
            Save rate card
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <ErrorBanner error={save.error} />
        {rateChanged && me.role !== 'owner' && (
          <Callout tone="warning" title="Only the owner can change an agreed rate">
            <p>Add a new item or a new rate card instead, or ask the owner to change it.</p>
          </Callout>
        )}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <Field label="Title" error={tried && !title.trim() ? 'Give the card a title' : undefined}>
            <Input value={title} maxLength={150} placeholder="e.g. Civil rates 2026-27" onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Valid from">
            <Input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </Field>
        </div>
        <Field label="Notes (optional)">
          <Textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Rates include scaffolding and curing" />
        </Field>
        <ol className="space-y-3">
          {items.map((i, n) => {
            const e = tried ? itemErr(i) : ({} as Partial<ReturnType<typeof itemErr>>);
            return (
              <li key={i.key} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 md:p-4">
                <fieldset className="grid gap-3">
                  <legend className="sr-only">Item {n + 1}</legend>
                  <div className="flex items-start gap-2">
                    <span className="mt-6 flex size-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-slate-600 ring-1 ring-slate-200 tabular-nums">{n + 1}</span>
                    <Field compact label="Description" className="flex-1" error={e.description}>
                      <Input
                        aria-label={`Item ${n + 1} description`}
                        value={i.description}
                        maxLength={300}
                        placeholder="e.g. Brickwork 230 mm in CM 1:6"
                        onChange={(ev) => set(i.key, { description: ev.target.value })}
                      />
                    </Field>
                    {i.id ? (
                      <Checkbox className="mt-7 shrink-0" label="Active" checked={i.active} onChange={(ev) => set(i.key, { active: ev.target.checked })} />
                    ) : (
                      <IconButton
                        icon={Trash2}
                        label={`Remove item ${n + 1}`}
                        size="sm"
                        className="mt-6"
                        disabled={items.length <= 1}
                        onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 pl-8 sm:grid-cols-3 lg:grid-cols-6">
                    <Field compact label="Measured as">
                      <Select
                        aria-label={`Item ${n + 1} measured as`}
                        value={i.measureType}
                        onChange={(ev) =>
                          set(i.key, {
                            measureType: ev.target.value as MeasureType,
                            uom: i.uom || UOM_HINT[ev.target.value as MeasureType],
                          })
                        }
                      >
                        {MEASURE_TYPES.map((m) => (
                          <option key={m} value={m}>
                            {MEASURE_TYPE_LABEL[m]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field compact label="Unit" error={e.uom}>
                      <Input aria-label={`Item ${n + 1} unit`} value={i.uom} maxLength={20} placeholder={UOM_HINT[i.measureType]} onChange={(ev) => set(i.key, { uom: ev.target.value })} />
                    </Field>
                    <Field compact label="Rate" error={e.ratePaise} hint={i.id && i.savedRate !== i.ratePaise ? `Was ${formatINR(i.savedRate ?? 0)}` : undefined}>
                      <MoneyInput align="right" aria-label={`Item ${n + 1} rate`} invalid={!!e.ratePaise} value={i.ratePaise} onChange={(v) => set(i.key, { ratePaise: v })} />
                    </Field>
                    <Field compact label="GST">
                      <Select aria-label={`Item ${n + 1} GST`} value={i.gstBps} onChange={(ev) => set(i.key, { gstBps: ev.target.value })}>
                        {[...new Set([0, ...gstRates, Number(i.gstBps)])]
                          .sort((a, b) => a - b)
                          .map((r) => (
                            <option key={r} value={String(r)}>
                              {bpsLabel(r)}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Field compact label="SAC" error={e.sac}>
                      <Input aria-label={`Item ${n + 1} SAC`} inputMode="numeric" value={i.sac} maxLength={8} onChange={(ev) => set(i.key, { sac: ev.target.value })} />
                    </Field>
                    <Field compact label="Material norm">
                      <Select aria-label={`Item ${n + 1} material norm`} value={i.normId} onChange={(ev) => set(i.key, { normId: ev.target.value })}>
                        <option value="">None</option>
                        {norms
                          .filter((x) => x.active || x.id === i.normId)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </Select>
                    </Field>
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => setItems((xs) => [...xs, blankItem()])}>
          Add item
        </Button>
      </div>
    </Drawer>
  );
}
