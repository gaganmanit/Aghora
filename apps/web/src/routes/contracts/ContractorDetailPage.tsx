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
import { ContractorDrawer, tradeText } from './ContractorsPage';
import { PayBillsDialog } from './PayBillsDialog';
import { RateCardDrawer } from './RateCardDrawer';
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
  const [paying, setPaying] = useState(false);
  const canManage = can(me.role, 'contracts.manage');
  // Pass 12, 4.4: one payment for his bills on several jobs (owner and accountant).
  const canPay = can(me.role, 'vouchers.create');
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
            <span>{(p && tradeText(p)) ?? p?.trades ?? c.trade ?? 'Contractor'}</span>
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
              {canPay && (
                <Button variant="secondary" icon={Wallet} onClick={() => setPaying(true)}>
                  Pay
                </Button>
              )}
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

      {paying && <PayBillsDialog partyId={c.id} partyName={c.name} onClose={() => setPaying(false)} />}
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
