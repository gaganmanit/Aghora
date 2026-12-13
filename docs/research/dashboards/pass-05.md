# Pass 5 dashboard research

## Supplier payments

All ten product pages below were opened on 13 December 2026. These are observations from primary documentation. No private vendor environment or interactive dashboard was available. None of the ten source URLs occurred in the earlier four research files. Several products have separate views for entering bills, checking them and reviewing balances. Each view serves a different decision.

1. [Dynamics 365 Invoice Capture dashboard](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/invoice-capture-dashboard) tracks imported volume by period and groups incomplete invoices by their waiting time. Show how long work has been waiting. Keep entry delays distinct from overdue payments.
2. [Dynamics 365 Vendor invoice automation workspace](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/vendor-invoices-workspace) has an operational view with summary tiles and a pending invoice grid, plus cross-company analytics. Place the actual records under the selected totals so the reviewer can inspect the amount.
3. [Dynamics 365 Vendor invoice center](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-payable/vendor-invoice-workspace) identifies approval waits and rejections separately and shows who must act. Exclude unapproved bills from payment estimates. The center is a separate feature from the automation workspace.
4. [Infor Distribution Analytics AP dashboard](https://docs.infor.com/csdis/latest/en-us/useradminlib_birst_cloud/sxdabug/zwb1572269066480.html) separates invoice, payment and open amounts and analyses open payables by supplier. Rank by estimated open balance, so a large historical vendor does not necessarily lead the list.
5. [Infor M3 Accounts Payable Supplier Overview](https://docs.infor.com/m3core/2026.10/en-us/useradminlib_cloud/industry_content_distribution-essentials/zru3487909941138.html) brings invoices, payments and vouchers together for follow-up. Preserve the supplier identity when opening an underlying bill. Never infer an exact settlement from a party ledger alone.
6. [Business Central Aged Payables Power BI report](https://learn.microsoft.com/en-us/dynamics365/business-central/finance-powerbi-aged-payables-back-dating) can group by posting date, document date or due date and allows configurable ranges. Show the chosen basis and the calculation date on screen. Explicitly label any estimated due date.
7. [Zoho Books Home](https://www.zoho.com/qa/books/help/home/) links current and overdue amounts to ageing details by due date. A selected total should expose only its own records, with count and value in agreement.
8. [Zoho ERP Procurement and Payables dashboard](https://www.zoho.com/erp/help/dashboard/procurement-and-payables.html) places purchasing indicators next to overdue bands. Its first overdue band starts one day after the due date. A payment due today must stay out of the overdue count.
9. [Oracle E-Business Suite Payables Command Center](https://docs.oracle.com/cd/E26401_01/doc.122/e48760/T295436T672079.htm) separates unpaid and partially paid supplier invoices from employee expenses and unapplied advances. Keep supplier bill estimates distinct from the full creditor control balance and from future commitments.
10. [PeopleSoft Payables Insights](https://docs.oracle.com/cd/F96358_01/fscm92pbr51/eng/fscm/fapy/AnalyzingPayablesUsingPeopleSoftInsights.html) offers a monitoring view grouped by entry source, time and payment terms. Expose the date and source of each estimate. A last successful response should not look current after a refresh fails.

## Proposed Aghora workflow

The procurement screen already graphs payable ageing. The useful addition is a worklist that answers which suppliers need review, how the amounts were calculated and which bills to inspect. The starting point is [openBills](../../../apps/api/src/analytics/outstanding.ts). It allocates the remaining ledger balance to newer bills first and estimates due dates from credit days. Its output is not evidence that a particular invoice was paid.

- Keep the existing dashboard choices. Offer a retained supplier view under Settings. Start with an as-of date and selectable overdue, due today and upcoming totals. Provide a compact phone list and a desktop table.
- Verify equal-date ordering, partial balances, unapplied advances, credit-day boundaries and totals before pagination. Allocate across the supplier before restricting the display to one project. Review every input for role and project access.
- Check a denied request, a changed account, an empty period and a failed refresh. A supervisor must never receive private supplier balances. No action here should initiate a payment.
