import type {
  ActivityKind,
  GstScheme,
  UnitKind,
  AgingBucket,
  BookingReceiptKind,
  BookingStage,
  CommissionStatus,
  DocStatus,
  ExtraStatus,
  FollowUpStatus,
  LeadSource,
  LeadStage,
  LostReason,
  MeasureRow,
  PaymentStage,
  QuoteOutcome,
  QuoteTier,
  QuotationKind,
  Role,
  SalePath,
  SignedAgreementEvidence, WithdrawnSignedAgreement,
  Trade,
  TradeUnit,
  UnitStatus,
} from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export const LEADS_PATH = '/leads';
export const AGREEMENTS_PATH: string = '/agreements';
export const QUOTATIONS_PATH: string = '/quotations';
export const BOOKINGS_PATH = '/bookings';
export const UNITS_PATH = '/units';
export const PARTNERS_PATH = '/channel-partners';
export const RECEIVABLES_PATH = '/receivables';
export const RATE_CARD_PATH: string = '/rate-card';

// --- query keys --------------------------------------------------------------------------------
export const LEADS_KEY = ['sales', 'leads'] as const;
export const leadKey = (id: string) => ['sales', 'lead', id] as const;
export const FOLLOW_UPS_KEY = ['sales', 'follow-ups'] as const;
export const QUOTES_KEY = ['docs', 'quotation'] as const;
export const quoteKey = (id: string) => ['doc', 'quotation', id] as const;
/** The print copy: never carries our cost or margin (Pass 7, 2.2). */
export const quotePrintKey = (id: string) => ['doc', 'quotation', id, 'print'] as const;
export const quotePrintPath = (id: string) => `/api/quotations/${id}?print=1`;
export const TIERS_KEY = ['sales', 'tiers'] as const;
export const BOOKINGS_KEY = ['sales', 'bookings'] as const;
export const bookingKey = (id: string) => ['sales', 'booking', id] as const;
export const UNITS_KEY = ['sales', 'units'] as const;
export const PARTNERS_KEY = ['sales', 'partners'] as const;
export const partnerKey = (id: string) => ['sales', 'partner', id] as const;
export const COMMISSIONS_KEY = ['sales', 'commissions'] as const;
export const SUMMARY_KEY = ['sales', 'summary'] as const;
export const RECEIVABLES_KEY = ['sales', 'receivables'] as const;

/** Every sales query: invalidate after anything that moves money or stages. */
export const SALES_ROOT = ['sales'] as const;

// --- API shapes --------------------------------------------------------------------------------
export interface Person {
  id: string;
  name: string;
  role: Role;
}

export interface LeadRow {
  id: string;
  leadNo: string;
  name: string;
  phone: string;
  email: string | null;
  location: string | null;
  source: LeadSource;
  channelPartnerId: string | null;
  channelPartnerName: string | null;
  /** Pass 13, 2.6: the client who sent a referral lead. */
  referredByPartyId?: string | null;
  referredByName?: string | null;
  path: SalePath;
  plotAreaSqft: string | null;
  plotDimensions: string | null;
  budgetPaise: number | null;
  tierInterest: QuoteTier | null;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  stage: LeadStage;
  stageChangedAt: string;
  lostReason: string | null;
  /** Pass 8, 2.2: the reason from the list; null on older leads. */
  lostReasonCode?: LostReason | null;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  nextFollowUp: string | null;
  openFollowUps: number;
  lastActivityAt: string | null;
  quoteCount: number;
}

export interface FollowUp {
  id: string;
  leadId: string;
  leadNo: string;
  leadName: string;
  phone: string;
  stage: LeadStage;
  dueDate: string;
  purpose: string;
  assignedTo: string | null;
  assignedName: string | null;
  status: FollowUpStatus;
  outcome: string | null;
  doneAt: string | null;
  overdue: boolean;
}

export interface Activity {
  id: string;
  kind: ActivityKind;
  body: string;
  refType: string | null;
  refId: string | null;
  at: string;
  byName: string | null;
}

