# Pass 3 · In progress

[Pass 2](pass-02.md#production-verification) is live at `040134e`. Pass 3 is development work. No additional release has been approved or deployed.

## Invoice and reversal dates

The [initial investigation](../research/erp-crm/pass-03.md#invoices-reversed-in-another-month) reproduced three cross-month differences and two controls. The new [journal comparison](../../apps/api/src/reports/invoiceReversals.ts) joins the issued invoice to its own posting and its matching reversal, using the canonical tax accounts. The [report route](../../apps/api/src/reports/routes.ts) reads both views within one read-only snapshot. Staff can see the two dates and export the signed monthly movements separately. Original tax calculations and the standard GST CSV remain unchanged.

- The first route run had three failures for missing data, permission and date handling. The old browser view lacked the section. A review also reproduced HTTP 500 for year zero. The shared report month check now returns a validation error for that input.
- 47 report, GST and sales API tests passed, including seven dedicated journal comparisons. All 15 report UI tests passed. Three typechecks, strict browser-spec compilation and API and web builds passed.
- [Browser regression](../../e2e/invoice-period.spec.ts) passed in Chromium and WebKit. An explicit isolated fixture and exact fictional company registration are required for the test. It checked the dates, positive and negative CGST and SGST, two downloaded CSV rows and no mutations while reporting. [November desktop](pass-03/invoice-period-1440.png) and [December phone](pass-03/invoice-period-390.png) were inspected.
- This comparison covers sales invoice movements only. Purchase and contractor bill comparisons, the other modules, dashboard research and full pass verification remain open.
