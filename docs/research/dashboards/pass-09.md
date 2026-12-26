# Pass 9 dashboard research

## Collections: what buyers owe, what came in, what can be demanded next, and the RERA 70%

The pages below were opened on 23 December 2026. These are text readings returned by a page reader that summarises each page and sometimes serves a stored copy from earlier weeks. No vendor account or interactive dashboard was available, and no screenshot was inspected. "Seen" means read in the page text; a preview drawn on a vendor's marketing page is sample data, not a working screen. "Claimed" means a description that nothing here confirms. None of these URLs occurs in the earlier research files.

**Why this theme.** Designs 1 to 8 cover money position (Classic), procurement, project money, sales follow-up, site quality, supplier balances, the site day and the month close. None follows a demand from "the stage is done" to "the money is in the right bank account". Sales follow-up (pass 3) shows one receivables total and this month's bookings; the Receivables screen shows ageing by client, but no dashboard shows what fell due, what was collected, which finished stages were never demanded, or whether a development project's RERA account holds 70%. The other two candidates overlap more or move less: a buyer's day repeats most of Procurement control (pass 1), and a partner view rests on figures that change at year end (`GET /api/reports/partners-year-end`) plus a cash forecast that is already on the Analytics screen.

### 1. [Sell.Do, Post-sales and collections](https://www.sell.do/real-estate-crm/post-sales-and-collections)

- **Seen:** a preview titled "Milestone demand letters": certified milestones, demands raised this month with value, sent against pending, unpaid demands with value; a certified milestone list; a demand register (ID, customer, milestone, amount, draft, sent, paid, overdue).
- **Claimed:** an assistant matches a certificate to bookings and prepares demands in bulk. Mobile and drill-down are not described.
- **Layout:** counters and milestones above a register.
- **Widgets:** certified milestones, demands raised, unpaid demands, demand register, bulk generate.
- **Drill-down:** not described.
- **Fits:** start from the stage finished on site, then the demand. **Does not fit:** bulk sending; Aghora raises one draft invoice per demand and the invoice workflow posts it.

### 2. [Sell.Do, Recovery and ageing reports](https://www.sell.do/real-estate-crm/post-sales-and-collections/recovery-ageing-reports)

- **Seen:** a preview with overdue amounts in 0–30, 31–60, 61–90 and 90+ days, a customer count on the oldest, and counts by reason for non-payment (loan disbursal delay, awaiting slab proof, disputed charge, hardship, no reason).
- **Claimed:** automated escalation and recovery results. Mobile is not described.
- **Layout:** ageing figures, then reasons, then a suggested plan.
- **Widgets:** ageing buckets, reasons, plan, export.
- **Drill-down:** not described.
- **Fits:** ageing beside the chase list. **Does not fit:** reasons and recovery plans; Aghora records no reason for non-payment.

### 3. [Haryana RERA, a filed quarterly progress report](https://haryanarera.gov.in/view_project/quaterly_schedule_preview_open/NjI0)

- **Seen:** real filed data (first 100,000 characters of the page; the rest was not read). One block per quarter: money in (collected from allottees, loans, promoter funds), money out (construction, infrastructure, other), the RERA project account (opening, deposited, withdrawn, closing), units sold by type, and the certificates uploaded.
- **Claimed or stated:** nothing about mobile. This is a Haryana form, not Madhya Pradesh's.
- **Layout:** project details once, then repeated quarter tables.
- **Widgets:** collections, account movement, units booked, certificates.
- **Drill-down:** each certificate has a view link.
- **Fits:** show collected, required, deposited, withdrawn and balance together. **Does not fit:** it is a statutory return, not a daily screen.

### 4. [Dynamics 365 Finance, Collections coordinator workspace](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/collectionsworkspace)

- **Seen:** grids for assigned activities, highest balances (top 100) and aged balances. A customer view has tabs for overview, open transactions, disputed, promised to pay and unsettled payments, a timeline of invoices, payments and letters, and contact details with email and call.
- **Claimed or stated:** nothing about mobile.
- **Layout:** three independent grids, then one customer's page.
- **Widgets:** activities, highest balances, aged balances, timeline, contacts.
- **Drill-down:** a name opens the customer; each timeline entry opens its document.
- **Fits:** keep money received but not set against a demand separate, and put the phone number on the row. **Does not fit:** agent pools, credit limits and risk scores.

### 5. [Dynamics 365 Finance, Credit and collections Power BI content](https://learn.microsoft.com/uk-ua/dynamics365/finance/accounts-receivable/credit-collections-power-bi)

