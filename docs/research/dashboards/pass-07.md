# Pass 7 dashboard research

## Site day: work, people and blockers

The pages below were opened or attempted on 22 December 2026. These are text readings of public product pages. No vendor account or interactive dashboard was available, and no screenshot was inspected: image hosts tried were blocked by the network policy, and the page reader returns text only. "Seen" therefore means read in the page text. "Claimed" means a vendor's description that nothing here confirms. None of these URLs occurs in the earlier five research files.

Passes 1 to 5 cover procurement, project money, sales follow-up, site quality and supplier balances. None answers what happened on site today. The 12-week cash forecast already has a place on the Analytics screen.

### 1. [Raken, finding missed daily reports](https://help.rakenapp.com/en/articles/14465502-how-to-find-missed-daily-reports-in-raken)

- **Seen:** a Reports list with Project, status and date filters, 30 days by default. An entry opens the report, to sign it, finish it or mark No Work Done. No screenshot description.
- **Claimed or stated:** web only, no offline use.
- **Pattern:** filtered exception list, then record.
- **Widgets:** unsigned reports, missed days, project filter, date range.
- **Fits:** show a missing report as a row that leads to the report form. **Does not fit:** Aghora has no "No Work Done" state or holiday calendar, so a quiet day cannot be excused.

### 2. [Procore Daily Logs report](https://v2.support.procore.com/en-au/process-guides/analytics-2.0-reports/daily-logs-report)

- **Seen:** a list of 18 report pages, including Log Compliance, Manpower Compliance, Manpower and Delays. Text for the Delays image describes a summary table, entries by date and a projects-by-stage donut. The page warns that this locale is incomplete.
- **Claimed:** drill-down and mobile behaviour are not described.
- **Pattern:** one tab per log type over shared project charts.
- **Widgets:** log compliance, manpower compliance, manpower, delays, productivity.
- **Fits:** treat "was it reported" and "what was reported" as separate questions. **Does not fit:** 18 pages and portfolio charts are too much for a few sites.

### 3. [ServiceTitan Daily Logs report template](https://help.servicetitan.com/construction/docs/project-operations-daily-logs-report-template)

- **Seen:** a table with status, work date, project health, field headcount, hours, issues and project manager. Columns can be changed. Filters include project, manager, health and dates.
- **Claimed:** a concerning entry can be opened in the daily log. Mobile is not described.
- **Pattern:** one row per log, wide table.
- **Widgets:** status, headcount, hours, issues, health.
- **Fits:** headcount and issues beside the report state. **Does not fit:** Aghora records no project health rating, and a wide table is poor on a phone.

### 4. [Sage Construction Management daily log views](https://help.sagecm.intacct.com/Content/Modules/Reporting/LogReports/Documentation/ViewsReports_DailyLogs.htm)

- **Seen:** manpower reports by company and by week, for one project or across projects, with company and date filters. These are report definitions and data views, not a dashboard.
- **Claimed:** nothing about layout or mobile.
- **Pattern:** grouped reports.
- **Widgets:** manpower by company, by week, by cost code.
- **Fits:** keep direct labour and each contractor distinct. **Does not fit:** Aghora's headcounts have no cost code.

### 5. [Autodesk BIM 360 Field daily updates](https://help.autodesk.com/cloudhelp/ENU/BIM-360-Field/files/GUID-61FBF36D-A656-4AEB-B883-D437A6A9CCB6.htm)

- **Seen:** a daily status with weather, companies with workers and hours, and written status with photos. Yesterday's companies can be reused. The layout image was not inspected.
- **Pattern:** one day, one stacked report. This is an older product line.
- **Widgets:** weather, companies, workers, hours, photos.
- **Fits:** a single day as the unit of the screen. **Does not fit:** automatic weather and contractor hours are not Aghora data.

### 6. [CMiC real-time clock dashboard](https://docs.cmicglobal.com/portal/Content/CMiC_Assist/CST_CT/Reference/Dashboards/Real-time/CST_CT_Real-Time_Dashboard.htm)

- **Seen:** counts of people clocked in and out or on break, a crew filter, name search, sortable rows and an alert on anyone in several crews or none.
- **Claimed:** mobile behaviour is not described.
- **Pattern:** two counters over a searchable roster.
- **Widgets:** in, out, crew, exception flag.
- **Fits:** a count with exceptions flagged on the row. **Does not fit:** Aghora marks present, half day or absent once a day. It cannot say who is on site now.

