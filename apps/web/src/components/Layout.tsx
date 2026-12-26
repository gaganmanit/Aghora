import { can, fyOf, type Role } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  Calculator,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleUserRound,
  Ellipsis,
  ClipboardList,
  FileSignature,
  FileText,
  HardHat,
  Layers,
  ListChecks,
  LogOut,
  NotebookPen,
  PackageCheck,
  PackagePlus,
  PackageX,
  Plus,
  ReceiptIndianRupee,
  Ruler,
  ShoppingCart,
  ReceiptText,
  Wallet,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { logout } from '../api';
import { useHasSession, useMe, type SessionUser } from '../auth';
import { groupItems, groupedNav, isGroupOpen, mobileNav, navItemFor, readOpenGroups, writeOpenGroup, type NavGroup, type NavItem, type OpenGroups } from '../nav';
import { NotificationBell } from '../routes/alerts/notifications';
import { todayIst } from '../workflow';
import { inboxQuery } from './WorkflowActions';
import { useWaitingCount } from './WaitingBadge';
import { SearchBox, SearchButton } from './Search';
import { PageHelp } from './PageHelp';
import { Avatar } from './ui/Avatar';
import { CountBadge } from './ui/Badge';
import { Button, buttonClass } from './ui/Button';
import { cn } from './ui/cn';
import { DropdownMenu, type MenuItem } from './ui/DropdownMenu';
import { Spinner } from './ui/Spinner';
import { Toaster } from './ui/Toast';
import { UpdateNotice } from './UpdateNotice';
import { useOverlay } from './ui/useOverlay';
import { LogoMark } from './ui/LogoMark';
import { ConfirmDialog } from './ui/Dialog';

/** Pass 13, 1.1: the outbox bar, loaded on its own so the outbox is not in the app's entry. */
const OutboxBar = lazy(async () => ({ default: (await import('../offline/OutboxBar')).OutboxBar }));

export { LogoMark };

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Manager', accountant: 'Accountant', supervisor: 'Site supervisor' };

/** Live count of documents waiting for the signed-in user (the office; Pass 9, 3.7 adds the accountant's site cash). */
function usePendingCount(role: Role) {
  const enabled = role === 'owner' || role === 'manager' || role === 'accountant';
  const inbox = useQuery({ ...inboxQuery, enabled, refetchInterval: 60_000 });
  return enabled ? (inbox.data?.length ?? 0) : 0;
}

/** "New …" shortcuts the role may use. Voucher types open the voucher drawer via ?new=. */
export function createItems(role: Role): MenuItem[] {
  const items: MenuItem[] = [];
  if (can(role, 'vouchers.create'))
    items.push(
      { label: 'Payment voucher', description: 'Money paid out', icon: ReceiptText, to: '/vouchers', search: { new: 'payment' } },
      { label: 'Receipt voucher', description: 'Money received', icon: ReceiptText, to: '/vouchers', search: { new: 'receipt' } },
    );
  if (can(role, 'bills.create'))
    items.push(
      { label: 'Purchase bill', description: 'From a supplier or contractor', icon: ReceiptIndianRupee, to: '/bills/new' },
      { label: 'Sales invoice', description: 'To a client', icon: FileText, to: '/invoices/new' },
    );
  const purchase: MenuItem[] = [];
  if (can(role, 'indents.create')) purchase.push({ label: 'Indent', description: 'Material needed at site', icon: ClipboardList, to: '/indents/new' });
  if (can(role, 'purchase.manage')) purchase.push({ label: 'Purchase order', description: 'Order from a vendor', icon: ShoppingCart, to: '/purchase-orders/new' });
  if (can(role, 'grn.create')) purchase.push({ label: 'Delivery (GRN)', description: 'Material received at site', icon: PackageCheck, to: '/deliveries/new' });
  // Pass 9, 3.6: Group 1's delivery that came without a purchase order (1.5).
  if (can(role, 'grn.create')) purchase.push({ label: 'Delivery without an order', description: 'Material that came with no order', icon: PackagePlus, to: '/deliveries/without-order' });
  if (purchase.length > 0) {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push(...purchase);
  }
  const contracts: MenuItem[] = [];
  if (can(role, 'contracts.manage')) contracts.push({ label: 'Work order', description: 'Scope and rates for a contractor', icon: FileSignature, to: '/work-orders/new' });
  if (can(role, 'mb.record')) contracts.push({ label: 'Measurement', description: 'Work done, by L × B × H', icon: Ruler, to: '/measurements/new' });
  if (can(role, 'ra_bills.create')) contracts.push({ label: 'RA bill', description: 'Running bill from measurements', icon: Calculator, to: '/ra-bills/new' });
  if (contracts.length > 0) {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push(...contracts);
  }
  const site: MenuItem[] = [];
  if (can(role, 'attendance.mark')) site.push({ label: 'Mark attendance', description: "Today's labour at site", icon: HardHat, to: '/labour' });
  if (can(role, 'dpr.create')) site.push({ label: 'Daily report', description: "Today's progress at site", icon: NotebookPen, to: '/dpr/new' });
  // Pass 9, 3.6: the issue slip (3.1) and a site cash spend, from New on the phone.
  if (can(role, 'stock.issue')) site.push({ label: 'Issue material', description: 'Material given to work, several items on one slip', icon: Layers, to: '/stock/issue' });
  if (can(role, 'site_cash.record')) site.push({ label: 'Cash spend', description: 'Cash paid at site', icon: Wallet, to: '/site-cash/new' });
  if (can(role, 'wastage.log')) site.push({ label: 'Wastage', description: 'Material lost at site, with a photo', icon: PackageX, to: '/stock-control/wastage/new' });
  if (can(role, 'snags.manage')) site.push({ label: 'Snag', description: 'A defect to fix before handover', icon: ListChecks, to: '/snags/new' });
  if (site.length > 0) {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push(...site);
  }
  return items;
}

