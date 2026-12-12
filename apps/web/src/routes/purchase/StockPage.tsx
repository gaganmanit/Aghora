import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, Boxes, Hammer, IndianRupee, TriangleAlert, Warehouse } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useTabParam } from '../../components/charts';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  cn,
  DataTable,
  Dialog,
  Drawer,
  Field,
  FootCell,
  formatDate,
  Input,
  PageHeader,
  SearchInput,
  Select,
  StatCard,
  TableToolbar,
  Tabs,
  toast,
  type Column,
} from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { cleanQty } from './parts';
import { CATEGORY_LABEL, qtyUnit, STOCK_KEY, type StockBalance, type StockMovement } from './types';

const MOVE_LABEL: Record<StockMovement['type'], string> = {
  GRN_IN: 'Delivery',
  ISSUE: 'Issued to work',
  WASTAGE: 'Wastage',
  TRANSFER_IN: 'Transfer in',
  TRANSFER_OUT: 'Transfer out',
  ADJUSTMENT: 'Adjustment',
};

type Tab = '' | 'low';

/** Material at each site: quantity and value per item, low-stock flags, movements, and issues to work. */
export function StockPage() {
  const me = useMe().data;
  const projects = useProjects().data ?? [];
  const [projectId, setProjectId] = useState('');
  const [tab, setTab] = useState<Tab>(useTabParam<Tab>(['low']));
  const [q, setQ] = useState('');
  const [issuing, setIssuing] = useState<StockBalance | 'new' | null>(null);
  const [viewing, setViewing] = useState<StockBalance | null>(null);
  const list = useQuery({ queryKey: [...STOCK_KEY, 'balances'], queryFn: () => api<StockBalance[]>('/api/stock/balances') });
  const office = me?.role !== 'supervisor';
  const canIssue = !!me && can(me.role, 'stock.issue');

  const bySite = (list.data ?? []).filter((b) => (!projectId || b.projectId === projectId) && matches(q, b.itemName, b.itemCode, b.projectCode));
  const inStock = bySite.filter((b) => Number(b.qty) > 0 || b.low);
  const rows = inStock.filter((b) => tab !== 'low' || b.low);
  const lowCount = inStock.filter((b) => b.low).length;
  const totalValue = bySite.reduce((s, b) => s + (b.valuePaise ?? 0), 0);
  const sites = new Set(bySite.filter((b) => Number(b.qty) > 0).map((b) => b.projectId)).size;

  const columns: Column<StockBalance>[] = [
    {
      header: 'Item',
      cell: (b) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-slate-900">{b.itemName}</p>
          <p className="truncate text-label text-slate-500">
            {b.itemCode} · {CATEGORY_LABEL[b.category]}
          </p>
        </div>
      ),
    },
    ...(!projectId ? [{ header: 'Site', cell: (b: StockBalance) => <span title={b.projectName} className="font-medium text-slate-700">{b.projectCode}</span> }] : []),
    {
      header: 'On hand',
      numeric: true,
      cell: (b) => (
        <span className="inline-flex flex-col items-end gap-0.5">
          <span className={cn('font-semibold', b.low ? 'text-amber-800' : 'text-slate-900')}>{qtyUnit(b.qty, b.uom)}</span>
          {b.low && (
            <Badge tone="amber" size="sm">
              <TriangleAlert className="size-3" aria-hidden="true" />
              Low{b.reorderLevel ? ` · reorder at ${cleanQty(Number(b.reorderLevel))}` : ''}
            </Badge>
          )}
        </span>
      ),
    },
    { header: 'Received', numeric: true, hideOnSmall: true, cell: (b) => <span className="text-slate-600">{qtyUnit(b.receivedQty, b.uom)}</span> },
    { header: 'Issued', numeric: true, hideOnSmall: true, cell: (b) => <span className="text-slate-600">{qtyUnit(b.issuedQty, b.uom)}</span> },
    ...(office
      ? [
          { header: 'Avg cost', numeric: true, hideOnSmall: true, cell: (b: StockBalance) => <span className="text-slate-600">{formatINR(b.avgCostPaise ?? 0)}</span> },
          { header: 'Value', numeric: true, cell: (b: StockBalance) => <span className="font-medium text-slate-900">{formatINR(b.valuePaise ?? 0)}</span> },
        ]
      : []),
    { header: 'Last moved', hideOnSmall: true, cell: (b) => <span className="whitespace-nowrap text-slate-500 tabular-nums">{formatDate(b.lastMovement)}</span> },
    ...(canIssue
      ? [
          {
            header: 'Issue',
            srOnlyHeader: true,
            width: '1px',
            cell: (b: StockBalance) =>
              Number(b.qty) > 0 ? (
                <Button size="sm" variant="secondary" onClick={() => setIssuing(b)}>
                  Issue
                </Button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Site stock"
        description="Accepted deliveries less material issued to work, per site."
        actions={
          canIssue && (
            <Button icon={Hammer} onClick={() => setIssuing('new')} disabled={!list.data?.some((b) => Number(b.qty) > 0)}>
              Issue to work
            </Button>
          )
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
        {office && <StatCard label="Stock value" value={formatINR(totalValue)} sub="At weighted average cost" icon={IndianRupee} tone="blue" loading={list.isPending} className="col-span-2 lg:col-span-1" />}
        <StatCard label="Items in stock" value={inStock.filter((b) => Number(b.qty) > 0).length} sub={`At ${sites} ${sites === 1 ? 'site' : 'sites'}`} icon={Boxes} tone="violet" loading={list.isPending} />
        <StatCard label="Low stock" value={lowCount} sub={lowCount ? 'At or below reorder level' : 'Nothing below reorder level'} icon={TriangleAlert} tone={lowCount ? 'amber' : 'green'} loading={list.isPending} />
      </div>

      <Tabs
        label="Stock"
        tabs={[
          { id: '' as Tab, label: 'All items', count: list.data ? inStock.length : undefined },
          { id: 'low' as Tab, label: 'Low stock', count: list.data ? lowCount : undefined },
        ]}
        value={tab}
        onChange={setTab}
        className="mb-4"
      />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Site stock"
        columns={columns}
        rows={rows}
        rowKey={(b) => `${b.projectId}:${b.itemId}`}
        loading={list.isPending}
        onRowClick={(b) => setViewing(b)}
        pageSize={50}
        foot={
          office && rows.length > 0 ? (
            <tr>
              <FootCell colSpan={projectId ? 1 : 2}>Total</FootCell>
              <FootCell />
              <FootCell hideOnSmall />
              <FootCell hideOnSmall />
              <FootCell hideOnSmall />
              <FootCell numeric>{formatINR(rows.reduce((s, b) => s + (b.valuePaise ?? 0), 0))}</FootCell>
              <FootCell hideOnSmall />
              {canIssue && <FootCell />}
            </tr>
          ) : undefined
        }
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search item or code" label="Search stock" />
            <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-60 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          q || tab || projectId
            ? { icon: Warehouse, title: 'Nothing matches', description: 'Try another site, tab or search.' }
            : { icon: Warehouse, title: 'No stock at any site yet', description: 'Stock appears when a delivery is recorded against a purchase order.' }
        }
        mobileCard={(b) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{b.itemName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {b.projectCode}
                {office ? ` · ${formatINR(b.valuePaise ?? 0)}` : ''}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className={cn('text-[15px] font-semibold tabular-nums', b.low ? 'text-amber-800' : 'text-slate-900')}>{qtyUnit(b.qty, b.uom)}</span>
              {b.low && (
                <Badge tone="amber" size="sm">
                  Low
                </Badge>
              )}
            </div>
          </div>
        )}
      />
      {issuing && <IssueDialog balances={list.data ?? []} start={issuing === 'new' ? undefined : issuing} defaultProjectId={projectId} office={office} onClose={() => setIssuing(null)} />}
      {viewing && (
        <MovementsDrawer
          balance={viewing}
          office={office}
          onClose={() => setViewing(null)}
          onIssue={
            canIssue && Number(viewing.qty) > 0
              ? () => {
                  setIssuing(viewing);
                  setViewing(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

/** Material issued to work: leaves site stock at its average cost and is booked as material consumed. */
function IssueDialog({ balances, start, defaultProjectId, office, onClose }: { balances: StockBalance[]; start?: StockBalance; defaultProjectId: string; office: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const onHand = balances.filter((b) => Number(b.qty) > 0);
  const siteIds = [...new Set(onHand.map((b) => b.projectId))];
  const [projectId, setProjectId] = useState(start?.projectId ?? (siteIds.includes(defaultProjectId) ? defaultProjectId : siteIds.length === 1 ? siteIds[0]! : ''));
  const [itemId, setItemId] = useState(start?.itemId ?? '');
  const [date, setDate] = useState(todayIst());
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const bal = onHand.find((b) => b.projectId === projectId && b.itemId === itemId);
  const n = Number(qty);
  const errs = {
    projectId: !projectId ? 'Choose the site' : undefined,
    itemId: !itemId || !bal ? 'Choose the item' : undefined,
    qty: !/^\d{1,11}(\.\d{1,3})?$/.test(qty.trim()) || n <= 0 ? 'Enter the quantity used' : bal && n > Number(bal.qty) ? `Only ${qtyUnit(bal.qty, bal.uom)} at site` : undefined,
  };
  const save = useMutation({
    mutationFn: () => api('/api/stock/issues', { method: 'POST', body: { projectId, itemId, date, qty: qty.trim(), note: note.trim() || null } }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: STOCK_KEY }), qc.invalidateQueries({ queryKey: ['items'] })]);
      toast.success(`${qtyUnit(cleanQty(n), bal!.uom)} of ${bal!.itemName} issued`);
      onClose();
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errs).some(Boolean)) return;
    save.mutate();
  };
  const err = (k: keyof typeof errs) => (tried ? errs[k] : undefined);

  return (
    <Dialog
      title="Issue to work"
      description="Material taken from site stock for use. It is costed at the site's average rate."
      icon={Hammer}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={save.isPending}>
            Issue
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error} />
        </div>
        <Field label="Site" error={err('projectId')}>
          <Select
            value={projectId}
            aria-invalid={!!err('projectId')}
            onChange={(e) => {
              setProjectId(e.target.value);
              setItemId('');
            }}
          >
            <option value="">Choose the site</option>
            {siteIds.map((id) => {
              const b = onHand.find((x) => x.projectId === id)!;
              return (
                <option key={id} value={id}>
                  {b.projectCode} {b.projectName}
                </option>
              );
            })}
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Item" className="sm:col-span-2" error={err('itemId')} hint={bal ? `${qtyUnit(bal.qty, bal.uom)} at site${office && bal.avgCostPaise ? ` · average ${formatINR(bal.avgCostPaise)} per ${bal.uom}` : ''}` : undefined}>
          <Select value={itemId} aria-invalid={!!err('itemId')} disabled={!projectId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">{projectId ? 'Choose the item' : 'Choose the site first'}</option>
            {onHand
              .filter((b) => b.projectId === projectId)
              .map((b) => (
                <option key={b.itemId} value={b.itemId}>
                  {b.itemName} ({qtyUnit(b.qty, b.uom)})
                </option>
              ))}
          </Select>
        </Field>
        <Field label={`Quantity used${bal ? ` (${bal.uom})` : ''}`} error={err('qty')} hint={office && bal?.avgCostPaise && n > 0 && !errs.qty ? `About ${formatINR(Math.round(n * bal.avgCostPaise))} to material consumed` : undefined}>
          <Input inputMode="decimal" inputSize="lg" className="text-right text-lg font-semibold tabular-nums" value={qty} aria-invalid={!!err('qty')} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="Used for (optional)">
          <Input inputSize="lg" maxLength={300} value={note} placeholder="e.g. Slab, 3rd floor" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

/** One item at one site: its movements, newest first. */
function MovementsDrawer({ balance, office, onClose, onIssue }: { balance: StockBalance; office: boolean; onClose: () => void; onIssue?: () => void }) {
  const q = useQuery({
    queryKey: [...STOCK_KEY, 'movements', balance.projectId, balance.itemId],
    queryFn: () => api<StockMovement[]>(`/api/stock/movements?projectId=${balance.projectId}&itemId=${balance.itemId}`),
  });
  return (
    <Drawer
      title={balance.itemName}
      description={`${balance.projectCode} ${balance.projectName} · ${qtyUnit(balance.qty, balance.uom)} on hand${office ? ` · ${formatINR(balance.valuePaise ?? 0)}` : ''}`}
      onClose={onClose}
      footer={
        onIssue && (
          <Button icon={Hammer} onClick={onIssue}>
            Issue to work
          </Button>
        )
      }
    >
      <ErrorBanner error={q.error} />
      {q.data && q.data.length === 0 && <p className="text-sm text-slate-500">No movements yet.</p>}
      <ol className="divide-y divide-slate-100">
        {(q.data ?? []).map((m) => {
          const inward = Number(m.qty) > 0;
          return (
            <li key={m.id} className="flex items-start gap-3 py-3">
              <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset', inward ? 'bg-emerald-50 text-emerald-600 ring-emerald-100' : 'bg-slate-100 text-slate-600 ring-slate-200')}>
                {inward ? <ArrowDownLeft className="size-4" aria-hidden="true" /> : <ArrowUpRight className="size-4" aria-hidden="true" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm font-medium text-slate-900">{MOVE_LABEL[m.type]}</p>
                  <p className={cn('shrink-0 text-sm font-semibold tabular-nums', inward ? 'text-emerald-700' : 'text-slate-900')}>
                    {inward ? '+' : '−'}
                    {qtyUnit(String(Math.abs(Number(m.qty))), m.uom)}
                  </p>
                </div>
                <p className="mt-0.5 text-label text-slate-500 tabular-nums">
                  {formatDate(m.date)}
                  {m.sourceNo && (
                    <>
                      {' · '}
                      {m.type === 'GRN_IN' && m.sourceId ? (
                        <Link to="/deliveries/$id" params={{ id: m.sourceId }} className="hover:text-blue-700 hover:underline">
                          {m.sourceNo}
                        </Link>
                      ) : (
                        m.sourceNo
                      )}
                    </>
                  )}
                  {' · '}
                  {m.createdByName}
                  {office && m.valuePaise !== undefined ? ` · ${formatINR(Math.abs(m.valuePaise))}` : ''}
                </p>
                {m.note && <p className="mt-1 text-sm text-slate-600">{m.note}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Drawer>
  );
}
