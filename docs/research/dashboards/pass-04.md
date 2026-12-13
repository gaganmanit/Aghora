# Pass 4 dashboard research

## Site quality and handover

Opened 13 December 2026. These ten pages describe different dashboards or analytic views. Their URLs were checked against the first three passes. The observations below use the published product documentation. The image links attempted did not return inspectable pixels in the research tool. No layout dimensions, mobile behaviour or performance were inferred from them.

### 1. [Autodesk Executive Overview](https://help.autodesk.com/cloudhelp/ENG/Docs-Insight/files/getting-started-with-insight/Getting_Started_with_Executive_Overview.html)

The portfolio groups projects by risk and shows checklist activity over time. A high activity count does not establish a high pass rate. Show project scope and the number of signed inspections behind a percentage.

### 2. [Autodesk Build Project Home](https://help.autodesk.com/cloudhelp/ENU/Build-Hub/files/Project_Home.html)

Work Status distinguishes outstanding and overdue work. Quality cards provide their own filters and update details. Keep outstanding totals separate from the overdue subset and show the date used to evaluate due dates.

### 3. [Autodesk Construction IQ](https://help.autodesk.com/cloudhelp/ENU/Docs-Insight/files/construction-IQ/get-started-with-construction-IQ/Construction-IQ-Quality-Risk.html)

A quality factor opens the underlying issue list, then a specific issue. Use that path from failed inspections to the relevant record. Aghora can use recorded results and severity without assigning a predicted risk score.

### 4. [PlanRadar Webapp Dashboard](https://help.planradar.com/en/webapp-dashboard/)

Project status counts, a distribution diagram and the filtered ticket list work together. Keep a single site selection across the summary and list. Selecting a status should explain the corresponding total.

### 5. [PlanRadar Defects per Trade](https://help.planradar.com/en/statistics/)

The statistics board applies shared project, date and filter controls to its widgets. The documented example breaks defects down by trade. Aghora can group by site and record type. A trade breakdown would need consistent trade data first.

### 6. [Fieldwire Task Analytics](https://help.fieldwire.com/hc/en-us/articles/202909270-How-to-Use-the-Task-Analytics-View)

The task graphs separate completed work from verified work and trace both over time. A repair awaiting an independent check must stay visible until verification. Do not count a submitted repair as closed.

### 7. [Fieldwire Dashboard](https://help.fieldwire.com/hc/en-us/articles/39803250575377-The-Dashboard-Module)

The cross-project open-item table sorts primarily by due date and offers overdue and next-seven-day filters. Keep an actionable short list with a stable tie-breaker, an explicit no-date state and a direct link to the site record.

### 8. [Dynamics 365 Customer Service Summary](https://learn.microsoft.com/en-us/dynamics365/customer-service/use/summary-dashboard-cs)

The case dashboard separates incoming cases in a period from active cases now. Label the inspection window and always include unresolved older failures in current work. Otherwise the oldest failures disappear when the reporting period changes.

### 9. [Zendesk Support unsolved tickets](https://support.zendesk.com/hc/en-us/articles/4408835846810-Analyzing-your-Support-ticket-activity-and-agent-performance?page=4)

The unsolved view distinguishes age since creation from time since the last update. For Aghora the promised due date should determine lateness. A recent note must not make a late repair appear on time.

### 10. [Zendesk Explore live dashboard](https://support.zendesk.com/hc/en-us/articles/4408843771546-Overview-of-the-Explore-live-dashboard)

The product documents that updates can be delayed. Aghora should show the time of its last successful read, an explicit refresh and an unavailable state after a failed read. Reserve zero for a successful read with no work.

## Proposed behaviour to verify

The [current summary](../../../apps/api/src/quality/summary.ts) combines a dated inspection window with unresolved failures, snags, defects-period tickets and handovers. Counts and individual open items come from separate reads. The existing route is for office roles. The [design registry](../../../apps/web/src/dashboards/registry.ts) retains Classic, Procurement control, Project performance and Sales follow-up.

- Provide a fifth retained choice in Settings. Show the selected scope on every list. Verify each role using its actual permissions and assignments.
- Test a failed inspection older than 90 days, a due-today snag, an overdue ticket, a fixed item awaiting confirmation and a record without a due date. Confirm that a source appearing in two categories is never represented as two separate defects.
- Reconcile the visible items with the source records at one read point. Verify project switches, access loss, empty results, interruptions and the date rollover in India.
- Look at the phone and desktop result with an actual workflow. Confirm that going back from a record keeps the selected view.
