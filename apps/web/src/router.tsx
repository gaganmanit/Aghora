import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { AccountPage } from './routes/account/AccountPage';
import { ApprovalsPage } from './routes/approvals/ApprovalsPage';
import { BillDetailPage } from './routes/bills/BillDetailPage';
import { BillsPage } from './routes/bills/BillsPage';
import { NewBillPage } from './routes/bills/NewBillPage';
import { InvoiceDetailPage } from './routes/invoices/InvoiceDetailPage';
import { InvoicePrintPage } from './routes/invoices/InvoicePrintPage';
import { InvoicesPage } from './routes/invoices/InvoicesPage';
import { NewInvoicePage } from './routes/invoices/NewInvoicePage';
import { DashboardPage } from './routes/dashboard';
import { AttendancePage } from './routes/labour/AttendancePage';
import { LABOUR_PATH } from './routes/labour/types';
import { BalancesPage } from './routes/labour/BalancesPage';
import { WageSheetDetailPage } from './routes/labour/WageSheetDetailPage';
import { WageSheetsPage } from './routes/labour/WageSheetsPage';
import { LoginPage } from './routes/login';
import { MastersPage } from './routes/masters';
import { validateSearch as validateReportSearch } from './routes/reports/params';
import { ReportsPage } from './routes/reports/ReportsPage';
import { NotFoundPage, PlaceholderPage, RouteErrorPage } from './routes/placeholder';
import { SettingsPage } from './routes/settings';
import { SsoPage } from './routes/sso';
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

/** Where the owner's urjaai SSO sign-in lands (/sso#code=...); open to anyone. */
const ssoRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sso', component: SsoPage });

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

/** Open to every signed-in role; reached from the user menu, not the main nav. */
const accountRoute = createRoute({ getParentRoute: () => appRoute, path: '/account', component: AccountPage });

const SCREENS: Record<string, () => React.JSX.Element> = {
  '/approvals': ApprovalsPage,
  '/vouchers': VouchersPage,
  '/bills': BillsPage,
  '/invoices': InvoicesPage,
  '/labour': AttendancePage,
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

const sectionRoutes = NAV_ITEMS.filter((item) => item.path !== '/reports').map((item) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: item.path,
    beforeLoad: guardSection(item.path),
    component: SCREENS[item.path] ?? (() => <PlaceholderPage title={item.label} />),
  }),
);

const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reports',
  beforeLoad: guardSection('/reports'),
  validateSearch: validateReportSearch,
  component: ReportsPage,
});

const voucherDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vouchers/$id',
  beforeLoad: guardSection('/vouchers'),
  component: function VoucherDetailRoute() {
    const { id } = voucherDetailRoute.useParams();
    return <VoucherDetailPage key={id} id={id} />;
  },
});

const newBillRoute = createRoute({ getParentRoute: () => appRoute, path: '/bills/new', beforeLoad: guardSection('/bills'), component: NewBillPage });

const billDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bills/$id',
  beforeLoad: guardSection('/bills'),
  component: function BillDetailRoute() {
    const { id } = billDetailRoute.useParams();
    return <BillDetailPage key={id} id={id} />;
  },
});

const newInvoiceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/invoices/new',
  beforeLoad: guardSection('/invoices'),
  component: NewInvoicePage,
});

const invoiceDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/invoices/$id',
  beforeLoad: guardSection('/invoices'),
  component: function InvoiceDetailRoute() {
    const { id } = invoiceDetailRoute.useParams();
    return <InvoiceDetailPage key={id} id={id} />;
  },
});

const invoicePrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/invoices/$id/print',
  beforeLoad: guardSection('/invoices'),
  component: function InvoicePrintRoute() {
    const { id } = invoicePrintRoute.useParams();
    return <InvoicePrintPage key={id} id={id} />;
  },
});

/** Wage sheets and balances are for the office; a supervisor is sent back to attendance. */
const guardOffice = ({ context }: { context: { queryClient: QueryClient } }) => {
  guardSection('/labour')({ context });
  const me = context.queryClient.getQueryData(meQuery.queryKey);
  if (me?.role === 'supervisor') throw redirect({ to: LABOUR_PATH });
};

const wageSheetsRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/wage-sheets', beforeLoad: guardOffice, component: WageSheetsPage });

const wageSheetDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/labour/wage-sheets/$id',
  beforeLoad: guardOffice,
  component: function WageSheetDetailRoute() {
    const { id } = wageSheetDetailRoute.useParams();
    return <WageSheetDetailPage key={id} id={id} />;
  },
});

const balancesRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/balances', beforeLoad: guardOffice, component: BalancesPage });

/** Any other address inside the app: a "not found" page within the shell. */
const notFoundRoute = createRoute({ getParentRoute: () => appRoute, path: '$', component: NotFoundPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  ssoRoute,
  appRoute.addChildren([
    dashboardRoute,
    accountRoute,
    ...sectionRoutes,
    reportsRoute,
    voucherDetailRoute,
    newBillRoute,
    billDetailRoute,
    newInvoiceRoute,
    invoiceDetailRoute,
    invoicePrintRoute,
    wageSheetsRoute,
    wageSheetDetailRoute,
    balancesRoute,
    notFoundRoute,
  ]),
]);

export function makeRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultNotFoundComponent: NotFoundPage,
    defaultErrorComponent: RouteErrorPage,
    ...(history ? { history } : {}),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
