import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { ApprovalsPage } from './routes/approvals/ApprovalsPage';
import { BillDetailPage } from './routes/bills/BillDetailPage';
import { BillsPage } from './routes/bills/BillsPage';
import { NewBillPage } from './routes/bills/NewBillPage';
import { InvoiceDetailPage } from './routes/invoices/InvoiceDetailPage';
import { InvoicePrintPage } from './routes/invoices/InvoicePrintPage';
import { InvoicesPage } from './routes/invoices/InvoicesPage';
import { NewInvoicePage } from './routes/invoices/NewInvoicePage';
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
  '/bills': BillsPage,
  '/invoices': InvoicesPage,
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

// The wage sheet screen the approvals inbox links to; Task 15 replaces this placeholder.
const wageSheetDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/labour/wage-sheets/$id',
  beforeLoad: guardSection('/labour'),
  component: () => <PlaceholderPage title="Wage sheet" />,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([
    dashboardRoute,
    ...sectionRoutes,
    voucherDetailRoute,
    newBillRoute,
    billDetailRoute,
    newInvoiceRoute,
    invoiceDetailRoute,
    invoicePrintRoute,
    wageSheetDetailRoute,
  ]),
]);

export function makeRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', ...(history ? { history } : {}) });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
