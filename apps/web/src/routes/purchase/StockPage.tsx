import { can, ERROR_MESSAGES, formatINR, RECOVERY, type Role } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, Boxes, CalendarDays, Hammer, IndianRupee, Layers, TriangleAlert, Undo2, Warehouse } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, fetchMe } from '../../api';
import { useTabParam } from '../../components/charts';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  buttonClass,
  Callout,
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
import { projectLabel } from '../../masterData';
import type { Project } from '../masters/types';
import { assertStockIssueReceipt, forgetStockIssue, readStockIssue, storeStockIssue, type StockIssueIntent, type StockIssueReceipt } from './stockIssueRecovery';
import { todayIst } from '../../workflow';
import { cleanQty } from './parts';
import { CATEGORY_LABEL, qtyUnit, STOCK_KEY, type StockBalance } from './types';
import { IssueReturnDialog, mayReturn, type MovementRow } from '../site/IssueReturnDialog';
import { SiteLevelEditor } from './SiteLevelEditor';

const MOVE_LABEL: Record<MovementRow['type'], string> = {
  GRN_IN: 'Delivery',
  ISSUE: 'Issued to work',
  WASTAGE: 'Wastage',
  TRANSFER_IN: 'Transfer in',
  TRANSFER_OUT: 'Transfer out',
  ADJUSTMENT: 'Adjustment',
  RETURN: 'Returned to stock',
  OPENING: 'Opening stock',
};

type Tab = '' | 'low';

