import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';

/** Pass 8, 1.7: a line of an issued purchase order for an item (newest first). */
export interface PurchaseHistoryRow {
  poId: string;
  poNo: string | null;
  date: string;
  vendorName: string;
  projectCode: string;
  qty: string;
  ratePaise: number;
}

/** Above this share over the last order's rate, a new rate is flagged (it never blocks). */
export const RATE_WARN_BPS = 500;

export const purchaseHistoryKey = (itemId: string, limit: number) => ['items', itemId, 'purchase-history', limit] as const;

export function usePurchaseHistory(itemId: string | undefined, limit = 10) {
  return useQuery({
    queryKey: purchaseHistoryKey(itemId ?? '', limit),
    queryFn: () => api<{ rows: PurchaseHistoryRow[] }>(`/api/items/${itemId}/purchase-history?limit=${limit}`),
    enabled: !!itemId,
    staleTime: 60_000,
  });
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const dayMonth = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "5.3% above the last order" when `ratePaise` is more than 5.0% above `lastPaise`, else null. */
export function aboveLast(ratePaise: number | null | undefined, lastPaise: number): string | null {
  if (!ratePaise || ratePaise <= 0 || lastPaise <= 0) return null;
  if ((ratePaise - lastPaise) * 10_000 <= lastPaise * RATE_WARN_BPS) return null;
  return `${(((ratePaise - lastPaise) * 100) / lastPaise).toFixed(1)}% above the last order`;
}

/** Under a PO line's rate: what we last paid for the item, and an amber note when well above it. */
export function LastRate({ itemId, ratePaise }: { itemId: string; ratePaise: number | null }) {
  const history = usePurchaseHistory(itemId || undefined, 1);
  const last = history.data?.rows[0];
  if (!last) return null;
  const above = aboveLast(ratePaise, last.ratePaise);
  return (
    <div className="mt-1 space-y-0.5 text-xs">
      <p className="text-slate-500">
        Last paid {rupees(last.ratePaise)} on {dayMonth(last.date)} ({last.vendorName})
      </p>
      {above && <p className="font-medium text-amber-800">{above}</p>}
    </div>
  );
}
