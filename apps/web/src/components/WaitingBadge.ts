import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../api';

/**
 * Pass 11, 4.7 (research D2): the count of approvals and tickets waiting for this person shows in
 * the tab title and, where the browser has the Badging API, on the installed app's icon. Nothing
 * is pushed to the phone and nothing leaves the app: the count is read while the app is open.
 */
export interface WaitingCount {
  approvals: number;
  tickets: number;
  total: number;
}

export const APP_TITLE = 'Aghora ERP';
export const waitingCountKey = ['alerts', 'waiting-count'] as const;

type BadgeNavigator = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Sets the tab title and the app icon badge for `total`. Badge errors are ignored. */
export function showWaitingCount(total: number): void {
  document.title = total > 0 ? `(${total}) ${APP_TITLE}` : APP_TITLE;
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as BadgeNavigator | undefined;
  if (!nav || !('setAppBadge' in nav)) return;
  try {
    const p = total > 0 ? nav.setAppBadge?.(total) : nav.clearAppBadge?.();
    void p?.catch(() => {});
  } catch {
    // A browser that refuses the badge (no permission, not installed) changes nothing.
  }
}

/** Reads the count every 60 seconds and when the window gains focus, and shows it. */
export function useWaitingCount(enabled = true): number {
  const q = useQuery({
    queryKey: waitingCountKey,
    queryFn: () => api<WaitingCount>('/api/alerts/waiting-count'),
    enabled,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const total = q.data?.total ?? 0;
  useEffect(() => {
    showWaitingCount(total);
  }, [total]);
  useEffect(() => () => showWaitingCount(0), []);
  return total;
}
