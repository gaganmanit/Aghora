# Dashboard research for pass 02

Researched on 12 December 2026 for a proposed saved **Project performance** design. These are research findings and build recommendations. The dashboard is not implemented by this document.

Ten distinct dashboard references were found through web search and actually opened. Five published dashboard screenshots were visually inspected in Thorium through computer use. Five references were read as product documentation or descriptions. The method is recorded for each entry. Publication examples are not treated as proof of the latest product interface.

No design below repeats pass 01. Procore Analytics differs from the earlier Commitments list. Zoho Projects differs from the earlier Procurement, Inventory and Creator products.

1. **Procore Analytics portfolio overview**

   [Published dashboard, PDF page 5](https://mkt-cdn.procore.com/downloads/ebooks/Transform-Construction-Data-Into-Actionable-Insights_ANZ.pdf#page=5).

   Visual inspection showed filters, compact portfolio totals, a project-stage chart, a contingency trend and a project table with independent financial, programme, quality and safety signals. Budget and completion dates remain beside those signals. Adopt separate cost, collection, schedule and quality indicators per project, each opening its supporting records. The strength is exposing different problems without collapsing them into one score.

2. **GagaMuller construction schedule dashboard**

   [CitA BIM Gathering presentation, PDF page 22](https://www.cita.ie/wp-content/uploads/2023/10/Unleashing-the-Power-of-Real-Time-Data-for-Improved-Project-Performance-Jason-Rymer-GagaMuller.pdf#page=22).

   Visual inspection showed a reporting date, planned/actual task totals and difference, monthly comparison bars, a performance trend, level/work-package filters, milestone status bars and schedule details. Adopt weekly planned-versus-completed tasks with floor/trade filters and overdue work alongside the chart. Keep the reporting date visible. Aghora should introduce earned-value or schedule-performance indices only after defining the baseline and calculation.

3. **Sensei My Projects dashboard for Project Online**

   [Published Power BI content pack, PDF page 7](https://www.senseiprojectsolutions.com/wp-content/uploads/2019/07/Sensei-Power-BI-Content-Pack.pdf#page=7).

   Visual inspection showed owner/workflow filters, completion, separate schedule/work/cost variances, phase distribution, exception counts and a project table. Status uses shapes as well as colour. Adopt labelled status icons and clearly separated rupee/day/hour measures. Place actionable exceptions beside the project comparison. This older example supports information hierarchy and accessible status encoding, with no claim about Sensei's current UI.

4. **Smartsheet construction project KPI dashboard**

   [Template page](https://www.smartsheet.com/content/construction-dashboard-templates) and [published example inspected visually](https://www.smartsheet.com/sites/default/files/2025-02/IC-Construction-Project-KPI-Dashboard-Template-12328_Example.png).

   The screenshot shows labour/material/equipment budget composition, paired monthly progress bars, planned/actual cost trends and supporting tables. Its KPI table combines definition, target, current value, status and trend. Adopt target/actual/difference where genuine targets exist, and provide the calculation's meaning. Missing budgets must remain visibly missing. This is one design, counted once despite the page offering other templates.

5. **Deltek Vantagepoint Project Manager dashboard**

   [Predefined dashboards, Project Manager entry](https://help.deltek.com/product/Vantagepoint/7.2/st_settings_dashdesigner_predefined_dashboards.html).

   Documentation review described project snapshots, remaining budget, upcoming milestones, profit/revenue and client receivables together. No dashboard screenshot was visually inspected for this entry. Adopt a project financial summary linking approved contract value, posted costs, approved invoices, receipts and overdue receivables. Keep remaining budget conditional on an entered budget, and distinguish project-to-date results from a forecast of final profit.

6. **Raken Insights field-performance dashboard**

   [Product help](https://help.rakenapp.com/en/articles/14446863-how-to-use-raken-insights).

   Documentation review confirmed project/time filters and views for daily logs, safety, quality and tasks. The help explains that charts depend on completed field records, follow project access and may update after a delay. Adopt data coverage beside performance. Show the latest DPR, missing reporting days and overdue tasks. Missing records must not appear as successful zero-incident or zero-delay results. Chart pixels were not inspected.

7. **Zoho Projects project dashboard**

   [Project dashboard documentation](https://help.zoho.com/portal/en/kb/projects/projects/project-operations/articles/dashboard-projects).

   Documentation review covered named saved dashboards, viewer/editor access, chart/list/number widgets, task/phase status, budget status, time summaries and overdue work. Widgets can be resized, filtered and opened full-screen. Adopt a persistent Project performance choice alongside existing designs, with consistent project/date context and detail links. Every design must respect module permissions. Embedded dashboard images were not visually inspected.

8. **JobTread company-performance dashboard**

   [Construction reporting and dashboards](https://www.jobtread.com/features/reporting-and-dashboards).

   The opened product description identifies company, manager, sales and financial dashboards, with profitability, estimated/actual costs, labour hours, job status and cross-project/date filtering. Supporting reports include commissions, pending proposals and expired insurance certificates. Adopt links between the financial overview and operating exceptions, including unsigned proposals, overdue collections and expiring project documents. Videos were not played, so no exact layout is claimed.

9. **BuildBook client project dashboard**

   [Client dashboard documentation](https://help.buildbook.co/en/articles/10030030-client-dashboard).

   Documentation review described shared daily updates, schedule, tasks, financials, invoices and files. Financial summaries distinguish budget, outstanding, overdue and paid amounts. Draft invoices are excluded from the client view and files have visibility controls. Adopt clear approved/billed/received vocabulary and controlled visibility in future customer reports. A customer portal remains a separate capability. No screenshot was visually inspected for this entry.

10. **Contractor Foreman construction dashboard**

    [Product page](https://contractorforeman.com/features/crm/dashboard/) and [published dashboard inspected visually](https://contractorforeman.com/wp-content/uploads/2026/06/dashboard.webp).

    The screenshot shows a project selector, announcement strip, project/estimate/invoice charts, switches between charts and tables, timecards, schedule, tasks and punch-list panels. The description confirms personalisation for field and office users. Adopt a short role-specific action area and chart/table alternatives. Supervisors should reach today's attendance, DPR and assigned issues quickly. Accountants should reach approvals and reconciliation work. Keep monetary data within existing permissions.

The proposed Aghora layout should begin with project, business line and period filters plus a visible data timestamp. A compact summary should show approved contract value, posted project costs, receipts and overdue receivables. Below it, place a project comparison table beside an exception queue. Keep cost, collection, schedule and quality signals separate. Follow with weekly work progress and a money trend, then links into the modules.

The following coverage is Aghora's proposed application of the research. It does not imply that any reference contains all thirteen modules or that every measure already exists. M5–M6 are grouped because the checked-in plan assigns their combined vendor/item/procurement scope without specifying the individual numbering.

| ERP module | Contribution to Project performance | Supporting detail |
| --- | --- | --- |
| M1 quotations | Approved value, chosen tier, expiring offers and revisions | Quotation/version and tier calculation |
| M2 CRM, booking and sales | Booking stage, demands, overdue collections, unit availability and commissions | Lead, booking, demand, receipt or commission |
| M3 JV land | Approvals blocking tranches and agreed/scheduled/paid amounts | Parcel, approval and linked voucher |
| M4 accounting and GST | Posted cost/revenue, cash movement, reconciliation and GST exceptions | Journal source, bank line or reconciliation |
| M5–M6 vendors, items and procurement | Incomplete master records, purchase commitments, overdue deliveries and receipts pending billing | Vendor verification, item, PO, GRN and bill match |
| M7 stores and assets | Material availability, count differences, wastage and asset assignment | Movement, audit, wastage or asset |
| M8 civil labour contracts | Work-order value, measured work, RA billing and retained amounts | Work order, measurement book, RA bill and gate |
| M9 direct labour | Attendance coverage, overtime and approved unpaid wages | Attendance day and wage sheet |
| M10 DPR and execution | Missing DPRs, planned/completed tasks and overdue milestones | DPR, task or milestone |
| M11 quality and handover | Failed inspections, snags and gates holding billing or retention | Inspection, snag, handover or warranty ticket |
| M12 documents and escalation | Expiring documents, overdue approvals and responsible-person exceptions | Document version, approval or escalation |
| M13 executive analytics | Comparable project rows and trends under consistent filters | Reconciled source records |

Financial measures need explicit bases. Keep posted journal activity, approved commitments, invoice balances and cash movements distinguishable. Do not count a PO and its bill as two separate project costs. Preserve contract, billed and received values separately. Follow the confirmed accounting configuration for tax and business-line treatment. The dashboard must not settle the CA's outstanding decisions.

Every tile should retain its filters in the detail link, display units and explain its inclusion rules. Missing baselines, failed requests and genuine zero values need different states. Keep final table columns/actions reachable on desktop. On phones, prioritise the action queue and compact project cards. Verify these states through real browser flows before calling the saved design complete.

Five designs were visually inspected and five were reviewed through documentation. Exact styling should use Aghora's existing design system. Composite health scores, predictive margins and earned-value indices remain proposals requiring definitions and sufficient source data.

Buildertrend's Reports Overview was opened but excluded because it is a report collection. Autodesk University's 2025 presentation and its dashboard-library screenshot were inspected, but the library screen was excluded from the ten performance dashboards. An initial Smartsheet retrieval failed before a subsequent request succeeded. Raken's accessible product help replaced a marketing article that failed to open.

No account was created, demo form submitted, paid service called or source media downloaded. Only this research document was edited for this subtask.
