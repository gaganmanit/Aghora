import { CONFLICT_MESSAGES } from '@aghora/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { Bell, BellOff, CheckCheck, CircleCheck, ClipboardCheck, FileClock, Landmark, ReceiptIndianRupee, Siren, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { meQuery, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, cn, CountBadge, EmptyState, PageHeader, SegmentedTabs, Skeleton } from '../../components/ui';
import { useOverlay } from '../../components/ui/useOverlay';

export interface Notification {
  id: string;
  kind: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}
interface NotificationList {
  items: Notification[];
  hasMore: boolean;
  unreadCount: number;
  nextCursor?: string | null;
}

export const NOTIFICATIONS_KEY = ['notifications'] as const;
export const unreadCountQuery = {
  queryKey: [...NOTIFICATIONS_KEY, 'unread-count'],
  queryFn: () => api<{ count: number }>('/api/notifications/unread-count'),
};

const KIND: Record<string, { icon: LucideIcon; label: string }> = {
  approval_request: { icon: ClipboardCheck, label: 'Approval' },
  approval_decision: { icon: CircleCheck, label: 'Decision' },
  escalation: { icon: Siren, label: 'Escalation' },
  document_expiry: { icon: FileClock, label: 'Document' },
  document: { icon: FileClock, label: 'New drawing version' },
  gst: { icon: ReceiptIndianRupee, label: 'GST' },
  bank: { icon: Landmark, label: 'Bank' },
};
const TONE: Record<Notification['severity'], string> = {
  info: 'bg-blue-50 text-blue-600',
  success: 'bg-emerald-50 text-emerald-600',
  warning: 'bg-amber-50 text-amber-600',
  critical: 'bg-red-50 text-red-600',
};

/** "5 min ago", "3 h ago", "Yesterday", then a date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** Splits an in-app link ("/gst?period=2026-11") for the router. */
export function splitLink(link: string): { to: string; search: Record<string, string> } {
  const u = new URL(link, 'http://app.local');
  return { to: u.pathname, search: Object.fromEntries(u.searchParams.entries()) };
}

// A definitive read loss keeps cached rows concealed through later transient failures,
// including panel remounts. A successful fresh response is the only way to recover.
interface ReadPrivacyStore { deniedAt: Map<string, number>; listeners: Set<() => void>; revision: number }
const concealedReads = new WeakMap<QueryClient, ReadPrivacyStore>();
function useReadPrivacy(scope: string, read: { error: unknown; errorUpdatedAt: number; dataUpdatedAt: number }) {
  const qc = useQueryClient();
  let existing = concealedReads.get(qc);
  if (!existing) { existing = { deniedAt: new Map(), listeners: new Set(), revision: 0 }; concealedReads.set(qc, existing); }
  const store = existing;
  useSyncExternalStore(listener => { store.listeners.add(listener); return () => { store.listeners.delete(listener); }; }, () => store.revision, () => 0);
  const denied = read.error instanceof ApiError && [401, 403, 404].includes(read.error.status);
  const deniedAt = Math.max(store.deniedAt.get(scope) ?? 0, denied ? read.errorUpdatedAt : 0);
  useEffect(() => {
    if (denied && deniedAt > (store.deniedAt.get(scope) ?? 0)) {
      store.deniedAt.set(scope, deniedAt); store.revision++;
      for (const listener of store.listeners) listener();
    }
  }, [store, scope, deniedAt, denied]);
  // Keep the watermark even after recovery: another surface with older cached
  // data needs its own successful fresh read before it can disclose those rows.
  // A fresh identity alone cannot vouch for cached rows from before access was lost.
  const threshold = Math.max(deniedAt, store.deniedAt.get('notification-identity') ?? 0);
  return denied || !!threshold && read.dataUpdatedAt <= threshold;
}

const inboxScope = (user: SessionUser) => [user.id, user.role, ...[...user.projectIds].sort()].join(':');

function useNotificationActor() {
  const me = useMe();
  const hidden = useReadPrivacy('notification-identity', me);
  return {
    id: me.data?.id, scope: me.data && inboxScope(me.data), enabled: !!me.data && !hidden, error: me.error,
    hidden, checking: me.isFetching, check: me.refetch,
  };
}

