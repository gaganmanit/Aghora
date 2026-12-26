# Dashboard research for pass 02

Researched on 12 December 2026 for a proposed saved **Project performance** design. These are research findings and build recommendations. The dashboard is not implemented by this document.

Ten distinct dashboard references were found through web search and opened. Five published examples were inspected in Thorium during the initial review. The remaining five received visual checks on 12 December 2026 using official downloadable PDFs or publisher-hosted images displayed in memory. Each entry identifies its evidence. Historical examples and promotional crops establish visible design patterns only. They do not establish the latest interface or interactive behaviour.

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

   Visual follow-up inspected the **Project Manager Review** screenshot on [page 22 of Deltek's published overview](https://education.deltek.com/web/vpupgraderesources/whyvantagepoint/Why%20Vantagepoint%20-%20Overview%20for%20PPT.pdf#page=22). Three upper panels compare project compensation/billing/cost/revenue, net revenue and client receivables. A wide table beneath identifies projects approaching budget, with highlighted completion cells. This is an older presentation image, and its table text is small.

   The help separately documents project snapshots and remaining budgets. Adopt a financial summary with a project comparison table and direct links to receivables. Keep approved contract value, posted costs, invoices and receipts separate. Show remaining budget only when a budget exists. Project-to-date results must not be labelled forecast final profit.

6. **Raken Insights field-performance dashboard**

   [Product help](https://help.rakenapp.com/en/articles/14446863-how-to-use-raken-insights).

   Visual follow-up inspected [page 23 of Raken's productivity guide](https://cdn.rakenapp.com/content/ebooks/ebook_a-guide-to-improving-construction-productivity_v.12.23.pdf#page=23). The published Insights screenshot places four labelled counts above a workers-by-project trend. A dotted average line is visually distinct from individual projects. Project selection and a Show More control retain the path from summary to detail. This example contains 2021 sample dates.

   The current help separately documents project/time filters, access scope and dependence on completed daily logs. Adopt attendance hours and DPR coverage together, with links to missing reports and overdue tasks. A missing report must not look like a successful zero-incident day. Do not add comparative averages without identifying the projects and time period included.

7. **Zoho Projects project dashboard**

   [Project dashboard documentation](https://help.zoho.com/portal/en/kb/projects/projects/project-operations/articles/dashboard-projects).

   Visual follow-up inspected the **Interior Design Project** dashboard on [page 7 of Zoho's project monitoring guide](https://www.zoho.com/sites/default/files/how_real-time_project_monitoring_and_tracking_help_sales_teams.pdf#page=7). Task and milestone summaries flank a central team table. Separate columns identify overdue, today's and all open work, with a work list below. The screenshot contains 2018 dates. Its historical layout informs information hierarchy. Current styling requires separate verification.

   Current help separately documents named saved dashboards, widget types and viewer/editor permissions. Adopt Project performance as an additional saved design. Pair compact task counts with the responsible-person list and preserve project/date filters in links. Apply existing module permissions to every widget. A homepage image labelled “dashboard” actually displayed Tasks/Gantt and was excluded from dashboard visual evidence.

8. **JobTread company-performance dashboard**

   [Construction reporting and dashboards](https://www.jobtread.com/features/reporting-and-dashboards).

   Visual follow-up displayed the [publisher's dashboard thumbnail](https://www.jobtread.com/images/reporting-and-dashboards/reporting-and-dashboards-yt.webp) embedded in that page. The visible portion shows a jobs-in-production ring with a total and labelled categories, a filtered activity feed beneath it, and portions of schedule variance and projected-profit charts. This is a cropped marketing image. No video was played and no hidden panel was inferred.

   The product description separately identifies company, manager, sales and financial dashboards and reports for pending proposals and expired insurance. Adopt an activity/exception queue beside project summaries. Prefer a labelled count list when there are too many statuses for a readable ring. Any profitability forecast needs its own documented inputs and calculation.

9. **Teamwork client overview dashboard**

   [Client Overview documentation](https://support.teamwork.com/projects/clients/clients-overview) and its [published dashboard image](https://support.teamwork.com/desk/file/13418155/image.png).

   Visual inspection showed labelled project-health bars, an activity digest, task counts and an activity-by-person chart. Late work has a count and a long horizontal bar beside started, today and upcoming counts. The date control belongs to the activity chart. The screenshot also contains a Notes card in an explicit empty state.

   The documentation separately describes interactive drill-downs and role restrictions. Its time-based profitability calculation is specific to that product and must not become Aghora's construction margin calculation. Adopt separate overdue/task-coverage counts and show the record list behind each count. Preserve local chart filters in detail views. This fully visible overview replaces BuildBook in the counted ten because BuildBook's available screenshot covers only a calendar tab.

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

All ten counted references now have visual evidence, with the scope stated above. JobTread's evidence is a partial marketing view. BuildBook is retained below as supplementary research. Exact styling should use Aghora's existing design system. Composite health scores, predictive margins and earned-value indices remain proposals requiring definitions and sufficient source data.

Before implementing Project performance, verify the following behaviours against isolated records.

- Save and reopen the design choice while Classic and Procurement control remain selectable.
- Reconcile each project row to posted journals, approved invoices and receipts. A purchase order and its matched bill must not both increase posted cost.
- Present contract, invoice and collection values under distinct labels and explicit tax bases. An empty budget produces an unavailable comparison, with no invented zero target.
- Show missing DPRs and incomplete source coverage independently from recorded incidents or delays. Failed requests offer recovery and cannot display a healthy zero.
- Keep each project and period filter in the supporting link. Apply role and project restrictions server-side before calculating totals.
- Verify phone cards, a readable desktop table, keyboard access and labelled status indicators. Calendar or chart elements retain accessible text alternatives.
- Keep signed construction agreements and pending signing separate in the action queue. Staff confirmation, the stored signed copy and the agreed revision must be independently inspectable. The dashboard itself must never infer execution from quotation approval.

Supplementary **BuildBook client dashboard** research preserves the [original help article](https://help.buildbook.co/en/articles/10030030-client-dashboard). Visual follow-up displayed the **Client Dashboard** image embedded in the help article. It shows the Schedule tab, a month calendar, dated tasks and selections, arrows, Today and Fullscreen controls. Coloured bars also use icons and text. It contains February 2023 sample dates. Only this tab was visually verified, and no financial chart layout is claimed. The help article is the durable source link because its image URL expires.

The help separately describes updates, tasks, financials, invoices and files. Financial labels distinguish budget, outstanding, overdue and paid, while draft invoices stay outside the client view. Adopt concise approved/billed/received labels and permission-aware detail links. A client portal remains a separate capability. An internal project dashboard should not imply that all displayed records have been shared with the customer.

Buildertrend's Reports Overview was opened but excluded because it is a report collection. Autodesk University's 2025 presentation and its dashboard-library screenshot were inspected, but the library screen was excluded from the ten performance dashboards. An initial Smartsheet retrieval failed before a subsequent request succeeded. Raken's accessible product help replaced a marketing article that failed to open.

The follow-up also tried the Zoho help image links, which timed out, and the Raken marketing article, which returned 404. Official published PDFs supplied the Deltek, Raken and Zoho visual checks. PDF copies and page renders are in ignored local scratch for inspection. Teamwork's public help image was displayed in memory. A separate Teamwork roadmap slide showed a client list and was excluded from the dashboard count. JobTread and BuildBook images were displayed from publisher URLs in memory, with no local image files retained. BuildBook's first direct HTML request returned 403, and a later ordinary request to the same public help page succeeded. No access control was bypassed.

No account was created, demo form submitted or paid service called. Only this research document was edited in the tracked repository. No dashboard implementation, production change or completed-pass claim follows from this research update.
