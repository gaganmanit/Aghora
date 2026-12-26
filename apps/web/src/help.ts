import { can, type Permission, type Role } from '@aghora/shared';
import { navItemFor } from './nav';

/**
 * Pass 11, 4.12 (research AN3): one line of help on each screen and a word list, in one file.
 * `what` is at most two sentences; `before` and `after` name the step before and after; `next`
 * is the usual next step. Plain words, and nothing here is tax advice.
 */
export interface NextStep {
  label: string;
  to: string;
  /** A create page also needs this permission. */
  permission?: Permission;
}
export interface PageHelp {
  what: string;
  before?: string;
  after?: string;
  next?: NextStep;
}

export const PAGE_HELP: Record<string, PageHelp> = {
  // Overview.
  '/': {
    what: 'Your day at a glance: what is waiting for you and what changed. Open any line to act on it.',
    next: { label: 'Mark attendance', to: '/labour' },
  },
  '/approvals': {
    what: 'Documents waiting for you to check, approve or send back. Nothing reaches the books until it is approved.',
    before: 'Before: someone saved and submitted the document.',
    after: 'After: an approved document is posted and numbered.',
    next: { label: 'Reports', to: '/reports' },
  },
  '/analytics': {
    what: 'Trends across projects: sales, spend against budget and cash. Read-only.',
    next: { label: 'Reports', to: '/reports' },
  },
  '/documents': {
    what: 'Drawings, approvals and papers for each project, with versions. The site sees the latest drawing here.',
    after: 'After: open a drawing on site and the office sees that you have seen it.',
    next: { label: 'Daily reports', to: '/dpr' },
  },
  // Sales.
  '/leads': {
    what: 'People who asked about building with us, and where each one stands. Add a call or a visit as it happens.',
    after: 'After: a lead that is ready gets a quotation.',
    next: { label: 'Quotations', to: '/quotations' },
  },
  '/quotations': {
    what: 'Prices offered to a client, by rate card or trade by trade. Each one is approved before it is sent.',
    before: 'Before: the lead is recorded.',
    after: 'After: an accepted quotation becomes a booking.',
    next: { label: 'Bookings', to: '/bookings' },
  },
  '/agreements': {
    what: 'The construction agreement printed from an accepted quotation. Check the terms with the client before signing.',
    before: 'Before: the quotation is accepted.',
    after: 'After: the booking records the agreement date.',
    next: { label: 'Bookings', to: '/bookings' },
  },
  '/bookings': {
    what: 'Each client who has booked, with the project, the payment plan and what has been received.',
    before: 'Before: the quotation is accepted.',
    after: 'After: demands are raised by stage and receipts are recorded.',
    next: { label: 'Receivables', to: '/receivables' },
  },
  // Pass 12, 4.10: the trade works jobs, by status.
  '/works-jobs': {
    what: 'Each trade works job, by status: quoted, measured, billed and received, and what is to collect.',
    before: 'Before: a trade works quotation is accepted and converted.',
    after: 'After: the site measures, the office raises running bills and pays the labour.',
    next: { label: 'Receivables', to: '/receivables' },
  },
  '/units': {
    what: 'Flats, plots or shops in a development project, and which are free, held or sold.',
    next: { label: 'Bookings', to: '/bookings' },
  },
  '/receivables': {
    what: 'Money clients owe us, by how long it has been due. Send a reminder from here.',
    before: 'Before: a demand or invoice was raised.',
    after: 'After: the receipt voucher clears it.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  '/cheques': {
    what: 'Client cheques the office holds, and whether each is deposited, cleared or returned. A cheque counts as money only once it is deposited.',
    before: 'Before: the client handed over a cheque for a booking.',
    after: 'After: its receipt voucher is approved, and a returned cheque has its receipt reversed.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  '/channel-partners': {
    what: 'Brokers and agents who bring clients, with their papers and commission.',
    next: { label: 'Leads', to: '/leads' },
  },
  '/jv': {
    what: 'Joint development with landowners: the share agreed and each payment or unit handed over.',
    next: { label: 'Units', to: '/units' },
  },
  // Accounting.
  '/vouchers': {
    what: 'Payments, receipts, contra and journal entries. Each one is checked and approved before it reaches the books.',
    after: 'After: an approved voucher shows in the ledgers and reports.',
    next: { label: 'Reports', to: '/reports' },
  },
  '/bills': {
    what: 'Bills from vendors and contractors. A bill for an order is matched with the order and the delivery.',
    before: 'Before: the delivery is recorded.',
    after: 'After: the bill is approved and then paid by a payment voucher.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  '/invoices': {
    what: 'Tax invoices to clients, raised by stage or by work done.',
    before: 'Before: the stage is reached on site.',
    after: 'After: the client pays and a receipt voucher is recorded.',
    next: { label: 'Receivables', to: '/receivables' },
  },
  '/reports': {
    what: 'Ledgers, trial balance, profit and loss, and project costs, from approved entries only.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  // Compliance.
  '/gst': {
    what: 'GST on sales and purchases by month, and the match with what vendors filed. CA to confirm.',
    after: 'After: the return is filed on the portal and marked filed here.',
    next: { label: 'Escalations', to: '/escalations' },
  },
  '/bank-reco': {
    what: 'Match the bank statement with the vouchers in the books. What is left unmatched needs a look.',
    before: 'Before: the statement is uploaded.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  '/escalations': {
    what: 'Things running late, who is told and when, and the return due dates.',
    next: { label: 'Approvals', to: '/approvals' },
  },
  // Purchase.
  '/indents': {
    what: 'A request from site for material, with the date it is needed. The office turns it into a purchase order.',
    before: 'Before: check what is already in site stock.',
    after: 'After: the office orders it and the delivery is recorded at site.',
    next: { label: 'Deliveries', to: '/deliveries' },
  },
  '/purchase-orders': {
    what: 'Orders placed with vendors, with rates and quantities. Large orders need the owner’s approval.',
    before: 'Before: the site raised an indent.',
    after: 'After: the delivery is recorded.',
    next: { label: 'Deliveries', to: '/deliveries' },
  },
  '/deliveries': {
    what: 'Material received at site, counted against the order. Add a photo of the challan.',
    before: 'Before: the office ordered it.',
    after: 'After: the material is in site stock and the bill can be entered.',
    next: { label: 'Site stock', to: '/stock' },
  },
  '/vendors': {
    what: 'Suppliers, with GSTIN, bank details and what each one has supplied.',
    next: { label: 'Purchase orders', to: '/purchase-orders' },
  },
  '/items': {
    what: 'The materials we buy, with unit and GST rate. Add an item once and use it everywhere.',
    next: { label: 'Indents', to: '/indents' },
  },
  // Stores.
  '/stock': {
    what: 'Material at each site: received, issued to work and left. Issue material from here.',
    before: 'Before: the delivery is recorded.',
    after: 'After: an issue slip records material given to work.',
    next: { label: 'Indents', to: '/indents' },
  },
  '/stock-control': {
    what: 'Wastage, stock counts and transfers between sites.',
    next: { label: 'Site stock', to: '/stock' },
  },
  '/assets': {
    what: 'Tools and machines at each site, who has them and when they were last checked.',
    next: { label: 'Site stock', to: '/stock' },
  },
  // Contracts.
  '/contractors': {
    what: 'Contractors, with their work orders, bills and what is held back.',
    next: { label: 'Work orders', to: '/work-orders' },
  },
  '/work-orders': {
    what: 'The work given to a contractor, with items and rates. Work is measured against it.',
    after: 'After: the work done is measured in the measurement book.',
    next: { label: 'Measurements', to: '/measurements' },
  },
  '/measurements': {
    what: 'The measurement book: work done, measured length by breadth by height. The office bills from it.',
    before: 'Before: the work order is issued.',
    after: 'After: the office makes the RA bill.',
    next: { label: 'Daily reports', to: '/dpr' },
  },
  '/ra-bills': {
    what: 'Running bills for contractors, from the measurements, less retention and recoveries.',
    before: 'Before: the work is measured.',
    after: 'After: the bill is approved and paid.',
    next: { label: 'Vouchers', to: '/vouchers' },
  },
  // Site.
  '/dpr': {
    what: 'The daily report from site: work done, labour, material and photos. Send one each day.',
    before: 'Before: attendance is marked.',
    after: 'After: the office reads it the same day.',
    next: { label: 'Write today’s report', to: '/dpr/new', permission: 'dpr.create' },
  },
  '/labour': {
    what: 'Attendance of the labour at site, gangs and wage sheets. Mark attendance at the site each morning.',
    after: 'After: the wage sheet is made from the attendance.',
    next: { label: 'Daily reports', to: '/dpr' },
  },
  '/site-cash': {
    what: 'Cash given to site and what was spent from it, with a photo of each bill.',
    before: 'Before: the office gives the site float.',
    after: 'After: the office checks each spend.',
    next: { label: 'Record a cash spend', to: '/site-cash/new', permission: 'site_cash.record' },
  },
  // Pass 12, 1.6: trade works jobs.
  '/jobs': {
    what: 'Each trade works job: its lines, how much is measured, and the places named. No rates or amounts.',
    before: 'Before: the office books the quotation.',
    after: 'After: a measurement sheet is verified and the client signs it.',
    next: { label: 'Daily reports', to: '/dpr' },
  },
  // Quality.
  '/quality': {
    what: 'Checks at each stage of building, in the order they are built. A failed check holds the stage bill.',
    after: 'After: a failed point becomes a snag to fix.',
    next: { label: 'Snags', to: '/snags' },
  },
  '/snags': {
    what: 'Defects to fix before handover, by place on the site, with photos before and after.',
    before: 'Before: an inspection found it, or someone saw it.',
    after: 'After: the fix is checked and the snag is closed.',
    next: { label: 'Inspections', to: '/quality' },
  },
  '/handover': {
    what: 'Handing the home to the client, then the defect liability period and its complaints.',
    before: 'Before: the snags are closed.',
    next: { label: 'Snags', to: '/snags' },
  },
  // Setup.
  '/masters': {
    what: 'Projects, parties and ledgers: the lists everything else picks from.',
    next: { label: 'Settings', to: '/settings' },
  },
  '/rate-card': {
    what: 'Our rates per square foot for each tier, used in rate card quotations.',
    next: { label: 'Quotations', to: '/quotations' },
  },
  '/users': {
    what: 'Staff who can sign in, their role and their sites. Add a supervisor with his site.',
    next: { label: 'Settings', to: '/settings' },
  },
  '/settings': {
    what: 'Company details, tax rates, limits and other settings. Tax settings: CA to confirm.',
    next: { label: 'Users', to: '/users' },
  },
  '/opening-balances': {
    what: 'What every account held on the day the books start in this system. Approved once, as one entry.',
    after: 'After: the reports start from these balances.',
    next: { label: 'Reports', to: '/reports' },
  },
  '/trade-rates': {
    what: 'Our cost and selling rate for each trade, such as brickwork or painting. Quotations by trade start from these.',
    after: 'After: a trade-wise quotation picks its rates from here.',
    next: { label: 'Quotations', to: '/quotations' },
  },
  '/audit': {
    what: 'Who changed what, and when. Passwords are hidden and bank numbers show their last four digits.',
    next: { label: 'Approvals', to: '/approvals' },
  },
};

/** The help for a screen: its section's entry ("/vouchers/123" → Vouchers). */
export function helpFor(pathname: string): PageHelp | undefined {
  const item = navItemFor(pathname);
  return item ? PAGE_HELP[item.path] : undefined;
}

/** Whether the role may open a next step (its section, and the create permission if any). */
export function mayOpen(role: Role, next: NextStep): boolean {
  const section = next.to === '/' ? true : (navItemFor(next.to)?.allowed(role) ?? false);
  return section && (!next.permission || can(role, next.permission));
}

export interface Word {
  word: string;
  meaning: string;
}

/** The word list at /help/words. Plain meanings; nothing here is tax advice. */
export const WORDS: Word[] = [
  { word: 'Indent', meaning: 'A request from site for material, with the quantity and the date it is needed. The office orders from it.' },
  { word: 'Delivery (GRN)', meaning: 'The record that material reached the site, counted and checked. GRN stands for goods received note.' },
  { word: 'Measurement book (MB)', meaning: 'The record of work done by a contractor, measured on site. The running bill is made from it.' },
  { word: 'RA bill', meaning: 'A running account bill: a part payment to a contractor for the work measured so far.' },
  { word: 'Site imprest', meaning: 'Cash the office gives to a site for small spends. The site shows a bill for each spend.' },
  { word: 'Kharchi', meaning: 'Money paid to a worker during the week for food and daily needs. It is taken off the wages later.' },
  { word: 'Retention', meaning: 'Part of a contractor’s bill held back until the defect liability period ends.' },
  { word: 'Daily report (DPR)', meaning: 'The report from site each day: work done, labour, material and photos.' },
  { word: 'TDS', meaning: 'Tax deducted at source: part of a payment that the payer keeps back and deposits with the government. The CA confirms the rates.' },
  { word: 'Input tax credit', meaning: 'GST paid on purchases that may be set off against GST on sales. The CA confirms what can be claimed.' },
  { word: 'Work order', meaning: 'The work given to a contractor in writing, with the items, quantities and rates.' },
  { word: 'Civil labour contract', meaning: 'A contract where a contractor supplies the labour for civil work and we supply the material.' },
  { word: 'Contra voucher', meaning: 'An entry for money moved between our own cash and bank accounts, such as cash deposited in the bank.' },
  { word: 'Opening balances', meaning: 'What each account held on the day the books start in this system, entered once.' },
  { word: 'Defect liability period (DLP)', meaning: 'The time after handover when we fix defects the client reports, at our cost.' },
  { word: 'Snag', meaning: 'A defect found before handover that has to be fixed and checked.' },
  { word: 'Site float', meaning: 'The cash a site holds from the imprest at any time, given by the office.' },
];
