import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { ApiError, fetchMe, getTokens, subscribeSession, type SessionUser } from './api';

/** True while a session is stored (this tab or another). */
export function useHasSession(): boolean {
  return useSyncExternalStore(subscribeSession, () => getTokens() !== null);
}

export const ME_KEY = ['me'] as const;
export const meQuery = queryOptions({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 5 * 60_000, retry: false });

/** The signed-in user. Clears cached data when the session ends. */
export function useMe() {
  const hasSession = useHasSession();
  const qc = useQueryClient();
  useEffect(() => {
    if (!hasSession) qc.clear();
  }, [hasSession, qc]);
  return useQuery({ ...meQuery, enabled: hasSession });
}

export type { SessionUser };
export const isAuthError = (e: unknown) => e instanceof ApiError && e.status === 401;