### 7. [Breadcrumb (formerly SignOnSite) attendance](https://www.breadcrumb.co/en-au/product/attendance)

- **Seen:** image descriptions of a phone worker list with company, check-in time and call buttons, and a manpower chart.
- **Claimed:** live attendance across every site, clearance and safety-task status, QR and kiosk sign-on, site alerts.
- **Pattern:** phone-first roster per site.
- **Widgets:** on site, trade or company, check-in time, cleared state.
- **Fits:** short phone rows with one action. **Does not fit:** live sign-on, inductions and alerts need new capture.

### 8. [Infobric MSITE search and reporting](https://infobric.com/us/platforms/msite/search-and-reporting/)

- **Seen:** a list of site dashboard widgets: top ten trades, top ten contractors, people on site, safety-qualified people, inductions, apprentices and incidents. The layout is not described.
- **Claimed:** real-time headcounts from site access.
- **Pattern:** widget grid fed by gate records.
- **Widgets:** people on site, trades, contractors, incidents.
- **Fits:** trade mix as a secondary detail. **Does not fit:** there is no gate data or qualification register.

### 9. [Buildertrend Daily Logs](https://buildertrend.com/help-article/daily-logs-overview/)

- **Seen:** entries show a snapshot of unread comments, files, related to-dos and reactions, with tags for filtering.
- **Claimed:** logs and photos can be added and shared from the mobile app.
- **Pattern:** feed of daily entries.
- **Widgets:** comments, attachments, to-dos, tags.
- **Fits:** make each day's entry the thing that opens. **Does not fit:** a feed hides the site that has no entry, which is the case that matters.

### 10. [Buildertrend Time Clock](https://buildertrend.com/help-article/time-clock-overview/)

- **Seen:** a time-entry dashboard with bulk actions, and a map tab on a shift showing its geofence pin and an out-of-bounds override.
- **Claimed:** clock-in, breaks and approvals from a phone.
- **Pattern:** entry list, then shift detail with map.
- **Widgets:** shifts, approval state, location flag.
- **Fits:** Aghora already stores an outside-geofence flag, worth a count per site. **Does not fit:** hourly clocking and shift approval.

