import { can, type Permission } from '@aghora/shared';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect, type RouterHistory } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { todayIst } from './workflow';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { LABOUR_PATH } from './routes/labour/types';
import { LoginPage } from './routes/login';
import { validateSearch as validateReportSearch } from './routes/reports/params';
import { NotFoundPage, PlaceholderPage, RouteErrorPage } from './routes/placeholder';
import { STOCK_CONTROL_PATH } from './routes/site/types';
import { SsoPage } from './routes/sso';
import { validateNewIndentSearch, validateQuarterSearch } from './routes/searchParams';
import { lazyPage } from './lazyPage';

// Pages load on first use (route-level code splitting); see lazyPage.tsx.
const WordsPage = lazyPage(() => import('./routes/help/WordsPage'), 'WordsPage');
const AuditPage = lazyPage(() => import('./routes/audit/AuditPage'), 'AuditPage');
// Pass 12, Group 1: trade works jobs and the client's measurement book.
const JobsPage = lazyPage(() => import('./routes/works/JobsPage'), 'JobsPage');
const JobPage = lazyPage(() => import('./routes/works/JobPage'), 'JobPage');
const NewJobMeasurementPage = lazyPage(() => import('./routes/works/JobMeasurementForm'), 'NewJobMeasurementPage');
const JobMeasurementPage = lazyPage(() => import('./routes/works/JobMeasurementPage'), 'JobMeasurementPage');
const RunningBillPage = lazyPage(() => import('./routes/works/RunningBill'), 'RunningBillPage');
const WorksFinalAccountPrintPage = lazyPage(() => import('./routes/works/WorksFinalAccountPrint'), 'WorksFinalAccountPrintPage');
// Pass 12, Group 3: the job's material list (3.6) and the client's material (3.9).
const MaterialListPage = lazyPage(() => import('./routes/works/MaterialList'), 'MaterialListPage');
const ClientMaterialPage = lazyPage(() => import('./routes/works/ClientMaterial'), 'ClientMaterialPage');
// Pass 12, Group 4: cost and profit per line.
const WoFromJobPage = lazyPage(() => import('./routes/works/WoFromJob'), 'WoFromJobPage');
const JobMoneyPage = lazyPage(() => import('./routes/works/JobMoney'), 'JobMoneyPage');
const WorksHandoverPage = lazyPage(() => import('./routes/quality/WorksHandover'), 'WorksHandoverPage');
const WorksNotePage = lazyPage(() => import('./routes/quality/WorksHandover'), 'WorksNotePage');
const AccountPage = lazyPage(() => import('./routes/account/AccountPage'), 'AccountPage');
const NotificationsPage = lazyPage(() => import('./routes/alerts/notifications'), 'NotificationsPage');
const AnalyticsPage = lazyPage(() => import('./routes/analytics/AnalyticsPage'), 'AnalyticsPage');
const BankRecoPage = lazyPage(() => import('./routes/bank/BankRecoPage'), 'BankRecoPage');
const DocumentsPage = lazyPage(() => import('./routes/documents/DocumentsPage'), 'DocumentsPage');
const EscalationsPage = lazyPage(() => import('./routes/escalations/EscalationsPage'), 'EscalationsPage');
const GstPage = lazyPage(() => import('./routes/gst/GstPage'), 'GstPage');
const ApprovalsPage = lazyPage(() => import('./routes/approvals/ApprovalsPage'), 'ApprovalsPage');
const BillDetailPage = lazyPage(() => import('./routes/bills/BillDetailPage'), 'BillDetailPage');
const BillsPage = lazyPage(() => import('./routes/bills/BillsPage'), 'BillsPage');
const NewBillPage = lazyPage(() => import('./routes/bills/NewBillPage'), 'NewBillPage');
const DebitNoteDetailPage = lazyPage(() => import('./routes/bills/DebitNotes'), 'DebitNoteDetailPage');
const DebitNotesPage = lazyPage(() => import('./routes/bills/DebitNotes'), 'DebitNotesPage');
const NewDebitNotePage = lazyPage(() => import('./routes/bills/DebitNotes'), 'NewDebitNotePage');
const InvoiceDetailPage = lazyPage(() => import('./routes/invoices/InvoiceDetailPage'), 'InvoiceDetailPage');
const InvoicePrintPage = lazyPage(() => import('./routes/invoices/InvoicePrintPage'), 'InvoicePrintPage');
const InvoicesPage = lazyPage(() => import('./routes/invoices/InvoicesPage'), 'InvoicesPage');
const NewInvoicePage = lazyPage(() => import('./routes/invoices/NewInvoicePage'), 'NewInvoicePage');
const DashboardPage = lazyPage(() => import('./dashboards/DashboardPage'), 'DashboardPage');
const AttendancePage = lazyPage(() => import('./routes/labour/AttendancePage'), 'AttendancePage');
const BalancesPage = lazyPage(() => import('./routes/labour/BalancesPage'), 'BalancesPage');
const WageSheetDetailPage = lazyPage(() => import('./routes/labour/WageSheetDetailPage'), 'WageSheetDetailPage');
const WageRegisterPrint = lazyPage(() => import('./routes/labour/WageRegisterPrint'), 'WageRegisterPrint');
const WageSheetsPage = lazyPage(() => import('./routes/labour/WageSheetsPage'), 'WageSheetsPage');
const MastersPage = lazyPage(() => import('./routes/masters'), 'MastersPage');
const ReportsPage = lazyPage(() => import('./routes/reports/ReportsPage'), 'ReportsPage');
const GrnDetailPage = lazyPage(() => import('./routes/purchase/GrnDetailPage'), 'GrnDetailPage');
const GrnsPage = lazyPage(() => import('./routes/purchase/GrnsPage'), 'GrnsPage');
const NewGrnPage = lazyPage(() => import('./routes/purchase/GrnsPage'), 'NewGrnPage');
const IndentDetailPage = lazyPage(() => import('./routes/purchase/IndentDetailPage'), 'IndentDetailPage');
const IndentsPage = lazyPage(() => import('./routes/purchase/IndentsPage'), 'IndentsPage');
const NewIndentPage = lazyPage(() => import('./routes/purchase/IndentsPage'), 'NewIndentPage');
const ItemDetailPage = lazyPage(() => import('./routes/purchase/ItemDetailPage'), 'ItemDetailPage');
const ItemsPage = lazyPage(() => import('./routes/purchase/ItemsPage'), 'ItemsPage');
const PoDetailPage = lazyPage(() => import('./routes/purchase/PoDetailPage'), 'PoDetailPage');
const PoPrintPage = lazyPage(() => import('./routes/purchase/PoPrintPage'), 'PoPrintPage');
const NewPoFromDeliveryPage = lazyPage(() => import('./routes/purchase/PurchaseOrdersPage'), 'NewPoFromDeliveryPage');
const NewPoPage = lazyPage(() => import('./routes/purchase/PurchaseOrdersPage'), 'NewPoPage');
const PurchaseOrdersPage = lazyPage(() => import('./routes/purchase/PurchaseOrdersPage'), 'PurchaseOrdersPage');
const GrnWithoutOrderPage = lazyPage(() => import('./routes/purchase/GrnWithoutOrderForm'), 'GrnWithoutOrderPage');
const IssueSlipPage = lazyPage(() => import('./routes/site/IssueSlipForm'), 'IssueSlipPage');
const StockPage = lazyPage(() => import('./routes/purchase/StockPage'), 'StockPage');
const VendorDetailPage = lazyPage(() => import('./routes/purchase/VendorDetailPage'), 'VendorDetailPage');
const VendorsPage = lazyPage(() => import('./routes/purchase/VendorsPage'), 'VendorsPage');
const ChecklistDetailPage = lazyPage(() => import('./routes/quality/ChecklistPages'), 'ChecklistDetailPage');
const ChecklistsPage = lazyPage(() => import('./routes/quality/ChecklistPages'), 'ChecklistsPage');
const NewChecklistPage = lazyPage(() => import('./routes/quality/ChecklistPages'), 'NewChecklistPage');
const FixRedirectPage = lazyPage(() => import('./routes/quality/FixesCard'), 'FixRedirectPage');
const HandoverCertificatePage = lazyPage(() => import('./routes/quality/HandoverPages'), 'HandoverCertificatePage');
const HandoverDetailPage = lazyPage(() => import('./routes/quality/HandoverPages'), 'HandoverDetailPage');
const HandoversPage = lazyPage(() => import('./routes/quality/HandoverPages'), 'HandoversPage');
const NewHandoverPage = lazyPage(() => import('./routes/quality/HandoverPages'), 'NewHandoverPage');
const HandoverPackPage = lazyPage(() => import('./routes/quality/HandoverPack'), 'HandoverPackPage');
const InspectionDetailPage = lazyPage(() => import('./routes/quality/InspectionDetailPage'), 'InspectionDetailPage');
const CubeSamplesPage = lazyPage(() => import('./routes/quality/CubeSamples'), 'CubeSamplesPage');
// Pass 13, 1.5: curing days and props out after a pour.
const CuringPage = lazyPage(() => import('./routes/quality/CuringPage'), 'CuringPage');
const InspectionsPage = lazyPage(() => import('./routes/quality/InspectionsPage'), 'InspectionsPage');
const NewSnagPage = lazyPage(() => import('./routes/quality/SnagPages'), 'NewSnagPage');
const SnagDetailPage = lazyPage(() => import('./routes/quality/SnagPages'), 'SnagDetailPage');
const SnagsPage = lazyPage(() => import('./routes/quality/SnagPages'), 'SnagsPage');
const TicketDetailPage = lazyPage(() => import('./routes/quality/TicketPages'), 'TicketDetailPage');
const TicketsPage = lazyPage(() => import('./routes/quality/TicketPages'), 'TicketsPage');
const WarrantiesPage = lazyPage(() => import('./routes/quality/WarrantiesPage'), 'WarrantiesPage');
const AssetDetailPage = lazyPage(() => import('./routes/site/AssetDetailPage'), 'AssetDetailPage');
const NewAssetPage = lazyPage(() => import('./routes/site/AssetForm'), 'NewAssetPage');
const AssetsPage = lazyPage(() => import('./routes/site/AssetsPage'), 'AssetsPage');
const HiredPage = lazyPage(() => import('./routes/site/AssetsPage'), 'HiredPage');
const AuditDetailPage = lazyPage(() => import('./routes/site/AuditDetailPage'), 'AuditDetailPage');
const AuditsPage = lazyPage(() => import('./routes/site/AuditsPage'), 'AuditsPage');
const ReconciliationPage = lazyPage(() => import('./routes/site/ReconciliationPage'), 'ReconciliationPage');
const RecoveriesPage = lazyPage(() => import('./routes/site/RecoveriesPage'), 'RecoveriesPage');
const TransferDetailPage = lazyPage(() => import('./routes/site/TransferDetailPage'), 'TransferDetailPage');
const NewTransferPage = lazyPage(() => import('./routes/site/TransferForm'), 'NewTransferPage');
const TransfersPage = lazyPage(() => import('./routes/site/TransfersPage'), 'TransfersPage');
const WastageDetailPage = lazyPage(() => import('./routes/site/WastageDetailPage'), 'WastageDetailPage');
const EditWastagePage = lazyPage(() => import('./routes/site/WastageForm'), 'EditWastagePage');
const NewWastagePage = lazyPage(() => import('./routes/site/WastageForm'), 'NewWastagePage');
const WastagePage = lazyPage(() => import('./routes/site/WastagePage'), 'WastagePage');
const WriteoffDetailPage = lazyPage(() => import('./routes/site/WriteoffPages'), 'WriteoffDetailPage');
const WriteoffsPage = lazyPage(() => import('./routes/site/WriteoffPages'), 'WriteoffsPage');
const SettingsPage = lazyPage(() => import('./routes/settings'), 'SettingsPage');
const UsersPage = lazyPage(() => import('./routes/users'), 'UsersPage');
const VoucherDetailPage = lazyPage(() => import('./routes/vouchers/VoucherDetailPage'), 'VoucherDetailPage');
const VouchersPage = lazyPage(() => import('./routes/vouchers/VouchersPage'), 'VouchersPage');
const ContractorDetailPage = lazyPage(() => import('./routes/contracts/ContractorDetailPage'), 'ContractorDetailPage');
const ContractorsPage = lazyPage(() => import('./routes/contracts/ContractorsPage'), 'ContractorsPage');
const MbDetailPage = lazyPage(() => import('./routes/contracts/MbDetailPage'), 'MbDetailPage');
const MeasurementsPage = lazyPage(() => import('./routes/contracts/MeasurementsPage'), 'MeasurementsPage');
const NewMeasurementPage = lazyPage(() => import('./routes/contracts/MeasurementsPage'), 'NewMeasurementPage');
const NormsPage = lazyPage(() => import('./routes/contracts/NormsPage'), 'NormsPage');
const RaBillDetailPage = lazyPage(() => import('./routes/contracts/RaBillDetailPage'), 'RaBillDetailPage');
const RaBillPrintPage = lazyPage(() => import('./routes/contracts/RaBillPrintPage'), 'RaBillPrintPage');
const NewRaBillPage = lazyPage(() => import('./routes/contracts/RaBillsPage'), 'NewRaBillPage');
const RaBillsPage = lazyPage(() => import('./routes/contracts/RaBillsPage'), 'RaBillsPage');
const WoDetailPage = lazyPage(() => import('./routes/contracts/WoDetailPage'), 'WoDetailPage');
const NewWorkOrderPage = lazyPage(() => import('./routes/contracts/WorkOrdersPage'), 'NewWorkOrderPage');
const WorkOrdersPage = lazyPage(() => import('./routes/contracts/WorkOrdersPage'), 'WorkOrdersPage');
const RetentionHeldPage = lazyPage(() => import('./routes/contracts/RetentionHeldPage'), 'RetentionHeldPage');
const SiteCashDetailPage = lazyPage(() => import('./routes/site/SiteCashPage'), 'SiteCashDetailPage');
const SiteCashPage = lazyPage(() => import('./routes/site/SiteCashPage'), 'SiteCashPage');
const NewSiteCashPage = lazyPage(() => import('./routes/site/SiteCashForm'), 'NewSiteCashPage');
// Pass 13, 1.2: site spends paid from a supervisor's own UPI.
const OwnSpendsPage = lazyPage(() => import('./routes/site/OwnSpendsPage'), 'OwnSpendsPage');
const StagePlanPage = lazyPage(() => import('./routes/site/StagePlanPage'), 'StagePlanPage');
const WoPrintPage = lazyPage(() => import('./routes/contracts/WoPrintPage'), 'WoPrintPage');
const DprDetailPage = lazyPage(() => import('./routes/site/DprDetailPage'), 'DprDetailPage');
const DprListPage = lazyPage(() => import('./routes/site/DprListPage'), 'DprListPage');
const NewDprPage = lazyPage(() => import('./routes/site/DprListPage'), 'NewDprPage');
const TasksPage = lazyPage(() => import('./routes/site/TasksPage'), 'TasksPage');
const JvApprovalPage = lazyPage(() => import('./routes/jv/JvApprovalPage'), 'JvApprovalPage');
const JvDetailPage = lazyPage(() => import('./routes/jv/JvDetailPage'), 'JvDetailPage');
const JvListPage = lazyPage(() => import('./routes/jv/JvListPage'), 'JvListPage');
const ProjectSetupPage = lazyPage(() => import('./routes/projects/ProjectSetupPage'), 'ProjectSetupPage');
const BookingDetailPage = lazyPage(() => import('./routes/sales/BookingDetailPage'), 'BookingDetailPage');
const BookingPrintPage = lazyPage(() => import('./routes/sales/BookingPrintPage'), 'BookingPrintPage');
const BookingsPage = lazyPage(() => import('./routes/sales/BookingsPage'), 'BookingsPage');
const WorksJobsPage = lazyPage(() => import('./routes/sales/BookingsPage'), 'WorksJobsPage');
const FollowUpsPage = lazyPage(() => import('./routes/sales/FollowUpsPage'), 'FollowUpsPage');
const LeadDetailPage = lazyPage(() => import('./routes/sales/LeadDetailPage'), 'LeadDetailPage');
const LeadsPage = lazyPage(() => import('./routes/sales/LeadsPage'), 'LeadsPage');
const PartnerDetailPage = lazyPage(() => import('./routes/sales/PartnerDetailPage'), 'PartnerDetailPage');
const PartnersPage = lazyPage(() => import('./routes/sales/PartnersPage'), 'PartnersPage');
const NewQuotationPage = lazyPage(() => import('./routes/sales/QuotationDetailPage'), 'NewQuotationPage');
const QuotationDetailPage = lazyPage(() => import('./routes/sales/QuotationDetailPage'), 'QuotationDetailPage');
const QuotationPrintPage = lazyPage(() => import('./routes/sales/QuotationPrintPage'), 'QuotationPrintPage');
const AgreementsPage = lazyPage(() => import('./routes/sales/AgreementsPage'), 'AgreementsPage');
const AgreementPage = lazyPage(() => import('./routes/sales/AgreementPage'), 'AgreementPage');
const QuotationsPage = lazyPage(() => import('./routes/sales/QuotationsPage'), 'QuotationsPage');
const RateCardPage = lazyPage(() => import('./routes/sales/RateCardPage'), 'RateCardPage');
// Pass 11, 2b.1: the trade rate list.
const TradeRatesPage = lazyPage(() => import('./routes/sales/TradeRatesPage'), 'TradeRatesPage');
// Pass 13, 2.5: client cheques in hand, deposited, cleared and returned.
const ChequesPage = lazyPage(() => import('./routes/sales/ChequesPage'), 'ChequesPage');
const ReceivablesPage = lazyPage(() => import('./routes/sales/ReceivablesPage'), 'ReceivablesPage');
const UnitsPage = lazyPage(() => import('./routes/sales/UnitsPage'), 'UnitsPage');
const WoVariationPage = lazyPage(() => import('./routes/contracts/WoVariation'), 'WoVariationPage');
const ProgressUpdatePage = lazyPage(() => import('./routes/site/ProgressUpdatePage'), 'ProgressUpdatePage');
const PartyStatementPage = lazyPage(() => import('./routes/reports/PartyStatementPage'), 'PartyStatementPage');
const ReceiptPrintPage = lazyPage(() => import('./routes/sales/ReceiptPrintPage'), 'ReceiptPrintPage');
const FinalAccountPrintPage = lazyPage(() => import('./routes/sales/FinalAccountPrint'), 'FinalAccountPrintPage');
const ClientStatementPage = lazyPage(() => import('./routes/sales/ClientStatement'), 'ClientStatementPage');
const ReraQuarterPrintPage = lazyPage(() => import('./routes/jv/ReraQuarter'), 'ReraQuarterPrintPage');
// Pass 10, Group 2.
const CreditNoteDetailPage = lazyPage(() => import('./routes/invoices/CreditNoteDetailPage'), 'CreditNoteDetailPage');
const ClientTdsPage = lazyPage(() => import('./routes/sales/ClientTdsPage'), 'ClientTdsPage');
const WipWorksheetPage = lazyPage(() => import('./routes/sales/WipWorksheet'), 'WipWorksheetPage');
const ReraYearPage = lazyPage(() => import('./routes/jv/ReraYear'), 'ReraYearPage');
// Pass 10, Group 3.
const StockAsOnPage = lazyPage(() => import('./routes/purchase/StockAsOn'), 'StockAsOnPage');
const WoFinalAccountPrintPage = lazyPage(() => import('./routes/contracts/WoFinalAccountPrint'), 'WoFinalAccountPrintPage');
const LabourRegisterPage = lazyPage(() => import('./routes/labour/LabourRegister'), 'LabourRegisterPage');
const LabourRegisterPrint = lazyPage(() => import('./routes/labour/LabourRegisterPrint'), 'LabourRegisterPrint');
// Pass 10, Group 4.
const TdsCertificatesPage = lazyPage(() => import('./routes/escalations/TdsCertificates'), 'TdsCertificatesPage');
const ProjectFilePage = lazyPage(() => import('./routes/documents/ProjectFile'), 'ProjectFilePage');
// Pass 11, Group 1.
const OpeningBalancesPage = lazyPage(() => import('./routes/opening/OpeningBalancesPage'), 'OpeningBalancesPage');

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
  '/works-jobs': WorksJobsPage,
  '/receivables': ReceivablesPage,
  '/cheques': ChequesPage,
  '/channel-partners': PartnersPage,
  '/jv': JvListPage,
  '/rate-card': RateCardPage,
  '/trade-rates': TradeRatesPage,
  '/audit': AuditPage,
  '/jobs': JobsPage,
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
const OWN_ROUTES = new Set(['/reports', '/units', '/gst', '/bank-reco', '/documents', '/escalations', '/analytics', '/opening-balances']);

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
// Pass 11, 4.12: the word list, open to everyone signed in.
const wordsRoute = createRoute({ getParentRoute: () => appRoute, path: '/help/words', component: WordsPage });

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
// Pass 11, 3.5: a gang in one go (the office).
const NewGangPage = lazyPage(() => import('./routes/labour/NewGang'), 'NewGangPage');
const newGangRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/gang', beforeLoad: guardOffice, component: NewGangPage });
// Pass 11, 3.6: the headcount that may need a registration, and the consultant's answer.
const HeadcountAnswerPage = lazyPage(() => import('./routes/labour/HeadcountAnswer'), 'HeadcountAnswerPage');
const headcountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/labour/headcount/$projectId',
  beforeLoad: guardOffice,
  component: function HeadcountRoute() {
    const { projectId } = headcountRoute.useParams();
    return <HeadcountAnswerPage key={projectId} projectId={projectId} />;
  },
});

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
// Pass 13, 1.5: curing and props out by site.
const curingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/quality/curing',
  beforeLoad: quality,
  validateSearch: (s: Record<string, unknown>): { projectId?: string } => uuidSearch('projectId')(s),
  component: function CuringRoute() {
    const { projectId } = curingRoute.useSearch();
    return <CuringPage key={projectId ?? ''} projectId={projectId} />;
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
  // Pass 11, 2b.3: ?kind=works opens the trade works form.
  validateSearch: ((s: Record<string, unknown>) => ({ ...uuidSearch('leadId')(s), ...(s.kind === 'works' ? { kind: 'works' as const } : {}) })) as (s: Record<string, unknown>) => { leadId?: string; kind?: 'works' },
  component: function NewQuotationRoute() {
    const { leadId, kind } = newQuotationRoute.useSearch();
    return <NewQuotationPage key={(leadId ?? '') + (kind ?? '')} leadId={leadId} kind={kind} />;
  },
});
const quotationDetailRoute = detailRoute('/quotations/$id', '/quotations', QuotationDetailPage);
const agreementRoute = detailRoute('/quotations/$id/agreement', '/agreements', AgreementPage);
const quotationPrintRoute = detailRoute('/quotations/$id/print', '/quotations', QuotationPrintPage);
const bookingDetailRoute = detailRoute('/bookings/$id', '/bookings', BookingDetailPage);
/** Pass 11, 2.4: open to a supervisor too; the API checks project access and hides the money steps. */
const projectSetupRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$id/setup',
  component: function ProjectSetupRoute() {
    const { id } = projectSetupRoute.useParams();
    return <ProjectSetupPage key={id} id={id} />;
  },
});
const bookingPrintRoute = detailRoute('/bookings/$id/print', '/bookings', BookingPrintPage);
// Pass 10, 2.3: the client's final account on A4.
const finalAccountPrintRoute = detailRoute('/bookings/$id/final-account/print', '/bookings', FinalAccountPrintPage);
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
const ownSpendsRoute = createRoute({ getParentRoute: () => appRoute, path: '/site-cash/own-spends', beforeLoad: guardSection('/site-cash'), component: OwnSpendsPage });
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

