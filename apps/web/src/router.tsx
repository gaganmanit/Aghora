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
import { GrnDetailPage } from './routes/purchase/GrnDetailPage';
import { GrnsPage, NewGrnPage } from './routes/purchase/GrnsPage';
import { IndentDetailPage } from './routes/purchase/IndentDetailPage';
import { IndentsPage, NewIndentPage } from './routes/purchase/IndentsPage';
import { ItemDetailPage } from './routes/purchase/ItemDetailPage';
import { ItemsPage } from './routes/purchase/ItemsPage';
import { PoDetailPage } from './routes/purchase/PoDetailPage';
import { PoPrintPage } from './routes/purchase/PoPrintPage';
import { NewPoPage, PurchaseOrdersPage } from './routes/purchase/PurchaseOrdersPage';
import { StockPage } from './routes/purchase/StockPage';
import { VendorDetailPage } from './routes/purchase/VendorDetailPage';
import { VendorsPage } from './routes/purchase/VendorsPage';
import { SettingsPage } from './routes/settings';
import { SsoPage } from './routes/sso';
import { UsersPage } from './routes/users';
import { VoucherDetailPage } from './routes/vouchers/VoucherDetailPage';
import { VouchersPage } from './routes/vouchers/VouchersPage';
import { JvApprovalPage } from './routes/jv/JvApprovalPage';
import { JvDetailPage } from './routes/jv/JvDetailPage';
import { JvListPage } from './routes/jv/JvListPage';
import { BookingDetailPage } from './routes/sales/BookingDetailPage';
import { BookingPrintPage } from './routes/sales/BookingPrintPage';
import { BookingsPage } from './routes/sales/BookingsPage';
import { FollowUpsPage } from './routes/sales/FollowUpsPage';
import { LeadDetailPage } from './routes/sales/LeadDetailPage';
import { LeadsPage } from './routes/sales/LeadsPage';
import { PartnerDetailPage } from './routes/sales/PartnerDetailPage';
import { PartnersPage } from './routes/sales/PartnersPage';
import { NewQuotationPage, QuotationDetailPage } from './routes/sales/QuotationDetailPage';
import { QuotationPrintPage } from './routes/sales/QuotationPrintPage';
import { QuotationsPage } from './routes/sales/QuotationsPage';
import { RateCardPage } from './routes/sales/RateCardPage';
import { ReceivablesPage } from './routes/sales/ReceivablesPage';
import { UnitsPage } from './routes/sales/UnitsPage';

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
  '/indents': IndentsPage,
  '/purchase-orders': PurchaseOrdersPage,
  '/deliveries': GrnsPage,
  '/stock': StockPage,
  '/vendors': VendorsPage,
  '/items': ItemsPage,
  '/masters': MastersPage,
  '/users': UsersPage,
  '/settings': SettingsPage,
  '/leads': LeadsPage,
  '/quotations': QuotationsPage,
  '/bookings': BookingsPage,
  '/receivables': ReceivablesPage,
  '/channel-partners': PartnersPage,
  '/jv': JvListPage,
  '/rate-card': RateCardPage,
};

/** Sends the user home when their role may not open the nav section at `sectionPath`. */
function guardSection(sectionPath: string) {
  const item = NAV_ITEMS.find((i) => i.path === sectionPath)!;
  return ({ context }: { context: { queryClient: QueryClient } }) => {
    const me = context.queryClient.getQueryData(meQuery.queryKey);
    if (me && !item.allowed(me.role)) throw redirect({ to: '/' });
  };
}

const sectionRoutes = NAV_ITEMS.filter((item) => item.path !== '/reports' && item.path !== '/units').map((item) =>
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

// --- purchase --------------------------------------------------------------------------------------

/** An optional uuid search param (e.g. ?indentId=), dropped when malformed. */
const uuidSearch = (key: string) => (search: Record<string, unknown>) => {
  const v = search[key];
  return typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? { [key]: v } : {};
};

const newIndentRoute = createRoute({ getParentRoute: () => appRoute, path: '/indents/new', beforeLoad: guardSection('/indents'), component: NewIndentPage });

const indentDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/indents/$id',
  beforeLoad: guardSection('/indents'),
  component: function IndentDetailRoute() {
    const { id } = indentDetailRoute.useParams();
    return <IndentDetailPage key={id} id={id} />;
  },
});

const newPoRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/purchase-orders/new',
  beforeLoad: guardSection('/purchase-orders'),
  validateSearch: uuidSearch('indentId') as (s: Record<string, unknown>) => { indentId?: string },
  component: function NewPoRoute() {
    const { indentId } = newPoRoute.useSearch();
    return <NewPoPage key={indentId ?? ''} indentId={indentId} />;
  },
});

