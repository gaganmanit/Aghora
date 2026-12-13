# Pass 3 · In progress

[Pass 2](pass-02.md#production-verification) is live at `040134e`. Pass 3 is development work. No additional release has been approved or deployed.

## Invoice and reversal dates

The [initial investigation](../research/erp-crm/pass-03.md#invoices-reversed-in-another-month) reproduced three cross-month differences and two controls. The new [journal comparison](../../apps/api/src/reports/invoiceReversals.ts) joins the issued invoice to its own posting and its matching reversal, using the canonical tax accounts. The [report route](../../apps/api/src/reports/routes.ts) reads both views within one read-only snapshot. Staff can see the two dates and export the signed monthly movements separately. Original tax calculations and the standard GST CSV remain unchanged.

- The first route run had three failures for missing data, permission and date handling. The old browser view lacked the section. A review also reproduced HTTP 500 for year zero. The shared report month check now returns a validation error for that input.
- 47 report, GST and sales API tests passed, including seven dedicated journal comparisons. All 15 report UI tests passed. Three typechecks, strict browser-spec compilation and API and web builds passed.
- [Browser regression](../../e2e/invoice-period.spec.ts) passed in Chromium and WebKit. An explicit isolated fixture and exact fictional company registration are required for the test. It checked the dates, positive and negative CGST and SGST, two downloaded CSV rows and no mutations while reporting. [November desktop](pass-03/invoice-period-1440.png) and [December phone](pass-03/invoice-period-390.png) were inspected.
- This comparison covers sales invoice movements only. Purchase and contractor bill comparisons remain open.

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

Pass 3 remains open. The dashboard and comparison changes are independent development work. Remaining checks include other modules, old clients, full-suite release verification and independent review of the complete pass.

## Save draft during an update

[The preceding dashboard checkpoint](https://github.com/gaganmanit/Aghora/commit/256994861aced355aabbaf4b63a088cfc1161bd2) passed both [push](https://github.com/gaganmanit/Aghora/actions/runs/49041538576) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49041542772) checks. Rehearsing the transition from the deployed Pass 2 application preserved the Premium selection, PDF module and unsaved note. The screenshot also showed the temporary update notification over Save draft. At 390 and 1440 pixels, a browser hit test at the centre of the enabled button reached the notification instead.

[The notice](../../apps/web/src/components/UpdateNotice.tsx) now uses the app header. It coalesces repeated update callbacks, stays until dismissal or app restart, and leaves the worker waiting. No automatic reload or save is triggered. Print views exclude the notice. Review exposed that a taller header can obscure sticky table headings, the agreement summary, the running account bill panel or a recovery prompt. The notice measures its own height and releases the extra space when dismissed.

- [Phone](pass-03/update-notice-390.png) and [desktop](pass-03/update-notice-1440.png) checks ran from the new build with a different verified worker queued locally. The Save draft button received the centre-point hit in both cases. A width change updated the scroll offset. Dismissing the message restored the offset and retained the local note without a write.
- The separate transition from the exact live Pass 2 web files to the new build passed three Chromium and two WebKit scenarios. Both sets of proposal PDFs parsed. The prior app still uses its original notification during its first update. Staff can dismiss it before saving.
- All 188 selected web tests across components, contracts, dashboards and sales passed, as did three typechecks, both builds and the three additional agreement, invoice and dashboard workflows on each engine. Checked 734 non-document files against the verification copy.
- This remains a development checkpoint. The [supplier and contractor comparison](../research/erp-crm/pass-03.md#supplier-and-contractor-cancellation-dates) is under investigation.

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

The local checkpoint passed 1,916 tests (216 shared, 994 API, 706 web), API and web typechecks and builds, and strict typechecking of the two added browser files. Overlapping local web runs exhausted available memory. They were stopped and the complete web suite passed with two workers. The browser test now waits for the initial intercepted request because recovery is available even before a request leaves the page. Chromium and WebKit each passed both interrupted stock issues, the open JV form and the lost JV payment response. The isolated upgrade from `040134e` to `index-5UJjp78n.js` passed both Premium PDF widths in both browsers and the waiting-worker draft check in Chromium. Pass 3 remains in development.