// Pass 10, Group 2: the sales credit note.
const creditNoteDetailRoute = detailRoute('/credit-notes/$id', '/invoices', CreditNoteDetailPage);
// Pass 10, 2.4: TDS deducted from us by clients, checked against Form 168.
const clientTdsRoute = createRoute({ getParentRoute: () => appRoute, path: '/receivables/client-tds', beforeLoad: guardSection('/receivables'), component: ClientTdsPage });
// Pass 10, 2.5: work in progress at 31 March for a turnkey booking.
const wipRoute = detailRoute('/bookings/$id/wip', '/bookings', WipWorksheetPage);
// Pass 10, 2.6: the RERA account for a financial year, for the CA.
const reraYearRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$id/rera-year',
  beforeLoad: guardSection('/jv'),
  validateSearch: (s: Record<string, unknown>): { fy?: string } => (typeof s.fy === 'string' && /^\d{2}-\d{2}$/.test(s.fy) ? { fy: s.fy } : {}),
  component: function ReraYearRoute() {
    const { id } = reraYearRoute.useParams();
    const { fy } = reraYearRoute.useSearch();
    return <ReraYearPage key={id} id={id} fy={fy} />;
  },
});

// Pass 10, 3.1: stock as on a date.
const stockAsOnRoute = createRoute({ getParentRoute: () => appRoute, path: '/stock/as-on', beforeLoad: guardSection('/stock'), component: StockAsOnPage });
// Pass 10, 3.3: the contractor's final account, to print and sign (the office only).
const woFinalAccountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/work-orders/$id/final-account',
  beforeLoad: guardSection('/work-orders'),
  component: function WoFinalAccountRoute() {
    const { id } = woFinalAccountRoute.useParams();
    return <WoFinalAccountPrintPage key={id} id={id} />;
  },
});
// Pass 10, 3.7: the register of wages and attendance per labourer (the office only), and its print.
const labourRegisterRoute = createRoute({ getParentRoute: () => appRoute, path: '/labour/register', beforeLoad: guardOffice, component: LabourRegisterPage });
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const labourRegisterPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/labour/register/print',
  beforeLoad: guardOffice,
  validateSearch: (s: Record<string, unknown>): { from?: string; to?: string; projectId?: string } => ({
    ...(isDate(s.from) ? { from: s.from } : {}),
    ...(isDate(s.to) ? { to: s.to } : {}),
    ...(typeof s.projectId === 'string' && /^[0-9a-f-]{36}$/i.test(s.projectId) ? { projectId: s.projectId } : {}),
  }),
  component: function LabourRegisterPrintRoute() {
    const { from, to, projectId } = labourRegisterPrintRoute.useSearch();
    const today = todayIst();
    return <LabourRegisterPrint from={from ?? `${today.slice(0, 7)}-01`} to={to ?? today} {...(projectId ? { projectId } : {})} />;
  },
});