/** Supervisors open an issued order from a delivery or a stock movement; the list itself is office-only. */
const guardOrderDetail = ({ context }: { context: { queryClient: QueryClient } }) => {
  const me = context.queryClient.getQueryData(meQuery.queryKey);
  if (me?.role === 'supervisor') return;
  guardSection('/purchase-orders')({ context });
};
const poDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/purchase-orders/$id',
  beforeLoad: guardOrderDetail,
  component: function PoDetailRoute() {
    const { id } = poDetailRoute.useParams();
    return <PoDetailPage key={id} id={id} />;
  },
});

const poPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/purchase-orders/$id/print',
  beforeLoad: guardSection('/purchase-orders'),
  component: function PoPrintRoute() {
    const { id } = poPrintRoute.useParams();
    return <PoPrintPage key={id} id={id} />;
  },
});

const newGrnRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/deliveries/new',
  beforeLoad: guardSection('/deliveries'),
  validateSearch: uuidSearch('poId') as (s: Record<string, unknown>) => { poId?: string },
  component: function NewGrnRoute() {
    const { poId } = newGrnRoute.useSearch();
    return <NewGrnPage key={poId ?? ''} poId={poId} />;
  },
});

const grnDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/deliveries/$id',
  beforeLoad: guardSection('/deliveries'),
  component: function GrnDetailRoute() {
    const { id } = grnDetailRoute.useParams();
    return <GrnDetailPage key={id} id={id} />;
  },
});

const vendorDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vendors/$id',
  beforeLoad: guardSection('/vendors'),
  component: function VendorDetailRoute() {
    const { id } = vendorDetailRoute.useParams();
    return <VendorDetailPage key={id} id={id} />;
  },
});

const itemDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/items/$id',
  beforeLoad: guardSection('/items'),
  component: function ItemDetailRoute() {
    const { id } = itemDetailRoute.useParams();
    return <ItemDetailPage key={id} id={id} />;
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

// --- sales and JV land --------------------------------------------------------------------------------

/** A detail route `path` under the nav section `section`, rendering `Page` keyed by the id. */
function detailRoute<TPath extends string>(path: TPath, section: string, Page: (p: { id: string }) => React.JSX.Element) {
  const route = createRoute({
    getParentRoute: () => appRoute,
    path,
    beforeLoad: guardSection(section),
    component: function DetailRoute() {
      const { id } = route.useParams() as { id: string };
      return <Page key={id} id={id} />;
    },
  });
  return route;
}

const followUpsRoute = createRoute({ getParentRoute: () => appRoute, path: '/leads/follow-ups', beforeLoad: guardSection('/leads'), component: FollowUpsPage });
const leadDetailRoute = detailRoute('/leads/$id', '/leads', LeadDetailPage);

const newQuotationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/quotations/new',
  beforeLoad: guardSection('/quotations'),
  validateSearch: uuidSearch('leadId') as (s: Record<string, unknown>) => { leadId?: string },
  component: function NewQuotationRoute() {
    const { leadId } = newQuotationRoute.useSearch();
    return <NewQuotationPage key={leadId ?? ''} leadId={leadId} />;
  },
});
const quotationDetailRoute = detailRoute('/quotations/$id', '/quotations', QuotationDetailPage);
const quotationPrintRoute = detailRoute('/quotations/$id/print', '/quotations', QuotationPrintPage);
const bookingDetailRoute = detailRoute('/bookings/$id', '/bookings', BookingDetailPage);
const bookingPrintRoute = detailRoute('/bookings/$id/print', '/bookings', BookingPrintPage);
const partnerDetailRoute = detailRoute('/channel-partners/$id', '/channel-partners', PartnerDetailPage);
const jvDetailRoute = detailRoute('/jv/$id', '/jv', JvDetailPage);
const jvApprovalRoute = detailRoute('/jv/approvals/$id', '/jv', JvApprovalPage);

const unitsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/units',
  beforeLoad: guardSection('/units'),
  validateSearch: (s: Record<string, unknown>): { projectId?: string; leadId?: string } => ({ ...uuidSearch('projectId')(s), ...uuidSearch('leadId')(s) }),
  component: function UnitsRoute() {
    const { projectId, leadId } = unitsRoute.useSearch();
    return <UnitsPage projectId={projectId} leadId={leadId} />;
  },
});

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
    newIndentRoute,
    indentDetailRoute,
    newPoRoute,
    poDetailRoute,
    poPrintRoute,
    newGrnRoute,
    grnDetailRoute,
    vendorDetailRoute,
    itemDetailRoute,
    followUpsRoute,
    leadDetailRoute,
    newQuotationRoute,
    quotationDetailRoute,
    quotationPrintRoute,
    bookingDetailRoute,
    bookingPrintRoute,
    unitsRoute,
    partnerDetailRoute,
    jvDetailRoute,
    jvApprovalRoute,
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
