import { can, type Permission } from '@aghora/shared';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { AccountPage } from './routes/account/AccountPage';
import { NotificationsPage } from './routes/alerts/notifications';
import { AnalyticsPage } from './routes/analytics/AnalyticsPage';
import { BankRecoPage } from './routes/bank/BankRecoPage';
import { DocumentsPage } from './routes/documents/DocumentsPage';
import { EscalationsPage } from './routes/escalations/EscalationsPage';
import { GstPage } from './routes/gst/GstPage';
import { ApprovalsPage } from './routes/approvals/ApprovalsPage';
import { BillDetailPage } from './routes/bills/BillDetailPage';
import { BillsPage } from './routes/bills/BillsPage';
import { NewBillPage } from './routes/bills/NewBillPage';
import { DebitNoteDetailPage, DebitNotesPage, NewDebitNotePage } from './routes/bills/DebitNotes';
import { InvoiceDetailPage } from './routes/invoices/InvoiceDetailPage';
import { InvoicePrintPage } from './routes/invoices/InvoicePrintPage';
import { InvoicesPage } from './routes/invoices/InvoicesPage';
import { NewInvoicePage } from './routes/invoices/NewInvoicePage';
import { DashboardPage } from './dashboards/DashboardPage';
import { AttendancePage } from './routes/labour/AttendancePage';
import { LABOUR_PATH } from './routes/labour/types';
import { BalancesPage } from './routes/labour/BalancesPage';
import { WageSheetDetailPage } from './routes/labour/WageSheetDetailPage';
import { WageRegisterPrint } from './routes/labour/WageRegisterPrint';
import { WageSheetsPage } from './routes/labour/WageSheetsPage';
import { LoginPage } from './routes/login';
import { MastersPage } from './routes/masters';
import { validateSearch as validateReportSearch } from './routes/reports/params';
import { ReportsPage } from './routes/reports/ReportsPage';
import { NotFoundPage, PlaceholderPage, RouteErrorPage } from './routes/placeholder';
import { GrnDetailPage } from './routes/purchase/GrnDetailPage';
import { GrnsPage, NewGrnPage } from './routes/purchase/GrnsPage';
import { IndentDetailPage } from './routes/purchase/IndentDetailPage';
import { IndentsPage, NewIndentPage, validateNewIndentSearch } from './routes/purchase/IndentsPage';
import { ItemDetailPage } from './routes/purchase/ItemDetailPage';
import { ItemsPage } from './routes/purchase/ItemsPage';
import { PoDetailPage } from './routes/purchase/PoDetailPage';
import { PoPrintPage } from './routes/purchase/PoPrintPage';
import { NewPoFromDeliveryPage, NewPoPage, PurchaseOrdersPage } from './routes/purchase/PurchaseOrdersPage';
import { GrnWithoutOrderPage } from './routes/purchase/GrnWithoutOrderForm';
import { IssueSlipPage } from './routes/site/IssueSlipForm';
import { StockPage } from './routes/purchase/StockPage';
import { VendorDetailPage } from './routes/purchase/VendorDetailPage';
import { VendorsPage } from './routes/purchase/VendorsPage';
import { ChecklistDetailPage, ChecklistsPage, NewChecklistPage } from './routes/quality/ChecklistPages';
import { FixRedirectPage } from './routes/quality/FixesCard';
import { HandoverCertificatePage, HandoverDetailPage, HandoversPage, NewHandoverPage } from './routes/quality/HandoverPages';
import { HandoverPackPage } from './routes/quality/HandoverPack';
import { InspectionDetailPage } from './routes/quality/InspectionDetailPage';
import { CubeSamplesPage } from './routes/quality/CubeSamples';
import { InspectionsPage } from './routes/quality/InspectionsPage';
import { NewSnagPage, SnagDetailPage, SnagsPage } from './routes/quality/SnagPages';
import { TicketDetailPage, TicketsPage } from './routes/quality/TicketPages';
import { WarrantiesPage } from './routes/quality/WarrantiesPage';
import { AssetDetailPage } from './routes/site/AssetDetailPage';
import { NewAssetPage } from './routes/site/AssetForm';
import { AssetsPage, HiredPage } from './routes/site/AssetsPage';
import { AuditDetailPage } from './routes/site/AuditDetailPage';
import { AuditsPage } from './routes/site/AuditsPage';
import { ReconciliationPage } from './routes/site/ReconciliationPage';
import { RecoveriesPage } from './routes/site/RecoveriesPage';
import { TransferDetailPage } from './routes/site/TransferDetailPage';
import { NewTransferPage } from './routes/site/TransferForm';
import { TransfersPage } from './routes/site/TransfersPage';
import { WastageDetailPage } from './routes/site/WastageDetailPage';
import { EditWastagePage, NewWastagePage } from './routes/site/WastageForm';
import { WastagePage } from './routes/site/WastagePage';
import { WriteoffDetailPage, WriteoffsPage } from './routes/site/WriteoffPages';
import { STOCK_CONTROL_PATH } from './routes/site/types';
import { SettingsPage } from './routes/settings';
import { SsoPage } from './routes/sso';
import { UsersPage } from './routes/users';
import { VoucherDetailPage } from './routes/vouchers/VoucherDetailPage';
import { VouchersPage } from './routes/vouchers/VouchersPage';
import { ContractorDetailPage } from './routes/contracts/ContractorDetailPage';
import { ContractorsPage } from './routes/contracts/ContractorsPage';
import { MbDetailPage } from './routes/contracts/MbDetailPage';
import { MeasurementsPage, NewMeasurementPage } from './routes/contracts/MeasurementsPage';
import { NormsPage } from './routes/contracts/NormsPage';
import { RaBillDetailPage } from './routes/contracts/RaBillDetailPage';
import { RaBillPrintPage } from './routes/contracts/RaBillPrintPage';
import { NewRaBillPage, RaBillsPage } from './routes/contracts/RaBillsPage';
import { WoDetailPage } from './routes/contracts/WoDetailPage';
import { NewWorkOrderPage, WorkOrdersPage } from './routes/contracts/WorkOrdersPage';
import { RetentionHeldPage } from './routes/contracts/RetentionHeldPage';
import { SiteCashDetailPage, SiteCashPage } from './routes/site/SiteCashPage';
import { NewSiteCashPage } from './routes/site/SiteCashForm';
import { StagePlanPage } from './routes/site/StagePlanPage';
import { WoPrintPage } from './routes/contracts/WoPrintPage';
import { DprDetailPage } from './routes/site/DprDetailPage';
import { DprListPage, NewDprPage } from './routes/site/DprListPage';
import { TasksPage } from './routes/site/TasksPage';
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
import { AgreementsPage } from './routes/sales/AgreementsPage';
import { AgreementPage } from './routes/sales/AgreementPage';
import { QuotationsPage } from './routes/sales/QuotationsPage';
import { RateCardPage } from './routes/sales/RateCardPage';
import { ReceivablesPage } from './routes/sales/ReceivablesPage';
import { UnitsPage } from './routes/sales/UnitsPage';
import { WoVariationPage } from './routes/contracts/WoVariation';
import { ProgressUpdatePage } from './routes/site/ProgressUpdatePage';
import { PartyStatementPage } from './routes/reports/PartyStatementPage';
import { ReceiptPrintPage } from './routes/sales/ReceiptPrintPage';
import { ClientStatementPage } from './routes/sales/ClientStatement';
import { ReraQuarterPrintPage, validateQuarterSearch } from './routes/jv/ReraQuarter';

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
  '/contractors': ContractorsPage,
  '/work-orders': WorkOrdersPage,
  '/measurements': MeasurementsPage,
  '/ra-bills': RaBillsPage,
  '/site-cash': SiteCashPage,
  '/dpr': DprListPage,
  '/items': ItemsPage,
  '/masters': MastersPage,
  '/users': UsersPage,
  '/settings': SettingsPage,
  '/stock-control': WastagePage,
  '/assets': AssetsPage,
  '/quality': InspectionsPage,
  '/snags': SnagsPage,
  '/handover': HandoversPage,
  '/leads': LeadsPage,
  '/quotations': QuotationsPage,
  '/agreements': AgreementsPage,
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