const SEGMENT_LABEL: Record<string, string> = {
  new: 'New',
  edit: 'Edit',
  'wage-sheets': 'Wage sheets',
  balances: 'Balances',
  print: 'Print',
  wastage: 'Wastage',
  audits: 'Stock audits',
  transfers: 'Transfers',
  recoveries: 'Recoveries',
  reconciliation: 'Reconciliation',
  'write-offs': 'Write-offs',
  checklists: 'Checklists',
  fixes: 'Fix',
  tickets: 'DLP tickets',
  warranties: 'Warranties',
  certificate: 'Certificate',
  tasks: 'Tasks',
  norms: 'Material norms',
  'follow-ups': 'Follow-ups',
  approvals: 'Approvals',
  // Pass 11: Group 3's gang grid (3.5) read "Details".
  gang: 'New gang',
};

/** Breadcrumb trail for the top bar: section, then any sub-page. */
function useCrumbs(): { label: string; to?: string }[] {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const item = navItemFor(pathname);
  if (pathname === '/account') return [{ label: 'My account' }];
  if (pathname === '/notifications') return [{ label: 'Notifications' }];
  if (pathname === '/help/words') return [{ label: 'Word list' }];
  if (!item) return [];
  const crumbs: { label: string; to?: string }[] = [{ label: item.label, to: item.path }];
  const rest = pathname.slice(item.path.length).split('/').filter(Boolean);
  for (const seg of rest) {
    const label = SEGMENT_LABEL[seg] ?? 'Details';
    if (crumbs[crumbs.length - 1]!.label !== label) crumbs.push({ label });
  }
  delete crumbs[crumbs.length - 1]!.to;
  return crumbs;
}

function userMenu(onLogout: () => void): MenuItem[] {
  return [
    { label: 'My account', icon: CircleUserRound, to: '/account' },
    { type: 'separator' },
    { label: 'Sign out', icon: LogOut, onSelect: onLogout, danger: true },
  ];
}

function UserHeader({ me }: { me: SessionUser }) {
  return (
    <div className="flex items-center gap-2.5">
      <Avatar name={me.name} size="md" />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-slate-900">{me.name}</p>
        <p className="truncate text-label text-slate-500">{me.phone ?? (me.ssoUsername ? `urjaai SSO · ${me.ssoUsername}` : ROLE_LABEL[me.role])}</p>
      </div>
    </div>
  );
}