function useMarkRead() {
  const qc = useQueryClient();
  const actor = useNotificationActor();
  const one = useMutation({
    retry: false,
    mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  const all = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (expectedOperatorId: string | undefined) => {
      // Use the shared identity query so a denial reaches the bell and every open list.
      const fresh = await qc.fetchQuery({ ...meQuery, staleTime: 0, networkMode: 'always' });
      if (!actor.enabled || !expectedOperatorId || fresh.id !== expectedOperatorId || inboxScope(fresh) !== actor.scope) {
        throw new ApiError(409, 'NOTIFICATION_OPERATOR_CHANGED', CONFLICT_MESSAGES.NOTIFICATION_OPERATOR_CHANGED);
      }
      return api('/api/notifications/read-all', { method: 'POST', body: { expectedOperatorId } });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  return { one, all };
}

function NotificationRow({ n, onOpen, compact = false }: { n: Notification; onOpen: (n: Notification) => void; compact?: boolean }) {
  const kind = KIND[n.kind] ?? { icon: n.severity === 'critical' ? TriangleAlert : Bell, label: 'Alert' };
  const unread = !n.readAt;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(n)}
        className={cn(
          'group flex w-full items-start gap-3 text-left transition-colors hover:bg-slate-50 focus-visible:bg-slate-50',
          compact ? 'px-4 py-3' : 'px-4 py-3.5 md:px-5',
          unread && 'bg-blue-50/40',
        )}
      >
        <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg', TONE[n.severity])}>
          <kind.icon className="size-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block text-sm leading-5', unread ? 'font-semibold text-slate-900' : 'font-medium text-slate-700')}>{n.title}</span>
          {n.body && <span className={cn('mt-0.5 block text-label text-slate-500', compact && 'truncate')}>{n.body}</span>}
          <span className="mt-1 flex items-center gap-2 text-micro font-medium text-slate-400">
            <span>{kind.label}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={n.createdAt}>{timeAgo(n.createdAt)}</time>
          </span>
        </span>
        {unread && <span className="mt-2 size-2 shrink-0 rounded-full bg-blue-600" aria-label="Unread" />}
      </button>
    </li>
  );
}

function useOpenNotification(after?: () => void) {
  const navigate = useNavigate();
  const { one } = useMarkRead();
  return (n: Notification) => {
    if (!n.readAt) one.mutate(n.id);
    after?.();
    if (n.link) {
      const { to, search } = splitLink(n.link);
      void navigate({ to, search: search as never });
    }
  };
}

function Panel({ onClose }: { onClose: () => void }) {
  const ref = useOverlay(onClose);
  const actor = useNotificationActor();
  const list = useQuery({ queryKey: [...NOTIFICATIONS_KEY, 'list', 'latest', actor.scope], enabled: actor.enabled, retry: false, refetchOnWindowFocus: 'always', queryFn: () => api<NotificationList>('/api/notifications?limit=8') });
  const hidden = useReadPrivacy(`feed:${actor.id}`, list) || !actor.enabled;
  const { all } = useMarkRead();
  const open = useOpenNotification(onClose);
  const unread = hidden ? undefined : list.data?.unreadCount;
  const items = hidden ? [] : list.data?.items ?? [];
  return (
    <div ref={ref} role="dialog" aria-label="Notifications" tabIndex={-1} className="absolute top-full right-0 z-50 mt-2 w-[min(380px,calc(100vw-2rem))] animate-pop-in overflow-hidden rounded-xl border border-slate-200 bg-white shadow-pop focus:outline-none">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <p className="text-sm font-semibold text-slate-900">Notifications{unread !== undefined && unread > 0 && <span className="ml-1.5 font-normal text-slate-500">{unread} unread</span>}</p>
        <Button size="sm" variant="ghost" icon={CheckCheck} disabled={hidden || !unread || list.isError} loading={all.isPending} onClick={() => all.mutate(actor.id)}>Mark all read</Button>
      </div>
      <div className="max-h-[420px] overflow-y-auto">
        <ErrorBanner error={actor.error ?? list.error ?? all.error} />
        {actor.hidden ? (
          <Button variant="secondary" loading={actor.checking} onClick={() => { all.reset(); void actor.check(); }}>Retry account check</Button>
        ) : (list.isError || hidden && actor.enabled) && <div className="p-3"><Button variant="secondary" loading={list.isFetching} onClick={() => void list.refetch()}>Retry notifications</Button></div>}
        {list.isPending ? (
          <div className="space-y-3 p-4">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : items.length > 0 ? (
          <ul className="divide-y divide-slate-100">{items.map(n => <NotificationRow key={n.id} n={n} onOpen={open} compact />)}</ul>
        ) : list.isSuccess && !hidden ? (
          <EmptyState compact icon={BellOff} title="No notifications" description="Approvals, escalations and expiring documents will show up here." />
        ) : null}
      </div>
      <Link to="/notifications" onClick={onClose} className="block border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-center text-sm font-medium text-blue-600 hover:text-blue-700">See all notifications</Link>
    </div>
  );
}

/** Bell with the unread count (polled each minute): a dropdown on desktop, the full page on phones. */
export function NotificationBell({ mobile = false }: { mobile?: boolean }) {
  const actor = useNotificationActor();
  const countRead = useQuery({ ...unreadCountQuery, queryKey: [...unreadCountQuery.queryKey, actor.scope], enabled: actor.enabled, refetchInterval: 60_000, refetchOnWindowFocus: 'always', retry: false });
  const hideCount = useReadPrivacy(`feed:${actor.id}`, countRead) || !actor.enabled;
  const count = hideCount ? 0 : countRead.data?.count ?? 0;
  const [open, setOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const button = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [pathname]);
  // A click anywhere outside the bell and its panel closes the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const label = count > 0 ? `Notifications, ${count} unread` : 'Notifications';
  const icon = (
    <span className="relative">
      <Bell className="size-5" aria-hidden="true" strokeWidth={1.9} />
      {count > 0 && <CountBadge count={count} className="absolute -top-2 -right-2.5 ring-2 ring-white" />}
    </span>
  );
  if (mobile)
    return (
      <Link to="/notifications" aria-label={label} className="flex size-11 items-center justify-center rounded-full text-slate-600 active:bg-slate-100">
        {icon}
      </Link>
    );
  return (
    <div ref={wrap} className="relative">
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex size-9 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 aria-expanded:bg-slate-100 aria-expanded:text-slate-900"
      >
        {icon}
      </button>
      {open && (
        <Panel
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </div>
  );
}

type Filter = 'all' | 'unread';

/** Every notification of the signed-in user, newest first, with paging and mark read. */
type PageBoundary = { cursor: string } | { before: string } | null;
export function NotificationsPage() {
  const actor = useNotificationActor();
  const [filter, setFilter] = useState<Filter>('all');
  const list = useInfiniteQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list', 'pages', actor.scope, filter],
    enabled: actor.enabled, retry: false, refetchOnWindowFocus: 'always', initialPageParam: null as PageBoundary,
    queryFn: ({ pageParam }) => {
      const boundary = pageParam && ('cursor' in pageParam ? `&cursor=${encodeURIComponent(pageParam.cursor)}` : `&before=${encodeURIComponent(pageParam.before)}`);
      return api<NotificationList>(`/api/notifications?filter=${filter}&limit=30${boundary || ''}`);
    },
    getNextPageParam: (last, _pages, _param, params): PageBoundary | undefined => {
      if (!last.hasMore) return undefined;
      const next = last.nextCursor !== undefined
        ? last.nextCursor ? { cursor: last.nextCursor } : undefined
        : last.items.length ? { before: last.items[last.items.length - 1]!.createdAt } : undefined;
      // A legacy or broken response must never trap the operator in a paging loop.
      return next && !params.some(param => JSON.stringify(param) === JSON.stringify(next)) ? next : undefined;
    },
  });
  const hidden = useReadPrivacy(`feed:${actor.id}`, list) || !actor.enabled;
  const { all } = useMarkRead();
  const open = useOpenNotification();
  const unique = new Map<string, Notification>();
  if (!hidden) for (const page of list.data?.pages ?? []) for (const item of page.items) if (!unique.has(item.id)) unique.set(item.id, item);
  const items = [...unique.values()];
  const unread = hidden ? undefined : list.data?.pages[0]?.unreadCount;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Notifications" description="Approval requests and decisions, escalations and document expiries." actions={
        <Button variant="secondary" icon={CheckCheck} disabled={hidden || !unread || list.isError} loading={all.isPending} onClick={() => all.mutate(actor.id)}>Mark all read</Button>
      } />
      <SegmentedTabs label="Show" className="mb-4" value={filter} onChange={setFilter} tabs={[{ id: 'all', label: 'All' }, { id: 'unread', label: 'Unread', count: unread }]} />
      <ErrorBanner error={actor.error ?? list.error ?? all.error} />
      {actor.hidden ? (
        <Button variant="secondary" loading={actor.checking} onClick={() => { all.reset(); void actor.check(); }}>Retry account check</Button>
      ) : (hidden && actor.enabled || list.isError && !list.isFetchNextPageError) && <div className="mb-3"><Button variant="secondary" loading={list.isFetching} onClick={() => void list.refetch()}>Retry notifications</Button></div>}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card" aria-label="Notification list">
        {list.isPending ? (
          <div className="space-y-4 p-5">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : items.length > 0 ? (
          <ul className="divide-y divide-slate-100">{items.map(n => <NotificationRow key={n.id} n={n} onOpen={open} />)}</ul>
        ) : list.isSuccess && !hidden ? (
          <EmptyState icon={BellOff} title={filter === 'unread' ? 'You have read everything' : 'No notifications yet'} description="Approvals, escalations and document expiries will show up here." />
        ) : null}
        {list.isFetchNextPageError && !hidden ? (
          <div className="border-t border-slate-100 p-3 text-center"><Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Retry older notifications</Button></div>
        ) : list.hasNextPage && items.length > 0 && !list.isError ? (
          <div className="border-t border-slate-100 p-3 text-center"><Button variant="ghost" loading={list.isFetching} onClick={() => void list.fetchNextPage()}>Show older</Button></div>
        ) : null}
      </section>
    </div>
  );
}