/** A create page inside a section: a role without the permission is sent back to the section's list. */
function guardCreate(sectionPath: string, permission: Permission, back: string = sectionPath) {
  const section = guardSection(sectionPath);
  return ({ context }: { context: { queryClient: QueryClient } }) => {
    section({ context });
    const me = context.queryClient.getQueryData(meQuery.queryKey);
    if (me && !can(me.role, permission)) throw redirect({ to: back });
  };
}

/** Sections with their own route below, so links to them type-check. */
const OWN_ROUTES = new Set(['/reports', '/units', '/gst', '/bank-reco', '/documents', '/escalations', '/analytics']);

const sectionRoutes = NAV_ITEMS.filter((item) => !OWN_ROUTES.has(item.path)).map((item) =>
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

const gstRoute = createRoute({ getParentRoute: () => appRoute, path: '/gst', beforeLoad: guardSection('/gst'), component: GstPage });
const bankRecoRoute = createRoute({ getParentRoute: () => appRoute, path: '/bank-reco', beforeLoad: guardSection('/bank-reco'), component: BankRecoPage });
const documentsRoute = createRoute({ getParentRoute: () => appRoute, path: '/documents', beforeLoad: guardSection('/documents'), component: DocumentsPage });
const escalationsRoute = createRoute({ getParentRoute: () => appRoute, path: '/escalations', beforeLoad: guardSection('/escalations'), component: EscalationsPage });
const analyticsRoute = createRoute({ getParentRoute: () => appRoute, path: '/analytics', beforeLoad: guardSection('/analytics'), component: AnalyticsPage });
/** Every signed-in user has notifications; opened from the bell. */
const notificationsRoute = createRoute({ getParentRoute: () => appRoute, path: '/notifications', component: NotificationsPage });

const voucherDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vouchers/$id',
  beforeLoad: guardSection('/vouchers'),
  component: function VoucherDetailRoute() {
    const { id } = voucherDetailRoute.useParams();
    return <VoucherDetailPage key={id} id={id} />;
  },
});