function SidebarLink({ item, badge }: { item: NavItem; badge?: number }) {
  const active = useRouterState({ select: s => navItemFor(s.location.pathname) === item });
  return (
    <Link
      to={item.path}
      aria-current={active ? 'page' : undefined}
      className={cn('group relative flex min-h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors',
        active ? 'bg-slate-800 text-white' : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100')}
    >
      {active && <span className="absolute top-1.5 bottom-1.5 -left-3 w-0.5 rounded-r-full bg-blue-500" aria-hidden="true" />}
      <item.icon className={cn('size-[18px] shrink-0', active ? 'text-white' : 'text-slate-500 group-hover:text-slate-300')} aria-hidden="true" strokeWidth={1.9} />
      <span className="flex-1 truncate">{item.label}</span>
      {!!badge && <CountBadge count={badge} tone="amber" />}
    </Link>
  );
}

function Sidebar({ me, pending, onLogout }: { me: SessionUser; pending: number; onLogout: () => void }) {
  const current = useRouterState({ select: (s) => navItemFor(s.location.pathname)?.group });
  const [stored, setStored] = useState<OpenGroups>(readOpenGroups);
  const toggle = (group: NavGroup, open: boolean) => setStored(writeOpenGroup(group, open));
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col bg-slate-950 md:flex print:hidden">
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
        <LogoMark />
        <span className="truncate text-[15px] font-semibold tracking-tight text-white">Aghora Buildcon</span>
        <span className="rounded border border-slate-700 px-1.5 py-px text-[10px] font-semibold tracking-wider text-slate-400">ERP</span>
      </div>
      <nav aria-label="Main" className="flex-1 space-y-3 overflow-y-auto px-3 pt-4 pb-6 [scrollbar-width:thin]">
        {groupedNav(me.role).map(({ group, items }) => {
          // Pass 11, 4.11 (research U2): the groups fold; Overview and the current page's group start open.
          const open = isGroupOpen(group, current, stored);
          const id = `nav-group-${group.toLowerCase()}`;
          return (
            <div key={group}>
              {group === current ? (
                <p className="mb-1.5 px-3 pt-1 text-micro font-semibold tracking-wider text-slate-500 uppercase">{group}</p>
              ) : (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={id}
                  onClick={() => toggle(group, !open)}
                  className="mb-1 flex min-h-8 w-full items-center justify-between rounded-md px-3 text-micro font-semibold tracking-wider text-slate-500 uppercase hover:bg-slate-900 hover:text-slate-300"
                >
                  {group}
                  <ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} aria-hidden="true" />
                </button>
              )}
              {open && (
                <div id={id} className="space-y-0.5">
                  {items.map((i) => (
                    <SidebarLink key={i.path} item={i} badge={i.path === '/approvals' ? pending : undefined} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-slate-800/80 p-3">
        <DropdownMenu
          label="Account"
          side="top"
          align="start"
          width="w-[224px]"
          header={<UserHeader me={me} />}
          items={userMenu(onLogout)}
          trigger={(p) => (
            <button
              {...p}
              type="button"
              className="flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-slate-900 aria-expanded:bg-slate-900"
            >
              <Avatar name={me.name} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-white">{me.name}</span>
                <span className="block truncate text-label text-slate-400">{ROLE_LABEL[me.role]}</span>
              </span>
              <ChevronsUpDown className="size-4 text-slate-500" aria-hidden="true" />
            </button>
          )}
        />
      </div>
    </aside>
  );
}

function TopBar({ me, onLogout }: { me: SessionUser; onLogout: () => void }) {
  const crumbs = useCrumbs();
  const create = createItems(me.role);
  const fy = fyOf(todayIst());
  const fyLabel = `FY 20${fy.slice(0, 2)}-${fy.slice(3)}`;
  return (
    <div className="hidden h-14 items-center gap-4 border-b border-slate-200 bg-white/90 px-6 backdrop-blur-md md:flex print:hidden">
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="flex items-center gap-1.5 text-sm">
          {crumbs.map((c, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-slate-300" aria-hidden="true" />}
              {c.to ? (
                <Link to={c.to} className="truncate font-medium text-slate-500 hover:text-slate-900">
                  {c.label}
                </Link>
              ) : (
                <span className="truncate font-medium text-slate-900" aria-current="page">
                  {c.label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      {/* Pass 11, 4.11: one search box for records and screens. */}
      <SearchBox role={me.role} />
      <span className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-label font-medium text-slate-600 lg:inline-flex">
        <CalendarDays className="size-3.5 text-slate-400" aria-hidden="true" />
        {fyLabel}
      </span>
      {create.length > 0 && (
        <DropdownMenu
          label="Create new"
          width="w-64"
          items={create}
          trigger={(p) => (
            <Button {...p} size="md" icon={Plus} iconRight={ChevronDown}>
              New
            </Button>
          )}
        />
      )}
      <NotificationBell />
      <DropdownMenu
        label="Account"
        header={<UserHeader me={me} />}
        items={userMenu(onLogout)}
        trigger={(p) => (
          <button {...p} type="button" aria-label="Account menu" className="rounded-full ring-offset-2 transition hover:ring-2 hover:ring-slate-200 aria-expanded:ring-2 aria-expanded:ring-blue-500">
            <Avatar name={me.name} size="sm" />
          </button>
        )}
      />
    </div>
  );
}

function MobileTopBar({ me, onLogout }: { me: SessionUser; onLogout: () => void }) {
  const crumbs = useCrumbs();
  const title = crumbs[0]?.label ?? 'Aghora Buildcon';
  const create = createItems(me.role);
  return (
    <div className="flex h-14 items-center gap-3 border-b border-slate-200 bg-white/95 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-md md:hidden print:hidden">
      <Link to="/" aria-label="Home">
        <LogoMark />
      </Link>
      <span className="min-w-0 flex-1 truncate text-base font-semibold text-slate-900">{title}</span>
      <SearchButton role={me.role} />
      {/* Pass 9, 3.6: the New menu on the phone, so a supervisor issues material or records cash in two taps. */}
      {create.length > 0 && (
        <DropdownMenu
          label="Create new"
          width="w-72"
          items={create}
          trigger={(p) => (
            <button {...p} type="button" aria-label="New record" className="flex size-11 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100">
              <Plus className="size-5" aria-hidden="true" />
            </button>
          )}
        />
      )}
      <NotificationBell mobile />
      <DropdownMenu
        label="Account"
        header={<UserHeader me={me} />}
        items={userMenu(onLogout)}
        trigger={(p) => (
          <button {...p} type="button" aria-label="Account menu" className="-mr-1.5 flex size-11 items-center justify-center rounded-full">
            <Avatar name={me.name} size="sm" />
          </button>
        )}
      />
    </div>
  );
}

function MoreSheet({ items, me, onClose, onLogout }: { items: NavItem[]; me: SessionUser; onClose: () => void; onLogout: () => void }) {
  const panel = useOverlay(onClose);
  return (
    <div className="fixed inset-0 z-40 animate-fade-in bg-slate-950/40 md:hidden">
      <div className="absolute inset-0" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="More"
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] animate-slide-in-up flex-col rounded-t-2xl bg-white px-4 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-pop focus:outline-none"
      >
        <div className="mx-auto mb-3 h-1 w-10 shrink-0 rounded-full bg-slate-200" aria-hidden="true" />
        <div className="mb-3 flex shrink-0 items-center justify-between">
          <UserHeader me={me} />
          <button type="button" aria-label="Close" onClick={onClose} className="flex size-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100">
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="More sections" className="-mx-4 min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4">
          {groupItems(items).map(({ group, items: section }) => (
            <section key={group} aria-label={group}>
              <p className="mb-1.5 text-micro font-semibold tracking-wider text-slate-500 uppercase">{group}</p>
              <div className="grid grid-cols-3 gap-2">
                {section.map((i) => (
                  <Link
                    key={i.path}
                    to={i.path}
                    onClick={onClose}
                    className="flex min-h-[4.5rem] flex-col items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50/60 px-2 text-center text-sm leading-tight font-medium text-slate-700 active:bg-slate-100"
                    activeProps={{ className: 'border-blue-200 bg-blue-50 text-blue-700' }}
                  >
                    <i.icon className="size-5" aria-hidden="true" strokeWidth={1.9} />
                    {i.label}
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </nav>
        <div className="mt-3 grid shrink-0 grid-cols-2 gap-2">
          <Link to="/account" onClick={onClose} className={buttonClass({ variant: 'secondary', fullWidth: true })}>
            <CircleUserRound className="size-4" aria-hidden="true" />
            My account
          </Link>
          <Button variant="danger-soft" icon={LogOut} fullWidth onClick={onLogout}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}

function TabBar({ me, pending, onLogout }: { me: SessionUser; pending: number; onLogout: () => void }) {
  const { tabs, more } = mobileNav(me.role);
  const [open, setOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const inMore = more.some((i) => navItemFor(pathname) === i) || pathname === '/account' || pathname === '/notifications';
  const cell = 'relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium';
  return (
    <>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden print:hidden"
      >
        {tabs.map((i) => (
          <Link
            key={i.path}
            to={i.path}
            activeOptions={{ exact: i.path === '/' }}
            className={cell}
            inactiveProps={{ className: 'text-slate-500' }}
            activeProps={{ className: 'text-blue-600' }}
          >
            {({ isActive }) => (
              <>
                {isActive && <span className="absolute top-0 h-0.5 w-8 rounded-b-full bg-blue-600" aria-hidden="true" />}
                <span className="relative">
                  <i.icon className="size-[22px]" aria-hidden="true" strokeWidth={isActive ? 2.2 : 1.8} />
                  {i.path === '/approvals' && pending > 0 && <CountBadge count={pending} tone="amber" className="absolute -top-1.5 -right-3 ring-2 ring-white" />}
                </span>
                {i.label}
              </>
            )}
          </Link>
        ))}
        {more.length > 0 && (
          <button type="button" className={cn(cell, inMore ? 'text-blue-600' : 'text-slate-500')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
            <Ellipsis className="size-[22px]" aria-hidden="true" />
            More
          </button>
        )}
      </nav>
      {open && <MoreSheet items={more} me={me} onClose={() => setOpen(false)} onLogout={onLogout} />}
    </>
  );
}

export function Layout() {
  const me = useMe();
  const hasSession = useHasSession();
  const navigate = useNavigate();

  // The session ended (refresh failed, signed out here or in another tab): back to login.
  useEffect(() => {
    if (!hasSession) void navigate({ to: '/login' });
  }, [hasSession, navigate]);

  if (!me.data) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-slate-50 p-6">
        <LogoMark className="size-10" />
        {me.isError ? (
          <div className="text-center">
            <p className="mb-4 text-slate-700">Could not load your account.</p>
            <Button onClick={() => void me.refetch()}>Try again</Button>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Spinner /> Loading…
          </p>
        )}
      </div>
    );
  }

  return <Shell me={me.data} />;
}

function Shell({ me }: { me: SessionUser }) {
  const pending = usePendingCount(me.role);
  // Pass 11, 4.7: the waiting count in the tab title and on the installed app's icon.
  useWaitingCount();
  // Pass 13, 1.1: entries still waiting on this phone are this person's; signing out asks before deleting them.
  const [unsent, setUnsent] = useState<string | null>(null);
  const onLogout = () => {
    void import('../offline/outbox')
      .then(async ({ countOutbox, signOutText }) => {
        const n = await countOutbox(me.id);
        return n > 0 ? signOutText(n) : null;
      })
      .catch(() => null)
      .then((ask) => (ask ? setUnsent(ask) : logout()));
  };
  return (
    <div className="min-h-dvh">
      <Sidebar me={me} pending={pending} onLogout={onLogout} />
      <div className="flex min-h-dvh min-w-0 flex-col md:pl-[248px] print:pl-0">
        <header className="sticky top-0 z-20 print:hidden">
          <TopBar me={me} onLogout={onLogout} />
          <MobileTopBar me={me} onLogout={onLogout} />
          <UpdateNotice />
          <Suspense fallback={null}>
            <OutboxBar userId={me.id} />
          </Suspense>
        </header>
        <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 pt-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-6 md:pt-7 md:pb-12 print:max-w-none print:p-0">
          {/* Pass 11, 4.12: one line of help on every screen. */}
          <PageHelp />
          <Outlet />
        </main>
      </div>
      <TabBar me={me} pending={pending} onLogout={onLogout} />
      {unsent && (
        <ConfirmDialog
          title="Entries not sent"
          description={unsent}
          confirmLabel="Sign out and delete"
          cancelLabel="Stay signed in"
          danger
          onClose={() => setUnsent(null)}
          onConfirm={() => {
            setUnsent(null);
            void import('../offline/outbox')
              .then(({ clearOutbox }) => clearOutbox(me.id))
              .finally(() => void logout());
          }}
        />
      )}
      <Toaster />
    </div>
  );
}
