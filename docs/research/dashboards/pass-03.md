# Dashboard research for Pass 3

## Sales follow-up

Reviewed on 13 December 2026. These ten designs are distinct from the [procurement examples](pass-01.md) and [project examples](pass-02.md). Seven published illustrations or screenshots were inspected visually. Three relied on primary descriptions where image requests returned no readable pixels. The review did not require a vendor account. No vendor interaction or mobile behaviour is inferred from a static image.

### 1. Pipedrive Insights activities

The [dashboard guide](https://support.pipedrive.com/en/article/insights-dashboards) explains dashboard filters and retains empty reports. The [activities example](https://kb-cms.pipedriveassets.com/dash%205.jpg) shows date and user selections, separate totals for 170 completed and 82 pending activities, and activity types broken out in the chart. Aghora should count tasks independently of lead count. A task owner filter belongs with the queue so sales figures keep their own scope.

### 2. Freshsales Sales Essentials

The [Sales Essentials tour](https://crmsupport.freshworks.com/support/solutions/articles/50000009799-what-is-sales-essentials-dashboard-) covers four views with date and owner controls. The [published summary](https://s3.amazonaws.com/cdn.freshdesk.com/data/helpdesk/attachments/production/50011226140/original/wgsYBqp8QaKAjVhf7rKXtTOoPIgF8pGyqQ.png?1710394125=) has won and lost amounts, a horizontal win/loss split, a central funnel and counts by owner. Show the date, closed-lead denominator and counts. Distinguish a missing denominator from zero wins.

### 3. Power BI Opportunity Analysis

The [Opportunity Analysis tour](https://learn.microsoft.com/en-us/power-bi/create-reports/sample-opportunity-analysis#opportunity-count-overview-page) filters by region and stage. Its [stage comparison](https://learn.microsoft.com/en-us/power-bi/create-reports/media/sample-opportunity-analysis/opportunity-2.png) groups columns by partner involvement. The larger initial stage narrows in later groups. Count each lead once in a current-stage snapshot. A claim about conversion between stages would require dated transitions for the same cohort.

### 4. Power BI Regional Sales

The [Regional Sales tour](https://learn.microsoft.com/en-us/power-bi/create-reports/sample-regional-sales#review-the-key-influencers-page) supports investigation by category. The [category example](https://learn.microsoft.com/en-us/power-bi/create-reports/media/sample-regional-sales/power-bi-close-percent.png) highlights the 51.7% closing rate for devices and pairs rates with revenue. Give each stage a link to the contributing leads. An Aghora comparison between packages needs an explicit choice for both won and lost cases. A comparison click cannot supply that choice.

### 5. Power BI Customer Profitability

The [Customer Profitability tour](https://learn.microsoft.com/en-us/power-bi/create-reports/sample-customer-profitability#manager-specific-dashboard-tiles) relates targets to manager performance. In the [published view](https://learn.microsoft.com/en-us/power-bi/create-reports/media/sample-customer-profitability/power-bi-dash.png), company totals sit apart from month comparisons and individual margin trends. Use separate company figures for a Smart estimate, the accepted package, booked value and ledger receivables. They describe overlapping lifecycle stages and cannot be added together.

### 6. Oracle NetSuite receivables

The [receivables work area](https://docs.oracle.com/en/cloud/saas/netsuite-quickstart/help/article_6143835466.html) distinguishes large outstanding balances from overdue balances. [Cash 360](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_93182907963.html) links transactions to their records. The [NetSuite illustration](https://www.netsuite.com/portal/assets/img/products-redwood/erp/financial-management/finance-accounting/accounts-receivable/thmb-1100-accounts-receivable.png) has reminders on the left, ageing and open-invoice shortcuts in the centre and trend panels on the right. It may depict a different edition. Separate work to do from accounting totals. Take staff to the lead behind a due task and provide a clearly labelled ledger link.

### 7. Xero outstanding invoices

The official [homepage](https://central.xero.com/0/article/Your-Xero-dashboard) and [aged receivables report](https://central.xero.com/0/article/Aged-Receivables-Summary-report-New) descriptions were available in primary search extracts only. They distinguish amounts owed, due and overdue and discuss the ageing basis. The [business performance page](https://www.xero.com/us/accounting-software/run-financial-reports/track-business-performance/) includes a [simplified four-tile illustration](https://www.xero.com/content/dam/xero/pilot-images/subfeatures/track-business-performance/Track%20business%20performance-4.1647311949142.png). It shows small bar series and values without invoice labels. Only the layout was visually verified. Label a debtor balance as outstanding. An invoice-age bucket alone cannot establish overdue days.

### 8. HubSpot pipeline performance

The [dashboard selector](https://knowledge.hubspot.com/reports/use-the-updated-report-viewer-and-dashboards) includes a saved default. [Sales analytics](https://knowledge.hubspot.com/reports/create-sales-reports-in-the-sales-analytics-suite) describes owner, team, pipeline and date scopes, activity history and completed-stage durations. The [published examples](https://www.hubspot.com/products/reporting-dashboards) were opened but inspectable image pixels were unavailable. Keep a selectable personal dashboard and a clear route back to the company default. Leave a task filter independent of company totals.

### 9. Salesforce Sales Stage Progression

The [stage progression article](https://help.salesforce.com/s/articleView?id=sales.sales_insights_stage_progress.htm&language=en_US&type=5) describes top filters, progression charts, an attention area and opportunity details. The [rep overview](https://help.salesforce.com/s/articleView?id=sf.bi_app_sales_analytics_dashboard_rep_overview.htm&language=en_US&type=5) distinguishes priorities from neglected deals. The current article exposed text despite a stylesheet error. The [illustrated guide](https://a.sfdcstatic.com/content/dam/www/ocms/assets/pdf/analytics/guide-einstein-sales-analytics.pdf#page=17) gave no usable image. Give a clear due date and task purpose. An overdue call, an expired proposal and a prolonged stage need different evidence.

### 10. Zoho CRM stage analytics

The [dashboard guide](https://help.zoho.com/portal/en/kb/crm/analytics-and-dashboards/analytics-dashboards/articles/create-dashboard) identifies an organisation overview. The [configurable stage component](https://help.zoho.com/portal/en/kb/crm/analytics-and-dashboards/analytics-dashboards/articles/stage-component) describes a staircase, tables and stacked bars for waiting and completed movement. The component’s default placement and image appearance could not be confirmed. Use short, readable stage labels and counts with proportional bars. Configurable delays need dependable stage history and owner-approved thresholds before Aghora can flag a stalled deal.

## Application and checks

- [Sales follow-up](../../../apps/web/src/dashboards/SalesFollowUp.tsx) keeps the date in IST, separates due tasks from distinct leads and links the five current lead stages to [the matching lead list](../../../apps/web/src/routes/sales/LeadsPage.tsx). A lead with several due tasks appears once in its stage. The same lead can contribute several rows to the task queue.
- [The queue](../../../apps/api/src/sales/followUpQueue.ts) counts work by task assignee before paging and reads the counts and list from one database snapshot. Check multiple staff on one lead, more than 1,000 tasks, cancelled and completed rows, day boundaries, lost access and failed requests. The company summary has a separate snapshot. Both must report the same date.
- [Sales summary](../../../apps/api/src/sales/summary.ts) uses the Smart reference for open quotations and the recorded package for accepted quotations. Check expiry, higher revisions, withdrawn drafts, closed leads and future bookings. The commission amount should follow the payment voucher without a dashboard read changing it.
- Retain all three earlier choices. Verify personal selection and restoration, an interrupted refresh, a site user, Back navigation, phone widths and both major rendering engines. See [the development record](../../reviews/pass-03.md).