// Pass 9, 1.6: ?poId= opens the form against that order (from the order or the delivery page).
const newBillRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bills/new',
  beforeLoad: guardSection('/bills'),
  validateSearch: (s: Record<string, unknown>): { poId?: string } => uuidSearch('poId')(s),
  component: function NewBillRoute() {
    const { poId } = newBillRoute.useSearch();
    return <NewBillPage key={poId ?? ''} poId={poId} />;
  },
});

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

const newIndentRoute = createRoute({ getParentRoute: () => appRoute, path: '/indents/new', beforeLoad: guardSection('/indents'), validateSearch: validateNewIndentSearch, component: NewIndentPage });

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

// Pass 8, 4.1: the wage register to print and sign, with a slip per labourer.
const wageRegisterRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/labour/wage-sheets/$id/print',
  beforeLoad: guardOffice,
  component: function WageRegisterRoute() {
    const { id } = wageRegisterRoute.useParams();
    return <WageRegisterPrint key={id} id={id} />;
  },
});

const balancesRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/balances', beforeLoad: guardOffice, component: BalancesPage });

// --- Contracts (stream A): contractors, work orders, measurement book, RA bills ---------------

const normsRoute = createRoute({ getParentRoute: () => appRoute, path: '/contractors/norms', beforeLoad: guardSection('/contractors'), component: NormsPage });

const contractorDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/contractors/$id',
  beforeLoad: guardSection('/contractors'),
  component: function ContractorDetailRoute() {
    const { id } = contractorDetailRoute.useParams();
    return <ContractorDetailPage key={id} id={id} />;
  },
});

const newWoRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/work-orders/new',
  beforeLoad: guardSection('/contractors'),
  validateSearch: uuidSearch('contractorId') as (s: Record<string, unknown>) => { contractorId?: string },
  component: function NewWoRoute() {
    const { contractorId } = newWoRoute.useSearch();
    return <NewWorkOrderPage key={contractorId ?? ''} contractorId={contractorId} />;
  },
});

const woDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/work-orders/$id',
  beforeLoad: guardSection('/work-orders'),
  component: function WoDetailRoute() {
    const { id } = woDetailRoute.useParams();
    return <WoDetailPage key={id} id={id} />;
  },
});

const woPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/work-orders/$id/print',
  beforeLoad: guardSection('/contractors'),
  component: function WoPrintRoute() {
    const { id } = woPrintRoute.useParams();
    return <WoPrintPage key={id} id={id} />;
  },
});

const newMbRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/measurements/new',
  beforeLoad: guardSection('/measurements'),
  validateSearch: uuidSearch('workOrderId') as (s: Record<string, unknown>) => { workOrderId?: string },
  component: function NewMbRoute() {
    const { workOrderId } = newMbRoute.useSearch();
    return <NewMeasurementPage key={workOrderId ?? ''} workOrderId={workOrderId} />;
  },
});

const mbDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/measurements/$id',
  beforeLoad: guardSection('/measurements'),
  component: function MbDetailRoute() {
    const { id } = mbDetailRoute.useParams();
    return <MbDetailPage key={id} id={id} />;
  },
});

const newRaRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/ra-bills/new',
  beforeLoad: guardSection('/ra-bills'),
  validateSearch: uuidSearch('workOrderId') as (s: Record<string, unknown>) => { workOrderId?: string },
  component: function NewRaRoute() {
    const { workOrderId } = newRaRoute.useSearch();
    return <NewRaBillPage key={workOrderId ?? ''} workOrderId={workOrderId} />;
  },
});

const raDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/ra-bills/$id',
  beforeLoad: guardSection('/ra-bills'),
  component: function RaDetailRoute() {
    const { id } = raDetailRoute.useParams();
    return <RaBillDetailPage key={id} id={id} />;
  },
});

const raPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/ra-bills/$id/print',
  beforeLoad: guardSection('/ra-bills'),
  component: function RaPrintRoute() {
    const { id } = raPrintRoute.useParams();
    return <RaBillPrintPage key={id} id={id} />;
  },
});

// --- Site (stream A): daily reports and attendance tasks --------------------------------------

const newDprRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/dpr/new',
  beforeLoad: guardSection('/dpr'),
  validateSearch: uuidSearch('projectId') as (s: Record<string, unknown>) => { projectId?: string },
  component: function NewDprRoute() {
    const { projectId } = newDprRoute.useSearch();
    return <NewDprPage key={projectId ?? ''} projectId={projectId} />;
  },
});

const dprDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/dpr/$id',
  beforeLoad: guardSection('/dpr'),
  component: function DprDetailRoute() {
    const { id } = dprDetailRoute.useParams();
    return <DprDetailPage key={id} id={id} />;
  },
});

const tasksRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/tasks', beforeLoad: guardSection('/labour'), component: TasksPage });
// --- site stock control and assets ------------------------------------------------------------------

/** Contractor recoveries are settled by the office; a supervisor is sent back to stock control. */
const guardStockOffice = ({ context }: { context: { queryClient: QueryClient } }) => {
  guardSection('/stock-control')({ context });
  const me = context.queryClient.getQueryData(meQuery.queryKey);
  if (me?.role === 'supervisor') throw redirect({ to: STOCK_CONTROL_PATH });
};
const stock = guardSection('/stock-control');
const assets = guardSection('/assets');

const newWastageRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/wastage/new', beforeLoad: guardCreate('/stock-control', 'wastage.log'), component: NewWastagePage });
const wastageDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/stock-control/wastage/$id',
  beforeLoad: stock,
  component: function WastageDetailRoute() {
    const { id } = wastageDetailRoute.useParams();
    return <WastageDetailPage key={id} id={id} />;
  },
});
const editWastageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/stock-control/wastage/$id/edit',
  beforeLoad: stock,
  component: function EditWastageRoute() {
    const { id } = editWastageRoute.useParams();
    return <EditWastagePage key={id} id={id} />;
  },
});
const auditsRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/audits', beforeLoad: stock, component: AuditsPage });
const auditDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/stock-control/audits/$id',
  beforeLoad: stock,
  component: function AuditDetailRoute() {
    const { id } = auditDetailRoute.useParams();
    return <AuditDetailPage key={id} id={id} />;
  },
});
const transfersRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/transfers', beforeLoad: stock, component: TransfersPage });
const newTransferRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/transfers/new', beforeLoad: guardCreate('/stock-control', 'stock.transfer', '/stock-control/transfers'), component: NewTransferPage });
const transferDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/stock-control/transfers/$id',
  beforeLoad: stock,
  component: function TransferDetailRoute() {
    const { id } = transferDetailRoute.useParams();
    return <TransferDetailPage key={id} id={id} />;
  },
});
const recoveriesRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/recoveries', beforeLoad: guardStockOffice, component: RecoveriesPage });
const reconciliationRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock-control/reconciliation', beforeLoad: stock, component: ReconciliationPage });