/** Material at each site: quantity and value per item, low-stock flags, movements, and issues to work. */
export function StockPage() {
  const me = useMe().data;
  const projectRead = useQuery({ queryKey: [...STOCK_KEY, 'projects', me?.id], queryFn: () => api<Project[]>('/api/projects'), enabled: !!me, refetchOnWindowFocus: 'always' });
  const projects = projectRead.error ? [] : projectRead.data ?? [];
  const [projectId, setProjectId] = useState('');
  const [tab, setTab] = useState<Tab>(useTabParam<Tab>(['low']));
  const [q, setQ] = useState('');
  const [issuing, setIssuing] = useState<{ actorId: string; start: StockBalance | 'new' | 'recover' } | null>(null);
  const [viewing, setViewing] = useState<{ actorId: string; projectId: string; itemId: string } | null>(null);
  const list = useQuery({ queryKey: [...STOCK_KEY, 'balances', me?.id], queryFn: () => api<StockBalance[]>('/api/stock/balances'), enabled: !!me, refetchOnWindowFocus: 'always' });
  const office = me?.role !== 'supervisor';
  const canIssue = !!me && can(me.role, 'stock.issue');
  const [recovery, setRecovery] = useState<{ actorId: string; intent: StockIssueIntent | null; error: unknown } | null>(null);
  const readRecovery = (actorId: string) => {
    try { setRecovery({ actorId, intent: readStockIssue(actorId), error: null }); }
    catch (error) { setRecovery({ actorId, intent: null, error }); }
  };
  useEffect(() => {
    setIssuing(null); setViewing(null); setProjectId('');
    if (me?.id) readRecovery(me.id);
  }, [me?.id]);
  const pending = recovery?.actorId === me?.id ? recovery?.intent : null;
  const recoveryError = recovery?.actorId === me?.id ? recovery?.error : null;
  const openIssue = (start: StockBalance | 'new' | 'recover') => { if (me && canIssue) setIssuing({ actorId: me.id, start }); };
  const ready = !list.error && !projectRead.error && list.isSuccess && projectRead.isSuccess;
  const currentViewing = viewing && viewing.actorId === me?.id && ready && projects.some(p => p.id === viewing.projectId)
    ? list.data?.find(b => b.projectId === viewing.projectId && b.itemId === viewing.itemId) ?? null : null;
  useEffect(() => {
    if (viewing && list.isSuccess && !list.isFetching && !currentViewing) setViewing(null);
  }, [viewing, list.isSuccess, list.isFetching, currentViewing]);

  const bySite = (list.error ? [] : list.data ?? []).filter((b) => (!projectId || b.projectId === projectId) && matches(q, b.itemName, b.itemCode, b.projectCode));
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
    // Pass 13, 1.3: the reorder level, the site's own where set, otherwise the item's.
    {
      header: 'Reorder at',
      numeric: true,
      hideOnSmall: true,
      cell: (b) =>
        b.reorderLevel === null ? (
          <span className="text-slate-400">—</span>
        ) : (
          <span className="inline-flex flex-col items-end">
            <span className="text-slate-700">{qtyUnit(b.reorderLevel, b.uom)}</span>
            <span className="text-label text-slate-500">{b.siteLevel ? 'This site' : 'Item'}</span>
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
                <Button size="sm" variant="secondary" disabled={!!pending || !!recoveryError || !ready} onClick={() => openIssue(b)}>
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
          <>
            {/* Pass 10, 3.1: stock as on a date, with print and CSV. */}
            <Link to="/stock/as-on" className={buttonClass({ variant: 'secondary' })}>
              <CalendarDays className="size-4" aria-hidden="true" />
              As on a date
            </Link>
            {canIssue && (
            <>
              {/* Pass 9, 3.1: several items to one contractor on one slip. */}
              <Link to="/stock/issue" className={buttonClass({ variant: 'secondary' })}>
                <Layers className="size-4" aria-hidden="true" />
                Issue several items
              </Link>
              <Button icon={Hammer} onClick={() => openIssue('new')} disabled={!!pending || !!recoveryError || !ready || !list.data?.some((b) => Number(b.qty) > 0)}>
                Issue to work
              </Button>
            </>
            )}
          </>
        }
      />

      {canIssue && pending && <Callout tone="warning" className="mb-5" title="Unconfirmed stock issue" action={<Button variant="secondary" onClick={() => openIssue('recover')}>Review saved issue</Button>}>
        A saved request still needs confirmation. Check it before recording another issue.
      </Callout>}
      {canIssue && !!recoveryError && <Callout tone="warning" className="mb-5" title="Stock issue recovery unavailable" action={<Button variant="secondary" onClick={() => me && readRecovery(me.id)}>Try again</Button>}><ErrorBanner error={recoveryError} /></Callout>}
      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
        {office && <StatCard label="Stock value" value={list.error ? '—' : formatINR(totalValue)} sub="At weighted average cost" icon={IndianRupee} tone="blue" loading={list.isPending} className="col-span-2 lg:col-span-1" />}
        <StatCard label="Items in stock" value={list.error ? '—' : inStock.filter((b) => Number(b.qty) > 0).length} sub={list.error ? 'Stock totals unavailable' : `At ${sites} ${sites === 1 ? 'site' : 'sites'}`} icon={Boxes} tone="violet" loading={list.isPending} />
        <StatCard label="Low stock" value={list.error ? '—' : lowCount} sub={list.error ? 'Stock totals unavailable' : lowCount ? 'At or below reorder level' : 'Nothing below reorder level'} icon={TriangleAlert} tone={lowCount ? 'amber' : 'green'} loading={list.isPending} />
      </div>

      <RunningLow actorId={me?.id} projectId={projectId} canIndent={!!me && can(me.role, 'indents.create')} />

      <Tabs
        label="Stock"
        tabs={[
          { id: '' as Tab, label: 'All items', count: !list.error && list.data ? inStock.length : undefined },
          { id: 'low' as Tab, label: 'Low stock', count: !list.error && list.data ? lowCount : undefined },
        ]}
        value={tab}
        onChange={setTab}
        className="mb-4"
      />
      <ErrorBanner error={list.error ?? projectRead.error} />
      <DataTable
        label="Site stock"
        columns={columns}
        rows={rows}
        rowKey={(b) => `${b.projectId}:${b.itemId}`}
        loading={list.isPending}
        onRowClick={(b) => me && setViewing({ actorId: me.id, projectId: b.projectId, itemId: b.itemId })}
        pageSize={50}
        foot={
          office && rows.length > 0 ? (
            <tr>
              <FootCell colSpan={projectId ? 1 : 2}>Total</FootCell>
              <FootCell />
              <FootCell hideOnSmall />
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
      {me && canIssue && issuing?.actorId === me.id && <IssueDialog key={me.id} actorId={me.id}
        balances={list.error ? [] : list.data ?? []} projects={projects} contextError={projectRead.error ?? list.error}
        start={typeof issuing.start === 'object' ? issuing.start : undefined} initialIntent={pending ?? undefined}
        defaultProjectId={projectId} office={office}
        onPending={intent => setRecovery(previous => !previous || previous.actorId === issuing.actorId ? { actorId: issuing.actorId, intent, error: null } : previous)}
        onClose={() => setIssuing(previous => previous?.actorId === issuing.actorId ? null : previous)} />}
      {currentViewing && (
        <MovementsDrawer
          balance={currentViewing}
          actorId={me!.id}
          role={me!.role}
          office={office}
          onClose={() => setViewing(null)}
          onIssue={
            canIssue && !pending && !recoveryError && !list.isFetching && Number(currentViewing.qty) > 0
              ? () => {
                  openIssue(currentViewing);
                  setViewing(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

interface LowRow { projectId: string; projectCode: string; itemId: string; itemName: string; uom: string; reorderLevel: string; balance: string; onOrder: string; short: string }

/**
 * Pass 8, 3.2: items whose site balance plus what is on order (approved indents not yet ordered,
 * open orders not yet delivered) is below their reorder level, each with Raise indent for that
 * site and item. Quantities only. Hidden when nothing is running low.
 */
function RunningLow({ actorId, projectId, canIndent }: { actorId?: string; projectId: string; canIndent: boolean }) {
  const low = useQuery({
    queryKey: [...STOCK_KEY, 'low', actorId],
    queryFn: () => api<{ rows: LowRow[] }>('/api/stock/low'),
    enabled: !!actorId,
    refetchOnWindowFocus: 'always',
  });
  const rows = (low.data?.rows ?? []).filter((r) => !projectId || r.projectId === projectId);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="running-low-h" className="mb-5 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200 sm:p-4">
      <h2 id="running-low-h" className="flex items-center gap-2 text-sm font-semibold text-amber-900">
        <TriangleAlert className="size-4" aria-hidden="true" />
        Running low
      </h2>
      <p className="text-label text-amber-800">Below the reorder level, counting what is already on order.</p>
      <ul className="mt-2 divide-y divide-amber-200">
        {rows.map((r) => (
          <li key={`${r.projectId}:${r.itemId}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="font-medium text-slate-900">{r.itemName}</p>
              <p className="text-label text-slate-700 tabular-nums">
                {`${r.projectCode} · ${qtyUnit(r.balance, r.uom)} at site · ${qtyUnit(r.onOrder, r.uom)} on order · ${qtyUnit(r.short, r.uom)} short of ${cleanQty(Number(r.reorderLevel))}`}
              </p>
            </div>
            {canIndent && (
              <Link to="/indents/new" search={{ projectId: r.projectId, itemId: r.itemId }} className="inline-flex min-h-11 items-center rounded-lg bg-white px-3 text-sm font-medium text-slate-900 ring-1 ring-slate-300 hover:bg-slate-50">
                Raise indent
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One physical stock issue keeps its original request through an interrupted response. */
function IssueDialog({ actorId, balances, projects, contextError, start, initialIntent, defaultProjectId, office, onPending, onClose }: {
  actorId: string; balances: StockBalance[]; projects: Project[]; contextError: unknown; start?: StockBalance; initialIntent?: StockIssueIntent;
  defaultProjectId: string; office: boolean; onPending: (intent: StockIssueIntent | null) => void; onClose: () => void;
}) {
  const qc = useQueryClient(), formId = useId();
  const mounted = useRef(true), actionStarted = useRef(false), postStarted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const onHand = balances.filter(b => Number(b.qty) > 0 && projects.some(p => p.id === b.projectId));
  const siteIds = [...new Set(onHand.map(b => b.projectId))];
  const [intent, setIntent] = useState(initialIntent ?? null);
  const [projectId, setProjectId] = useState(initialIntent?.projectId ?? start?.projectId ?? (siteIds.includes(defaultProjectId) ? defaultProjectId : siteIds.length === 1 ? siteIds[0]! : ''));
  const [itemId, setItemId] = useState(initialIntent?.itemId ?? start?.itemId ?? '');
  const [date, setDate] = useState(initialIntent?.date ?? todayIst());
  const [qty, setQty] = useState(initialIntent?.qty ?? '');
  const [note, setNote] = useState(initialIntent?.note ?? '');
  const [contractorId, setContractorId] = useState(initialIntent?.contractorId ?? '');
  const [workOrderId, setWorkOrderId] = useState(initialIntent?.workOrderId ?? '');
  const [tried, setTried] = useState(false);
  const [verifiedAccess, setVerifiedAccess] = useState(!initialIntent);
  const [privateRequest, setPrivateRequest] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const bal = balances.find(b => b.projectId === projectId && b.itemId === itemId);
  const knownSite = projects.some(p => p.id === projectId);
  const reveal = !privateRequest && !contextError && (!intent || verifiedAccess && knownSite);
  const unit = intent?.uom ?? bal?.uom;
  const n = Number(qty);
  const errs = {
    projectId: !projectId || !knownSite ? 'Choose the site' : undefined,
    itemId: !itemId || !bal ? 'Choose the item' : undefined,
    qty: !/^\d{1,11}(\.\d{1,3})?$/.test(qty.trim()) || n <= 0 ? 'Enter the quantity used' : bal && n > Number(bal.qty) ? `Only ${qtyUnit(bal.qty, bal.uom)} at site` : undefined,
  };
  // Only contractors with an issued, open work order on the site can be given material.
  const siteOrders = useQuery({
    queryKey: [...STOCK_KEY, 'open-orders', actorId, projectId],
    queryFn: () => api<Array<{ id: string; docNo: string | null; title: string; contractorId: string; contractorName: string }>>(`/api/work-orders?projectId=${projectId}&open=true`),
    enabled: !!projectId && !intent,
  });
  // Pass 8, 3.1: with more than one open order the issue says which one the material is for.
  const theirOrders = (siteOrders.data ?? []).filter((wo) => wo.contractorId === contractorId);
  const chooseOrder = !intent && theirOrders.length > 1;
  const orderError = chooseOrder && !theirOrders.some((wo) => wo.id === workOrderId) ? ERROR_MESSAGES.WORK_ORDER_REQUIRED : undefined;
  // Pass 12, 3.7: on a works site, the trade the material is for; pre-picked from the item's norms,
  // or (4.2) from the work order it is issued for.
  const [pickedTrade, setPickedTrade] = useState<string | null>(null);
  const tradeOrderId = workOrderId || (theirOrders.length === 1 ? theirOrders[0]!.id : '');
  const tradeOptions = useQuery({
    queryKey: [...STOCK_KEY, 'issue-trades', actorId, projectId, itemId, tradeOrderId],
    queryFn: () => api<{ trades: Array<{ trade: string; label: string }>; suggested: string | null }>(`/api/stock/issue-trades?projectId=${projectId}${itemId ? `&itemId=${itemId}` : ''}${tradeOrderId ? `&workOrderId=${tradeOrderId}` : ''}`),
    enabled: !!projectId && !intent,
    retry: false,
  });
  const jobTrades = tradeOptions.data?.trades ?? [];
  const trade = pickedTrade ?? tradeOptions.data?.suggested ?? '';
  const contractors = [...new Map((siteOrders.data ?? []).map((wo) => [wo.contractorId, wo.contractorName])).entries()];
  if (intent?.contractorId && !contractors.some(([id]) => id === intent.contractorId)) contractors.push([intent.contractorId, intent.contractorName ?? 'Contractor']);
  const adopt = (record: StockIssueIntent) => {
    setIntent(record); setProjectId(record.projectId); setItemId(record.itemId); setDate(record.date); setQty(record.qty); setNote(record.note ?? ''); setContractorId(record.contractorId ?? ''); setWorkOrderId(record.workOrderId ?? '');
    onPending(record);
  };
  const checkAccess = async (target: string) => {
    const current = await fetchMe();
    if (!mounted.current || current.id !== actorId || !can(current.role, 'stock.issue')) {
      throw new ApiError(409, 'STOCK_ISSUE_OPERATOR_CHANGED', RECOVERY.loginOrAccessChanged('stock issue'));
    }
    const permitted = await api<Project[]>('/api/projects');
    if (!mounted.current) throw new ApiError(409, 'STOCK_ISSUE_OPERATOR_CHANGED', RECOVERY.otherLogin('stock issue'));
    qc.setQueryData([...STOCK_KEY, 'projects', actorId], permitted);
    if (!permitted.some(p => p.id === target)) throw new ApiError(403, 'STOCK_ISSUE_ACCESS_CHANGED', RECOVERY.siteUnavailable('stock issue'));
    await qc.refetchQueries({ queryKey: [...STOCK_KEY, 'balances', actorId], exact: true });
    if (!mounted.current) throw new ApiError(409, 'STOCK_ISSUE_OPERATOR_CHANGED', RECOVERY.otherLogin('stock issue'));
  };
  const confirmed = async (receipt: StockIssueReceipt, record: StockIssueIntent) => {
    assertStockIssueReceipt(receipt, record);
    forgetStockIssue(record);
    onPending(null);
    await Promise.all([qc.invalidateQueries({ queryKey: STOCK_KEY }), qc.invalidateQueries({ queryKey: ['items'] })]);
    if (mounted.current) { toast.success('Stock issue confirmed'); onClose(); }
  };
  const failedAccess = (error: unknown) => {
    setNotFound(false);
    if (error instanceof ApiError && ([401, 403, 404].includes(error.status) || error.code === 'STOCK_ISSUE_OPERATOR_CHANGED')) {
      setPrivateRequest(true); setVerifiedAccess(false);
    }
  };
  const save = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (record: StockIssueIntent) => {
      postStarted.current = false;
      const existing = readStockIssue(actorId);
      if (existing && existing.requestId !== record.requestId) {
        adopt(existing); setVerifiedAccess(false);
        throw new ApiError(409, 'STOCK_ISSUE_PENDING', RECOVERY.earlierFirst('stock issue'));
      }
      storeStockIssue(record);
      adopt(record); setVerifiedAccess(false); setNotFound(false);
      await checkAccess(record.projectId);
      setVerifiedAccess(true); setPrivateRequest(false);
      postStarted.current = true;
      const receipt = await api<StockIssueReceipt>('/api/stock/issues', { method: 'POST', body: {
        projectId: record.projectId, itemId: record.itemId, date: record.date, qty: record.qty, note: record.note,
        ...(record.contractorId ? { contractorId: record.contractorId } : {}),
        ...(record.workOrderId ? { workOrderId: record.workOrderId } : {}),
        ...(trade && jobTrades.some((t) => t.trade === trade) ? { trade } : {}),
        requestId: record.requestId, expectedOperatorId: actorId,
      } });
      await confirmed(receipt, record);
    },
    onError: (error, record) => {
      failedAccess(error);
      if (postStarted.current && error instanceof ApiError && [400, 422].includes(error.status)) {
        try { forgetStockIssue(record); setIntent(null); onPending(null); }
        catch { /* Keep the request frozen if its recovery record cannot be cleared. */ }
      }
    },
    onSettled: () => { actionStarted.current = false; postStarted.current = false; },
  });
  const check = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async () => {
      if (!intent) return;
      setNotFound(false);
      await checkAccess(intent.projectId);
      let receipt: StockIssueReceipt;
      try {
        const query = new URLSearchParams({ projectId: intent.projectId, expectedOperatorId: actorId });
        receipt = await api<StockIssueReceipt>(`/api/stock/issues/requests/${intent.requestId}?${query}`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && error.code === 'STOCK_ISSUE_NOT_FOUND') {
          setNotFound(true); setVerifiedAccess(true); setPrivateRequest(false); return;
        }
        throw error;
      }
      await confirmed(receipt, intent);
    },
    onError: failedAccess,
    onSettled: () => { actionStarted.current = false; },
  });
  const runCheck = () => {
    if (actionStarted.current) return;
    actionStarted.current = true; save.reset(); check.mutate();
  };
  const retryIssue = () => {
    if (!intent || actionStarted.current) return;
    actionStarted.current = true; check.reset(); save.mutate(intent);
  };
  const busy = save.isPending || check.isPending;
  const frozen = !!intent || busy;
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); setTried(true);
    if (actionStarted.current || intent || busy || contextError || Object.values(errs).some(Boolean) || orderError || !bal) return;
    actionStarted.current = true; check.reset();
    const given = contractors.find(([id]) => id === contractorId);
    const order = chooseOrder ? theirOrders.find((wo) => wo.id === workOrderId) : undefined;
    save.mutate({ version: 1, actorId, requestId: crypto.randomUUID(), projectId, itemId, date, qty: qty.trim(), note: note.trim() || null,
      projectCode: bal.projectCode, projectName: bal.projectName, itemName: bal.itemName, uom: bal.uom,
      ...(given ? { contractorId: given[0], contractorName: given[1] } : {}),
      ...(given && order ? { workOrderId: order.id, workOrderNo: order.docNo } : {}) });
  };
  const err = (key: keyof typeof errs) => tried && !intent ? errs[key] : undefined;
  const selectedSite = intent ? { id: intent.projectId, code: intent.projectCode, name: intent.projectName } : null;
  const availableSites = siteIds.map(id => {
    const stock = onHand.find(b => b.projectId === id)!;
    return { id, code: stock.projectCode, name: stock.projectName };
  });
  if (selectedSite && !availableSites.some(p => p.id === selectedSite.id)) availableSites.push(selectedSite);
  const availableItems = onHand.filter(b => b.projectId === projectId).map(b => ({ id: b.itemId, name: b.itemName, uom: b.uom, qty: b.qty }));
  if (intent && !availableItems.some(i => i.id === intent.itemId)) availableItems.push({ id: intent.itemId, name: intent.itemName, uom: intent.uom, qty: '0' });
  return <Dialog title="Issue to work" description="Material taken from site stock for use. It is costed at the site's average rate." icon={Hammer} size="md" onClose={onClose}
    footer={<>
      <Button variant="secondary" onClick={onClose}>{intent ? 'Close' : 'Cancel'}</Button>
      {intent ? <>
        <Button variant="secondary" loading={check.isPending} disabled={save.isPending} onClick={runCheck}>Check saved issue</Button>
        {notFound && <Button loading={save.isPending} disabled={check.isPending || privateRequest || !!contextError || !knownSite} onClick={retryIssue}>Retry this issue</Button>}
      </> : <Button type="submit" form={formId} loading={save.isPending} disabled={!!contextError || privateRequest}>Issue</Button>}
    </>}>
    <div className="space-y-4">
      {intent && <Callout tone="warning" title="Unconfirmed stock issue">
        {notFound ? 'No saved issue was found. Retry this exact request when ready.' : 'Check whether this issue was saved before sending it again.'}
      </Callout>}
      <ErrorBanner error={check.error ?? save.error ?? contextError} />
      {!reveal && <p className="text-sm text-slate-600">{RECOVERY.checkingAccess('stock issue')}</p>}
      {reveal && <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Site" error={err('projectId')}><Select value={projectId} disabled={frozen} aria-invalid={!!err('projectId')} onChange={event => { setProjectId(event.target.value); setItemId(''); setContractorId(''); setWorkOrderId(''); setPickedTrade(null); }}>
          <option value="">Choose the site</option>{availableSites.map(p => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
        </Select></Field>
        <Field label="Date"><Input type="date" value={date} disabled={frozen} max={todayIst()} onChange={event => setDate(event.target.value)} /></Field>
        <Field label="Item" className="sm:col-span-2" error={err('itemId')} hint={!intent && bal ? `${qtyUnit(bal.qty, bal.uom)} at site` : undefined}>
          <Select value={itemId} disabled={frozen || !projectId} aria-invalid={!!err('itemId')} onChange={event => setItemId(event.target.value)}>
            <option value="">{projectId ? 'Choose the item' : 'Choose the site first'}</option>
            {availableItems.map(item => <option key={item.id} value={item.id}>{item.name}{intent ? '' : ` (${qtyUnit(item.qty, item.uom)})`}</option>)}
          </Select>
        </Field>
        <Field label={`Quantity used${unit ? ` (${unit})` : ''}`} error={err('qty')} hint={!intent && office && bal?.avgCostPaise && n > 0 && !errs.qty ? `About ${formatINR(Math.round(n * bal.avgCostPaise))} to material consumed` : undefined}>
          <Input inputMode="decimal" inputSize="lg" className="text-right text-lg font-semibold tabular-nums" value={qty} disabled={frozen} aria-invalid={!!err('qty')} onChange={event => setQty(event.target.value)} />
        </Field>
        <Field label="Used for (optional)"><Input inputSize="lg" maxLength={300} value={note} disabled={frozen} placeholder="e.g. Slab, 3rd floor" onChange={event => setNote(event.target.value)} /></Field>
        <Field label="Given to (contractor)" className="sm:col-span-2"
          hint={siteOrders.isError ? 'Contractors could not be loaded. The issue can still be recorded as direct work.' : 'The daily report starts with this split.'}>
          <Select value={contractorId} disabled={frozen || !projectId} onChange={event => { setContractorId(event.target.value); setWorkOrderId(''); }}>
            <option value="">Direct work (no contractor)</option>
            {contractors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
        {chooseOrder && <Field label="For which work order?" className="sm:col-span-2" error={tried ? orderError : undefined}>
          <Select value={workOrderId} disabled={frozen} aria-invalid={!!(tried && orderError)} onChange={event => setWorkOrderId(event.target.value)}>
            <option value="">Choose the work order</option>
            {theirOrders.map((wo) => <option key={wo.id} value={wo.id}>{wo.docNo} {wo.title}</option>)}
          </Select>
        </Field>}
        {intent?.workOrderNo && <p className="text-sm text-slate-600 sm:col-span-2">For work order {intent.workOrderNo}</p>}
        {!intent && jobTrades.length > 0 && <Field label="For which trade?" className="sm:col-span-2"
          hint={!pickedTrade && tradeOptions.data?.suggested ? "Picked from the item's norms. Change it if the material is for other work." : 'Material cost is shown by trade on the job.'}>
          <Select value={trade} disabled={frozen} onChange={event => setPickedTrade(event.target.value)}>
            <option value="">Not assigned</option>
            {jobTrades.map((t) => <option key={t.trade} value={t.trade}>{t.label}</option>)}
          </Select>
        </Field>}
      </form>}
    </div>
  </Dialog>;
}

/** One item at one site: its movements, newest first. */
function MovementsDrawer({ balance, actorId, role, office, onClose, onIssue }: { balance: StockBalance; actorId: string; role: Role; office: boolean; onClose: () => void; onIssue?: () => void }) {
  const q = useQuery({
    queryKey: [...STOCK_KEY, 'movements', actorId, balance.projectId, balance.itemId],
    refetchOnWindowFocus: 'always',
    queryFn: () => api<MovementRow[]>(`/api/stock/movements?projectId=${balance.projectId}&itemId=${balance.itemId}`),
  });
  // Pass 9, 3.2: the issue being given back to stock.
  const [returning, setReturning] = useState<MovementRow | null>(null);
  const canSetLevel = can(role, 'purchase.manage');
  const today = todayIst();
  return (
    <>
      {returning && <IssueReturnDialog issue={returning} onClose={() => setReturning(null)} />}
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
        {/* Pass 13, 1.3: the office sets this site's own reorder level. */}
        {canSetLevel && <SiteLevelEditor balance={balance} />}
        <ErrorBanner error={q.error} />
        {q.error && <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}>Retry history</Button>}
        {q.isFetching && <p role="status" className="text-sm text-slate-500">Refreshing history…</p>}
        {!q.error && q.data && q.data.length === 0 && <p className="text-sm text-slate-500">No movements yet.</p>}
        <ol className="divide-y divide-slate-100">
          {(q.error ? [] : q.data ?? []).map((m) => {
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
                  {m.contractorName && <p className="mt-1 text-sm text-slate-600">{m.type === 'RETURN' ? 'Given back by' : 'Given to'} {m.contractorName}</p>}
                  {m.note && <p className="mt-1 text-sm text-slate-600">{m.note}</p>}
                  {m.type === 'ISSUE' && Number(m.returnedQty ?? 0) > 0 && <p className="mt-1 text-sm text-slate-600">{qtyUnit(m.returnedQty!, m.uom)} returned to stock</p>}
                  {mayReturn(role, m, today) && (
                    <Button size="sm" variant="secondary" icon={Undo2} className="mt-2" onClick={() => setReturning(m)}>
                      Return to stock
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </Drawer>
    </>
  );
}
