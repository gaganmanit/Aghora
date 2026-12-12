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