const newAssetRoute = createRoute({ getParentRoute: () => appRoute, path: '/assets/new', beforeLoad: guardCreate('/assets', 'assets.manage'), component: NewAssetPage });
const assetDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/assets/$id',
  beforeLoad: assets,
  component: function AssetDetailRoute() {
    const { id } = assetDetailRoute.useParams();
    return <AssetDetailPage key={id} id={id} />;
  },
});
const writeoffsRoute = createRoute({ getParentRoute: () => appRoute, path: '/assets/write-offs', beforeLoad: assets, component: WriteoffsPage });
const hiredRoute = createRoute({ getParentRoute: () => appRoute, path: '/assets/hired', beforeLoad: assets, component: HiredPage });
const writeoffDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/assets/write-offs/$id',
  beforeLoad: assets,
  component: function WriteoffDetailRoute() {
    const { id } = writeoffDetailRoute.useParams();
    return <WriteoffDetailPage key={id} id={id} />;
  },
});

// --- quality, snags, handover and DLP ---------------------------------------------------------------

const quality = guardSection('/quality');
const snagsGuard = guardSection('/snags');
const handover = guardSection('/handover');

const inspectionDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/quality/$id',
  beforeLoad: quality,
  component: function InspectionDetailRoute() {
    const { id } = inspectionDetailRoute.useParams();
    return <InspectionDetailPage key={id} id={id} />;
  },
});
// Pass 8, 4.3: the concrete cube register by site.
const cubesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/quality/cubes',
  beforeLoad: quality,
  validateSearch: (s: Record<string, unknown>): { projectId?: string } => uuidSearch('projectId')(s),
  component: function CubesRoute() {
    const { projectId } = cubesRoute.useSearch();
    return <CubeSamplesPage key={projectId ?? ''} projectId={projectId} />;
  },
});
const checklistsRoute = createRoute({ getParentRoute: () => appRoute, path: '/quality/checklists', beforeLoad: quality, component: ChecklistsPage });
const newChecklistRoute = createRoute({ getParentRoute: () => appRoute, path: '/quality/checklists/new', beforeLoad: guardCreate('/quality', 'quality.manage', '/quality/checklists'), component: NewChecklistPage });
const checklistDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/quality/checklists/$id',
  beforeLoad: quality,
  component: function ChecklistDetailRoute() {
    const { id } = checklistDetailRoute.useParams();
    return <ChecklistDetailPage key={id} id={id} />;
  },
});
const newSnagRoute = createRoute({ getParentRoute: () => appRoute, path: '/snags/new', beforeLoad: guardCreate('/snags', 'snags.manage'), component: NewSnagPage });
const snagDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/snags/$id',
  beforeLoad: snagsGuard,
  component: function SnagDetailRoute() {
    const { id } = snagDetailRoute.useParams();
    return <SnagDetailPage key={id} id={id} />;
  },
});
const fixRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/snags/fixes/$id',
  beforeLoad: snagsGuard,
  component: function FixRoute() {
    const { id } = fixRoute.useParams();
    return <FixRedirectPage key={id} id={id} />;
  },
});
const newHandoverRoute = createRoute({ getParentRoute: () => appRoute, path: '/handover/new', beforeLoad: guardCreate('/handover', 'handover.manage'), component: NewHandoverPage });
const handoverDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/handover/$id',
  beforeLoad: handover,
  component: function HandoverDetailRoute() {
    const { id } = handoverDetailRoute.useParams();
    return <HandoverDetailPage key={id} id={id} />;
  },
});
const certificateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/handover/$id/certificate',
  beforeLoad: handover,
  component: function CertificateRoute() {
    const { id } = certificateRoute.useParams();
    return <HandoverCertificatePage key={id} id={id} />;
  },
});
// Pass 9, 4.4: the client's handover pack.
const handoverPackRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/handover/$id/pack',
  beforeLoad: handover,
  component: function HandoverPackRoute() {
    const { id } = handoverPackRoute.useParams();
    return <HandoverPackPage key={id} id={id} />;
  },
});
const ticketsRoute = createRoute({ getParentRoute: () => appRoute, path: '/handover/tickets', beforeLoad: handover, component: TicketsPage });
const ticketDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/handover/tickets/$id',
  beforeLoad: handover,
  component: function TicketDetailRoute() {
    const { id } = ticketDetailRoute.useParams();
    return <TicketDetailPage key={id} id={id} />;
  },
});
const warrantiesRoute = createRoute({ getParentRoute: () => appRoute, path: '/handover/warranties', beforeLoad: handover, component: WarrantiesPage });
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
const agreementRoute = detailRoute('/quotations/$id/agreement', '/agreements', AgreementPage);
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

