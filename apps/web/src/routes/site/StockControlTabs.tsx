import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, ClipboardCheck, HandCoins, PackageX, Scale } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { formatRupees, StatCard, TabLinks } from '../../components/ui';
import { STOCK_CONTROL_PATH, type InventorySummary } from './types';

/** Wastage / Audits / Transfers / Recoveries (office) / Reconciliation. */
export function StockControlTabs({ className }: { className?: string }) {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  return (
    <TabLinks
      label="Stock control"
      className={className}
      links={[
        { to: STOCK_CONTROL_PATH, label: 'Wastage', icon: PackageX, exact: true },
        { to: `${STOCK_CONTROL_PATH}/audits`, label: 'Stock audits', icon: ClipboardCheck },
        { to: `${STOCK_CONTROL_PATH}/transfers`, label: 'Transfers', icon: ArrowLeftRight },
        ...(office ? [{ to: `${STOCK_CONTROL_PATH}/recoveries`, label: 'Recoveries', icon: HandCoins }] : []),
        { to: `${STOCK_CONTROL_PATH}/reconciliation`, label: 'Reconciliation', icon: Scale },
      ]}
    />
  );
}

export const inventorySummaryQuery = { queryKey: ['inventory', 'summary'], queryFn: () => api<InventorySummary>('/api/inventory/summary') };

/** Office figures over the stock control screens: stock value, wastage this month, audits waiting, recoveries open. */
export function StockFigures() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const s = useQuery({ ...inventorySummaryQuery, enabled: office });
  if (!office) return null;
  const d = s.data;
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard label="Stock at sites" loading={!d} value={d ? formatRupees(d.stockValuePaise) : ''} sub={d && `${d.stockByProject.filter((p) => p.items > 0).length} sites`} tone="blue" />
      <StatCard
        label="Wastage this month"
        loading={!d}
        value={d ? formatRupees(d.wastageMtd.valuePaise) : ''}
        sub={d && (d.wastageMtd.pctOfIssued === null ? `${d.wastageMtd.count} logged` : `${d.wastageMtd.pctOfIssued}% of material issued`)}
        tone={d && (d.wastageMtd.pctOfIssued ?? 0) > 3 ? 'red' : 'amber'}
        to={STOCK_CONTROL_PATH}
      />
      <StatCard
        label="Audits awaiting approval"
        loading={!d}
        value={d?.audits.awaitingApproval ?? ''}
        sub={d && (d.audits.flaggedLines ? `${d.audits.flaggedLines} counts beyond tolerance` : 'No flagged counts')}
        tone={d && d.audits.flaggedLines > 0 ? 'red' : 'slate'}
        to={`${STOCK_CONTROL_PATH}/audits`}
      />
      <StatCard label="Open recoveries" loading={!d} value={d ? formatRupees(d.recoveries.totalPaise) : ''} sub={d && `${d.recoveries.count} to deduct in RA bills`} tone="violet" to={`${STOCK_CONTROL_PATH}/recoveries`} />
    </div>
  );
}