// Pass 10, 4.8: the project file, every record of a finished house.
const projectFileRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$id/file',
  beforeLoad: guardSection('/documents'),
  component: function ProjectFileRoute() {
    const { id } = projectFileRoute.useParams();
    return <ProjectFilePage key={id} id={id} />;
  },
});
// Pass 11, 1.1: the firm's one opening, and its own link (month close); there is one opening, so both show it.
const openingRoute = createRoute({ getParentRoute: () => appRoute, path: '/opening-balances', beforeLoad: guardSection('/opening-balances'), component: OpeningBalancesPage });
const openingDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/opening-balances/$id',
  beforeLoad: guardSection('/opening-balances'),
  component: OpeningBalancesPage,
});
// Pass 10, 4.6: the TDS certificates to give for a quarter.
const tdsCertificatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/escalations/tds-certificates',
  beforeLoad: guardSection('/escalations'),
  validateSearch: (s: Record<string, unknown>): { quarter?: string } => (typeof s.quarter === 'string' && /^\d{4}-Q[1-4]$/.test(s.quarter) ? { quarter: s.quarter } : {}),
  component: function TdsCertificatesRoute() {
    const { quarter } = tdsCertificatesRoute.useSearch();
    return <TdsCertificatesPage key={quarter ?? ''} {...(quarter ? { quarter } : {})} />;
  },
});