// Pass 7 Group 3: supplier debit notes, inside the Bills section.
const debitNotesRoute = createRoute({ getParentRoute: () => appRoute, path: '/debit-notes', beforeLoad: guardSection('/bills'), component: DebitNotesPage });
const newDebitNoteRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/debit-notes/new',
  beforeLoad: guardCreate('/bills', 'bills.create', '/debit-notes'),
  validateSearch: (s: Record<string, unknown>): { billId?: string } => uuidSearch('billId')(s),
  component: function NewDebitNoteRoute() {
    const { billId } = newDebitNoteRoute.useSearch();
    return <NewDebitNotePage key={billId ?? ''} billId={billId ?? ''} />;
  },
});
const debitNoteDetailRoute = detailRoute('/debit-notes/$id', '/bills', DebitNoteDetailPage);
const woVariationRoute = detailRoute('/wo-variations/$id', '/work-orders', WoVariationPage);
const progressUpdateRoute = createRoute({ getParentRoute: () => appRoute, path: '/progress-update', beforeLoad: guardSection('/dpr'), component: ProgressUpdatePage });

// Pass 8, 1.8: a party's statement of account (suppliers and contractors; Group 2 links clients).
const partyStatementRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/parties/$id/statement',
  beforeLoad: guardSection('/reports'),
  validateSearch: (s: Record<string, unknown>): { from?: string; to?: string; projectId?: string } => ({
    ...(typeof s.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.from) ? { from: s.from } : {}),
    ...(typeof s.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.to) ? { to: s.to } : {}),
    ...uuidSearch('projectId')(s),
  }),
  component: function PartyStatementRoute() {
    const { id } = partyStatementRoute.useParams();
    return <PartyStatementPage key={id} id={id} />;
  },
});

// Pass 8, Group 2: the client's receipt (2.3) and statement (2.4) from a booking.
const receiptPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bookings/$id/receipts/$receiptId/print',
  beforeLoad: guardSection('/bookings'),
  component: function ReceiptPrintRoute() {
    const { id, receiptId } = receiptPrintRoute.useParams();
    return <ReceiptPrintPage key={receiptId} bookingId={id} receiptId={receiptId} />;
  },
});

const clientStatementRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bookings/$id/statement',
  beforeLoad: guardSection('/bookings'),
  validateSearch: (s: Record<string, unknown>): { clientId?: string; projectId?: string } => ({ ...uuidSearch('clientId')(s), ...uuidSearch('projectId')(s) }),
  component: function ClientStatementRoute() {
    const { id } = clientStatementRoute.useParams();
    const { clientId, projectId } = clientStatementRoute.useSearch();
    return clientId ? <ClientStatementPage key={id} bookingId={id} clientId={clientId} projectId={projectId} /> : <NotFoundPage />;
  },
});

// Pass 8, Group 3: retention held from contractors (3.6).
const retentionHeldRoute = createRoute({ getParentRoute: () => appRoute, path: '/retention-held', beforeLoad: guardSection('/ra-bills'), component: RetentionHeldPage });
// Pass 8, 3.7: site cash, recorded on the phone (the list is a section screen).
const newSiteCashRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/site-cash/new',
  beforeLoad: guardCreate('/site-cash', 'site_cash.record'),
  validateSearch: (s: Record<string, unknown>): { projectId?: string } => uuidSearch('projectId')(s),
  component: function NewSiteCashRoute() {
    const { projectId } = newSiteCashRoute.useSearch();
    return <NewSiteCashPage key={projectId ?? ''} projectId={projectId} />;
  },
});
const siteCashDetailRoute = detailRoute('/site-cash/$id', '/site-cash', SiteCashDetailPage);
// Pass 8, 3.8: the site's stage plan (anyone on the site; no money).
const stagePlanRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/stage-plan',
  beforeLoad: guardSection('/dpr'),
  validateSearch: (s: Record<string, unknown>): { projectId?: string } => uuidSearch('projectId')(s),
  component: StagePlanPage,
});