- **Seen:** (localised URL, English text in the reader) an overview with customers past due, aged balances, expected payments, disputed and promised amounts, and detail pages for each.
- **Claimed or stated:** nothing about mobile or layout.
- **Layout:** not described; two overview and eight detail pages.
- **Widgets:** past due, aged balances, expected payments, collection status, write-offs.
- **Drill-down:** not described beyond detail pages and data export.
- **Fits:** "expected payments" as the demands falling due next. **Does not fit:** ten report pages and multi-company filters.

### 6. [SAP Fiori, Overdue Receivables](https://help.sap.com/saphelp_ssb_sfin_300/helpdata/en/af/793d53e6f57d77e10000000a441470/content.htm)

- **Seen:** a tile with overdue as a share of open receivables; four overdue-age groups; top 10 customers; views by company and clerk.
- **Claimed or stated:** runs on desktops and tablets.
- **Layout:** one tile leading to charts or tables.
- **Widgets:** overdue percentage, age groups, top customers.
- **Drill-down:** age group to top 10 customers; links to the customer's line items.
- **Fits:** overdue as a share of open money, and age group to names. **Does not fit:** target thresholds and clerk rankings.

### 7. [Chaser, debtor management dashboard](https://help.chaserhq.com/debtor-relationship-management-dashboard)

- **Seen:** today's priorities (likely on time, at risk, recover now), cash position, total, overdue and due this month, timing bands, and flags such as repeated late payment or broken promise.
- **Claimed:** predicted cash and suggested actions. Mobile is not described.
- **Layout:** priority tiles first, then totals, bands and flags.
- **Widgets:** priorities, exposure, bands, friction flags, this week.
- **Drill-down:** tiles and bands open the invoices behind them.
- **Fits:** lead with what to act on today; every figure opens its list. **Does not fit:** predictions. There is too little payment history to make them.

### 8. [Chargebee Receivables dashboard](https://chargebee.com/docs/receivables/dashboard.html)

- **Seen:** a bar with total outstanding, overdue, promised and disputed; receivables charts with overdue by age; a collector queue of emails and follow-ups; engagement charts.
- **Claimed or stated:** mobile is not described.
- **Layout:** metric bar, receivables, queue, engagement.
- **Widgets:** four totals, ageing, issues, queue.
- **Drill-down:** category to top customers; queue to the full list.
- **Fits:** a short bar of totals above the queue. **Does not fit:** email engagement; Aghora reminds by WhatsApp link and does not record replies.

### 9. [Billtrust, Collections dashboard widgets](https://help.billtrust.com/docs/our-products/collections/user-guides/dashboard-widgets.htm)

- **Seen:** optional widgets: ageing chart, average days overdue with a week-on-week trend, collector actions, outstanding, due, promised and disputed totals, weekly payment trend and forecast, five worst accounts.
- **Claimed or stated:** shows data from the last import; mobile is not described.
- **Layout:** user-arranged widgets.
- **Widgets:** ageing, days overdue, progress, payment trend, worst accounts.
- **Drill-down:** only for review dates and trade information.
- **Fits:** a six-period collections trend and a short worst list. **Does not fit:** widget arranging and credit bureau data.

### 10. [Upflow, Aging balance widget](https://docs.upflow.io/en-us/analytics/widgets/aging-balance)

- **Seen:** stacked bars per period: not yet overdue, under 30, 30–60, 60–90 and over 90 days overdue; unapplied amounts shown separately; an invoice is overdue the day after its due date.
- **Claimed or stated:** mobile is not described.
- **Layout:** one chart with a breakdown selector.
- **Widgets:** ageing by period, unapplied amounts.
- **Drill-down:** a bucket opens the filtered invoice list.
- **Fits:** age from the due date and show unapplied money apart. **Does not fit:** resizable, shareable widgets.

