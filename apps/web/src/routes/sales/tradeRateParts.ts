import { bpsPct, type TradeRate } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';

/** Pass 11, 2b.1: the trade rate list's cache key and helpers shared by its screens. */
export const TRADE_RATES_KEY = ['trade-rates'] as const;

/** The whole list (inactive lines too), for the office. */
export const useTradeRates = (enabled = true) =>
  useQuery({ queryKey: TRADE_RATES_KEY, queryFn: () => api<TradeRate[]>('/api/trade-rates'), enabled });

/** "Margin 35.7%", "Below our cost (-9.1%)" or "Cost not entered". Never printed. */
export function marginText(bps: number | null): string {
  if (bps == null) return 'Cost not entered';
  const pct = bpsPct(Math.round(bps / 10) * 10);
  return bps < 0 ? `Below our cost (${pct})` : `Margin ${pct}`;
}
