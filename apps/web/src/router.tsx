import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { ApprovalsPage } from './routes/approvals/ApprovalsPage';
import { DashboardPage } from './routes/dashboard';
import { LoginPage } from './routes/login';
import { MastersPage } from './routes/masters';
import { PlaceholderPage } from './routes/placeholder';
import { SettingsPage } from './routes/settings';
import { UsersPage } from './routes/users';
import { VoucherDetailPage } from './routes/vouchers/VoucherDetailPage';
import { VouchersPage } from './routes/vouchers/VouchersPage';

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: () => {
    if (getTokens()) throw redirect({ to: '/' });
  },
  component: LoginPage,
});

/** Everything behind sign-in. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context }) => {
    if (!getTokens()) throw redirect({ to: '/login' });
    try {
      await context.queryClient.ensureQueryData(meQuery);
    } catch (e) {
      if (isAuthError(e) || !getTokens()) throw redirect({ to: '/login' });
      // Offline or server trouble: let the layout show its retry state.
    }
  },
  component: Layout,
});

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage });

const SCREENS: Record<string, () => React.JSX.Element> = {
  '/approvals': ApprovalsPage,
  '/vouchers': VouchersPage,
  '/masters': MastersPage,
  '/users': UsersPage,
  '/settings': SettingsPage,
};

/** Sends the user home when their role may not open the nav section at `sectionPath`. */
function guardSection(sectionPath: string) {
  const item = NAV_ITEMS.find((i) => i.path === sectionPath)!;
  return ({ context }: { context: { queryClient: QueryClient } }) => {
    const me = context.queryClient.getQueryData(meQuery.queryKey);
    if (me && !item.allowed(me.role)) throw redirect({ to: '/' });
  };
}

const sectionRoutes = NAV_ITEMS.map((item) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: item.path,
    beforeLoad: guardSection(item.path),
    component: SCREENS[item.path] ?? (() => <PlaceholderPage title={item.label} />),
  }),
);

const voucherDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vouchers/$id',
  beforeLoad: guardSection('/vouchers'),
  component: function VoucherDetailRoute() {
    const { id } = voucherDetailRoute.useParams();
    return <VoucherDetailPage key={id} id={id} />;
  },
});

// Detail screens the approvals inbox links to; their own tasks replace these placeholders.
const pendingDetailRoutes = [
  { path: '/bills/$id', section: '/bills', title: 'Purchase bill' },
  { path: '/invoices/$id', section: '/invoices', title: 'Sales invoice' },
  { path: '/labour/wage-sheets/$id', section: '/labour', title: 'Wage sheet' },
].map((r) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: r.path,
    beforeLoad: guardSection(r.section),
    component: () => <PlaceholderPage title={r.title} />,
  }),
);

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([dashboardRoute, ...sectionRoutes, voucherDetailRoute, ...pendingDetailRoutes]),
]);

export function makeRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', ...(history ? { history } : {}) });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
