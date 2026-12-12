import type { QueryClient } from '@tanstack/react-query';

/** Linked commitments change together when an order or delivery changes. */
export function refreshProcurement(qc: QueryClient) {
  return Promise.all([
    ['docs', 'indent'], ['doc', 'indent'], ['docs', 'purchase_order'], ['doc', 'purchase_order'],
    ['docs', 'grn'], ['stock'], ['vendors'], ['dashboard', 'summary'], ['analytics'],
  ].map(queryKey => qc.invalidateQueries({ queryKey })));
}