// Pass 12, 1.4 and 1.6: one job, a new client measurement from it, and one sheet.
const jobRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs/$id',
  beforeLoad: guardSection('/jobs'),
  component: function JobRoute() {
    const { id } = jobRoute.useParams();
    return <JobPage key={id} id={id} />;
  },
});

const jobMeasureRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs/$id/measure',
  beforeLoad: guardCreate('/jobs', 'mb.record'),
  component: function JobMeasureRoute() {
    const { id } = jobMeasureRoute.useParams();
    return <NewJobMeasurementPage key={id} bookingId={id} />;
  },
});

const jobMeasurementRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/job-measurements/$id',
  beforeLoad: guardSection('/jobs'),
  component: function JobMeasurementRoute() {
    const { id } = jobMeasurementRoute.useParams();
    return <JobMeasurementPage key={id} id={id} />;
  },
});

// Pass 12, 2.2: a running bill of a works booking, from its measurement.
const runningBillRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bookings/$id/running-bill',
  beforeLoad: guardCreate('/bookings', 'bills.create'),
  component: function RunningBillRoute() {
    const { id } = runningBillRoute.useParams();
    return <RunningBillPage key={id} bookingId={id} />;
  },
});
// Pass 12, 2.4: the final account by trade of a works booking, on A4.
const worksFinalAccountPrintRoute = detailRoute('/bookings/$id/works-final-account/print', '/bookings', WorksFinalAccountPrintPage);
// Pass 12, 3.6: the job's material list and its draft indent (office).
const materialListRoute = detailRoute('/bookings/$id/material-list', '/bookings', MaterialListPage);
// Pass 12, 3.9: material the client supplies, from the Job screen.
const clientMaterialRoute = detailRoute('/jobs/$id/client-material', '/jobs', ClientMaterialPage);
// Pass 12, 4.2: a work order from the job's lines (owner and manager: it shows our cost).
const woFromJobRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs/$id/work-order',
  beforeLoad: ({ context }: { context: { queryClient: QueryClient } }) => {
    const me = context.queryClient.getQueryData(meQuery.queryKey);
    if (me && me.role !== 'owner' && me.role !== 'manager') throw redirect({ to: '/' });
  },
  component: function WoFromJobRoute() {
    const { id } = woFromJobRoute.useParams();
    return <WoFromJobPage key={id} id={id} />;
  },
});
// Pass 12, 4.7: one job's money, by line and trade (owner, manager, accountant).
const jobMoneyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/jobs/$id/money',
  beforeLoad: ({ context }: { context: { queryClient: QueryClient } }) => {
    const me = context.queryClient.getQueryData(meQuery.queryKey);
    if (me && me.role !== 'owner' && me.role !== 'manager' && me.role !== 'accountant') throw redirect({ to: '/' });
  },
  component: function JobMoneyRoute() {
    const { id } = jobMoneyRoute.useParams();
    return <JobMoneyPage key={id} id={id} />;
  },
});
// Pass 12, 3.11: Hand over the job (a works booking's completion note) and its print.
const worksHandoverRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/bookings/$id/works-handover',
  beforeLoad: guardCreate('/handover', 'handover.manage'),
  component: function WorksHandoverRoute() {
    const { id } = worksHandoverRoute.useParams();
    return <WorksHandoverPage key={id} id={id} />;
  },
});
const worksNoteRoute = detailRoute('/handover/$id/works-note', '/handover', WorksNotePage);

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
    wordsRoute,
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
    curingRoute,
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
    jobRoute,
    jobMeasureRoute,
    jobMeasurementRoute,
    runningBillRoute,
    worksFinalAccountPrintRoute,
    materialListRoute,
    clientMaterialRoute,
    woFromJobRoute,
    jobMoneyRoute,
    worksHandoverRoute,
    worksNoteRoute,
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
    projectSetupRoute,
    bookingPrintRoute,
    finalAccountPrintRoute,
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
    ownSpendsRoute,
    stagePlanRoute,
    grnWithoutOrderRoute,
    poFromDeliveryRoute,
    reraQuarterPrintRoute,
    issueSlipRoute,
    creditNoteDetailRoute,
    clientTdsRoute,
    wipRoute,
    reraYearRoute,
    stockAsOnRoute,
    woFinalAccountRoute,
    labourRegisterRoute,
    labourRegisterPrintRoute,
    tdsCertificatesRoute,
    projectFileRoute,
    openingRoute,
    openingDetailRoute,
    newGangRoute,
    headcountRoute,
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