export type TierTotals = Record<QuoteTier, number>;

export interface LeadDetail extends LeadRow {
  followUps: FollowUp[];
  activities: Activity[];
  quotations: {
    id: string;
    docNo: string | null;
    version: number;
    status: DocStatus;
    outcome: QuoteOutcome | null;
    acceptedTier: QuoteTier | null;
    quoteDate: string;
    validUntil: string;
    sentAt: string | null;
    builtUpSqft: string;
    tiers: TierTotals;
    /** Pass 11, 2b.8: absent from older servers, read as turnkey. */
    kind?: QuotationKind;
    worksTotalPaise?: number | null;
  }[];
  bookings: { id: string; bookingNo: string; stage: BookingStage; kind: SalePath; agreementValuePaise: number; bookingDate: string }[];
  /** Pass 9, 2.2: photos and files from the site visit. */
  attachments?: Attachment[];
}

export interface SpecRow {
  label: string;
  value: string;
}

export interface RateTier {
  tier: QuoteTier;
  label: string;
  tagline: string | null;
  ratePaise: number;
  /** Owners and managers only: our cost per sq ft, never printed (Pass 7, 2.2). */
  costRatePaise?: number | null;
  specs: SpecRow[];
  updatedBy: string | null;
  updatedAt: string;
  /** Pass 11, 2.2: the owner checked this tier's rate and wording (null: not yet). */
  checkedBy?: string | null;
  checkedAt?: string | null;
}

export interface QuoteRow {
  id: string;
  docNo: string | null;
  version: number;
  status: DocStatus;
  outcome: QuoteOutcome | null;
  acceptedTier: QuoteTier | null;
  leadId: string;
  leadNo: string;
  leadName: string;
  location: string | null;
  quoteDate: string;
  validUntil: string;
  builtUpSqft: string;
  discountBps: number;
  sentAt: string | null;
  createdBy: string;
  createdAt: string;
  latest: boolean;
  tiers: TierTotals;
  /** Pass 11, 2b.8: absent from older servers, read as turnkey. */
  kind?: QuotationKind;
  worksTotalPaise?: number | null;
}

export interface QuoteTierLine {
  tier: QuoteTier;
  label: string;
  tagline: string | null;
  listRatePaise: number;
  ratePaise: number;
  /** Owners and managers only, never on the print copy (Pass 7, 2.2). */
  costRatePaise?: number | null;
  marginBps?: number | null;
  specs: SpecRow[];
  constructionPaise: number;
  extrasPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
}

export interface QuoteExtra {
  /** Pass 11, 2b.5: the line of the trade rate list it comes from; our cost reaches the owner and the manager only. */
  tradeRateId?: string | null;
  costRatePaise?: number | null;
  marginBps?: number | null;
  description: string;
  qty: string;
  unit: string;
  ratePaise: number;
  amountPaise: number;
}

/** Pass 11, 2b.3: a line of a works quotation. Our cost comes only to the owner and the manager (2b.4). */
export interface QuoteLine {
  lineNo: number;
  tradeRateId: string | null;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  qty: string;
  ratePaise: number;
  /** The list's selling rate when the line was priced; null on a typed line. */
  listRatePaise: number | null;
  sac: string | null;
  gstBps: number | null;
  amountPaise: number;
  costRatePaise?: number | null;
  marginBps?: number | null;
  /** Pass 12, 1.2: the rows behind the quantity (the office's screen; not on the print). */
  measures?: MeasureRow[];
  /** 1.3: what the list says now, when it differs from the rate this line was priced at; null otherwise. */
  listNow?: { sellRatePaise: number | null; active: boolean } | null;
  /** Pass 13, 2.1: the line's id (to name an option taken at booking). */
  id?: string;
  /** Pass 13, 2.1: offered, not in the total unless the client takes it at booking. */
  optional?: boolean;
}