Also read and not counted: [Trimble ProjectSight daily reports](https://prod.projectsightapp.trimble.com/Web/Web%20Help/en/Content/Online_Help/Records/Field_Management/Daily-Reports.htm) marks reported dates on a calendar. [Powerplay's labour page](https://www.getpowerplay.in/features/labour-payroll-management/) redirected to an unrelated takeoff product page, so it is not a source.

## Proposed design 7: Site day

**Name:** Site day (registry id `site-day`, pass 7). The seventh dashboard choice. All earlier choices stay.

**Purpose:** first answer "Did each active site report today, who was there, and what stopped work?" It shows no money. It differs from Site quality and handover (defects and repairs) and Project performance (cost and billing).

### Desktop

```
Site day                                    Date: 22 Dec 2026 (IST)  [Refresh]
[Sites reported 2 of 3] [People recorded 64] [Open blockers 4 · 11 h lost] [Awaiting review 2]

SITES  (not reported first, then most blockers)
Site        Report          Direct P / H / A   Contractors     Blockers  Material   Last 7 days
TWR  Tower  Not reported    12 / 1 / 2         no report yet   2         --         ■■■□■■□  [Start report]
VIL  Villa  Draft           Not marked         draft only      0         --         ■■■■■■□  [Open]
MAL  Mall   Submitted       18 / 0 / 3         34 (3 firms)    2         1 check    ■■■■■■■  [Open]
      expand a row: contractor and trade headcount, activities with % complete,
                    attendance marks outside the geofence

OPEN BLOCKERS, oldest first                 | MATERIAL AGAINST NORM, 7 days
19 Dec TWR  Material  Cement not received 6h| 21 Dec MAL Steel  Firm A  +14% over
20 Dec TWR  Weather   Rain              3h  | 20 Dec VIL Cement --      nothing issued
[each row opens its daily report]           | [each row opens its daily report]

REPORTS AWAITING REVIEW: site, date, DPR number, [Open]
```

### Phone (390 px)

```
Site day · 22 Dec
[Reported 2/3] [People 64]
[Blockers 4]   [To review 2]

TWR Tower            NOT REPORTED
Direct 12 present, 1 half, 2 absent
Contractors: no report yet
2 blockers · 6 of 7 days
[ Start report ]  [ Attendance ]

MAL Mall                SUBMITTED
Direct 18 · Contractors 34
2 blockers · 1 material check
[ Open report ]

Open blockers (4)          v
Material checks (1)        v
Awaiting review (2)        v
```

The counters form a two-by-two grid. Site cards replace the table. The three lists are collapsed sections. No horizontal scrolling. The seven-day strip becomes "n of 7 days", which does not rely on colour.

### Widgets and their data

| Widget | Source | State |
|---|---|---|
| Sites reported X of Y, report state, last report date | `GET /api/dpr/summary`, [site/summary.ts](../../../apps/api/src/site/summary.ts): `submittedToday`, `activeProjects`, `projects[]` | Exists |
| Open blockers and hours lost | Same: `openBlockers`, `hoursLostOpen`, `blockers[]` (first 50; show "50 of N") | Exists |
| Material checks | Same: `variances7Days`, `variances[]` (first 50) | Exists |
| Awaiting review count | Same: `awaitingReview` | Exists |
| Awaiting review list | `GET /api/dpr?status=submitted`, [site/dpr.ts](../../../apps/api/src/site/dpr.ts) | Exists |
| Direct P / H / A and geofence flags per site | One project at a time through `GET /api/projects/:id/attendance`, [labour/attendance.ts](../../../apps/api/src/labour/attendance.ts) | Needs new query, to avoid one request per site |
| Contractor headcount by firm and trade | Stored in `dpr_manpower`, returned only by `GET /api/dpr/:id` | Needs new query |
| Seven-day strip | Summary returns only a count | Needs new query |
| Activities with % complete (row detail) | `dpr_work`, returned by `GET /api/dpr/:id` | Fetch on expand |

Put the new fields behind one read, `GET /api/dashboard/site-day?date=`, in a repeatable-read transaction, so the counters and rows agree. SQL idea, with `$ids` the active projects the user may see:

```sql
-- direct labour
select project_id, status, count(*), count(*) filter (where outside_geofence)
from attendance where date = $day and project_id = any($ids)
group by project_id, status;

-- contractor labour; direct rows are skipped because they copy attendance
select r.project_id, m.contractor_id, m.trade, sum(m.headcount)
from daily_reports r join dpr_manpower m on m.dpr_id = r.id
where r.report_date = $day and r.project_id = any($ids)
  and r.status in ('submitted', 'posted') and m.source = 'contractor'
group by 1, 2, 3;

-- seven-day strip
select project_id, report_date from daily_reports
where project_id = any($ids) and report_date between $day - 6 and $day
  and status in ('submitted', 'posted');
```

"People recorded" is direct present plus half day, plus contractor headcount from submitted or reviewed reports. A half day counts as one person. Say that contractor figures are missing where a site has not reported. The labels must not say "on site now".

### Roles

- **Owner and manager:** all active sites. Review opens the report; the API already refuses a review by its author.
- **Accountant:** all sites, read only. No Start report or Attendance buttons, since the accountant lacks `dpr.create` and `attendance.mark`.
- **Supervisor:** assigned projects only, enforced by the server in the new read as in `/api/dpr/summary`. No review list. No wage rates or money anywhere in the response. A supervisor with no assigned project sees none. The Classic supervisor view currently treats an empty assignment as all active projects, so test this difference deliberately.

### Empty, error and timing states

- No active project: "No active sites." No zeros presented as results.
- No assigned project: "Ask the office to assign you to a project."
- No report yet: "Not reported" is neutral for today, since the day may still be running. A past date may say "No report".
- No attendance rows: "Not marked", never "0 present".
- No blockers or material checks: one line each. Material checks exist only where a submitted report has norm alignments, so say "No checks recorded", not "All within norm".
- A failed or denied read clears the figures and offers Retry. Roll the date at IST midnight with `rollover.ts`.

### Drill-down targets

| From | To | State |
|---|---|---|
| Report state, blocker, material check, review row | `/dpr/$id` | Exists |
| Start report | `/dpr/new?projectId=` | Exists; the form starts on today, so hide the button for a past date |
| Attendance | `/labour` | Needs `projectId` and `date` search parameters; the page now remembers the last project locally |
| Last report date | `/dpr/$id` | Needs the last report id in the new read |
| Awaiting review counter | the list on this screen | `/dpr` has no status parameter |

### Checks before release

Retain every earlier choice and verify personal selection and restoration. Test two sites with one unreported, a draft, a cancelled report followed by a new one, double counting of direct labour, a supervisor with one and with no project, each role's response body, a past date, IST midnight, an interrupted refresh, 390 px and desktop widths.