Also read and not counted: [SAP Collection Progress](https://help.sap.com/doc/saphelp_ssb_sfin_300/3.5/en-US/e8/718c53bb885d0ee10000000a44176d/content.htm) (promised against total, too little else), [Sell.Do payment schedules](https://www.sell.do/real-estate-crm/post-sales-and-collections/payment-schedules-milestones) (one unit's plan with percent collected and next demand), [Certinia aged analysis](https://help.certinia.com/main/2020.2/Subsystems/BAN/Content/FMA/FinancialAnalytics/UsingtheAgedAnalysisDashboards.htm), [Highrise](https://www.kanix.com/highrise.html), [In4Suite](https://www.in4velocity.com/in4suite-erp/) and [StrategicERP](https://strategicerp.com/real-estate-large.php) (no screen described), [Workday collections worklets](https://doc.workday.com/admin-guide/en-us/financial-management/customer-accounts/customer-collections/collections-dashboard/cyr1454604379499.html.html) (names only), [Odoo follow-up](https://www.odoo.com/documentation/19.0/applications/finance/accounting/payments/follow_up.html) (brief). The [Oracle Advanced Collections](https://docs.oracle.com/en/cloud/saas/financials/24b/faofc/overview-of-advanced-collections-work-area.html) link returned a landing page. The [Zuora dashboard reports link](https://knowledgecenter.zuora.com/Zuora_Collections_articles/Dashboard_reports/Company_Dashboard_reports) redirected to an overview with no dashboard detail.

## Proposed design 9: Collections

**Name:** Collections (registry id `collections`, pass 9). The ninth dashboard choice. All earlier choices stay selectable under Settings.

**Purpose:** answer "What is overdue and from whom, what came in this month, which finished stages have no demand yet, and does each RERA account hold its 70%?"

### Desktop

```
Collections                          23 Dec 2026     Project: [All v]   [Refresh]
[Overdue Rs 14.2 L, 5 buyers] [Due in 30 days Rs 22.0 L] [Collected in Dec Rs 18.5 L] [Done, not demanded 7]

OVERDUE DEMANDS (oldest due first)                                  | AGE SINCE DEMAND DATE
Buyer     Booking  Demand  Due     Unpaid     Late   Phone          | 0-30    31-60   61-90   90+
Buyer A   BK-012   Slab    02 Nov  4,10,000   51 d   [Remind][Open] | Advance held, unapplied Rs x
(first 10 of N)                                        All dues >   | Open receivables >

READY TO DEMAND (stage recorded done on site)      | DEMANDS NOT YET POSTED
BK-014  Plinth  5%  Rs 2,50,000  done 12 Dec  Open | BK-009 Tiles  Rs 3,00,000  submitted  Open

DUE IN THE NEXT 30 DAYS                            | COLLECTED, LAST 6 MONTHS
date, buyer, demand, unpaid                        | Jul Aug Sep Oct Nov Dec (part)
                                                   | Of demands due in Dec: 62% paid

PROJECTS
Project  Units sold/booked/held/free  Booked value  Demanded  Received  RERA: required / balance / short
PRJ-A    12 / 4 / 1 / 7               Rs ...        Rs ...    Rs ...    Rs 42 L / Rs 38 L / SHORT Rs 4 L
```

### Phone (390 px)

```
Collections · 23 Dec
OVERDUE  Rs 14.2 L · 5 buyers
Collected in Dec  Rs 18.5 L

Chase (5)
Buyer A · Slab · 51 days late
Rs 4,10,000      [Remind] [Call] [Open]

RERA short: PRJ-A by Rs 4 L        >
Done, not demanded (7)             >
Due in 30 days  Rs 22.0 L          >
Not yet posted (1)                 v
Age since demand                   v
Projects                           v
```

One column, overdue first, cards instead of tables, full-width tap targets, no horizontal scrolling, status written in words.

### Widgets and their data

Paths are under `apps/api/src`.

| Widget | Source | State |
|---|---|---|
| Overdue demands, due in 30 days | The rule of `bookingDemandPayments`, `sales/receivables.ts` (posted demand, unpaid by `openInvoices` in `analytics/outstanding.ts`, overdue after `dueDate`, else invoice date). `GET /api/bookings/:id/stage-payments` gives one booking only | Needs new query (A) |
| Remind | `GET /api/bookings/:id/reminder-text`, `sales/receivables.ts`; `RemindButton` in `apps/web/src/routes/sales/ClientStatement.tsx` | Exists |
| Age since demand date, advance, unapplied | `GET /api/sales/receivables`, `sales/receivables.ts` | Exists; covers all client debtors, not only bookings, and ages from the invoice date, so label it so |
| Collected this month and six-month trend | `booking_receipts` joined to `vouchers`, as `clientMoney` in `analytics/analytics.ts` | Needs new query (B) |
| Share of this month's dues paid | Rows from query A with a due date in the month: (amount less unpaid) over amount | Needs new query (A) |
| Done on site, not demanded | `siteEvidence` in `sales/bookings.ts` (achieved work-order milestones or passed inspections, matched by stage name); not exported | Needs new query (C) |
| Demands not yet posted | `booking_stages` and `booking_extras` joined to `sales_invoices` | Needs new query (D) |
| RERA account per development project | `GET /api/projects/:id/rera-account`, `jv/rera.ts` (the web shows it only on the JV agreement page) | Exists, one call per project |
| Units by status | `GET /api/units`, `sales/units.ts` | Exists; count in the new read |
| Booked value, demanded, received | `GET /api/bookings`, `listBookings` in `sales/bookings.ts`: `agreementValuePaise`, `demandedPaise`, `receivedPaise` | Exists; sum per project, leaving out cancelled. Booked value is before GST, demands include it |

Put these behind one read, `GET /api/dashboard/collections?projectId=`, for owner, manager and accountant, in a repeatable-read, read-only transaction with `Cache-Control: no-store`. Call `openInvoices` once and reuse it; do not call `bookingDemandPayments` per booking.

```sql
-- A: posted demands of live bookings; unpaid amount comes from openInvoices, joined in code by invoice id
with d as (
  select s.booking_id, s.name, s.sales_invoice_id, s.due_date from booking_stages s
  union all
  select e.booking_id, 'Extra ' || e.extra_no || ': ' || e.description, e.sales_invoice_id, e.due_date
  from booking_extras e where e.status = 'agreed')
select b.id, b.booking_no, b.project_id, p.name as client, p.phone, d.name,
       coalesce(d.due_date, i.invoice_date) as due, i.id as invoice_id, i.total_paise
from d
join bookings b on b.id = d.booking_id and b.stage <> 'cancelled'
join parties p on p.id = b.client_party_id
join sales_invoices i on i.id = d.sales_invoice_id and i.status = 'posted'
where $projectId::uuid is null or b.project_id = $projectId;

-- B: money in by month
select date_trunc('month', v.date)::date as month,
       sum(r.amount_paise) as paise, sum(r.tds_paise) as tds_paise
from booking_receipts r
join vouchers v on v.id = r.voucher_id and v.status = 'posted'
join bookings b on b.id = r.booking_id
where r.kind in ('token', 'payment') and v.date between $sixMonthsAgo and $today
  and ($projectId::uuid is null or b.project_id = $projectId)
group by 1 order by 1;

-- C: stages with no live demand; keep those that siteEvidence(projectId) marks done
select b.id, b.booking_no, b.project_id, s.id as stage_id, s.name, s.bps, s.amount_paise
from booking_stages s
join bookings b on b.id = s.booking_id and b.stage <> 'cancelled'
left join sales_invoices i on i.id = s.sales_invoice_id
where (i.id is null or i.status = 'cancelled')
  and ($projectId::uuid is null or b.project_id = $projectId);

-- D: demands raised but not posted (extras likewise)
select b.id, b.booking_no, s.name, i.id as invoice_id, i.total_paise, i.status
from booking_stages s
join bookings b on b.id = s.booking_id
join sales_invoices i on i.id = s.sales_invoice_id
where i.status in ('draft', 'submitted', 'verified')
  and ($projectId::uuid is null or b.project_id = $projectId);
```

Limits to state on screen:

- Site evidence is per project, not per tower or unit. A plinth finished on one block would list every booking's plinth, so the row says "recorded done on this project, check the unit" and never raises a demand itself. Names that do not match are not listed.
- Payments settle the oldest invoices first, so "unpaid" per demand is an allocation, not the buyer's instruction.
- The RERA calculation counts gross receipts and does not subtract refunds. Show `RERA_NOTE` and ask the CA before treating "short" as final.
- "Collected" is gross of the buyer's TDS; show the TDS part beside it. Refunds are not netted off.

### Roles

- **Owner and accountant:** everything; may raise a demand from the booking page (`bills.create`).
- **Manager:** same figures and Remind; no demand button (does not have `bills.create`).
- **Supervisor:** no data; the new read returns 403. If this is the company default, show "This dashboard is for the office" and a link to choose another.

### Empty, error and timing states

- No bookings: "No bookings yet", with a link to Units. No zero tiles.
- Nothing overdue: "No demand is past its due date". No demands at all: "No demands raised yet", not "All paid".
- No finished stages waiting: "No matching stage is recorded done", not "Everything is demanded".
- No development project: hide the RERA column. No RERA account set: "Account not set", never "Short Rs 0".
- No phone number: Call is hidden and Remind says the number is missing.
- A failed or denied read clears the figures and offers Retry. Roll the day at IST midnight with `apps/web/src/dashboards/rollover.ts`.

### Drill-down targets

| From | To | State |
|---|---|---|
| Overdue, due and ready rows | `/bookings/$id` | Exists |
| Unposted demand | `/invoices/$id` | Exists |
| Buyer statement | `/bookings/$id/statement` | Exists |
| Ageing, open receivables | `/receivables` | Exists; it takes no bucket filter |
| All dues (the full list) | The same card, paged | Needs new work |
| Units | `/units?projectId=` | Exists |
| RERA figures | `/jv/$id` where the project has an agreement | Exists; a project without one has no screen for this |
| Collected this month | Day book or bank ledger | Needs new work for a receipts-only list |

### Checks before release

Retain every earlier choice and verify personal selection and restoration. Test a part-paid demand, two demands where one receipt covers the older, a demand due today (not overdue), an unposted and a cancelled demand, a cancelled booking, an extra, an advance with no demand, a stage done only by inspection, two blocks sharing stage names, a refund, a development project with no RERA account, each role's response body, IST midnight on the 1st, 390 px and desktop widths.

### Not covered

The system records no promise to pay, dispute, reason for delay or bank loan disbursal, so the screen shows none and predicts nothing.
