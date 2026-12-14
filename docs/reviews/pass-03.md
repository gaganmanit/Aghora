# Pass 3 · Full product verification

Pass 3 was deployed on 13 December 2026 at 10:20 IST. [Pass 2](pass-02.md#production-verification) was the preceding release.

## Invoice and reversal dates

The [initial investigation](../research/erp-crm/pass-03.md#invoices-reversed-in-another-month) reproduced three cross-month differences and two controls. The new [journal comparison](../../apps/api/src/reports/invoiceReversals.ts) joins the issued invoice to its own posting and its matching reversal, using the canonical tax accounts. The [report route](../../apps/api/src/reports/routes.ts) reads both views within one read-only snapshot. Staff can see the two dates and export the signed monthly movements separately. Original tax calculations and the standard GST CSV remain unchanged.

- The first route run had three failures for missing data, permission and date handling. The old browser view lacked the section. A review also reproduced HTTP 500 for year zero. The shared report month check now returns a validation error for that input.
- 47 report, GST and sales API tests passed, including seven dedicated journal comparisons. All 15 report UI tests passed. Three typechecks, strict browser-spec compilation and API and web builds passed.
- [Browser regression](../../e2e/invoice-period.spec.ts) passed in Chromium and WebKit. An explicit isolated fixture and exact fictional company registration are required for the test. It checked the dates, positive and negative CGST and SGST, two downloaded CSV rows and no mutations while reporting. [November desktop](pass-03/invoice-period-1440.png) and [December phone](pass-03/invoice-period-390.png) were inspected.
- The first comparison covered sales invoices. [Purchase and contractor bill comparisons](#supplier-and-contractor-input-tax) followed.

## Sales follow-up and negotiated allowances

[Invoice checkpoint b51724c](https://github.com/gaganmanit/Aghora/commit/b51724ca27631718de986133bd230aeda6d4df9c) passed [push](https://github.com/gaganmanit/Aghora/actions/runs/49039322240) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49039326866) checks on release-1. Main stayed unmerged.

### Agreement comparison

The [upgrade comparison](../../apps/web/src/routes/sales/AgreementFields.tsx) shows the package wording, quotation version, manually negotiated allowance and unit in the editor and revision preview. It reads the same quotation as the displayed agreement. Booked and historical agreements use saved snapshots. It never parses prices from a sentence or changes the agreement.

Six new tests failed before implementation. Thirteen agreement interface tests passed, including a package switch, a competing save, multiline specifications and the original wording after a revision. In the isolated browser case the Premium specification showed ₹100 per sq ft. The operator entered ₹80 against a price of ₹150. The 200 sq ft upgrade stayed at ₹14,000 before GST. A reload and history check preserved it. Opening the comparison made no save request. The sample agreement still totalled ₹40,35,600 with GST after the other changes. The comparison prompt and internal explanation were absent from the PDF. The test also went through the existing separate signing and signed-copy flow.

[Phone comparison](pass-03/upgrade-wording-mobile.png) · [Saved revision on desktop](pass-03/upgrade-wording-history.png) · [Negotiation research](../research/erp-crm/pass-03.md#negotiated-allowances)

### CRM and sales totals

The fourth dashboard choice is **Sales follow-up**. The [research](../research/dashboards/pass-03.md) connects ten dashboard examples with the [implementation](../../apps/web/src/dashboards/SalesFollowUp.tsx). Users can follow their own tasks or the whole team, switch between overdue and due today and open the relevant lead. Pipeline links retain stage selection through navigation. All three earlier choices remain available.

- Four summary regressions exposed future bookings and stale, revised or closed-lead proposals. Three new queue tests initially reached a missing route. Five dashboard tests failed before registration, and three lead-navigation tests initially failed. The [queue](../../apps/api/src/sales/followUpQueue.test.ts) covers office permissions and 1,003 tasks for one lead with six rows per page. The legacy follow-up list retains its own result limit.
- A read-only transaction exposed a commission update on the summary path. A posting test now verifies payable and paid figures before and after posting without the dashboard mutating the source. The [summary](../../apps/api/src/sales/summary.ts) aggregates each quotation once using its applicable tier. An accepted quotation includes GST. A booking uses the agreement value before GST and includes pre-bookings. Only live, sent open proposals use the Smart estimate.
- Independent review prompted a midnight refresh independent of network completion, a read-only snapshot for the summary, explicit list destinations and distinct GST labels. Supervisor access, removal of previously visible information after a permission change, retry, empty outcomes, date rollover and navigation were checked.
- The first WebKit outage test received a real HTTP 200. The sales test now disables the service worker for fault injection and waits for the intended HTTP 503. The agreement and invoice tests use normal service workers. As the fixture grew, Chromium exposed an early read between pages. The test now waits for the actual requested page to render before locating another lead.

[Desktop queue](pass-03/sales-follow-up-desktop.png) · [Phone filters](pass-03/sales-follow-up-mobile.png) · [Sales totals](pass-03/sales-totals-desktop.png)

### Checkpoint verification

The isolated suite passed 129 API tests across sales, reporting, GST and sales invoices and 150 web tests across sales and dashboards. Some existing interface fixtures still log missing mock handlers for unrelated shell requests. The three typechecks, strict compilation of both new browser specs and both production builds passed. Chromium and WebKit each completed the agreement, invoice comparison and dashboard workflows. The dashboard test includes 320 and 390 pixel checks, personal choice and restoration, pagination, a direct lead, Back, a stage drill-down and recovery. The 732 non-document files in the checkout matched the verified copy.

At this checkpoint the dashboard and comparison were ready for cross-module and previous-client checks.

## Save draft during an update

[The preceding dashboard checkpoint](https://github.com/gaganmanit/Aghora/commit/256994861aced355aabbaf4b63a088cfc1161bd2) passed both [push](https://github.com/gaganmanit/Aghora/actions/runs/49041538576) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49041542772) checks. Rehearsing the transition from the deployed Pass 2 application preserved the Premium selection, PDF module and unsaved note. The screenshot also showed the temporary update notification over Save draft. At 390 and 1440 pixels, a browser hit test at the centre of the enabled button reached the notification instead.

[The notice](../../apps/web/src/components/UpdateNotice.tsx) now uses the app header. It coalesces repeated update callbacks, stays until dismissal or app restart, and leaves the worker waiting. No automatic reload or save is triggered. Print views exclude the notice. Review exposed that a taller header can obscure sticky table headings, the agreement summary, the running account bill panel or a recovery prompt. The notice measures its own height and releases the extra space when dismissed.

- [Phone](pass-03/update-notice-390.png) and [desktop](pass-03/update-notice-1440.png) checks ran from the new build with a different verified worker queued locally. The Save draft button received the centre-point hit in both cases. A width change updated the scroll offset. Dismissing the message restored the offset and retained the local note without a write.
- The separate transition from the exact live Pass 2 web files to the new build passed three Chromium and two WebKit scenarios. Both sets of proposal PDFs parsed. The prior app still uses its original notification during its first update. Staff can dismiss it before saving.
- All 188 selected web tests across components, contracts, dashboards and sales passed, as did three typechecks, both builds and the three additional agreement, invoice and dashboard workflows on each engine. Checked 734 non-document files against the verification copy.
- [Supplier and contractor research](../research/erp-crm/pass-03.md#supplier-and-contractor-cancellation-dates) informed the next comparison.

## Supplier and contractor input tax

The [update notice checkpoint](https://github.com/gaganmanit/Aghora/commit/114dcf818a2c3aee42968876d2d0a7a61e271dd5) passed [push](https://github.com/gaganmanit/Aghora/actions/runs/49042740660) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49042744069) checks. [Product research](../research/erp-crm/pass-03.md#supplier-and-contractor-cancellation-dates) informed this extension.

A posted bill disappears from the existing posted-document summary upon cancellation. Its ledger entries can fall in different months. Reports → GST summary now lists those input tax entries separately and links each one to the original supplier bill or contractor running account bill. The dates and tax amounts come from both journal entries. Staff can expand the IDs and download a dedicated CSV. The invoice comparison and ordinary statement remain separate. The three downloads wait for updated figures when a tab regains focus.

[Supplier comparison on desktop](pass-03/input-period-purchase_bill-1440.png) · [Contractor comparison on a phone](pass-03/input-period-ra_bill-390.png)

- The isolated supplier fixture produced +₹630.09 IGST in the posting month and −₹630.09 in the reversal month. The contractor fixture produced +₹900 in each of CGST and SGST and −₹900 in each on reversal. Both exports matched the journal IDs and signed amounts. The period report issued no writes.
- Verified mixed eligibility, tax carried as cost, interstate and local supplies, reused supplier references, same-month cancellation, period locks, projectless headers, renamed accounts, denied roles and a cancellation during a read. The main GST figures and differences use one read-only snapshot.
- The optional source project describes the bill header. It uses the current project label. It does not apportion individual lines across sites.

## Changes to GSTR-2B evidence

[Review note on a phone](pass-03/gst-evidence-note-390.png) · [Cancelled source on desktop](pass-03/gst-evidence-cancelled-1440.png) · [Browser regression](../../e2e/gst-evidence.spec.ts)

Reimporting a changed supplier amount previously kept an acceptance against the old tax. Cancelling a source could leave a supplier hold and an actionable review behind. The revised workflow retains a decision across equivalent imports. When evidence changes, an older dialog keeps the typed note for reference and prevents a decision on the replacement. A cancelled source stops contributing to holds and pending escalations. The old comparison links to that source until staff rebuild the month.

- Independent review identified a reopened decision that could reuse its original revision, an invoice number reused in the next financial year and a prior hold surviving a later portal match. New regressions cover all three and an allowed transition on a cancelled source. Follow-up review caught a replacement hidden by an earlier bill with the same number and a normalized reference consuming a literal match. Tests exercise both import orders, reimport and competing decisions.
- An unavailable credit with matching amounts now appears in the review queue. A zero hold cannot be raised. The list, confirmation and holds show the paise. Browser tests changed the unresolved amount from ₹20 to ₹40.09 during editing, confirmed the old request failed, retained the note and checked the corrected bill after cancellation.
- The new controls require an updated client. A separate test loaded the archived Pass 2 bundle on loopback against the new API. Its pre-existing dialog could not accept a replaced amount. The original typed note survived that rejected submission. A reload is required to see the new interface.
- Verification used isolated PostgreSQL databases and fictional records. The report, GST, analytics and escalation subset passed 91 API tests. Reports, GST and related application pages passed 43 web tests. The API and web builds and strict typechecks passed. Chromium and WebKit each passed supplier, contractor, sales invoice and changed-evidence checks in three scenarios. The five additional upgrade checks on both engines covered Premium, both PDF files and an unsaved quotation note while an update waited.

The full clean run passed 1,828 tests across shared (216), API (956) and web (656). The first local run inherited owner seeding from the separate browser fixture. The empty-database startup test correctly detected an unexpected owner. Removing those variables for the unit tests restored both startup checks and the full run. Some older web fixtures still log unhandled mock requests outside their subject. Verified all 742 non-document files in the staged tree against the local build. Pass 3 remains open. Production remains on the approved Pass 2 release.

The push [49045975323](https://github.com/gaganmanit/Aghora/actions/runs/49045975323) and draft pull request [49045979796](https://github.com/gaganmanit/Aghora/actions/runs/49045979796) completed both jobs on `60b95d1`. The push counted the same 1,828 tests.

## Wage sheets and daily reports

[Labour cost](pass-03/task-snapshot-1440.png) · [Phone crew count](pass-03/draft-people-390.png) · [Isolated browser check](../../e2e/site-snapshot.spec.ts)

- A fictional worker earned ₹800 plus two hours of overtime on an eight-hour day. Changing the multiplier from one to two after posting made the task report show ₹1,200 for a ₹1,000 wage. Task allocations now use each held sheet's own terms. Chronological changes in rounded cost keep partial reports additive. The three slices in the rounding test total 203 paise (51, 50 and 102), matching payroll. Days outside sheets remain estimates.
- The daily report register showed the contractor's three people and missed a directly employed worker. With a second direct worker marked for a half day, draft register and detail now move from four to five together. Rejection returns a report to live attendance. Submission and review keep the recorded counts. A simulated visibility change after a separate API write proved an unsaved description survives the refresh.
- Six new API regressions failed before correction and 67 related existing tests passed. Seven initial interface regressions covered refresh, error and locally edited inputs. Review then found that a denied attendance read could leave old worker marks on screen. The follow-up tests cover 403 and 404, retry with 503, remount and a successful recovery. The denied grid, tasks and day photographs are cleared. Unsaved marks return only after a successful read.
- Visual inspection found a zero-width crew number despite a correct page width. At 320 pixels WebKit also reported 331 pixels of document width when the action bar overflowed. Both engines now check the input, both step controls, the three footer actions and document width at 320 and 390 pixels. The browser fixture temporarily changes overtime settings in a dedicated synthetic company and restores them in a finally block.

## Channel partner payment review

[Cancelled booking on phone](pass-03/commission-390.png) · [Paid in another session](pass-03/commission-refresh-1440.png) · [Settlement tests](../../apps/api/src/sales/commissionReversal.test.ts) · [Browser test](../../e2e/commission-context.spec.ts)

- Reading commissions previously wrote status and could clear the link to a cancelled voucher. All office views now calculate settlement on read. A payment or cancellation locks and updates only its own commission. The last cancelled voucher remains accessible to permitted staff while that reference is available. A subsequent payment uses the new voucher. No older cleared links were reconstructed.
- Reversing a paid voucher after booking cancellation restored ₹980 payable in the test ledger. The booking stays cancelled. Legacy attempts on that cancelled booking now receive a conflict and must reload before payment. Current clients send the reviewed operator, booking, stage, amount and prior voucher. Incorrect or stale values cannot create a voucher. Two simultaneous correct attempts created one draft. The payable remained open pending posting. An active booking's valid retry still settles the original expense.
- Review found two stale dialog paths involving lost focus and a second authorized operator. The dialog now pins the operator and rechecks office data on return, preserving the selected account and date during a failed check. Nineteen focused component tests passed. The two browser engines used intercepted fictional partner and commission reads to verify the cancellation badge, link, refreshed totals and a blocked second payment. Separate API tests used real isolated PostgreSQL postings. No customer, agreement or payment was touched in production.

Local verification on isolated data passed 1,867 tests across shared (216), API (967) and web (684). All 684 web tests were rerun after the last paid-state copy and summary refresh changes. API and web builds, shared, API, web and strict browser typechecks passed. The separate Chromium and WebKit runs passed both new journeys. The upgrade fixture loaded the retained `040134e` client then `index-DNb6Wb2i.js`. Both could export Premium PDFs at 390 and 1440 without a quotation write in each engine. Chromium also kept the unsaved local note while a worker waited. The server for the upgrade fixture was the isolated local API. This checkpoint leaves Pass 3 open.

The [branch check](https://github.com/gaganmanit/Aghora/actions/runs/49048227367) and [draft PR check](https://github.com/gaganmanit/Aghora/actions/runs/49048230364) passed both tests and image builds for `5206e43`.

## Paid JV tranches

- Changing the kind on a ₹2,500 deposit reclassified it as a land advance in the interface. Account 1400 still held a deposit. A partial or complete payment now protects the kind while names and terms remain editable. A full reversal permits a new classification. The [database regressions](../../apps/api/src/jv/trancheClassification.test.ts) cover both lock orderings and approval.
- The [review on a phone](pass-03/jv-review-390.png) loads the actual payment again. Choosing the saved kind keeps the draft name and terms. The [desktop result](pass-03/jv-deposit-1440.png) retains the deposit classification. Tests exercised the conflict, a failed read, a second attempt and the ordinary editing path.

## Stock issues and units

- A site held ten bags while the master allowed a rename to kg. The order still said bags. The [unit tests](../../apps/api/src/procurement/unitIntegrity.test.ts) now protect quantities and rates across twelve references, including a vendor mapping, unsubmitted request and a former balance of zero. A first use and an edit synchronize on the item row. An unused item still allows correction. The [reviewed unit](pass-03/unit-reviewed-390.png) can be restored without losing a new description. Reference details stay private.
- Migration 0033 adds request identities for new issues. [API checks](../../apps/api/src/procurement/stockIssueRequest.test.ts) covered six concurrent requests, normalized quantities, altered payloads, different users and projects, exhausted stock, a locked period and supervisor visibility. Repeated delivery of one request produced a single stock movement, journal and audit record. No historic issues or units were changed.
- Review reproduced a disabled retry after a failed site refresh followed by a missing movement. The client now rechecks site and balance and refreshes the open movement list. The [retry view](pass-03/stock-retry-390.png) allows the same request again only after checking for a saved issue. A lost success response can be resolved even after stock runs out. Fourteen [component tests](../../apps/web/src/routes/purchase/StockIssueRecovery.test.tsx) include an offline first check, operator change and correction after validation. One pending issue per operator survives reload in the same tab. Closing the tab or using a pre-key client does not provide that recovery.

The local checkpoint passed 1,916 tests (216 shared, 994 API, 706 web), API and web typechecks and builds, and strict typechecking of the two added browser files. Overlapping local web runs exhausted available memory. They were stopped and the complete web suite passed with two workers. The browser test now waits for the initial intercepted request because recovery is available even before a request leaves the page. Chromium and WebKit each passed both interrupted stock issues, the open JV form and the lost JV payment response. The isolated upgrade from `040134e` to `index-5UJjp78n.js` passed both Premium PDF widths in both browsers and the waiting-worker draft check in Chromium. The next checkpoint covered site requests and first filings.

GitHub verified `aa2c72b` in the [branch run](https://github.com/gaganmanit/Aghora/actions/runs/49050786695) and [draft PR run](https://github.com/gaganmanit/Aghora/actions/runs/49050790650). Both passed the tests and image builds. The branch run counted the same 1,916 passing tests.

## Material requests

- An earlier draft replaced a requirement for 12 bags with five. A simultaneous note change could also submit the newer quantities without review. The [API regressions](../../apps/api/src/procurement/indentRevision.test.ts) reproduced seven failures in eight cases. Reads now bind the header and lines to one database snapshot. Edit and submission require the opened revision under the document lock. Every change and return advances the revision. Clients opened before the change must copy their entries and reload when the server declines an unversioned write.
- Independent review reproduced an account change just after an access check and a previously denied indent reappearing on a later temporary failure. A new creation now carries its initiating operator and request ID. A definitive refusal drops cached detail. A temporary interruption keeps the entered quantities and note. Reassignment cannot move an indent from an inaccessible site to an accessible one.
- [Phone](pass-03/indent-compare-390.png) and [desktop](pass-03/indent-compare-1440.png) checks kept the same local note, reviewed the twelve bags in a second tab and explicitly adopted the saved lines. A 320px test originally found 331px of content. The revised actions fit at 320px. [New request recovery](pass-03/indent-retry-390.png) preserved one request before and after creation across reload. Both recovered as drafts, with no unreviewed submission. A separate test verified that one ordinary submit uses the exact revision acknowledged by the save.

## Inspection follow-up

- Two structural checks could be replaced by a single paint check after a template edit. Retirement also blocked a valid follow-up. Six of the eight original server cases failed. The [new checklist](pass-03/quality-original-390.png) uses the recorded name, stage, ordered text, hints and critical flags. The [dialog](pass-03/quality-start-1440.png) identifies the original site and checklist. New results start blank and the related billing hold stays in place.
- The [server](../../apps/api/src/quality/inspections.ts) checks the source again before saving, submitting or approving. An incompatible draft stays available for review and discard. An incompatible submitted inspection can be sent back. The original can then receive a new reinspection. Tests covered an unrelated stage, two concurrent holds, late failure at contractor approval, cancellation and an explicit replacement. Existing evidence and completed decisions were left intact.

## First document filing

- A dropped reply created a second document. Six concurrent deliveries produced six records. [Initial upload tests](../../apps/api/src/dms/createRequest.test.ts) now cover one file, version, audit and reminder, including after subsequent edits and renewal. The creator and current access are checked under lock. A private fingerprint prevents substitution. A confirmed lookup opens the current document. Independent review noted a separate storage problem if a later database operation fails after a successful file write. The [storage correction](#attachment-storage) follows below.
- [Recovery on a phone](pass-03/document-check-390.png) shows the check beside the interruption. A 390px browser test found the action below the visible part of the dialog and a second generic message telling users to retry. The action is now alongside the specific recovery instruction. Both browser engines sent native multipart bodies. The test interrupts fetch before it sends or after the server acknowledges receipt. Playwright's reconstructed WebKit multipart request had dropped the file and received 415, so the test now leaves encoding to the browser. The [saved file](pass-03/document-saved-1440.png) remained at version one.
- Migrations 0034 and 0035 add optional paired request fields for documents and indents. Tests migrated existing rows without replacing their attachments or quantities. New clients can recover one interrupted creation per operator and form in the same browser tab. A reload keeps the request and metadata. Document bytes stay in memory only. A retry after reload requires the same file, including its digest. These protections cannot identify a second intentional request in another tab or assign an identity to a legacy upload.

For this checkpoint, 2,009 local tests passed (216 shared, 1,053 API, 740 web). The candidate includes 95 API test files. New failing specifications for future cash and notification access were isolated from this checkpoint. Shared, API, web and changed browser file types passed, as did API and web builds. Six isolated [site](../../e2e/site-review.spec.ts) and [filing](../../e2e/document-retry.spec.ts) journeys passed in each of Chromium and WebKit. Upgrading the retained `040134e` client to `index-DzbdB9t1.js` preserved Premium downloads at 390 and 1440 with no quotation write in both engines. Chromium kept the unsaved note across a waiting service worker. No deployment was made.

GitHub ran [the branch](https://github.com/gaganmanit/Aghora/actions/runs/49053243012) and [the draft PR](https://github.com/gaganmanit/Aghora/actions/runs/49053247001) at [ce65ec1](https://github.com/gaganmanit/Aghora/commit/ce65ec16ac9b96536d567ec274fe83817d8d9b73). Tests and container builds succeeded on both. The branch log confirmed the same 2,009 tests.

## Attachment storage

An audit failure left a file without its database record. Six failing scenarios covered documents, later versions and routine attachments. Both upload paths now finish ordinary database and audit work before storing the file. [Disk storage](../../apps/api/src/files/storage.ts) writes to an exclusive partial file, publishes the completed bytes under a new name and removes only its own partial file.

All 16 [regressions](../../apps/api/src/dms/storageRollback.test.ts) passed, including interrupted streams, concurrent writers, an occupied final key and lost commit acknowledgements. Independent review found a test tied to one local PostgreSQL socket. The retained tests now use the standard disposable fixture database. Local connection checks remain in the private runner.

A disk and a database can still disagree if the process fails after publication and before commit. A future maintenance report could identify unreferenced files for human review. There was no historical cleanup or deletion after an uncertain commit. The storage directory must support hard links within a directory.

## Notification access and paging

- After site reassignment a supervisor could still read an old indent decision and an escalation. An independent review found a second case. A former accountant retained a GST hold notice containing the supplier note despite losing access to GST. Two more messages exposed office-only bank and tax details to a manager moved to a site role. The [visibility rules](../../apps/api/src/alerts/visibility.ts) now apply to the list, count and both read actions. Reassignment tests keep the original messages unread and restore them only when access returns. All examples used synthetic data. These tests establish no instance of actual customer data access.
- The old boundary skipped 35 of 65 records created together. [API tests](../../apps/api/src/alerts/notificationPages.test.ts) reach every record once, even across a new arrival, a deleted row and timestamps separated by less than a millisecond. A date-only client can still request older entries. Complete traversal of timestamp ties requires the new cursor on both sides.
- Switching accounts during a read-all attempt could mark 68 messages on the wrong account. The client confirms the operator before sending, and the server checks that identity again. [UI tests](../../apps/web/src/routes/alerts/NotificationPages.test.tsx) cover the open bell, list, unread filter, retry controls and denial followed by a temporary failure. Review found an identity check that bypassed the shared account state. Three further failures reproduced an account denial followed by a 503 and changes of role or site under the same user ID. The shared account check now hides stale notifications across both views. Recovery requires a fresh identity and a successful list request. The existing deep-link test now confirms the title of the exact document that opens.
- [Browser checks](../../e2e/inbox-pages.spec.ts) used a controlled list response in a local company. A simulated interruption on the second page left the first 30 visible. Retry and Show older then surfaced all 65 unique records, with zero writes. Compare the [phone](pass-03/inbox-pages-390.png) and [desktop](pass-03/inbox-pages-1440.png). The server tests above used PostgreSQL directly.

## Cash by date and project

- The original example opened at ₹1,062.50 instead of ₹1,002.50. A project view included other projects. A concurrent settlement changed one estimate from ₹100 to ₹40 halfway through a read. A [single read-only snapshot](../../apps/api/src/analytics/analytics.ts) now gives the opening, historical cash and estimates one consistent basis. Twenty [cash timing tests](../../apps/api/src/analytics/cashTiming.test.ts) include dates 14, 83 and 84 days out, transfers, reversals, outstanding wages, bank entries and non-cash reductions.
- A project shows attributable net movement. For each cash line its explicit project takes precedence. A line without a project can inherit one only when the journal identifies a single project. A mixed or unassigned payment can reduce company dues while an attributed project estimate stays open. Compound entries use net external movement per journal. An internal transfer does not create an inflow. Future postings are shown separately from remaining estimates.
- The [browser example](../../e2e/cash-timing.spec.ts) survived an initial 503 without displaying a zero balance. Week three started from ₹1,000 and closed at ₹1,075.05 with ₹50.05 posted and ₹25 estimated. Day 84 appears after week twelve. The first screenshot showed a rounded ₹50 on the individual receipt. A failing regression led to exact paise in both places and a wrapping receipt reference. Checked 320, [390](pass-03/cash-week-390.png) and [1440](pass-03/cash-week-1440.png) pixels, then switched to the company view.
- [Calendar regressions](../../apps/api/src/analytics/calendar.test.ts) cover an omitted start in January 2000 that incorrectly produced April 2099, a start beyond an implicit end, leading zeroes, the last four-digit December and three invalid GST requests that returned 500. Month iteration now uses a numeric index. The [shared check](../../packages/shared/src/calendarMonth.test.ts) used by period locks, GST, reports and analytics requires a month valid for ledger dates. Dates, postings and balances already stored are unchanged.

## Coverage across the product

| Module | Behaviour exercised in this pass |
| --- | --- |
| 1 · Quotations and agreements | Compared the upgrade allowance with the approved package. Checked a saved revision and both Premium PDFs across an update. |
| 2 · Sales and bookings | Retained the Sales follow-up dashboard, corrected stale lead and booking totals and rechecked commissions after cancellations. |
| 3 · Joint ventures | Preserved paid tranche classification during competing edits and recovered an interrupted payment. |
| 4 · Accounts and GST | Traced invoice, supplier and contractor cancellations across months. Rechecked old GSTR-2B decisions, holds and changes to imported evidence. |
| 5 · Procurement | Preserved competing material requests and recovered a lost initial save without submitting unseen quantities. |
| 6 · Vendors and items | Protected units already used in purchasing and stock. Rechecked supplier rates and 15 vendor verification cases including stale profiles and retained evidence. |
| 7 · Stock and assets | Recovered pre- and post-commit stock issues. Rechecked 20 custody, 20 write-off and 29 event-date cases, including transfer away and back. |
| 8 · Civil contracts | Traced contractor input tax to the posting and reversal. Tested eight quality-gate cases and eleven recovery reservations against approval changes. |
| 9 · Direct labour | Preserved the wage basis and task splits after changes to overtime and payroll state. |
| 10 · Site reporting | Compared direct labour and site attendance without counting one person twice. Kept draft notes through a tab change. |
| 11 · Quality and handover | Retained the original failed checks through retirement and reinspection, with separate holds and sign-off evidence. |
| 12 · Documents and escalation | Recovered interrupted filings, protected committed bytes, restricted reassigned messages, checked reminders and paged tied alerts. |
| 13 · Analytics | Reconciled attributed and company cash, dated settlements, residual estimates and project budgets. Verified a fourth retained dashboard choice under Settings. |

## Final local verification

- The clean, unseeded test run passed **2,091 tests**, comprising 226 shared, 1,102 API and 763 web tests. The suite now covers 345 additional cases compared with the Pass 2 build. Shared, API and web typechecks passed, along with the API and web production builds and strict checks on the new browser tests.
- Both Chromium and WebKit completed 20 isolated scenarios each. They covered agreements, dashboards, cash, notifications, channel partners, JV, purchase requests, stock, wage and site snapshots, inspections, document uploads, GST reconciliation and invoice and input comparisons. The tests used fictional records, with controlled responses for failures, stale views and tied notifications. No customer was asked to approve or sign anything.
- Five upgrade checks used the retained Pass 2 `index-BcVoB_Vy.js` and the new `index-DVzIpUPC.js`. Chromium and WebKit switched at 390 and 1,440 pixels. Both versions produced readable Premium PDFs and the tests detected no quotation write. Chromium alone checked that the waiting service worker left an unsaved note intact. ShellCheck, deployment script syntax, isolated asset retention and Caddy route checks passed.
- Vite still warns about large chunks. The main JavaScript file measured 2,009.74 kB before transfer compression and 539.13 kB with gzip. Phone tests ran in local browsers. Field performance on a slow connection and an installed Android device remains unmeasured.

## Release status

[Revision 45557dd](https://github.com/gaganmanit/Aghora/commit/45557dd1c7c2d1cf313a2328cf96c9d8337d9811) passed both the [branch run](https://github.com/gaganmanit/Aghora/actions/runs/49056132929) and [draft pull request run](https://github.com/gaganmanit/Aghora/actions/runs/49056135971). Each passed tests and image builds. The branch log confirmed 2,091 passing tests. The owner approved deployment of this exact revision. Main remains unmerged.

## Production verification

- Two isolated starts upgraded 33 migrations to 36. Checksums of all original columns in 108 tables covering 198 fictional rows stayed unchanged. The server built the approved Git archive with cached dependencies and offline compilation. The previous API and web images were retained for rollback.
- Before the switch, the encrypted database dump and upload archive were separately decrypted and checked in memory. The ERP API and web services were updated. The PostgreSQL container stayed in place. All three services reported healthy. The server confirmed 36 migrations, both signed-copy controls and six request indexes.
- Public checks confirmed the current app, routes, service worker and database health. The previous and current app scripts and both releases' quotation and agreement PDF modules matched their deployed content hashes. Desktop Chromium and phone-sized WebKit followed the owner SSO redirect to login. No private production record was opened for the tests.
- After deployment a disposable company on the approved API source switched from the exact old public web files to the new ones. Chromium and WebKit both downloaded and parsed a Premium quotation before and after switching at 390 and 1,440 pixels, with no quotation writes. Chromium retained an unsaved note while the update waited. All five upgrade checks passed.
