/**
 * Plain-English messages for the "someone else changed this" and "we could not check what
 * was saved" situations, in one place so the API and every screen use the same words.
 *
 * Each message says what happened and what to do next, in words a site supervisor uses.
 * Keep engineering terms out (operator, revision, session, request, identity, retained,
 * visible, context): `messages.test.ts` rejects them.
 */

export const RECOVERY = {
  /** Another person (or another tab) saved this record after this screen opened it. */
  changed: (thing: string) =>
    `Someone else changed this ${thing} while you had it open. Your entries are still here. Look at the latest ${thing}, then save again.`,
  /** The screen was opened by one login and the phone or computer is now signed in as another. */
  otherLogin: (thing: string) =>
    `This ${thing} was opened by a different login on this phone or computer. Sign in again as that person to finish it, or reload the page and start again.`,
  /** The person's site access or role changed while the screen was open. */
  accessChanged: (thing: string) =>
    `Your site access or role changed while this ${thing} was open. Ask the office to check your access, then reload the page.`,
  /** The same save was already received once, with different details. */
  savedDifferently: (thing: string) =>
    `This ${thing} was already saved once with different details. Open the saved ${thing} and check it before you enter it again.`,
  /** The app could not reach the server to check what is saved. */
  notChecked: (thing: string) =>
    `We could not check the saved ${thing}. Your entries are still here. Check your internet connection and try again.`,
  /** The server answered, but about a different record or state than this screen expected. */
  unexpectedReply: (thing: string) =>
    `The app got an unexpected answer about this ${thing}. Your entries are still here. Open the saved ${thing} and check it before you try again.`,
  /** The connection dropped during a save, so the app does not know whether it was saved. */
  unsure: (thing: string) =>
    `The connection dropped while saving this ${thing}, so we do not know if it was saved. Check the saved ${thing} first. Nothing is sent again unless you tap Retry.`,
  /** A save whose answer was lost: nothing saved could be found. */
  notFound: (thing: string) =>
    `We could not find a saved ${thing}. It may not have been saved, or it may still be on its way. Look in the list before you enter it again.`,
  /** Either the login or the person's site access or role changed while the screen was open. */
  loginOrAccessChanged: (thing: string) =>
    `Your login, site access or role changed while this ${thing} was open. Sign in again as the person who opened it, or ask the office to check your access. Then reload the page.`,
  /** Details are hidden until the login and site access are checked again. */
  checkingAccess: (thing: string) =>
    `We need to check your login and site access before showing this ${thing}. Your entries are still here.`,
  /** The site (or party) this record belongs to is no longer open to this person. */
  siteUnavailable: (thing: string) =>
    `You no longer have access to the site for this ${thing}. Your entries are still here. Ask the office to check your sites.`,
  /** An earlier save of the same kind has not been checked yet. */
  earlierFirst: (thing: string) =>
    `An earlier ${thing} has not finished saving. Check it before you start another.`,
  /** Unsent entries are kept on this screen only. */
  keptHere: 'Your entries are still here. Nobody else can see them.',
  /** The page was loaded before an app update and cannot send what the server now needs. */
  outdatedPage: (thing: string) =>
    `This page is from an older version of the app. Reload the page, then make your change to this ${thing} again.`,
} as const;

/**
 * The message for every "changed while you were editing" error the API returns, by code.
 * The API sends these; screens may show `CONFLICT_MESSAGES[code]` directly.
 */
export const CONFLICT_MESSAGES = {
  AGREEMENT_OPERATOR_CHANGED: RECOVERY.otherLogin('agreement'),
  AGREEMENT_STALE:
    'The quotation behind this agreement was changed. Reload the agreement, check the new prices and wording, then save again.',
  ASSET_CHANGED: RECOVERY.changed('asset') + ' Check its site, holder and condition first.',
  ASSET_CHECK_IN_STALE:
    'This asset was moved to another site after you started the check-in. Open the asset and start a new check-in at the site where it is now.',
  ASSET_OPERATOR_CHANGED: RECOVERY.otherLogin('asset'),
  ASSET_WRITEOFF_STALE:
    'This asset was moved to another site after the loss was reported. Open the asset and report the loss again at the site where it is now. You can attach the same photos again.',
  ATTENDANCE_CHANGED: RECOVERY.changed('attendance') + ' Check both sets of marks before you save.',
  ATTENDANCE_OPERATOR_CHANGED: RECOVERY.otherLogin('attendance day'),
  ATTENDANCE_ACCESS_CHANGED: RECOVERY.accessChanged('attendance day'),
  BANK_LINK_CHANGED:
    'Someone else changed the match for this bank statement line. Look at the latest match and voucher, then try again.',
  BANK_OPERATOR_CHANGED: RECOVERY.otherLogin('bank statement'),
  BOOKING_MONEY_OPERATOR_CHANGED: RECOVERY.otherLogin('booking payment'),
  BOOKING_MONEY_REQUEST_CHANGED: RECOVERY.savedDifferently('booking payment'),
  BOOK_LINE_CHANGED: 'This book entry was changed by someone else. Reload and pick the entry again.',
  COMMISSION_CHANGED:
    'The booking or the commission due changed while this was open. Reload the commission ledger and check the amount before you pay.',
  DOCUMENT_CHANGED: RECOVERY.changed('document'),
  DOCUMENT_OPERATOR_CHANGED: RECOVERY.otherLogin('document upload'),
  DOCUMENT_REQUEST_CHANGED: RECOVERY.savedDifferently('document upload'),
  DPR_CHANGED: RECOVERY.changed('daily report'),
  DPR_OUTDATED: RECOVERY.outdatedPage('daily report'),
  DPR_HINDRANCE_CHANGED:
    'A blocker on this daily report was changed or resolved by someone else. Look at the latest report, then save again.',
  FOLLOW_UP_CHANGED: 'This follow-up was moved to another lead. Open the lead again before you try again.',
  GRN_CHANGED: RECOVERY.changed('delivery') + ' Check the quantities and date first.',
  GRN_DATE_CHANGED: 'Someone else changed the date of this delivery. Look at the latest delivery, then try again.',
  GRN_REQUEST_CHANGED: RECOVERY.savedDifferently('delivery'),
  GRN_OPERATOR_CHANGED: RECOVERY.otherLogin('delivery'),
  HANDOVER_CHANGED: RECOVERY.changed('handover'),
  HIRE_CHANGED: RECOVERY.changed('hire'),
  INDENT_ALLOCATION_CHANGED:
    'Another order or delivery used part of this indent while you were working. Reload the indent, check how much is still needed, then save again.',
  INDENT_CHANGED: RECOVERY.changed('indent'),
  INDENT_OUTDATED: RECOVERY.outdatedPage('indent'),
  INDENT_OPERATOR_CHANGED: RECOVERY.otherLogin('indent'),
  INDENT_REQUEST_CHANGED: RECOVERY.savedDifferently('indent'),
  ITEM_CHANGED: RECOVERY.changed('item'),
  ITEM_OPERATOR_CHANGED: RECOVERY.otherLogin('item'),
  JV_APPROVAL_CHANGED: RECOVERY.changed('approval') + ' Check its papers first.',
  JV_OPERATOR_CHANGED: RECOVERY.otherLogin('approval'),
  JV_PAYMENT_OPERATOR_CHANGED: RECOVERY.otherLogin('payment'),
  JV_PAYMENT_REQUEST_CHANGED: RECOVERY.savedDifferently('payment'),
  PAY_BILLS_REQUEST_CHANGED: RECOVERY.savedDifferently('payment'),
  LEAD_CHANGED: RECOVERY.changed('lead'),
  LEAD_OPERATOR_CHANGED: RECOVERY.otherLogin('lead'),
  NOTIFICATION_OPERATOR_CHANGED: RECOVERY.otherLogin('list of notifications'),
  PO_DRAFT_CHANGED: RECOVERY.changed('purchase order'),
  QUOTE_DRAFT_CHANGED: RECOVERY.changed('quotation'),
  QUOTE_PRICING_CHANGED:
    'Rates, specifications or GST changed after this quotation was drafted. Open the draft, check the new prices, then send it for approval.',
  RA_BILL_CHANGED: RECOVERY.changed('RA bill'),
  RECON_STALE: 'This bill or its GST check was changed by someone else. Reload the reconciliation, then decide again.',
  RECTIFICATION_CHANGED: RECOVERY.changed('repair'),
  RECTIFICATION_EVIDENCE_CHANGED: 'Someone else changed the photos of this repair. Look at the latest photos, then try again.',
  RECTIFICATION_OPERATOR_CHANGED: RECOVERY.otherLogin('repair'),
  RECTIFICATION_SUBJECT_CHANGED:
    'The defect behind this repair was changed by someone else. Look at the latest defect and who it is assigned to, then try again.',
  SESSION_CHANGED: RECOVERY.otherLogin('attendance sheet'),
  SNAG_CHANGED: RECOVERY.changed('snag'),
  STOCK_ISSUE_CHANGED: RECOVERY.savedDifferently('stock issue'),
  STOCK_ISSUE_OPERATOR_CHANGED: RECOVERY.otherLogin('stock issue'),
  STOCK_RETURN_CHANGED: RECOVERY.savedDifferently('return'),
  STOCK_RETURN_OPERATOR_CHANGED: RECOVERY.otherLogin('return'),
  LABOURER_REQUEST_CHANGED: RECOVERY.savedDifferently('labourer'),
  LABOURER_OPERATOR_CHANGED: RECOVERY.otherLogin('labourer'),
  TASK_CHANGED: RECOVERY.changed('task'),
  TASK_OPERATOR_CHANGED: RECOVERY.otherLogin('task'),
  TRANSFER_CHANGED: RECOVERY.changed('transfer') + ' Check it before you send it for approval.',
  TRANSFER_OPERATOR_CHANGED: RECOVERY.otherLogin('transfer'),
  TRANSFER_REQUEST_CHANGED: RECOVERY.savedDifferently('transfer'),
  UPLOAD_OPERATOR_CHANGED: RECOVERY.otherLogin('file upload'),
  UPLOAD_REQUEST_CHANGED: RECOVERY.savedDifferently('file upload'),
  CASH_COUNT_REQUEST_CHANGED: RECOVERY.savedDifferently('cash count'),
  VENDOR_RATE_CHANGED: RECOVERY.changed('supplier rate'),
  VENDOR_RATE_OPERATOR_CHANGED: RECOVERY.otherLogin('supplier rate'),
  VENDOR_VERIFICATION_STALE:
    "The supplier's details or verification were changed by someone else. Reload the supplier, check the details, then start a new visit.",
  VOUCHER_CHANGED: RECOVERY.changed('voucher') + ' Check the amount and accounts first.',
  VOUCHER_OPERATOR_CHANGED: RECOVERY.otherLogin('voucher'),
  WASTAGE_CHANGED: RECOVERY.changed('wastage log'),
  WO_CHANGED: RECOVERY.changed('work order') + ' Check the scope, rates and terms first.',
  WO_OPERATOR_CHANGED: RECOVERY.otherLogin('work order'),
  // Pass 8, Group 3.
  SITE_CASH_CHANGED: RECOVERY.changed('site cash entry'),
  // Pass 11, Group 1.
  OPENING_REQUEST_CHANGED: RECOVERY.savedDifferently('opening balances'),
  OPENING_CHANGED: RECOVERY.changed('opening balances') + ' Check the rows and totals first.',
  IMPORT_REQUEST_CHANGED: RECOVERY.savedDifferently('list'),
  // Pass 11, Group 2b.
  TRADE_RATE_CHANGED: RECOVERY.changed('trade rate') + ' Check its rates first.',
  // Pass 11, Group 3.
  SITE_FLOAT_REQUEST_CHANGED: RECOVERY.savedDifferently('site float'),
  // Pass 12, Group 1.
  JOB_MEASUREMENT_REQUEST_CHANGED: RECOVERY.savedDifferently('measurement'),
  // Pass 12, Group 2.
  WORKS_BILL_REQUEST_CHANGED: RECOVERY.savedDifferently('running bill'),
  WORKS_FINAL_ACCOUNT_CHANGED: RECOVERY.changed('final account') + ' Check the final quantities first.',
  // Pass 12, Group 3.
  CLIENT_MATERIAL_REQUEST_CHANGED: RECOVERY.savedDifferently("client's material entry"),
  // Pass 13 T-1.
  WORKS_OLD_INVOICE_REQUEST_CHANGED: RECOVERY.savedDifferently('old invoice check'),
  // Pass 13, Group 1.
  DPR_REQUEST_CHANGED: RECOVERY.savedDifferently('daily report'),
  SITE_CASH_REQUEST_CHANGED: RECOVERY.savedDifferently('site cash entry'),
  OWN_SPEND_REPAY_REQUEST_CHANGED: RECOVERY.savedDifferently('repayment'),
  METER_DAY_RECORDED: 'This hire already has a reading for that day. Open the saved reading to check it, or pick another day.',
  HIRE_METER_REQUEST_CHANGED: RECOVERY.savedDifferently('meter reading'),
  // Pass 13, Group 2.
  RATE_ANALYSIS_CHANGED: 'A price, norm or labour figure changed since you opened this analysis. Look at the new worked cost, then press Use as cost rate again.',
  COLLECTION_NOTE_REQUEST_CHANGED: RECOVERY.savedDifferently('call note'),
  CHEQUE_REQUEST_CHANGED: RECOVERY.savedDifferently('cheque'),
} as const;