export interface WorksTotals {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  /** Pass 13, 2.1: the optional lines before GST, never in the total (only when there are some). */
  optionalPaise?: number;
}

/** Pass 11, 2b.3: a works quotation, with its totals. */
export const isWorksQuote = (q: Pick<QuoteDetail, 'kind' | 'works'>): q is Pick<QuoteDetail, 'kind'> & { works: WorksTotals } => q.kind === 'works' && !!q.works;

export interface QuotationDocumentContacts {
  client: { name: string; phone: string; email: string | null; location: string | null };
  company: { companyName: string; companyAddress: string; companyGstin: string | null };
}

export interface QuoteDetail extends DocCreator {
  /** Approved version contacts. Earlier quotations and drafts have no saved contacts. */
  documentContacts?: QuotationDocumentContacts | null;
  /** Pass 11, 2.1: what Settings > Company lacks while the quotation is in approval (none once approved). */
  companyMissing?: Array<'COMPANY_ADDRESS_MISSING' | 'COMPANY_GSTIN_MISSING'>;
  /** Pass 11, 2.1: the approver confirmed it goes out adding GST without the firm's GSTIN. */
  gstinMissingOkBy?: string | null;
  gstinMissingOkAt?: string | null;
  updatedAt?: string;
  id: string;
  docNo: string | null;
  version: number;
  parentId: string | null;
  leadId: string;
  quoteDate: string;
  validUntil: string;
  plotAreaSqft: string | null;
  plotDimensions: string | null;
  facing: string | null;
  siteLocation: string | null;
  builtUpSqft: string;
  gstBps: number;
  discountBps: number;
  terms: string | null;
  notes: string | null;
  status: DocStatus;
  sentAt: string | null;
  outcome: QuoteOutcome | null;
  acceptedTier: QuoteTier | null;
  outcomeAt: string | null;
  outcomeNote: string | null;
  /** Pass 8, 2.2: why the client declined, from the list; null on older quotations. */
  declineReasonCode?: LostReason | null;
  createdAt: string;
  lead: { id: string; leadNo: string; name: string; phone: string; email: string | null; location: string | null; stage: LeadStage; channelPartnerId: string | null };
  floors: { name: string; areaSqft: string }[];
  tiers: QuoteTierLine[];
  extras: QuoteExtra[];
  stages: PaymentStage[];
  /** Pass 11, 2b.3: whole house in three tiers, or trade works in priced lines. Absent reads as turnkey. */
  kind?: QuotationKind;
  lines?: QuoteLine[];
  works?: WorksTotals | null;
  versions: { id: string; version: number; status: DocStatus; outcome: QuoteOutcome | null; quoteDate: string; createdAt: string; sentAt?: string | null; validUntil?: string }[];
  superseded: boolean;
  newerVersionId: string | null;
  booking: { id: string; bookingNo: string; stage: BookingStage } | null;
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface UnitRow {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  unitNo: string;
  unitType: string;
  block: string | null;
  floor: string | null;
  areaSqft: string;
  carpetAreaSqft: string | null;
  ratePaise: number;
  otherChargesPaise: number;
  facing: string | null;
  notes: string | null;
  status: UnitStatus;
  /** Pass 7, 2.7: 'landowner' units are kept for the landowners and never sold. */
  share?: 'sale' | 'landowner';
  landownerNote?: string | null;
  bookingId: string | null;
  bookingNo: string | null;
  holdUntil: string | null;
  buyerName: string | null;
  agreementValuePaise: number | null;
  listPricePaise: number;
  /** Pass 13, 2.7: flat, house, plot or shop; a plot's sides, road and khasra number. */
  kind?: UnitKind;
  plotLengthFt?: string | null;
  plotBreadthFt?: string | null;
  roadWidthFt?: string | null;
  corner?: boolean;
  khasraNo?: string | null;
}

export interface BookingRow {
  id: string;
  bookingNo: string;
  kind: SalePath;
  stage: BookingStage;
  projectId: string;
  projectCode: string;
  projectName: string;
  unitId: string | null;
  unitNo: string | null;
  unitType: string | null;
  tier: QuoteTier | null;
  clientPartyId: string;
  clientName: string;
  clientPhone: string | null;
  channelPartnerName: string | null;
  bookingDate: string;
  holdUntil: string | null;
  agreementDate: string | null;
  agreementValuePaise: number;
  gstBps: number;
  registeredOn: string | null;
  demandedPaise: number;
  receivedPaise: number;
  /** Pass 10, 2.1: the revised completion date, or else the agreement's. */
  watchedCompletionOn?: string | null;
  /** Review M-12: the kind of the quotation it was booked on ('works' for trade works). */
  quotationKind?: QuotationKind | null;
  /** Pass 12, 4.8: a trade works booking. */
  works?: boolean;
  createdAt: string;
}

/** Pass 10, 2.1: the booking's promised (agreement), revised and actual dates. */
export interface BookingDates {
  agreementNo: string | null;
  agreementRevision: number;
  agreementStartOn: string | null;
  agreementCompletionOn: string | null;
  revisedCompletionOn: string | null;
  revisedNote: string | null;
  watchedCompletionOn: string | null;
  actualStartOn: string | null;
  actualCompletionOn: string | null;
}

/** Pass 11, 2.3: a stage demanded before the ERP, from a row of the opening's client stages section. */
export interface BeforeErpStage {
  docNo: string;
  date: string;
  demandedPaise: number;
  receivedPaise: number;
  /** The opening's number once posted. */
  openingNo: string | null;
  posted: boolean;
}

/** Pass 11, 2.3: money received before the ERP with no demand (a token). */
export interface BeforeErpAdvance {
  kind: 'advance';
  docNo: string;
  date: string;
  receivedPaise: number;
  openingNo: string | null;
  posted: boolean;
}

export interface BookingStageRow {
  id: string;
  lineNo: number;
  name: string;
  bps: number;
  amountPaise: number;
  gstPaise: number;
  dueDate: string | null;
  demandedAt: string | null;
  invoiceId: string | null;
  invoiceNo: string | null;
  invoiceStatus: DocStatus | null;
  invoiceDate: string | null;
  invoiceTotalPaise: number | null;
  state: 'pending' | 'demanded' | 'invoiced' | 'before_erp';
  /** Pass 11, 2.3: demanded before the ERP (its old number and date); counted once the opening posts. */
  beforeErp?: BeforeErpStage | null;
  /** When the site recorded the stage as done (Pass 7, 2.5); left out by older servers. */
  siteDone?: { source: 'milestone' | 'inspection'; date: string } | null;
  /** Pass 9, 2.3: the site milestones that finish this stage; null: matched by name. */
  siteMilestones?: string[] | null;
}

/** Pass 9, 2.3: a stage done on site with no live demand. */
export interface ReadyToDemandRow {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientPartyId: string;
  clientName: string;
  stageId: string;
  lineNo: number;
  stageName: string;
  amountPaise: number;
  gstPaise: number;
  siteDoneOn: string;
  siteMilestones: string[] | null;
}

/** Pass 8, 2.1: extra work the client asked for after the agreement. */
export interface BookingExtra {
  id: string;
  bookingId: string;
  extraNo: number;
  description: string;
  /** Before GST. */
  amountPaise: number;
  status: ExtraStatus;
  agreedNote: string | null;
  agreedBy: string | null;
  agreedAt: string | null;
  agreedDocumentId: string | null;
  agreedDocumentTitle: string | null;
  withdrawnReason: string | null;
  demandedAt: string | null;
  dueDate?: string | null;
  invoiceId: string | null;
  invoiceNo: string | null;
  invoiceStatus: DocStatus | null;
  invoiceTotalPaise: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Pass 10, 2.2: a credit the client earns for work left out or downgraded, and how it stands. */
export interface BookingCredit {
  id: string;
  bookingId: string;
  creditNo: number;
  description: string;
  /** Before GST. */
  amountPaise: number;
  status: ExtraStatus;
  /** waiting: agreed, to come off the last demand; on_demand: taken off it; credit_note: given by a credit note. */
  state: 'proposed' | 'withdrawn' | 'waiting' | 'on_demand' | 'credit_note';
  agreedDocumentId: string | null;
  agreedDocumentTitle: string | null;
  agreedBy: string | null;
  agreedAt: string | null;
  stageId: string | null;
  stageName: string | null;
  stageInvoiceStatus: DocStatus | null;
  creditNoteId: string | null;
  creditNoteNo: string | null;
  creditNoteStatus: DocStatus | null;
  creditNoteTotalPaise: number | null;
  withdrawnReason: string | null;
  createdAt: string;
  /** Review M-5: agreed and waiting after the last demand (its credit note was cancelled): its note can be made again. */
  noteAgain?: boolean;
  /**
   * Pass 13 T-2: a signed works final account counts this credit (agreed before it was signed), so took
   * it off already. False for a credit agreed after signing, which its own credit note gives.
   */
  countedBySignedAccount?: boolean;
}

export interface BookingReceipt {
  id: string;
  kind: BookingReceiptKind;
  amountPaise: number;
  /** Pass 8, 2.3: the cheque or UTR number on the receipt voucher. */
  instrumentRef?: string | null;
  tdsPaise?: number;
  tdsSection?: '194-IA' | '194C' | null;
  voucherId: string;
  voucherNo: string | null;
  voucherStatus: DocStatus;
  voucherType: string;
  date: string;
  narration: string;
  createdAt: string;
}

export interface Commission {
  id: string;
  bookingId: string;
  bookingNo: string;
  bookingStage: BookingStage;
  projectId?: string;
  projectCode: string;
  unitNo: string | null;
  clientName: string;
  channelPartnerId?: string;
  partnerName?: string;
  partnerKyc?: DocStatus;
  basePaise: number;
  bps: number;
  amountPaise: number;
  tdsBps?: number;
  tdsPaise: number;
  netPaise: number;
  status: CommissionStatus;
  entryNo: string | null;
  journalEntryId?: string | null;
  approvedAt: string | null;
  voucherId: string | null;
  voucherNo?: string | null;
  voucherStatus?: DocStatus | null;
  cancelledVoucherId?: string | null;
  createdAt: string;
}

export interface BookingDetail {
  id: string;
  bookingNo: string;
  kind: SalePath;
  projectId: string;
  unitId: string | null;
  clientPartyId: string;
  leadId: string | null;
  quotationId: string | null;
  tier: QuoteTier | null;
  channelPartnerId: string | null;
  stage: BookingStage;
  bookingDate: string;
  holdUntil: string | null;
  agreementDate: string | null;
  agreementRevision?: number;
  signedAgreement?: SignedAgreementEvidence | null;
  /** Wrong uploads an owner withdrew; kept on record, no longer the signed copy. */
  withdrawnSignedAgreements?: WithdrawnSignedAgreement[];
  agreementValuePaise: number;
  gstBps: number;
  /** Pass 13, 2.7: the GST rate on an agreed extra (a land-sale project's development charges have their own). */
  extraGstBps?: number;
  /** Pass 13, 2.8: the buyer's money for stamp duty and registry, outside the price. */
  buyersMoney?: { chargesPaise: number; receivedPaise: number; paidOutPaise: number; heldPaise: number; owedPaise: number };
  tokenAmountPaise: number | null;
  registeredOn: string | null;
  notes: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  client: { id: string; name: string; phone: string | null; address: string | null; gstin: string | null; pan: string | null; stateCode: string | null };
  project: { id: string; code: string; name: string; type: string; siteAddress: string; stateCode: string; reraAccountId?: string | null; gstScheme?: GstScheme | null };
  unit: (Omit<UnitRow, 'projectCode' | 'projectName' | 'bookingNo' | 'holdUntil' | 'buyerName' | 'agreementValuePaise'>) | null;
  lead: { id: string; leadNo: string; name: string } | null;
  /** Pass 9, 2.2: the lead's site-visit photos (read through the lead). */
  leadAttachments?: Attachment[];
  /** Pass 11, 2b.6: `kind` says whether it was a trade works quotation. */
  quotation: { id: string; docNo: string | null; version: number; builtUpSqft: string; kind?: QuotationKind } | null;
  channelPartner: { id: string; name: string; firmName: string | null; phone: string } | null;
  stages: BookingStageRow[];
  /** Pass 8, 2.1; left out by older servers. */
  extras?: BookingExtra[];
  extrasAgreedPaise?: number;
  /** Pass 10, 2.1; left out by older servers. */
  dates?: BookingDates;
  /** Pass 10, 2.2; left out by older servers. */
  credits?: BookingCredit[];
  receipts: BookingReceipt[];
  /** Pass 11, 2.3: money received before the ERP with no demand; left out by older servers. */
  beforeErp?: BeforeErpAdvance[];
  commission: (Omit<Commission, 'bookingNo' | 'bookingStage' | 'projectCode' | 'unitNo' | 'clientName'> & { tdsBps: number }) | null;
  /** COMMISSION_ALREADY_PAID: the partner was paid, then the last signed copy was withdrawn. */
  warnings?: Array<'COMMISSION_ALREADY_PAID'>;
  /** Set by a withdrawal that left another signed copy on record. */
  notice?: string;
  money: {
    agreementValuePaise: number;
    gstPaise: number;
    contractTotalPaise: number;
    demandedPaise: number;
    receivedPaise: number;
    advanceHeldPaise: number;
    adjustedPaise: number;
    outstandingPaise: number;
    collectedPaise: number;
    /** Pass 10, 2.2: agreed credits (before GST), those still waiting, and posted credit notes (with GST). */
    creditsAgreedPaise?: number;
    creditsWaitingPaise?: number;
    creditedPaise?: number;
  };
}

export interface PartnerRow {
  id: string;
  name: string;
  firmName: string | null;
  phone: string;
  email: string | null;
  reraNo: string | null;
  commissionBps: number | null;
  active: boolean;
  status: DocStatus;
  kycVerifiedAt: string | null;
  leadCount: number;
  bookingCount: number;
  accruedPaise: number;
  eligiblePaise: number;
  payablePaise: number;
  paidPaise: number;
}

export interface PartnerBank {
  accountName?: string | null;
  accountNo?: string | null;
  ifsc?: string | null;
  bankName?: string | null;
}

export interface PartnerDetail extends Omit<PartnerRow, 'leadCount' | 'bookingCount' | 'accruedPaise' | 'eligiblePaise' | 'payablePaise' | 'paidPaise'> {
  pan: string | null;
  gstin: string | null;
  address: string | null;
  bank: PartnerBank | null;
  kycVerifiedByName: string | null;
  defaultCommissionBps: number;
  createdBy: string;
  createdAt: string;
  leads: { id: string; leadNo: string; name: string; stage: LeadStage; createdAt: string }[];
  commissions: Commission[];
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface AgingRow extends Record<AgingBucket, number> {
  partyId: string;
  name: string;
  phone: string | null;
  totalPaise: number;
  unappliedPaise: number;
  oldestDate: string | null;
  advancePaise: number;
  bookingNos: string[];
  /** Pass 8, 2.4: the client's oldest booking with an overdue demand; left out by older servers. */
  remindBookingId?: string | null;
}

export interface Receivables {
  asOf: string;
  clients: AgingRow[];
  totals: Record<AgingBucket, number> & { totalPaise: number; unappliedPaise: number; advancePaise: number };
}

export interface SalesSummary {
  asOf: string;
  leads: { byStage: Record<LeadStage, number>; open: number; total: number };
  followUps: { overdue: number; dueToday: number };
  quotes: { awaitingApproval: number; sentOpen: number; sentOpenValuePaise: number; won: number; wonValuePaise: number; quotesExpiringIn7Days?: number };
  conversionBps: number | null;
  /** Pass 8, 2.2: lost leads and declined quotations, last 90 days, by reason; left out by older servers. */
  lostByReason?: Partial<Record<LostReason | 'not_given', number>>;
  bookings: { thisMonth: number; thisMonthValuePaise: number; preBookings: number; expiredHolds: number };
  units: Record<UnitStatus, number>;
  receivables: Receivables['totals'];
  commission: { accruedPaise: number; eligiblePaise: number; payablePaise: number; paidPaise: number };
}

/** The same quotation must qualify when opening a booking and when retrying it. */
export function bookingBlockReason(q: QuoteDetail): string | null {
  if (q.booking && q.booking.stage !== 'cancelled') return 'This quotation already has a booking.';
  if (q.status === 'cancelled') return 'This quotation was withdrawn.';
  if (q.superseded) return 'A newer quotation replaced this version.';
  if (q.lead.stage === 'lost') return 'This lead was marked lost.';
  // Pass 11, 2b.6: a works quotation is accepted whole, with no tier.
  if (q.status !== 'posted' || q.outcome !== 'accepted' || (!q.acceptedTier && q.kind !== 'works')) return 'An approved quotation and an accepted package are required.';
  return null;
}

/** How a quotation reads to people: its workflow status, then what happened once approved. */
export type QuoteDisplayStatus = 'draft' | 'submitted' | 'approved' | 'sent' | 'accepted' | 'declined' | 'superseded' | 'expired' | 'cancelled' | 'rejected';

export function quoteDisplayStatus(q: Pick<QuoteRow, 'status' | 'outcome' | 'sentAt' | 'validUntil'>, today: string): QuoteDisplayStatus {
  if (q.status === 'cancelled') return 'cancelled';
  if (q.status !== 'posted') return q.status === 'verified' ? 'submitted' : (q.status as 'draft' | 'submitted');
  if (q.outcome) return q.outcome;
  if (q.validUntil < today) return 'expired';
  return q.sentAt ? 'sent' : 'approved';
}

/** "1,850.5 sq ft" from a "1850.500" area. */
export const sqft = (area: string | number | null | undefined) =>
  area == null || area === '' ? '—' : `${Number(area).toLocaleString('en-IN', { maximumFractionDigits: 3 })} sq ft`;

/** "₹1,550" per sq ft from paise. */
export const perSqft = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}/sq ft`;

/** ₹ in lakh or crore, for compact KPIs: 35320650 paise → "₹3.53 L". */
export function compactINR(paise: number): string {
  const rupees = paise / 100;
  if (Math.abs(rupees) >= 1e7) return `₹${(rupees / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  if (Math.abs(rupees) >= 1e5) return `₹${(rupees / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`;
  return `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

/** Pass 9, 2.5: GET /api/bookings/:id/choices, one row per client choice. */
export interface BookingChoice {
  id: string;
  bookingId: string;
  lineNo: number;
  name: string;
  spec: string | null;
  neededBy: string | null;
  allowanceRatePaise: number | null;
  allowanceUnit: string | null;
  qty: string | null;
  status: 'open' | 'chosen' | 'withdrawn';
  choice: string | null;
  chosenRatePaise: number | null;
  replyDocumentId: string | null;
  replyDocumentTitle: string | null;
  extraId: string | null;
  extraNo: number | null;
  extraStatus: ExtraStatus | null;
  chosenAt: string | null;
  /** (chosen − allowance) × quantity before GST once chosen; 0 within the allowance; null when not known. */
  upgradePaise: number | null;
}

export const bookingChoicesKey = (bookingId: string) => [...bookingKey(bookingId), 'choices'] as const;
