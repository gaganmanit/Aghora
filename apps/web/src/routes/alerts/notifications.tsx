import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { Bell, BellOff, CheckCheck, CircleCheck, ClipboardCheck, FileClock, Landmark, ReceiptIndianRupee, Siren, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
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

function useMarkRead() {
  const qc = useQueryClient();
  const one = useMutation({
    mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  const all = useMutation({
    mutationFn: () => api('/api/notifications/read-all', { method: 'POST' }),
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
  const list = useQuery({ queryKey: [...NOTIFICATIONS_KEY, 'list', 'latest'], queryFn: () => api<NotificationList>('/api/notifications?limit=8') });
  const { all } = useMarkRead();
  const open = useOpenNotification(onClose);
  const unread = list.data?.unreadCount ?? 0;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Notifications"
      tabIndex={-1}
      className="absolute top-full right-0 z-50 mt-2 w-[380px] animate-pop-in overflow-hidden rounded-xl border border-slate-200 bg-white shadow-pop focus:outline-none"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <p className="text-sm font-semibold text-slate-900">
          Notifications{unread > 0 && <span className="ml-1.5 font-normal text-slate-500">{unread} unread</span>}
        </p>
        <Button size="sm" variant="ghost" icon={CheckCheck} disabled={unread === 0} loading={all.isPending} onClick={() => all.mutate()}>
          Mark all read
        </Button>
      </div>
      <div className="max-h-[420px] overflow-y-auto">
        {list.isPending ? (
          <div className="space-y-3 p-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex gap-3">
                <Skeleton className="size-8 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : (list.data?.items.length ?? 0) === 0 ? (
          <EmptyState compact icon={BellOff} title="No notifications" description="Approvals, escalations and expiring documents will show up here." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data!.items.map((n) => (
              <NotificationRow key={n.id} n={n} onOpen={open} compact />
            ))}
          </ul>
        )}
      </div>
      <Link to="/notifications" onClick={onClose} className="block border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-center text-sm font-medium text-blue-600 hover:text-blue-700">
        See all notifications
      </Link>
    </div>
  );
}

/** Bell with the unread count (polled each minute): a dropdown on desktop, the full page on phones. */
export function NotificationBell({ mobile = false }: { mobile?: boolean }) {
  const count = useQuery({ ...unreadCountQuery, refetchInterval: 60_000, retry: false }).data?.count ?? 0;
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
export function NotificationsPage() {
  const [filter, setFilter] = useState<Filter>('all');
  const [pages, setPages] = useState<string[]>([]);
  const first = useQuery({ queryKey: [...NOTIFICATIONS_KEY, 'list', filter], queryFn: () => api<NotificationList>(`/api/notifications?filter=${filter}&limit=30`) });
  const more = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list', filter, 'older', pages],
    enabled: pages.length > 0,
    queryFn: async () => {
      const out: Notification[] = [];
      for (const before of pages) out.push(...(await api<NotificationList>(`/api/notifications?filter=${filter}&limit=30&before=${encodeURIComponent(before)}`)).items);
      return out;
    },
  });
  const { all } = useMarkRead();
  const open = useOpenNotification();
  const items = [...(first.data?.items ?? []), ...(more.data ?? [])];
  const unread = first.data?.unreadCount ?? 0;
  const hasMore = pages.length === 0 ? first.data?.hasMore : (more.data?.length ?? 0) >= pages.length * 30;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Notifications"
        description="Approval requests and decisions, escalations and document expiries."
        actions={
          <Button variant="secondary" icon={CheckCheck} disabled={unread === 0} loading={all.isPending} onClick={() => all.mutate()}>
            Mark all read
          </Button>
        }
      />
      <SegmentedTabs
        label="Show"
        className="mb-4"
        value={filter}
        onChange={(f) => {
          setFilter(f);
          setPages([]);
        }}
        tabs={[
          { id: 'all', label: 'All' },
          { id: 'unread', label: 'Unread', count: unread },
        ]}
      />
      <ErrorBanner error={first.error} />
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card" aria-label="Notification list">
        {first.isPending ? (
          <div className="space-y-4 p-5">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState icon={BellOff} title={filter === 'unread' ? 'You have read everything' : 'No notifications yet'} description="Approvals, escalations and document expiries will show up here." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((n) => (
              <NotificationRow key={n.id} n={n} onOpen={open} />
            ))}
          </ul>
        )}
        {hasMore && items.length > 0 && (
          <div className="border-t border-slate-100 p-3 text-center">
            <Button variant="ghost" loading={more.isFetching} onClick={() => setPages((p) => [...p, items[items.length - 1]!.createdAt])}>
              Show older
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