export type ConflictCode = keyof typeof CONFLICT_MESSAGES;

/** Engineering words that must not reach a recovery message. */
export const RECOVERY_JARGON = [
  /\boperator\b/i,
  /\brevision\b/i,
  /\bsession\b/i,
  /\brequest\b/i,
  /\bidentity\b/i,
  /\bretained\b/i,
  /\bvisible\b/i,
  /\bcontext\b/i,
  /\bsigned-in\b/i,
  /original account/i,
  /account that (opened|selected|started)/i,
  /could not be confirmed/i,
  /kept privately/i,
] as const;

/**
 * One plain sentence for each error code that is not a "changed while open" conflict
 * (Pass 7 on). The API sends these; screens may show them directly.
 */
export const ERROR_MESSAGES = {
  QA_PASS_REQUIRED: (stage: string) => `Inspect and pass ${stage} before marking it done or billing it.`,
  // Pass 7, Group 2: quotation, sales and bookings, JV.
  COMMISSION_PAYMENT_PENDING: 'A commission payment for this booking is in progress. Discard it first, then withdraw the copy.',
  SIGNED_COPY_REQUIRED: 'Record the corrected signed agreement before paying this commission.',
  COMMISSION_ALREADY_PAID: (amount: string, partner: string) =>
    `Commission of ${amount} was already paid to ${partner}. If this sale does not go ahead, recover it from the partner.`,
  ANOTHER_SIGNED_COPY: 'Another signed copy is still on record; the booking stays executed.',
  STAGE_NOT_DONE_ON_SITE: 'The site has not recorded this stage as done. Say why you are raising it now.',
  TDS_TOO_HIGH: 'The TDS must be less than the amount received.',
  TDS_SECTION_REQUIRED: 'Choose the section the client deducted TDS under: 194-IA or 194C.',
  UNIT_LANDOWNER_SHARE: "This unit is the landowners' share and cannot be sold.",
  NOT_REVENUE_SHARE: 'A landowner statement is for a revenue-share JV. This JV shares area: see the landowner units.',
  // Pass 7, Group 3: accounts and tax, procurement, vendors and items.
  PARTY_POSSIBLE_DUPLICATE: (names: string) =>
    `${names} already has this GSTIN or PAN. Check it is not the same party before you create another.`,
  ITEM_POSSIBLE_DUPLICATE: (names: string) =>
    `${names} has nearly the same name. Use that item, or create this one only if it is different.`,
  NOT_AMENDABLE: 'Only an issued order that is still open can be changed. Cancelled and short-closed orders cannot.',
  PO_QTY_BELOW_RECEIVED: (line: string, received: string) => `${line}: ${received} has already been received, so the quantity cannot go below that.`,
  PO_RATE_BILLED: (line: string) => `${line} has already been billed, so its rate cannot change.`,
  PO_RATE_RECEIVED: (line: string) =>
    `${line}: goods have already been received at the order rate, so its rate cannot change. For a price difference on what came, make a debit note; for the rest, make a new order.`,
  PO_QTY_BELOW_BILLED: (line: string, billed: string) => `${line}: ${billed} has already been billed, so the quantity cannot go below that.`,
  PO_AMENDMENT_CHANGED:
    'The change waiting on this order is not the one on your screen. It was withdrawn or replaced. Look at the latest change, then decide again.',
  PO_AMENDMENT_PENDING: 'A change to this order is already waiting for approval. Approve or reject it first.',
  PO_NO_AMENDMENT: 'There is no change waiting for approval on this order.',
  PO_AMENDMENT_UNCHANGED: 'Nothing is different from the order as it stands. Change a quantity or a rate, or add a line.',
  DEBIT_NOTE_EXCEEDS_BILL: (line: string) => `${line}: this is more than was billed, counting the debit notes already made.`,
  DEBIT_NOTE_BILL_NOT_POSTED: 'A debit note can be made only against an approved bill.',
  DEBIT_NOTE_EMPTY_LINE: (line: string) => `${line}: give the quantity returned or the amount claimed.`,
  DEBIT_NOTE_TDS: 'TDS on the original bill is unchanged. CA to confirm.',
  DEBIT_NOTE_FUTURE_DATE: 'A debit note cannot be dated after today.',
  BILL_HAS_DEBIT_NOTES: 'This bill has debit notes. Cancel or discard them first, then cancel the bill.',
  // Pass 7, Group 4: stock and assets, contracts, direct labour, site reporting.
  HIRE_OFF_BEFORE_ON: (onHire: string) => `The off-hire date cannot be before the on-hire date, ${onHire}.`,
  HIRE_ALREADY_OFF: (offHire: string) => `This was already marked off hire on ${offHire}.`,
  HIRE_FUTURE_DATE: 'A hire date cannot be after today.',
  HIRE_RATE_BY_OFFICE: 'The office enters the hire rate. Save the hire without it.',
  HIRE_RATE_BASIS: 'Say whether the hire rate is per day or per month.',
  NOT_VARIABLE: 'Only an issued work order that is still open can be varied. A closed or cancelled order cannot.',
  WO_VARIATION_PENDING: 'A variation of this order is already waiting. Approve, reject or discard it first.',
  WO_QTY_BELOW_MEASURED: (line: string, measured: string) => `${line}: ${measured} is already measured, so the quantity cannot go below that.`,
  WO_VARIATION_UNCHANGED: (line: string) => `${line}: the quantity is the same as on the order. Change it or remove the line.`,
  WO_VARIATION_ITEM_ON_ORDER: (line: string) => `${line} is already on the order. Change its quantity instead of adding it again.`,
  WO_VARIATION_KEPT: 'An approved variation stays on record. Make another variation to change the order back.',
  NOT_POSTED: 'Only an approved wage sheet can be paid. Approve it first.',
  WAGE_PAYMENT_ACCOUNT: 'Choose a cash or bank account to pay from.',
  WAGE_SHEET_PAID: (voucherNo: string | null) => `This wage sheet is being paid by ${voucherNo ?? 'a draft payment voucher'}. Discard or cancel that voucher first.`,
  WAGES_ALREADY_PAID: 'Nothing is left to pay on this wage sheet. Earlier payment vouchers already paid these wages.',
  WAGES_PAID_ELSEWHERE: (name: string) =>
    `This voucher pays ${name} more than is still owed, because another voucher paid part of the wage. Discard it and press Pay on the wage sheet again.`,
  WAGES_OWNER_CONFIRM:
    'This wage sheet is from before wages were paid from the sheet, so ordinary vouchers may already have paid it. The owner checks the earlier payments shown and confirms them first.',
  NOT_LEGACY_WAGE_SHEET: 'Only a posted wage sheet from before wages were paid from the sheet needs its earlier payments confirmed.',
  ADVANCE_ALREADY_SET_OFF: (name: string) =>
    `${name}'s advance was already set off or repaid by another voucher. Discard this voucher and press Pay on the wage sheet again.`,
  CONTRACTOR_NOT_ON_SITE: (name: string) => `${name} has no open work order on this site. Choose a contractor working here, or leave it as direct work.`,
  // Pass 8, Group 1: accounts and tax, procurement, vendors and items.
  INSTRUMENT_NOT_FOR_JOURNAL: 'A journal moves no money, so it has no cheque or UTR number. Remove the number, or make a payment, receipt or contra.',
  NOTHING_LEFT_TO_PAY: 'Nothing is left to pay on this bill now. Earlier payments, or a payment voucher still waiting for approval, cover it.',
  PAY_MORE_THAN_DUE: (amount: string) => `This is more than can be paid on this bill now. Pay ${amount} or less.`,
  SUPPLIER_NOTE_REQUIRED: "Enter the supplier's credit note number and date before approving.",
  INTEREST_ABOVE_12: "Interest on partners' capital above 12% a year is not allowed as a deduction. Set 12% or less.",
  YEAR_END_EXISTS: "This year's partners' entries are already made. Cancel that journal first to make them again.",
  NO_PARTNERS: 'Add the partners with their profit shares before making the year-end entries.',
  PARTNERS_WORKING_REQUIRED: "Attach the CA's working before sending the partners' year-end journal for approval.",
  NOT_A_PARTNER: 'Remuneration can be given only to partners.',
  STATEMENT_PARTY_TYPE: 'A statement is kept for suppliers, contractors and clients only.',
  // Pass 8, Group 2: quotation, sales and bookings, JV.
  BOOKING_NOT_EXECUTED: 'Extras are added once the agreement is signed. Record the signed agreement first.',
  EXTRA_NOT_AGREED: 'The client has not agreed to this extra yet. An owner or manager marks "Client agreed" first.',
  EXTRA_ALREADY_DEMANDED: 'A demand is already raised for this extra, so it cannot be demanded again or withdrawn.',
  EXTRA_ALREADY_AGREED: 'The client has already agreed to this extra.',
  EXTRA_WITHDRAWN: 'This extra was withdrawn. Add it again if the client still wants the work.',
  EXTRA_DOCUMENT: "File the client's WhatsApp reply in Documents under this client, then choose it here.",
  LOST_REASON_REQUIRED: 'Choose why from the list: price, another builder, budget, postponed, plot, no response or other.',
  RECEIPT_NOT_POSTED: 'This receipt is not approved yet, so it cannot be printed or sent. Approve its voucher first.',
  NOTHING_OVERDUE: 'No stage of this booking is overdue, so there is nothing to remind the client about.',
  NOT_A_DEVELOPMENT_PROJECT: 'Only a development project has a RERA account.',
  RERA_ACCOUNT_IN_USE: (project: string) => `That bank account is already the RERA account of ${project}. Each project needs its own RERA account.`,
  NOT_A_BANK_ACCOUNT: 'Choose a bank account under Bank Accounts (1120) as the RERA account.',
  // Pass 8, Group 3: stock and assets, contracts, site reporting.
  WORK_ORDER_REQUIRED: 'Choose the work order this material is for.',
  WORK_ORDER_NOT_CONTRACTORS: "That work order is not this contractor's open order on this site. Choose one of theirs.",
  HIRE_BILL_PARTY: "Choose an approved bill of this hire's supplier for this site.",
  HIRE_BILL_OVER: (left: string) => `This is more of the bill than is left to link. ${left} of it is not linked to a hire yet.`,
  HIRE_BILL_LINKED: 'This bill is already linked to this hire. Remove the link to change the amount.',
  OPEN_SNAGS_REASON: 'This contractor has open snags here. Say why you are releasing now.',
  RETENTION_RELEASE_MORE: (held: string) => `Only ${held} of this contractor's retention is held on this site. Release that or less.`,
  RETENTION_RELEASE_WAITING: (left: string, waiting: string) =>
    `Only ${left} of this contractor's retention on this site is left to release: ${waiting} is already in a release waiting for approval.`,
  PARTNERS_JOURNAL_CHANGED:
    "This year-end journal was changed after it was made, so it no longer matches the partners' working. Discard it and make it again from Partners' year-end.",
  BILL_PAYMENT_WAITING: 'A payment made with Pay on this bill is waiting for approval. Discard that payment voucher first, then cancel the bill.',
  SITE_CASH_HEAD: 'Site cash can be spent only on site expenses, transport, machinery hire or materials. Choose one of those.',
  SITE_CASH_PHOTO: 'Add a photo of the bill or slip before sending this spend.',
  SITE_CASH_KIND: 'A spend needs a head and no labourer; kharchi needs a labourer and no head.',
  SITE_CASH_NEEDS_SITE: 'Site cash (1160) is kept site by site. Choose the site on every line that uses site cash.',
  SITE_CASH_ASSIGN_MORE: (unassigned: string) =>
    `Only ${unassigned} of site cash is not assigned to a site. Assign that much or less.`,
  SITE_CASH_LABOURER: 'Kharchi is given only to a labourer. Choose one from the labour list.',
  // Pass 8, Group 4: direct labour, quality and handover, documents and escalation, analytics.
  NOT_ON_WAGE_SHEET: 'This labourer is not on this wage sheet.',
  CUBE_NOT_FOUND: 'This cube sample was not found, or it is on a site you are not assigned to.',
  CUBE_CAST_FUTURE: 'The casting date cannot be after today.',
  CUBE_INSPECTION_PROJECT: 'That inspection is on another site. Choose an inspection of this site, or none.',
  CUBE_TEST_BEFORE_CAST: 'The 28-day test date cannot be before the casting date.',
  CUBE_ACTION_RECORDED: "The engineer's action is already recorded, so the results stay as they are.",
  CUBE_ACTION_BY_ENGINEER: "The engineer's action on a weak result is recorded by an owner or a manager.",
  CUBE_ACTION_NOT_NEEDED: "Only a 28-day result below the grade needs the engineer's action.",
  SEND_TO_SITE_PROJECT_ONLY: 'Only a project document can be sent to the site. File it under the project first.',
  SEND_TO_SITE_BY_MANAGER: 'An owner or a manager decides which documents go to the site.',
  ALREADY_FILED: 'This return or deposit is already marked filed for that month.',
  FILING_NOT_FOUND: 'This return or deposit is not marked filed for that month.',
  FILED_IN_FUTURE: 'The filing date cannot be after today.',
  BUDGET_SPLIT_NOT_SET: 'Set how the cost splits across the heads in Settings (Budget split) first.',
  NO_QUOTE_COST: 'The quotation has no cost rate for the chosen tier. Enter the budget by hand, or add the cost on the rate card for new quotations.',
  BUDGET_EXISTS: 'This project already has a budget. Choose Replace to fill it again from the quotation.',
  OPEN_DOCUMENTS_OWNER_LOCKS: 'Some documents dated in this month are not posted yet. Post or discard them first, or ask the owner to lock the month.',
  NO_QUOTED_BOOKING: 'This project has no live turnkey booking made from a quotation.',
  // Pass 9, Group 1: accounts and tax, procurement, vendors and items.
  CASH_RECEIPT_LIMIT:
    'Cash of ₹2 lakh or more from one person in one day can be approved only by the owner, with a reason (section 269ST, 1961 Act; CA to confirm the 2025 Act section).',
  GRN_NEEDS_ORDER: 'This delivery is waiting for an order. The office makes the order from it, and once that order is approved the delivery can be posted.',
  GRN_ALREADY_ORDERED: 'An order has already been made from this delivery. Open that order, or cancel it first.',
  GRN_ORDER_NOT_FROM_DELIVERY: 'The order does not match this delivery. Its supplier, site and items must be the same as the delivery.',
  GRN_ORDER_DATE: (date: string) => `Date the order on or before the delivery's date, ${date}.`,
  GRN_DATE_BEFORE_ORDER: (date: string) => `An order dated ${date} was made from this delivery. Date the delivery on or after the order's date.`,
  GRN_WAITING_LINES: 'The items of a delivery waiting for an order cannot be changed. Discard it and record it again.',
  PO_NOT_APPROVED: 'Only an approved order can be sent to the supplier.',
  GSTIN_PAN_MISMATCH: (pan: string) => `The PAN in this GSTIN is ${pan}. Correct the PAN or the GSTIN.`,
  GSTIN_CHECK_CHARACTER: 'The last character of this GSTIN does not fit the rest. Check this GSTIN on the GST portal.',
  NO_PAYMENT_ADVICE: 'A payment advice is made only for a posted payment to a supplier or contractor.',
  IMPORT_HAS_ERRORS: 'Some rows of the list have mistakes. Correct them, then add the items again.',
  IMPORT_GST_RATE: (pct: string) => `GST ${pct}% is not one of the rates in Settings`,
  // Pass 9, Group 2: quotation, sales and bookings, JV.
  QUOTE_NOT_POSTED: 'Only an approved quotation can be sent to the client. Send it for approval first.',
  FILE_NOT_REMOVABLE: 'Only a photo or file of a lead can be removed here.',
  SITE_MILESTONE_UNKNOWN: "Choose milestones from this site's work orders or inspections.",
  CLIENT_BANK_MISSING: 'Add our bank details in Settings first, so the client knows where to pay.',
  INVOICE_NOT_POSTED: 'This invoice is not approved yet, so it cannot be sent. Approve it first.',
  NOT_A_DEMAND: 'Only a demand raised from a booking stage or an agreed extra can be sent this way.',
  CHOICES_STARTED: "This booking's client choices are already started. Edit the lines below.",
  CHOICE_NEEDS_REPLY: "File the client's WhatsApp reply in Documents first, then choose it here.",
  CHOICE_NOT_OPEN: 'This choice is already made or withdrawn, so it cannot be changed.',
  CHOICE_NOT_CHOSEN: 'Record the client\'s choice first; only a choice over its allowance becomes an extra.',
  CHOICE_EXTRA_LINKED: 'This choice already has an extra. Withdraw that extra first to add another.',
  RERA_FROM_REASON: 'Say why the RERA account date changes, in at least 5 characters.',
  // Pass 9, Group 3: stock and assets, contracts, site reporting.
  SLIP_ITEM_TWICE: 'Each item can appear once on a slip.',
  RETURN_MORE_THAN_ISSUED: (qty: string) => `This is more than was issued and not yet returned. Return ${qty} or less.`,
  RETURN_NOT_AN_ISSUE: 'Only material issued to work can be returned to stock.',
  RETURN_BEFORE_ISSUE: 'A return cannot be dated before the issue.',
  RETURN_SAME_DAY_ONLY: 'A site supervisor can return an issue only on the day it was made. Ask the manager or the owner.',
  WO_NOT_ISSUED: 'Only an approved (issued) work order can be sent to the contractor.',
  RA_NOT_POSTED: 'Only an approved RA bill can be sent to the contractor.',
  ADVANCE_NOT_ISSUED: 'The advance can be paid only on an approved (issued) work order.',
  ADVANCE_NOTHING_LEFT: 'Nothing is left to pay of the agreed advance. Earlier payments, or a payment voucher still waiting for approval, cover it.',
  ADVANCE_MORE_THAN_DUE: (amount: string) => `This is more than is left of the agreed advance. Pay ${amount} or less.`,
  CESS_EXEMPT_REASON: 'Say why the project is exempt from the construction cess.',
  // Pass 9, Group 4: direct labour, quality and handover, documents and escalation, analytics.
  LABOUR_RATE_MISSING: (n: number) => `Set the daily rate for ${n} new labourer${n === 1 ? '' : 's'}.`,
  NOT_A_LABOURER: 'Only a labourer has a daily rate. Choose one from the labour list.',
  HANDOVER_DUES_OWNER: 'The client still owes money on this booking. Only the owner can issue a handover with money due.',
  HANDOVER_NOT_ISSUED: 'The handover pack is ready once the certificate is issued.',
  DESIGN_NOT_FOR_ROLE: (design: string, role: string) => `The ${design} dashboard is not for the ${role} role. Choose one the role can use.`,
  NOT_A_CONTRACTOR: 'Choose a contractor from the site list.',
  SHARE_SITE_DOCUMENTS_ONLY: 'On site you can share documents sent to your site. Ask the office to send this one.',
  HANDOVER_DUES_ACK: (amount: string) => `Tick "Hand over with ${amount} due" and write a note, then issue the handover.`,
  // Pass 9 review fixes.
  HANDOVER_BOOKING_UNCLEAR: 'This handover does not match one booking of the project, so we cannot tell what the client owes. Choose the booking on the handover first.',
  HANDOVER_BOOKING_NOT_LIVE: 'Choose a live booking of this project.',
  RETURN_DATE_TODAY: 'On site a return to stock is dated today. Ask the manager to enter an earlier date.',
  LABOURER_POSSIBLE_DUPLICATE: (names: string) => `${names} is already on the labour list. Add a new labourer only if this is a different person.`,
  GSTIN_PAN_MISMATCH_SAVED: (pan: string) => `The PAN saved for this party is not the one in its GSTIN (${pan}). Correct the PAN or the GSTIN when you can; other changes still save.`,
  // Pass 9 re-review fixes.
  HANDOVER_LINK_OWNER:
    'Only the owner can choose this booking. A manager can choose a booking only when the handover matches no single booking, and only one for the same unit or one with no unit.',
  HANDOVER_BOOKING_TAKEN: (unit: string) => `This booking is already on the handover for ${unit}. Choose another booking, or cancel that handover first.`,
  ADVANCE_UNLINKED: (amount: string) =>
    `${amount} of advances to this contractor on this site were paid without naming a work order. Link that payment to its work order first, so the advance is not paid twice.`,
  ADVANCE_LINK_NOT_ADVANCE: 'Only an approved payment of an advance to this contractor on this site, not yet linked to a work order, can be linked.',
  ADVANCE_LINK_MORE_THAN_AGREED: (amount: string) => `This payment is more than is left of the order's agreed advance (${amount}). Link it to the order it was paid for.`,
  // Pass 10, Group 1: accounts and tax, procurement, vendors and items.
  POSTING_BEFORE_BILL: 'The books cannot take a bill before its own date. Choose the bill date or a later day.',
  POSTING_AFTER_TODAY: 'The posting date cannot be after today.',
  BILL_MONTH_LOCKED: (month: string, day: string) => `${month} is locked. Post this bill on ${day}.`,
  GSTR3B_NOT_FILED: (month: string) => `Mark GSTR-3B for ${month} as filed first, with its ARN. Then copy the set-off the portal made.`,
  SET_OFF_EXISTS: (month: string) => `The set-off for ${month} is already made. Open its journal, or cancel it to make it again.`,
  NOTHING_TO_SET_OFF: (month: string) => `No credit was used in ${month}, so there is nothing to set off. Pay any GST due with an ordinary payment voucher.`,
  SET_OFF_FIRST: (month: string) => `Make the set-off for ${month} first, then the payment.`,
  GST_PAYMENT_EXISTS: (month: string) => `The GST payment for ${month} is already made. Open it, or cancel it to make it again.`,
  NOTHING_TO_PAY: (month: string) => `No GST is left to pay in cash for ${month}.`,
  GST_PAID_FROM_BANK: 'GST is paid from a bank account. Choose the bank the challan was paid from.',
  SET_OFF_CHANGED: 'This entry copies the GST portal. Keep its lines as they were made, or cancel it and make it again.',
  SET_OFF_DATE: (month: string, day: string, locked: boolean) =>
    locked
      ? `Date the set-off journal for ${month} on ${day}, the first open day: ${month} is locked. Its GST month stays ${month}.`
      : `Date the set-off journal for ${month} on ${day}, the last day of the month.`,
  DEPRECIATION_EXISTS: "This year's depreciation journal is already made. Cancel it first to make it again.",
  DEPRECIATION_WORKING_REQUIRED: "Attach the CA's depreciation working before sending the journal for approval.",
  NOTHING_TO_DEPRECIATE: "No rate gives a figure. Type the CA's rate for at least one asset ledger.",
  DEPRECIATION_CHANGED: 'This journal was made from the depreciation sheet. Keep its lines and date as they were made, or cancel it and make it again.',
  CONFIRMATION_NEEDS_REPLY: "File the party's reply in Documents under this party first, then mark the balance confirmed.",
  DIFFERS_NEEDS_NOTE: 'Say what differs, in at least 3 characters.',
  // Pass 10, Group 2: quotation, sales and bookings, JV and RERA.
  DATE_IN_FUTURE: 'An actual date cannot be after today. Record it on the day, or later.',
  REVISED_DATE_NEEDS_NOTE: 'Say why the completion date moves, in 5 to 300 characters.',
  ACTUAL_COMPLETION_BEFORE_START: 'The actual completion cannot be before the actual start.',
  CREDIT_NEEDS_SIGNED_CHANGE: "File the client's signed change in Documents first, under the client or the project, then mark the credit agreed.",
  CREDIT_MORE_THAN_LAST_STAGE: (amount: string) => `Agreed credits waiting for the last stage would leave nothing of it to demand (${amount}). Lower the credit, or agree it after the last demand.`,
  CREDIT_NOTE_MORE_THAN_INVOICE: (amount: string) => `A credit note on this invoice can be ${amount} at most, after earlier credit notes. Lower the credit.`,
  CREDIT_NO_POSTED_INVOICE: 'The last stage is demanded but no demand of this booking is approved yet. Approve the demand first, then agree the credit.',
  CREDIT_NOT_PROPOSED: 'Only a credit waiting for the client can be agreed.',
  CREDIT_ALREADY_APPLIED: 'This credit is already taken off a demand or given by a credit note. Cancel that first.',
  CREDIT_WITHDRAWN: 'This credit was withdrawn.',
  FINAL_RATE_NEEDS_NOTE: 'The rate differs from the agreed one. Say why in the rate note.',
  FINAL_ACCOUNT_NEEDS_SCAN: 'File the final account signed by both sides in Documents first, under the client or the project, then mark it signed.',
  FINAL_ACCOUNT_SIGNED: 'The final account is signed, so its figures are fixed. The owner can reopen it with a reason.',
  FINAL_ACCOUNT_NOT_SAVED: 'Save the final account first, then mark it signed.',
  FINAL_ACCOUNT_NOT_SIGNED: 'Only a signed final account can be reopened.',
  SEEN_MORE_THAN_DEDUCTED: 'The amount seen in Form 168 is more than the TDS on this receipt. Check the figure.',
  NOT_A_TURNKEY_BOOKING: 'Work in progress is worked out only for a turnkey booking, a house built for the client.',
  WIP_JOURNAL_EXISTS: 'This booking already has its work-in-progress journal for the year. Cancel its 31 March journal first (its 1 April reversal is cancelled with it) to make a new pair.',
  WIP_JOURNAL_CHANGED: 'The work-in-progress journal must keep the lines, date and project it was made with. Cancel it and make it again from the worksheet.',
  WIP_NOTHING_TO_POST: 'Earned and billed are equal, so there is nothing to post.',
  RERA_ACCOUNT_NOT_CHOSEN: 'Choose the RERA bank account for this project first, under RERA on the project.',
  // Pass 10, Group 3: stock and assets, contracts, site cash, direct labour, project close.
  HIRE_EXPECTED_BEFORE_ON: (onHire: string) => `The expected return date cannot be before the hire began, ${onHire}.`,
  WO_FINAL_OWNER: (amount: string) => `${amount} of advance, recoveries or material over the norm is still outstanding on this order. Only the owner can close it, ticking that figure.`,
  WO_FINAL_ACK: (amount: string) => `Tick the figure outstanding, ${amount}, to close the order with it.`,
  CASH_COUNT_REASON: 'The count differs from the books. Say why, in 5 to 300 characters, so the accountant can book the difference.',
  PROJECT_HAS_OPEN_ITEMS: (n: number) => `${n} ${n === 1 ? 'thing is' : 'things are'} still open at this project. Clear ${n === 1 ? 'it' : 'them'} first, or the owner can close it giving a reason.`,
  PROJECT_CLOSE_CHECK: 'Use Close, which checks what is still open.',
  PROJECT_CLOSE_REASON: 'Give a reason of 10 to 300 characters for closing with items open.',
  LABOUR_BALANCE_DUE: (name: string, amount: string) => `${name} is owed ${amount}. Pay within two working days of leaving (Code on Wages 2019, section 17(2); CA to confirm).`,
  // Pass 10, Group 4: quality and handover, documents and escalation, dashboards.
  DLP_SHORTER_REASON: (months: number, agreementNo: string) => `The signed agreement${agreementNo ? ` ${agreementNo}` : ''} promises ${months} months of defect repair. Say why this handover gives fewer, in 5 to 300 characters.`,
  DLP_DEVELOPMENT_MIN: (months: number) => `A unit in a development gets at least ${months} months of defect repair (RERA Act section 14(3)). CA or lawyer to confirm which units it covers.`,
  HANDOVER_CHECKLIST_OPEN: (lines: string) => `Tick each thing handed over with the keys, or write why it was not given: ${lines}.`,
  PAPER_NOT_ON_PROJECT: "Choose a document filed in Documents under this handover's project, and not archived.",
  SIGNED_CERTIFICATE_BEFORE_ISSUE: 'Issue the certificate first, then file the copy the client signed.',
  PAPER_UNLINK_REASON: 'Say why the paper is taken off the handover, in 5 to 300 characters.',
  PAPER_UNLINK_OWNER: 'Only the owner can take a filed paper off a handover.',
  END_INSPECTION_BEFORE_ISSUE: 'The end-of-period inspection is recorded on an issued handover.',
  CERTIFICATES_MARKED_EACH: 'Mark each certificate as given.',
  CERTIFICATE_NEEDS_FILE: 'File the certificate in Documents first, then mark it given.',
  TDS_RETURN_NOT_FILED: "Mark the quarter's TDS statement filed first. The certificate list is made from it.",
  OWN_DATE_NEEDS_NOTE: 'Write a note on how it was done, in 3 to 300 characters.',
  OWN_DATE_ALREADY_DONE: 'This date is already marked done.',
  // Pass 10 review fixes.
  SET_OFF_PAYMENT_LIVE: (month: string, posted: boolean) =>
    `The GST payment for ${month} is ${posted ? 'posted' : 'waiting for approval'}. Cancel it first if the set-off is wrong, then make the set-off and the payment again.`,
  WIP_MAIN_FIRST: 'Post the 31 March work-in-progress journal first. Its 1 April reversal posts after it.',
  WIP_PAIR_POSTED: 'The 31 March work-in-progress journal is posted, so its 1 April reversal must stay. Cancel the 31 March journal instead; its reversal is cancelled with it.',
  CREDIT_SAME_OPEN: (creditNo: number) => `Credit CR-${creditNo} with the same work and amount is already waiting for the client. Open it, or change the description if this is another credit.`,
  CREDIT_NOT_WAITING: 'This credit is not waiting: it is on a demand or a live credit note, or it is not agreed.',
  CREDIT_WAITS_FOR_LAST_DEMAND: 'The last stage has no live demand, so this credit comes off that demand when it is raised.',
  WIP_REVERSAL_POSTED: 'The 1 April reversal of the earlier work-in-progress journal is still posted. Cancel it first, then make the pair again.',
  // Pass 11, Group 1: accounts and tax, procurement, vendors and items, opening balances and imports.
  OPENING_EXISTS: 'The firm already has an opening. Open it and correct it there; there is only one.',
  OPENING_DATE_IN_FUTURE: 'The start date cannot be after today.',
  OPENING_PERIOD_LOCKED: (month: string, firstOpen: string) => `${month} is locked. Start the books on ${firstOpen} or later, or ask the owner to open the month.`,
  OPENING_AFTER_ENTRIES: (date: string) => `Entries are already posted from ${date}. The books must start on or before that day.`,
  OPENING_DUE_NEEDS_DOCUMENT: (row: number) => `Row ${row}: an old bill or invoice needs its number and its date, on or before the start date.`,
  OPENING_DUE_SIDE: (row: number, side: string) => `Row ${row}: this kind of due is a ${side}. Enter the amount on that side.`,
  OPENING_ROW_PARTY: (row: number, parties: string) => `Row ${row}: choose the ${parties}.`,
  OPENING_ROW_CASH_BANK: (row: number) => `Row ${row}: choose a cash or bank ledger that is in use.`,
  OPENING_ROW_SITE: (row: number) => `Row ${row}: site cash needs the site it is held at.`,
  OPENING_ROW_PARTNER: (row: number) => `Row ${row}: choose a partner, and whether it is the capital or the current account.`,
  OPENING_ROW_LEDGER: (row: number) => `Row ${row}: choose a ledger that is in use and is not a group.`,
  OPENING_ROW_PROJECT: (row: number, ledger: string) => `Row ${row}: ${ledger} needs a project.`,
  OPENING_USE_SECTION: (row: number, ledger: string, section: string) => `Row ${row}: ${ledger} is entered under ${section}, not here.`,
  OPENING_EMPTY: 'The opening has no amounts yet. Enter the bank and cash balances first.',
  OPENING_NOT_BALANCED: (difference: string) =>
    `Debits and credits differ by ${difference}. The opening posts only when they agree. Check the rows, or the partners' capital. Nothing is parked in a difference account.`,
  OPENING_IN_USE: 'Entries have been posted since the opening. Correct it with a voucher instead.',
  OPENING_SECTION_UNKNOWN: 'This part of the opening is not ready yet.',
  SYSTEM_LEDGER_LOCKED: "This ledger is one the app posts to itself (or a partner's own), so it cannot be renamed or made inactive.",
  LEDGER_GROUP_LOCKED: 'This is a group of ledgers. Rename or retire the ledgers under it instead.',
  LEDGER_HAS_BALANCE: (balance: string) => `This ledger still has a balance of ${balance}. Move it to another ledger with a journal voucher first, then make it inactive.`,
  BANK_CODES_FULL: 'There is no free code left for a bank ledger (1121 to 1149). Make an unused bank ledger inactive, or ask for help.',
  BANK_ACCOUNT_EXISTS: (name: string) => `${name} is already in the books with these last digits. Use it, or check the number.`,
  TAN_INVALID: 'A TAN is 4 letters, 5 digits and a letter, like BPLA12345C.',
  IMPORT_HEADER: (header: string) => `The first line must start with ${header}`,
  IMPORT_NO_ROWS: 'The list has no rows under the first line',
  IMPORT_TOO_MANY: (max: number) => `Up to ${max} rows at a time. Split the list.`,
  IMPORT_FORMULA: 'A cell starts like a spreadsheet formula (=, +, - or @). Remove that character.',
  IMPORT_LIST_HAS_ERRORS: 'Some rows of the list have mistakes. Correct them, then add the list again.',
  PARTY_IMPORT_LABOUR: 'Add labourers with the labour list (Labour > Add a gang).',
  PARTY_IMPORT_PARTNER: "Add a partner on its own in Masters, with the profit share, so the partner's ledgers are made with it.",
  PARTY_IMPORT_TYPE: 'Type must be vendor, contractor or client.',
  PARTY_IMPORT_CREDIT_DAYS: 'Credit days: a whole number of days, like 30.',
  PARTY_IMPORT_GSTIN: (gstin: string, reason: string) => `GSTIN ${gstin}: ${reason}. A GSTIN has 15 characters, like 23ABCDE1234F1Z5.`,
  PARTY_IMPORT_SAME_IN_LIST: (row: number) => `Row ${row} of this list has the same name.`,
  PARTY_ALREADY_THERE: 'Already in the books with this name and phone, or this GSTIN.',
  PARTY_SAME_NAME_OR_PHONE: (names: string) => `${names} has the same name or phone. Check it is not the same party before you create another.`,
  // Pass 11, Group 2: quotation, sales and bookings, JV and RERA.
  COMPANY_ADDRESS_MISSING: "Enter the firm's address in Settings before a quotation goes out.",
  COMPANY_GSTIN_MISSING:
    "The firm's GSTIN is not in Settings. A quotation that adds GST then goes out only when its approver confirms it. Whether a firm without a GSTIN may show GST on a quotation: CA to confirm.",
  QUOTE_GSTIN_UNCONFIRMED:
    "This quotation adds GST, and the firm's GSTIN is not in Settings. Enter the GSTIN in Settings, or confirm that it goes out without one. CA to confirm.",
  OPENING_STAGE_ROW: (row: number) => `Row ${row}: choose a booking that is not cancelled, and for a stage, one of its stages.`,
  OPENING_STAGE_DOCUMENT: (row: number) => `Row ${row}: give the old demand or receipt number and its date, on or before the start date.`,
  OPENING_STAGE_AMOUNT: (row: number) => `Row ${row}: a stage carries what was demanded less what was received; money with no demand carries what was received.`,
  RECEIVED_MORE_THAN_DEMANDED: (row: number) => `Row ${row}: more is received than was demanded. Enter the extra as money received with no demand.`,
  BEFORE_ERP_NEEDS_PROOF: (row: number, where: string) => `Row ${row}: choose the proof, filed in Documents on ${where}.`,
  STAGE_BEFORE_ERP_EXISTS: (row: number) => `Row ${row}: this stage is already entered as before the ERP. Enter each stage once.`,
  BEFORE_ERP_ALREADY_DEMANDED: (row: number) => `Row ${row}: this stage already has a demand in the app. Leave it out here, or cancel that demand first.`,
  STAGE_BEFORE_ERP: 'This stage was demanded before the ERP and is in the opening balances, so it is not demanded again.',
  RERA_REGISTRATION_MISSING: 'Book units only after the project is registered with MP RERA, or record why it is exempt. CA or RERA consultant to confirm.',
  RERA_NUMBER_OR_EXEMPT: 'Enter the RERA number or the reason the project is exempt, not both.',
  RERA_EXEMPT_DOCUMENT: 'Choose a paper filed on this project in Documents.',
  OPENING_TRANCHE_ROW: (row: number) => `Row ${row}: choose a land payment of a JV agreement linked to a project, with that project.`,
  OPENING_TRANCHE_AMOUNT: (row: number) => `Row ${row}: enter the amount paid, the date it was paid (on or before the start date) and its cheque or transfer reference.`,
  TRANCHE_BEFORE_ERP_EXISTS: (row: number) => `Row ${row}: this land payment is already entered as paid before the ERP. Enter each one once.`,
  TRANCHE_EXCEEDED_ROW: (row: number, leftRupees: string) => `Row ${row}: only ${leftRupees} of this land payment is left to pay.`,
  // Pass 11, Group 2b: trade-wise quotations.
  TRADE_RATE_EXISTS: 'This trade already has a line with the same description and unit. Edit that line instead.',
  TRADE_IMPORT_TRADE: (text: string) => `Trade "${text}" is not on the list. Use a trade such as Painting, Brickwork or Flooring and tiling.`,
  TRADE_IMPORT_UNIT: (text: string) => `Unit "${text}" is not on the list. Use sq ft, sq m, cu m, cu ft, rft, r m, nos, kg, MT, point or lump sum.`,
  TRADE_IMPORT_RATE: 'Enter each rate in rupees, like 28 or 28.50, or leave it blank.',
  TRADE_IMPORT_GST: 'Enter GST as a percentage, like 18, or leave it blank.',
  TRADE_IMPORT_SAME_IN_LIST: (row: number) => `Row ${row} of this list is the same line. Keep one of them.`,
  TRADE_RATE_ALREADY_THERE: 'Already in the trade rate list.',
  TRADE_RATE_INACTIVE: (line: number) => `Line ${line}: this line of the trade rate list is no longer in use. Choose another line, or type the work.`,
  /** Pass 11, 2b.6: accepting and booking by kind. */
  QUOTE_TIER_REQUIRED: "Choose the tier the client accepted.",
  QUOTE_WORKS_NO_TIER: "A trade works quotation has no tiers. The client accepts the whole priced list.",
  AGREEMENT_TURNKEY_ONLY: "The agreement drafted in the app is for whole-house quotations. For trade works, the client signs the priced quotation. Record that signed copy on the booking.",
  // Pass 11, Group 3: stock and assets, contracts, site and site cash, direct labour.
  OPENING_STOCK_ROW: (row: number) => `Row ${row}: choose the site and the item, and enter a quantity and a rate above zero. The value is the quantity times the rate.`,
  OPENING_ITEM_TWICE: (row: number) => `Row ${row}: this item is already on an earlier row for this site. Enter each item once for a site.`,
  OPENING_STOCK_AFTER_MOVEMENTS: (site: string) => `${site} already has stock movements, so opening stock cannot go in there. Count the site with a stock audit instead.`,
  OPENING_STOCK_UNKNOWN_ITEM: (code: string) => `Item code ${code} is not in the item list. Add the item first, or correct the code.`,
  OPENING_STOCK_QTY: 'Enter the quantity above zero, with up to 3 decimals, like 50 or 12.5.',
  OPENING_STOCK_RATE: 'Enter the rate in rupees above zero, like 350 or 350.50.',
  OPENING_STOCK_SAME_IN_LIST: (row: number) => `Row ${row} of this list has the same item. Keep one of them.`,
  OPENING_STOCK_ALREADY_THERE: 'Already in the opening stock of this site.',
  OPENING_ASSET_ROW: (row: number) =>
    `Row ${row}: choose the site and who holds it, and enter the name, the number of pieces, the day it was bought (on or before the start date) and what it cost.`,
  OPENING_ASSET_ITEM: (row: number) => `Row ${row}: the item must be a tool or a machinery item.`,
  OPENING_ASSET_BELOW_THRESHOLD: (row: number, threshold: string) => `Row ${row}: Tools under ${threshold} a piece are not capitalised. Enter them as opening stock.`,
  OPENING_ASSETS_MOVED: (tags: string) => `${tags} has moved, changed hands or been checked since the opening, so the opening cannot be cancelled. Correct it with a voucher instead.`,
  RATE_CARD_IMPORT_LINE: 'Enter the description (up to 300 letters) and the unit (up to 20).',
  RATE_CARD_IMPORT_MEASURE: (text: string) => `Measure type "${text}" is not on the list. Use area, volume, length, count or direct.`,
  RATE_CARD_IMPORT_RATE: 'Enter the rate in rupees above zero, like 180 or 45.50.',
  RATE_CARD_IMPORT_GST: 'Enter GST as a percentage, like 18 or 0.',
  RATE_CARD_IMPORT_SAC: 'SAC: 4 to 8 digits, or leave it blank.',
  RATE_CARD_IMPORT_SAME_IN_LIST: (row: number) => `Row ${row} of this list is the same line. Keep one of them.`,
  BEFORE_ERP_WO_NOT_ISSUED: 'Work before the ERP goes on an issued work order. Approve the order first.',
  BEFORE_ERP_NEEDS_STATEMENT: "Choose the contractor's signed statement of the work, filed in Documents on this site.",
  BEFORE_ERP_NOT_ON_ORDER: 'Choose a line of this work order.',
  BEFORE_ERP_EXISTS: (item: string) => `${item} already has work entered as before the ERP. Enter each line once.`,
  BEFORE_ERP_MORE_THAN_ORDER: (item: string, qty: string, uom: string) => `${item}: more than the ${qty} ${uom} ordered. Enter at most the order's quantity.`,
  BEFORE_ERP_TDS_MORE: 'The TDS deducted cannot be more than the amount settled.',
  LABOUR_GANG_NAME: "Enter the labourer's name, at least 2 letters.",
  LABOUR_GANG_SKILL: 'Skill must be unskilled, semi-skilled, skilled or highly skilled.',
  LABOUR_GANG_PHONE: 'Phone: 10 to 15 digits, or leave it blank.',
  LABOUR_GANG_RATE: 'Enter the daily rate in rupees above zero, like 500.',
  LABOUR_BELOW_MINIMUM: (skill: string, minimum: string) => `Below the minimum for ${skill} (${minimum}).`,
  HEADCOUNT_NOT_REACHED: (watch: number) => `This site has not had ${watch} workers on a day yet, so there is nothing to answer.`,
  HEADCOUNT_ANSWERED: 'The answer for this site is already recorded.',
  HEADCOUNT_ANSWER_BEFORE: (reached: string) => `The answer date cannot be before the day the headcount was reached (${reached}).`,
  HEADCOUNT_ANSWER_FUTURE: 'The answer date cannot be after today.',
  SITE_FLOAT_FROM: 'Give the float from the office cash or a bank account, not from site cash.',
  SITE_CASH_SHORT: (amount: string) => `Cash short ${amount}. The office gives a float.`,
  SITE_NO_FLOAT: 'No cash given to this site yet.',
  NOT_SAVED_NO_CONNECTION: 'Not saved: the phone has no connection. Your entry is still on this screen. Press Save again when there is signal.',
  NO_CONNECTION: "No connection. Check the phone's signal and try again.",
  // Pass 11, Group 4: users and sign-in, quality and handover, documents and escalation, dashboards.
  USER_PROJECT_UNKNOWN: 'Choose sites that are open. One of the chosen sites is closed or no longer exists.',
  PLACE_EXISTS: 'This site already has a place with that name. Pick it from the list.',
  PLACE_NOT_ON_SITE: 'Pick a place from this site\'s list, or choose Other and type where it is.',
  PLACE_NOT_FOUND: 'This place is no longer on the list. Reload the page.',
  PLAN_HAS_INSPECTION: (name: string) => `${name} has an inspection started, so it stays in the plan.`,
  PLAN_ROW_NOT_FOUND: 'This check is no longer in the plan. Reload the page.',
  STEP_NOT_OPTIONAL: 'This step is needed for every firm, so it cannot be marked not needed.',
  // Pass 11 review fixes.
  BEFORE_OPENING: (start: string) => `The books start on ${start}. Anything before that is in the opening balances. Date this on ${start} or later.`,
  /** Re-review nit: `postOn` is the first open day, later than `start` when the opening's own month is locked. */
  BILL_BEFORE_OPENING: (start: string, postOn: string = start) =>
    postOn === start
      ? `The books start on ${start}. Post this bill on ${start}; its bill date stays as written.`
      : `The books start on ${start}, but that month is locked. Post this bill on ${postOn}; its bill date stays as written.`,
  DEMANDED_MORE_THAN_STAGE: (row: number, most: string) => `Row ${row}: more is demanded than this stage's amount with GST (${most}). Check the figure.`,
  FINAL_ACCOUNT_BY_TRADE_LATER: 'A trade works booking has its own final account by trade. Open it from the booking.',
  BILL_IN_OPENING: (billNo: string, opening: string) => `Bill ${billNo} of this party is already in the opening balances (${opening}). Do not enter it again; pay it against the opening.`,
  OPENING_BILLS_IN_APP: (bills: string) =>
    `These old bills are also entered in the app: ${bills}. Each would be counted twice. Take it out of the old dues, or cancel the bill in the app, then approve the opening.`,
  // Pass 12, Group 1: the job's lines, the client's measurement book and the Job screen.
  JOB_NOT_WORKS: 'This booking is not trade works. Job lines and measurements are only for bookings made from a trade works quotation.',
  COPY_WORKS_ONLY: 'Only a trade works quotation can be copied to another lead. Make a new whole-house quotation for that lead instead.',
  /** `lines`: "Interior paint: 1,520 of 1,450 sq ft", one per line, joined with "; ". */
  JOB_MEASURE_OVER_QUOTED: (lines: string) => `${lines}. Say why it is accepted, and add an extra for the excess.`,
  LINE_ROWS_NOT_ABOVE_ZERO: (line: number) => `Line ${line}: the rows come to zero or less. Check the deductions, or remove the rows and type the quantity.`,
  NOT_VERIFIED: 'Only a verified measurement can take the client\'s signed copy. Have the sheet verified first.',
  SIGNED_COPY_NOT_FILED: "File the client's signed sheet in Documents, under this client or this job's site, then choose it here.",
  // Pass 12, Group 2: running and final bills by measurement.
  STAGE_BILLED_BY_MEASUREMENT: 'This job is billed by measurement. Raise a running bill instead.',
  /** `held`: "The On completion stage is already demanded", or "Running bill 1 is raised". */
  BILLING_MODE_LOCKED: (held: string) => `${held}, so how this job is billed cannot change now. Cancel it first, then change the billing.`,
  /** Review C-1: `stage` is the stage's name. */
  BILLING_MODE_BEFORE_ERP: (stage: string) => `The ${stage} stage was demanded before the ERP, so this job stays billed by stages. Billing it by measurement would bill that work again.`,
  /** Review M-2. */
  BILLING_MODE_SIGNED: 'The final account by trade is signed, so how this job is billed cannot change now. The owner can reopen it while its final bill and credit notes are still drafts.',
  /** Review C-1: an opening row for a stage of a job billed by measurement. */
  OPENING_STAGE_BY_MEASUREMENT: (row: number) => `Row ${row}: this job is billed by measurement, so only an advance stage can be entered as demanded before the ERP. Set the job to bill by stages first.`,
  /** Review I-2: `amount` is "₹1,200.00". */
  WORKS_FINAL_BILL_SHORT: (amount: string) => `${amount} of the final account is not on any line left to bill, so the final bill cannot carry it. Check the bills and credit notes on this booking, then sign.`,
  BOOKING_BILLED_BY_STAGES: 'This job is billed by stages. Raise the stage demands, or change the billing to by measurement first.',
  /** `line`: "Line 1 (Interior paint)"; `most`: "100 sq ft". */
  WORKS_BILL_MORE_THAN_MEASURED: (line: string, most: string) => `${line}: at most ${most} can be billed now. That is what is measured, verified and not yet billed.`,
  WORKS_BILL_UNSIGNED_REASON: 'The client has not signed every measurement sheet on this bill. Say why it is billed now (5 to 300 characters).',
  WORKS_BILL_COVERED_BY_ADVANCE: 'The advance already billed covers this work. Nothing is billed now; it is settled in the final account.',
  INVOICE_FROM_WORKS_BILL: 'This invoice comes from a running bill. Discard it and raise the bill again.',
  JOB_MEASUREMENT_BILLED: (line: string) => `${line} is already billed beyond what would be left measured. Cancel that bill's invoice first, then cancel this measurement.`,
  WORKS_FINAL_ACCOUNT_SIGNED: 'The final account by trade is signed, so its quantities are fixed. The owner can reopen it while its final bill and credit notes are still drafts.',
  WORKS_FINAL_ACCOUNT_IN_USE: "The final bill, a credit note or an extra's demand from this final account has gone for approval or is approved, so the account cannot be reopened. Correct the difference with a lump-sum extra or a credit.",
  /** Re-review N-1: a stage demand, or the demand of an extra by quantity, once the works final account is signed. */
  WORKS_SIGNED_NO_DEMAND: 'The final account by trade is signed, and it already bills this work. Reopen the final account first, then raise the demand.',
  /** Re-review N-1: a waiting credit's note again, once the works final account took the credit off. */
  WORKS_SIGNED_NO_CREDIT_NOTE: 'The final account by trade is signed, and it already took this credit off. Reopen the final account first, then draft the credit note.',
  /** Re-review N-1: withdrawing an agreed credit the signed works final account counts. */
  WORKS_SIGNED_CREDIT_FIXED: 'The final account by trade is signed, and it counts this credit. Reopen the final account first, then withdraw the credit.',
  /** Re-review N-1: withdrawing an agreed extra by quantity once the works final account is signed. */
  WORKS_SIGNED_LINES_FIXED: "The final account by trade is signed, so the job's lines are fixed. Reopen the final account first, then withdraw the extra.",
  /** Re-review N-1: an extra by quantity would add lines to a job whose final account is signed. */
  WORKS_SIGNED_NO_LINES: "The final account by trade is signed, so no lines can join this job now. Reopen the final account first, or make this extra a lump sum.",
  /** Re-review N-3: a client-stage row of the booking is in an opening that is not approved yet. */
  WORKS_FINAL_ACCOUNT_OPENING_OPEN: 'The opening balances hold money of this booking from before the ERP, and they are not approved yet. Approve the opening, or take that row out, then sign.',
  /**
   * Re-review deploy note 2, narrowed by Pass 13 T-1: an old invoice on the job's site in an opening not
   * approved yet, which can still be corrected. `docs` is "B-7" or "B-7 and B-8".
   */
  WORKS_FINAL_ACCOUNT_OLD_INVOICE: (docs: string) => `The opening balances hold old invoice ${docs} of this client for this site, and they are not approved yet. The final account cannot tell what work it billed, so signing could bill that work again. Correct the opening first: enter that bill as a stage demanded before the ERP, or put it on its own site.`,
  /** Pass 13 T-1: the same in an approved opening, which cannot change; the owner checks it once. */
  WORKS_OLD_INVOICE_NOT_CHECKED: (docs: string) => `The approved opening balances hold old invoice ${docs} of this client for this site, from before the ERP. This job was booked before the opening date, so that invoice may have billed some of its work. The owner checks it on the final account and says why signing does not bill it again, then sign.`,
  /** Pass 13 T-1: the owner's check of an old invoice in an opening not approved yet. */
  WORKS_OLD_INVOICE_OPENING_OPEN: 'The opening balances are not approved yet, so correct the old invoice there instead: enter it as a stage demanded before the ERP, or put it on its own site.',
  /** Pass 13 T-1: the check names an opening row that is not an old invoice of this job. */
  WORKS_OLD_INVOICE_UNKNOWN: 'An invoice you checked is not an old invoice of this job in the approved opening. Reload the page and check the list again.',
  /** Pass 13 T-1: an invoice named is checked for this booking already (once per booking). `docs` is "B-7". */
  WORKS_OLD_INVOICE_CHECKED: (docs: string) => `Old invoice ${docs} is already checked for this job, and once is enough. Reload the page to see who checked it and why.`,
  /** Re-review N-1: a before-ERP stage row for a job whose final account is signed. */
  OPENING_STAGE_SIGNED: (row: number) => `Row ${row}: the final account by trade of this job is signed, so none of its stages can be entered as demanded before the ERP now. Reopen the final account first.`,
  /** `line`: "Line 1 (Interior paint)". */
  FINAL_QTY_ABOVE_AGREED: (line: string) => `${line}: the final quantity is above the agreed one. Add an extra for the excess first.`,
  /** `docs`: "Running bill 2 (draft)". */
  /** Pass 12, 2.6: `next` is the first free code with a suffix, "TK-SHARMA-2". */
  DUPLICATE_CODE: (code: string, next: string) => `Project code ${code} is taken. ${next} is free.`,
  WORKS_FINAL_ACCOUNT_DRAFTS_OPEN: (docs: string) => `Approve or discard ${docs} first. The final account counts only approved bills and credit notes.`,
  // Pass 12, Group 3: extras by quantity, and the job's site, labour, stock and quality records.
  EXTRA_AMOUNT_FROM_LINES: 'An extra with lines takes its amount from the lines. Leave the amount empty, or remove the lines.',
  EXTRA_NOT_ABOVE_ZERO: 'An extra that only takes work away is a credit. Record it under Credits.',
  EXTRA_REDUCES_UNKNOWN_LINE: 'A reduction must name a line of this job. Choose the line it lowers.',
  /** `line`: "Line 1 (Interior paint)"; `least`: "980 sq ft". */
  EXTRA_REDUCES_BELOW_DONE: (line: string, least: string) => `${line}: ${least} is already measured or billed, so the line cannot be lowered below that.`,
  EXTRA_LINE_INCOMPLETE: 'A typed line needs its trade, unit and rate. Pick a line from the rate list, or fill in all three.',
  EXTRA_LINES_ONLY_WORKS: 'Lines by quantity are only for a trade works booking. Enter a lump sum for this extra.',
  EXTRA_BILLED_BY_MEASUREMENT: 'This job is billed by measurement, so this extra is billed with its lines on a running bill. Measure its lines, then raise a running bill.',
  EXTRA_PLAN_CHANGE_ANSWER: 'This project is registered under RERA. Say whether the extra changes the sanctioned plan or specification.',
  EXTRA_PLAN_CHANGE_PAPERS: "Attach the allottee's signed consent and the architect's or engineer's note before agreeing. RERA consultant to confirm.",
  UNIT_NOT_LANDOWNER: "Only a unit of the land owner's share can be named. A unit for sale is booked, not quoted as works.",
  /** Pass 12, 3.4: `job` is the other job's project code. */
  ATTENDANCE_MORE_THAN_A_DAY: (name: string, job: string, date: string) => `${name} already has a full day on ${job} for ${date}.`,
  EXTRA_LINES_MEASURED: 'A line of this extra is already measured, so it cannot be withdrawn. Cancel those measurements first, or record a credit.',
  TRADE_NOT_ON_JOB: "That trade is not on this site's job. Choose one of the job's trades, or Not assigned.",
  SITE_CASH_ITEM_QTY: 'Give the item and the quantity bought together, or leave both empty.',
  SITE_CASH_KHARCHI_ITEM: 'Kharchi is cash given to a labourer, so it buys no item. Record what was bought as a spend.',
  /** Pass 12, 3.9: `held` is "30 boxes". */
  CLIENT_MATERIAL_MORE_THAN_HELD: (held: string) => `Only ${held} of the client's material is with us. Record what was received first, or lower the quantity.`,
  CLIENT_MATERIAL_PHOTO: "Received and broken material need a photo. Take one and file it in this site's Documents.",
  UNKNOWN_TRADE: 'Choose a trade from the list, or leave it empty for a whole-house check.',
  /** Pass 12, 3.11: the same check as DLP_SHORTER_REASON, against the works quotation. */
  DLP_SHORTER_THAN_QUOTED: (months: number, quoteNo: string) => `The quotation${quoteNo ? ` ${quoteNo}` : ''} offers ${months} months of defect repair. Say why this note gives fewer, in 5 to 300 characters.`,
  WORKS_HANDOVER_UNIT: "A job's completion note keeps the booking number in place of a unit, so the unit cannot be changed.",
  MATERIAL_LIST_EMPTY: 'Nothing is left to order: no line with work still open has a norm. Add norms to the list lines, or check what is measured.',
  // Pass 12, Group 4: cost and profit per line.
  /** 4.2: `line` is "Line 1 (Interior paint)"; `rate` and `cost` are "₹14.00 per sq ft". */
  WO_RATE_ABOVE_COST_REASON: (line: string, rate: string, cost: string) => `${line}: his rate ${rate} is above our cost ${cost}. Say why it is agreed (5 to 300 characters), or lower the rate.`,
  JOB_MEASUREMENT_COPIED: "This client measurement is already copied into the contractor's book for this order. Open that copy instead.",
  /** Review M-7. */
  JOB_MEASUREMENT_COPIED_LIVE: "The contractor's measurement book was copied from this sheet. Cancel that copy first, then cancel this measurement.",
  /** 4.3: `left` is "₹4,000". */
  OPENING_ADVANCE_MORE_THAN_LEFT: (left: string) => `Only ${left} of this advance from before the ERP is left to apply. Apply ${left} or less.`,
  PAY_BILL_MORE_THAN_DUE: (bill: string, amount: string) => `${bill}: this is more than can be paid on this bill now. Pay ${amount} or less.`,
  PAY_BILL_NOT_OPEN: 'A bill ticked is not a posted bill of this party. Reload the list and tick again.',
  JOB_LINE_NOT_ON_SITE: "A line ticked is not a line of this site's job. Reload the job and tick again.",
  OPENING_ADVANCE_RECOVERED: "Part of this advance is already recovered on an RA bill, so it cannot be taken off the order. It is recovered on the order's next bills.",
  NOTHING_TO_COPY: "Nothing on this client measurement can be copied: none of its lines is on this order in the same kind of unit. Link the job's lines to this order first.",
  // Pass 13, Group 1: the site and the phone.
  /** 1.1: a save with no signal is kept in the phone's outbox (not an error: shown once, then the form clears). */
  OUTBOX_SAVED: 'Saved on this phone. It will send when there is signal.',
  /** 1.2: a spend paid from the supervisor's own UPI needs its reference. */
  UPI_REF_REQUIRED: 'Enter the UPI reference (UTR) of the payment from your phone. It is the 12-digit number on the payment screen.',
  OWN_UPI_OFF: 'Spends from your own UPI are not allowed now. Pay from the site cash, or ask the office.',
  OWN_UPI_SPEND_ONLY: 'Only a spend can be paid from your own UPI. Kharchi is given from the site cash.',
  OWN_SPEND_REPAY_FROM: 'Repay from the office cash or a bank account, not from site cash.',
  OWN_SPEND_NOT_OWED: 'A spend ticked is not owed to this person now: it is not approved yet, or a repayment for it is already made. Reload the list and tick again.',
  // Pass 13, 1.3.
  STOCK_LEVEL_NOT_FOUND: 'This item or site was not found. Reload the page.',
  // Pass 13, 1.4.
  METER_END_BELOW_START: 'The closing meter reading is below the opening one. Check both readings.',
  METER_DATE_OUTSIDE: 'Pick a day from when the hire began up to today, and not after it went off hire.',
  METER_READING_KIND: 'This hire is not charged that way. Enter the meter readings for a hire by the hour, or the trips for a hire by the trip.',
  // Pass 13, 1.5.
  CURING_DAY_OUTSIDE: 'Tick a day from the day after the pour up to the curing date, and not after today.',
  CURING_NOT_SET: 'Ask the engineer to fill curing days in Settings.',
  PROPS_OUT_ENGINEER: (after: string) => `Props are due out after ${after}. To take them out earlier, enter the engineer's name and the reason.`,
  PROPS_OUT_RECORDED: 'Props out is already recorded for this pour.',
  PROPS_OUT_BEFORE_POUR: 'Props cannot come out before the pour date.',
  // Pass 13, 1.6.
  CERTIFICATE_OR_REASON: (item: string) => `${item} needs its test certificate photo, or "Not given" with the reason. Add one on the delivery line.`,
  CERTIFICATE_NOT_ON_DELIVERY: 'Add the certificate photo to this delivery first, then pick it.',
  GRN_LINE_NOT_FOUND: 'This line is no longer on the delivery. Reload the page.',
  POUR_DELIVERY_SITE: "Pick deliveries received at this pour's site.",
  // Pass 13, Group 2: money coming in.
  /** 2.1 */
  OPTIONAL_WORKS_ONLY: 'Only a trade works quotation can have optional lines. A whole-house quotation offers its three packages instead.',
  OPTION_NOT_ON_QUOTATION: 'An option ticked is not an optional line of this quotation. Reload the quotation and tick again.',
  /** 2.2 */
  RATE_ANALYSIS_INCOMPLETE: 'An item in this line\'s norms was never bought, so its cost cannot be worked out yet. Keep the typed cost until it has a price.',
  /** 2.4 */
  PROMISE_ABOVE_UNPAID: (unpaid: string) => `The promised amount is more than the ${unpaid} still unpaid on this demand. Enter ${unpaid} or less.`,
  NOTHING_UNPAID: 'Nothing is unpaid on this demand, so there is no call to log.',
  PROMISE_DATE_PAST: 'A promised date or next call date cannot be before today.',
  /** 2.5 */
  CHEQUE_DUPLICATE: (number: string) => `Cheque ${number} from this client's bank is already in the cheque list. Open it there instead of entering it again.`,
  CHEQUE_NOT_IN_HAND: 'This cheque is already deposited. Open its receipt from the cheque list.',
  CHEQUE_NOT_DUE: (date: string) => `This cheque is dated ${date}. Deposit it on or after that day.`,
  CHEQUE_TO_BANK: 'A cheque goes into a bank account, not cash in hand. Pick the bank it was paid into.',
  CHEQUE_NOT_DEPOSITED: 'Only a deposited cheque whose receipt is approved can be marked cleared or returned.',
  CHEQUE_LINE_MATCHED: "This cheque's bank statement line is matched. Unmatch it in Bank reconciliation first, then record the return.",
  CHEQUE_RETURN_BEFORE_DEPOSIT: 'A cheque cannot come back before the day it was deposited.',
  CHEQUE_RETURN_FUTURE: 'The day the cheque came back cannot be after today.',
  CHEQUE_NOT_RETURNED: 'Record the return of this cheque first.',
  CHEQUE_ALREADY_REVERSED: 'The receipt of this returned cheque is already reversed.',
  /** 2.6 */
  REFERRER_NOT_REFERRAL: 'Only a lead that came by referral can name who sent it. Set the source to Referral, or clear Referred by.',
  REFERRER_NOT_CLIENT: 'Pick one of our clients as the person who sent this lead.',
  /** 2.7 */
  LAND_SALE_NO_GST: 'This project sells land, which is billed without GST on a bill of supply (CA to confirm). Set the GST rate to 0%, or change the project\'s GST scheme.',
  GST_SCHEME_NEEDS_OWNER: 'This project already has an approved invoice, so only the owner can change its GST scheme.',
  PLOT_FIELDS_ONLY_FOR_PLOT: 'Length, breadth, road width, corner and khasra number are for a plot. Set the unit kind to Plot, or clear them.',
  PLOT_AREA_NOT_LENGTH_BREADTH: (area: string) => `A plot's area is its length × breadth, ${area} sq ft here. Clear the area or enter ${area}.`,
  UNIT_AREA_REQUIRED: 'Enter the area, or for a plot its length and breadth.',
  /** 2.8 */
  AUTHORITY_NOT_FILED: "File the buyer's written authority in Documents under the buyer first, then choose it here.",
  PASS_THROUGH_NO_TDS: "Money received for the buyer's stamp duty or registry has no TDS. Enter the full amount without TDS.",
  PASS_THROUGH_WITHDRAWN: 'This charge was withdrawn. Add it again if it is still to be paid.',
  PASS_THROUGH_PAID: 'This charge already has a payment. Cancel that payment first to withdraw it.',
} as const;
