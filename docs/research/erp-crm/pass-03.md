# Pass 3 · Connecting changes to their original records

Research opened on 13 December 2026. See [Pass 3 verification](../../reviews/pass-03.md) for the results.

## Invoices reversed in another month

[Microsoft Dynamics 365 Finance](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/reverse-journal-posting) distinguishes a transaction’s original date from the date chosen for a reversal, including when the original period has closed. [ERPNext’s immutable ledger](https://docs.frappe.io/erpnext/immutable-ledger-in-erpnext) retains the history behind corrections and explains how to inspect cancelled entries. The products illustrate reconciliation workflows. Neither determines Aghora’s GST filing treatment.

Aghora's [GST summary](../../../apps/api/src/reports/gst-summary.ts) includes currently posted invoices by invoice date. Its [journal](../../../apps/api/src/accounting/posting.ts) keeps the original posting and a dated reversal. The isolated case confirmed that an invoice dated 18 November and cancelled on 5 December disappears from both months’ current posted-invoice output. The tax accounts still show ₹1,800 in November and −₹1,800 in December. This also occurs with November locked. Reversing in the same month nets to zero. Locking the reversal month rejects the attempt.

Show an additional read-only section in Reports → GST summary for cancellations spanning two months. Require report access. Match both sides to the exact invoice, preserve the signs of the selected month’s journal lines and offer a separate CSV. Test intrastate and interstate amounts, multiple invoices, year boundaries, zero tax, unrelated journals, same-month cancellation and a refused reversal. Preserve current posted summary totals, the ordinary CSV, outward statements and all ledger entries. Do not imply a new tax policy.

## Negotiated allowances

[Buildertrend’s selection workflow](https://buildertrend.com/help-article/selections-and-allowances-overview/) ties options to a client allowance and shows how much remains when the client approves a choice. [Its advanced selection guide](https://buildertrend.com/help-article/advanced-selections-overview/) describes comparing approved options against the original allowance. The references apply to the design of the comparison. They cannot set the commercial terms for Aghora.

The existing [agreement editor](../../../apps/web/src/routes/sales/AgreementFields.tsx) accepts a free-text description and an included amount per unit. A fictional flooring upgrade used ₹80 per sq ft while the package specification described ₹100. For 200 sq ft at ₹150, the entered allowance yields ₹14,000 and the package figure would yield ₹10,000 before GST. Both could be deliberate. Show the agreed specification while the operator negotiates, distinguish explicit overrides and preserve the saved terms with their revision. Never infer a rate solely from free text. Check that an edited allowance updates the net change once, the stage totals still balance and a previous agreement remains reproducible. Keep staff instructions out of client PDFs.

## Sales attention and totals

The [Pipedrive dashboard guide](https://support.pipedrive.com/en/article/insights-dashboards) describes filters that change what is displayed. The [Freshsales Sales Essentials guide](https://crmsupport.freshworks.com/support/solutions/articles/50000009799-what-is-sales-essentials-dashboard-) scopes results by owner and date. The [ten dashboard studies](../dashboards/pass-03.md) separate tasks, lead stages and financial summaries. The office needs a way to see its own due work while keeping team totals legible. The existing open-task endpoint returns at most 1,000 rows. A task can belong to another staff member even when the lead owner stays the same.

Count all open tasks through the current IST date before paging. Count contributing leads once, show the assignee for each task and keep company totals separate. Check two tasks on the same lead, 1,003 due activities for one person, the same date across tabs, a role change, and an interrupted read. Preserve open tasks on won leads where they still require action. Keep cancelled and completed tasks out of the queue.

Aghora's [quotation detail](../../../apps/api/src/sales/quotations.ts) blocks acceptance after expiry or while a newer active version exists. The former summary continued counting an expired quote, an older version with a pending revision and proposals on closed leads. The booking calculation also accepted every future date after the first of this month. Require a valid sent proposal on an open lead, look for a higher non-cancelled revision matching the same document and lead, and include the validity date itself. Show accepted packages separately. Count non-cancelled bookings from month start through today. Keep the quotation total including GST separate from booked value before GST and the outstanding ledger balance.

Making the summary transaction read-only exposed two commission updates on every read. Compare the voucher state without synchronising the commission in the dashboard. Check that the amount moves from payable to paid after posting and remains identical on the underlying commission record before and after the dashboard request. Commission processing elsewhere remains a separate review.

## Supplier and contractor cancellation dates

[Microsoft Dynamics vendor invoice dates](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/vendor-invoice-dates) distinguishes receipt, supplier invoice, posting and due dates. [ERPNext price adjustments](https://docs.frappe.io/erpnext/debit-note-for-price-adjustment) retain a connection to the source invoice and explain how to check the balances. For Aghora the design implication is to expose the original record and its correction together. Local cancellation rules stay in effect.

In disposable data a November supplier bill posted ₹630 of eligible input tax and its December reversal posted −₹630. The existing posted-document summary showed neither after cancellation. The same result occurred for the interstate fixture. Reusing the supplier’s invoice number for a new December bill gave a different internal number and UUID. A separate contractor running account bill had +₹1,800 in the original month and −₹1,800 on the date of reversal. Source, journal and existing-report checks passed. Four probes failed at the missing input comparison. Controls for same-month cancellation, no eligible credit and rejection in a locked reversal period passed.

The [signed input comparison](../../../apps/api/src/reports/inputReversals.ts) follows the original journal ID, type and bill ID, then the reversal reference. The row for the selected month uses debit less credit on the three input tax accounts. Expenses that only carry tax as cost contribute nothing. The project name is the current label of the header project. A purchase bill split across sites without a header project has a blank project field. This report does not assign the bill to a site from a single line. The separate CSV identifies the source, project, bill, both journal IDs and the dates actually posted. The ordinary report and statement CSV still use posted documents.

## GSTR-2B review after an amendment or cancellation

| Source inspected | Workflow observed | Aghora check |
| --- | --- | --- |
| [Zoho Books on a transaction shown as missing](https://www.zoho.com/in/books/kb/gst/transactions-shown-as-missing-in-zoho-books.html) | Supplier registration and invoice references matter when investigating an apparent omission. Tax differences can have a separate classification. | Resolve a literal invoice reference before punctuation-insensitive candidates. Match the invoice financial year even when the portal month differs. Reusing a reference after cancellation must leave two distinct bill IDs. |
| [TallyPrime reconciliation](https://help.tallysolutions.com/gstr-2b-reconciliation/) | The transaction view separates value differences from a supplier reporting in another period. | November's missing-in-2B hold must no longer count once the exact same source is linked in December. An unrelated replacement stays outstanding. Opening the original bill and deliberately reconciling again must work on a phone. |
| [GST portal manual for GSTR-2B](https://tutorial.gst.gov.in/userguide/returns/Manual_gstr2b.htm) | The portal separates available, unavailable, reversed and rejected credit and allows inspection of individual amended documents. | An invoice with matching values can still need review when the imported record marks credit unavailable. Keep its stated tax visible. Exclude unavailable amounts from the estimate of unclaimed credit. Check a changed split with the same total and an amount under one rupee. |

The existing comparison reused a decision if the normalized reference, bill and mismatch category stayed the same. In a disposable database an accepted mismatch remained accepted after the supplier changed the tax. Two simultaneous operators could overwrite a note. Three simultaneous imports could leave three active statements. Repeated rows could also trigger a server error by reusing a primary key.

The [evidence comparison](../../../apps/api/src/gst/reconciliationEvidence.ts) compares the saved source and imported business fields, including the individual tax heads. Only equivalent evidence retains a decision. An exact duplicate supplier, invoice and date in a single import is rejected before replacing anything. Reviews and imports use a transaction lock within this single-company application. New clients send the decision revision, and reopening retires the previous review ID. The previous and replacement identities appear together in the audit entry. Tests check changed values, new tax splits, duplicate input, concurrent imports, reopening, cancellation, escalation and matching across financial years.

The result is a staff review aid. There is no return submission, journal posting, automatic acceptance or supplier payment here. Existing suppliers still use their current master registration when building the books side. A future change should preserve the verified registration at posting. No historical identity was inferred in this work.

## Daily labour and job costs

[Procore's manpower entry guide](https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-manpower-entries) records people by company and separates worker count from time. Its [daily log review workflow](https://v2.support.procore.com/product-manuals/daily-log-project/tutorials/approve-or-reject-daily-log-entries) returns rejected entries for resubmission. [Dynamics 365 Project Operations](https://learn.microsoft.com/en-us/dynamics365/project-operations/actuals/actuals-overview) records project actuals and uses correction journals to revalue eligible work.

In Aghora, a daily report with three contractor staff and one direct labourer showed three on the register and four in detail. A returned draft could also show the last submission's count. Use the project and work date to count each direct attendee once, including a half day, and add the entered contractor numbers. Compare that result across the register, editor and detail. Keep submitted and reviewed counts fixed. Test a second attendance entry during an unsaved report edit and a definitive access denial followed by a failed retry.

The task report mixed historical pay rates with today's overtime and hours settings. In the [payroll regression](../../../apps/api/src/site/paySnapshots.test.ts), compare each reserved day with the settings captured for that sheet. Reconcile a multi-task sheet down to a paise even when the requested range begins halfway through it. Continue to estimate unreserved time using the current settings. These tests concern reporting. They leave the original wage journals intact.

## Booking cancellation and commission settlement

[ERPNext's partner guide](https://docs.frappe.io/erpnext/sales-partner) separates operational commission tracking from accounting for approved payables. [Dynamics 365 Finance payment reversal](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/reverse-vendor-payment) describes undoing a settlement, while its [vendor transactions view](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/vendor-transaction-list-page) links settlements and related vouchers. These product patterns do not decide Aghora's entitlement policy.

A posted commission in the synthetic case left ₹1,000 brokerage and ₹20 withholding. Payment settled ₹980. Cancelling the booking after payment preserved the accrual. Reversing the transfer then restored ₹980 payable. In the control where cancellation preceded payment, the accrual itself reversed. Both outcomes must reconcile to their journals.

The prior booking and partner views ran settlement updates on reads and could clear the voucher reference. The staff ledger could then show a payable without identifying the cancelled booking. Compare the [ledger, partner, booking and summary views](../../../apps/api/src/sales/commissionReversal.test.ts) against the same vouchers. Retain the last cancelled link while available. When a payment is retried, check the operator, booking, stage, net and prior voucher under lock. Reject stale inputs and competing duplicate drafts. No new rule on commission forfeiture or tax rates follows from this work.

## JV payment classification

[ERPNext's immutable ledger](https://docs.frappe.io/erpnext/immutable-ledger-in-erpnext) preserves posted amounts and adds reversing rows on cancellation. [Business Central's reversal workflow](https://learn.microsoft.com/en-gb/dynamics365/business-central/finance-how-reverse-journal-posting) corrects a posting with an offsetting entry. Neither source determines the commercial split of a JV parcel.

Aghora displayed a ₹2,500 payment as a land advance after an editor changed the tranche kind. The journal still debited refundable deposits. Check the live payment links while holding the same locks used for payout. Allow names and terms to change within existing constraints. Prevent a reclassification until all posted payments have been explicitly reversed. Check partial payments, simultaneous approval and an old draft where the classification changed before posting. See [tranche classification tests](../../../apps/api/src/jv/trancheClassification.test.ts).

## Inventory units and supplier rates

[NetSuite's item unit setup](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2212390.html) restricts changes to an assigned unit type. [Business Central's unit guide](https://learn.microsoft.com/en-us/dynamics365/business-central/inventory-how-setup-units-of-measure) distinguishes the base inventory unit and explicitly converted purchasing or sales units.

Aghora has one inventory unit and no conversion ratio. In the fixture, a purchase order retained ten bags while the master edit changed the same stock to ten kilograms. A supplier rate also needs its original denominator. Protect the unit after the first recorded rate, indent, order, delivery, stock entry, norm, equipment or site quantity. Do not infer a conversion or rewrite existing data. Allow corrections on unused items. Verify a transaction racing the first rate and a zero balance with movement history in the [unit tests](../../../apps/api/src/procurement/unitIntegrity.test.ts).

## Lost stock issue response

[ERPNext's Stock Entry](https://docs.frappe.io/erpnext/stock-entry) reduces the source warehouse on a material issue. [Stripe's request replay documentation](https://docs.stripe.com/api/idempotent_requests) explains using a repeatable request key and comparing parameters when a client loses the response. Aghora uses this retry principle locally. No payment provider is involved.

The old stock form sent another independent write after a dropped reply. Sufficient stock meant that retry could post the same physical use twice. An exhausted balance could hide the original request. Give each issue a unique operator-scoped identity, compare site, item, quantity, work date and note, and serialize lookup with creation. Before retry, distinguish a saved movement from an authoritative missing result. Preserve the exact request through reload and deny a different operator or inaccessible site. Reconcile the quantity, value, journal, audit and supervisor response. See the [request tests](../../../apps/api/src/procurement/stockIssueRequest.test.ts).

## Material requests and competing site edits

[ERPNext Material Request](https://docs.frappe.io/erpnext/material-request) distinguishes a saved requirement from submission for procurement. The [request replay reference](https://docs.stripe.com/api/idempotent_requests) also separates the identity of one attempt from a new business instruction. For Aghora, entering a note on an older phone must preserve a second user's corrected quantity.

- An earlier tab with five bags replaced a newer requirement for twelve. The same tab could submit a different revision to the one it reviewed. Reproduce the race across save, submit, return and concurrent attempts. Verify that the server checks the revision under lock before changing lines or allocating a number.
- A reassigned supervisor could replace the original project with the newly permitted project while editing. Check both projects, discard previously refused cached details and bind the new request to the initiating operator.
- Interrupt the initial save before and after delivery. A recognized retry must return the saved indent, including later changes. A user who asked for submission still needs to review an uncertain creation. Preserve a single original request through a same-tab reload and require an explicit draft retry when no visible result is found. See [revision cases](../../../apps/api/src/procurement/indentRevision.test.ts) and [browser scenarios](../../../e2e/site-review.spec.ts).

## Reinspection after a checklist change

[Procore's reinspection workflow](https://v2.support.procore.com/product-manuals/inspections-project/tutorials/reinspect-closed-inspections/) creates a follow-up to verify corrections. Its [template change history](https://en-gb.support.procore.com/products/online/user-guide/company-level/inspections/tutorials/view-the-change-history-of-an-inspection-template) records changes to the underlying master. Aghora uses an additional constraint because a successful reinspection may release a billing hold.

The reproduction replaced two structural checks with a finishing check in the master. An inspector could then clear the structural failure by inspecting paint. Copy the original project, stage, milestone, template name and ordered check definitions, including critical flags and hints, with blank results and fresh evidence. A retired template remains usable for that follow-up only. Incompatible historic work must remain visible for correction. Verify explicit return and replacement, sign-off and cancellation with [reinspection snapshots](../../../apps/api/src/quality/reinspectionSnapshot.test.ts) and [work order holds](../../../apps/api/src/contracts/quality-gate.test.ts).

## First document upload and later versions

[Google Drive file creation](https://developers.google.com/workspace/drive/api/guides/create-file) documents reserving a file identity before the upload so a lost response can be retried safely. [Procore document versions](https://v2.support.procore.com/product-manuals/documents-company/tutorials/upload-a-new-version-of-a-file-in-the-company-level-documents-tool) let staff decide whether a matching filename is a new version. Identical titles or filenames are insufficient grounds to merge two intentional filings.

Six simultaneous deliveries of one upload previously created six documents. Give one initial upload a creator-scoped identity, retain a private fingerprint for comparison and show the current authorized record after renewal. A hidden file and a missing one should look alike. After an interrupted upload, confirm before retrying, retain the original key and require a matching file on reload. Check that a retry adds no file, version, audit event or expiry reminder. See [filing tests](../../../apps/api/src/dms/createRequest.test.ts) and [browser coverage](../../../e2e/document-retry.spec.ts).

## Dated cash and outstanding work

[Business Central cash flow](https://learn.microsoft.com/en-us/dynamics365/business-central/finance-cash-flow-overview) draws from cash accounts, open receivables and purchasing commitments. [Dynamics 365 Finance](https://learn.microsoft.com/en-us/dynamics365/finance/cash-bank-management/cash-flow-forecasting) distinguishes liquidity accounts from the payment timing used for purchasing and sales. These examples support a distinction between money already posted to a dated account and money still expected. Neither supplies project splits for an unassigned payment.

The previous opening included future entries. A selected project could also start from the entire company balance. [Cash timing tests](../../../apps/api/src/analytics/cashTiming.test.ts) reproduce both conditions and vary the dates of receipts, payments, reversals, non-cash credits and wages. Load one consistent ledger view, start from entries through today in India, place dated future cash in its own period, and estimate only the outstanding remainder. Keep a project label only for money attributable to that project. Compare the [weekly table and individual movements](../../../e2e/cash-timing.spec.ts) to the paise after a failed request and a project change.

## Who can still act on a notification

[Business Central approvals](https://learn.microsoft.com/en-us/dynamics365/business-central/across-how-use-approval-workflows) offer both a review list and a notification link to an individual record. These must stay consistent when the recipient changes sites or roles. [GitLab's pagination guide](https://docs.gitlab.com/development/database/pagination_performance_guidelines/) explains why timestamps alone lose a stable order. Its [keyset guide](https://docs.gitlab.com/development/database/keyset_pagination/) describes a cursor built from ordered fields. That addresses ordering only. Every request must also recheck access.

With 65 notifications in one transaction, filtering by the last timestamp skipped the remaining 35. A former supervisor could see the old site's decision and escalation. A former accountant could see a GST hold note. Verify [the original delivery stays intact](../../../apps/api/src/alerts/notificationPages.test.ts) while list, count and both read actions exclude inaccessible rows. Also test a role change in an open page, a failed second page, a newer arrival, a deleted boundary row, microseconds, and legacy clients that only send a date. Compare the surfaced record to the notification target.

## Filing evidence when a write fails

[Frappe's private attachment guide](https://docs.frappe.io/framework/help/how-do-i-control-who-can-see-uploaded-files-and-attachments) ties file access to the parent record and describes uploader exceptions. Aghora rechecks current document access even for the uploader. Access checks alone cannot protect a file stored without a parent. [Node's filesystem reference](https://nodejs.org/api/fs.html#fspromiseslinkexistingpath-newpath) describes publishing a second name for a file via a hard link. This is a local storage mechanism. It provides no database transaction guarantee.

In Aghora a failed audit write could leave bytes on disk without the record. Run [storage failure tests](../../../apps/api/src/dms/storageRollback.test.ts) for the first document, an additional version and a normal attachment. Check database rows, history, actual stored bytes, a failed stream, a competing writer and a lost commit reply. Publish complete files under new keys only after metadata and audit work succeeds. Never infer from an interrupted reply that a stored file can be deleted.