/** Any other address inside the app: a "not found" page within the shell. */
const notFoundRoute = createRoute({ getParentRoute: () => appRoute, path: '$', component: NotFoundPage });

// Pass 9, 1.5: a delivery recorded at site before the office made its order, and the order made from it.
const grnWithoutOrderRoute = createRoute({ getParentRoute: () => appRoute, path: '/deliveries/without-order', beforeLoad: guardSection('/deliveries'), component: GrnWithoutOrderPage });
const poFromDeliveryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/purchase-orders/from-delivery/$grnId',
  beforeLoad: guardSection('/purchase-orders'),
  component: function PoFromDeliveryRoute() {
    const { grnId } = poFromDeliveryRoute.useParams();
    return <NewPoFromDeliveryPage key={grnId} grnId={grnId} />;
  },
});

// Pass 9, 3.1: several items issued to work on one slip.
const issueSlipRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock/issue', beforeLoad: guardCreate('/stock', 'stock.issue'), component: IssueSlipPage });

// Pass 9, 2.7: the RERA quarterly list of units booked, to print.
const reraQuarterPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$id/rera-quarter',
  beforeLoad: guardSection('/jv'),
  validateSearch: validateQuarterSearch,
  component: function ReraQuarterPrintRoute() {
    const { id } = reraQuarterPrintRoute.useParams();
    const { quarter } = reraQuarterPrintRoute.useSearch();
    return <ReraQuarterPrintPage key={`${id}-${quarter}`} id={id} quarter={quarter} />;
  },
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  ssoRoute,
  appRoute.addChildren([
    dashboardRoute,
    accountRoute,
    ...sectionRoutes,
    reportsRoute,
    gstRoute,
    bankRecoRoute,
    documentsRoute,
    escalationsRoute,
    analyticsRoute,
    notificationsRoute,
    voucherDetailRoute,
    newBillRoute,
    billDetailRoute,
    newInvoiceRoute,
    invoiceDetailRoute,
    invoicePrintRoute,
    wageSheetsRoute,
    wageSheetDetailRoute,
    wageRegisterRoute,
    cubesRoute,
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
    normsRoute,
    contractorDetailRoute,
    newWoRoute,
    woDetailRoute,
    woPrintRoute,
    newMbRoute,
    mbDetailRoute,
    newRaRoute,
    raDetailRoute,
    raPrintRoute,
    newDprRoute,
    dprDetailRoute,
    tasksRoute,
    newWastageRoute,
    wastageDetailRoute,
    editWastageRoute,
    auditsRoute,
    auditDetailRoute,
    transfersRoute,
    newTransferRoute,
    transferDetailRoute,
    recoveriesRoute,
    reconciliationRoute,
    newAssetRoute,
    assetDetailRoute,
    writeoffsRoute,
    writeoffDetailRoute,
    inspectionDetailRoute,
    checklistsRoute,
    newChecklistRoute,
    checklistDetailRoute,
    newSnagRoute,
    snagDetailRoute,
    fixRoute,
    newHandoverRoute,
    handoverDetailRoute,
    certificateRoute,
    handoverPackRoute,
    ticketsRoute,
    ticketDetailRoute,
    warrantiesRoute,
    followUpsRoute,
    leadDetailRoute,
    newQuotationRoute,
    quotationDetailRoute,
    quotationPrintRoute,
    agreementRoute,
    bookingDetailRoute,
    bookingPrintRoute,
    unitsRoute,
    partnerDetailRoute,
    jvDetailRoute,
    jvApprovalRoute,
    debitNotesRoute,
    newDebitNoteRoute,
    debitNoteDetailRoute,
    hiredRoute,
    woVariationRoute,
    progressUpdateRoute,
    partyStatementRoute,
    receiptPrintRoute,
    clientStatementRoute,
    retentionHeldRoute,
    newSiteCashRoute,
    siteCashDetailRoute,
    stagePlanRoute,
    grnWithoutOrderRoute,
    poFromDeliveryRoute,
    reraQuarterPrintRoute,
    issueSlipRoute,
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
