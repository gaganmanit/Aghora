# Pass 8 dashboard research

## Month close: is last month finished, what is holding it, and which tax dates are next

The pages below were opened on 22 December 2026. These are text readings of public product documentation, returned by a page reader that summarises each page and sometimes serves a stored copy from earlier weeks. No vendor account or interactive dashboard was available, and no screenshot was inspected (a check of three of the hosts found direct download blocked by the network policy). "Seen" therefore means read in the page text. "Claimed" means a vendor's description that nothing here confirms. None of these URLs occurs in the earlier research files.

**Why this theme.** Designs 1 to 7 cover procurement, project money, sales follow-up, site quality, supplier balances and the site day; Classic covers cash, receivables and payables. None is built for the accountant, and none answers whether a month's books can be closed or when tax falls due. The other two candidates overlap more: a 12-week cash forecast is already on the Analytics screen, and Sales follow-up (pass 3) already shows bookings and receivables. The API also has a month lock (`POST /api/periods/:month/lock`) that no screen in `apps/web` calls.

### 1. [Dynamics 365 Finance, Financial period close workspace](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/financial-period-close-workspace)

- **Seen:** a closing schedule picker; summary tiles for past-due tasks, tasks left today, tasks blocked by dependencies and all remaining; status tabs by company, area and person, then a task list. An exclamation icon and red date mark overdue; a padlock marks a blocked task. A view for "my tasks" only.
- **Claimed or stated:** nothing about mobile.
- **Layout:** tiles, grouped progress cards, task list.
- **Widgets:** past due, blocked, percent complete by area, by person, task list.
- **Drill-down:** a card filters the list; a task name opens the page where the work is done.
- **Fits:** open the place where the work is done, not a task record. **Does not fit:** hand-built closing schedules and assignees are a lot of setup for one accountant.

### 2. [NetSuite, Using the Period Close Checklist](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N1455781.html)

- **Seen:** tasks in a fixed order: lock receivables, payables and payroll; inventory reviews; journals; close. Status is complete, partly done or not started. Earlier periods must be closed first. A lock icon shows what a step waits for.
- **Claimed or stated:** nothing about mobile.
- **Layout:** one ordered table with status and "Modified By".
- **Widgets:** task, status, go to task, modified by, notes.
- **Drill-down:** "Go To Task" per row.
- **Fits:** fixed order, and the oldest open month first. **Does not fit:** separate module locks and consolidation steps. Aghora locks a whole month and does not require earlier months to be locked.

### 3. [QuickBooks, Books Close dashboard](https://quickbooks.intuit.com/learn-support/en-us/help-article/accounting-bookkeeping/understanding-books-close-dashboard/L99ArQkrW_US_en_US)

- **Seen:** one row per client and period with due date, assignees, status, tasks done and Open; filters for client, period, assignee and status.
- **Claimed or stated:** nothing about mobile.
- **Layout:** a period table.
- **Widgets:** period, due date, status, tasks done.
- **Drill-down:** Open leads to the close detail page.
- **Fits:** one row per unclosed month with "n of m checks". **Does not fit:** client columns; this is a tool for firms doing many companies' books.

### 4. [QuickBooks, month-end review (Books review)](https://quickbooks.intuit.com/learn-support/en-us/help-article/manage-client/month-end-reviews-finish-clients-open-tasks/L4GubaqKy_US_en_US)

- **Seen:** four stages: transaction review (missing or wrong details, unapplied payments), account reconciliation (accounts still to reconcile), final review (unusual balances, monthly reports) and wrap-up (package, close the books). A month selector.
- **Claimed or stated:** nothing about mobile.
- **Layout:** stages for one month, each a list.
- **Widgets:** incomplete transactions, unreconciled per account, unusual balances, reports, custom items.
- **Drill-down:** reports open already filtered to the month; a request can be sent to the client.
- **Fits:** this is the best model: checks derived from the books, grouped in stages. **Does not fit:** client requests and "unusual balance" detection.

### 5. [Sage Intacct, Close progress monitor](https://www.intacct.com/ia/docs/en_US/help_action/Copilot/Close_Automation/Close_workspace/Analysis/close-progress-monitor.htm)

- **Seen:** two tabs; counts of overdue, at risk, on track and complete; progress by category; the 10 most overdue and next 10 due. Charts switch to tables.
- **Claimed or stated:** available in all regions; mobile not mentioned.
- **Layout:** counters, category chart, two short lists.
- **Widgets:** status counts, category progress, most overdue, due next, progress by assignee.
- **Drill-down:** task names open detail; totals and categories open filtered lists.
- **Fits:** two short lists, overdue and due next, suit tax dates. **Does not fit:** "at risk" needs task estimates that do not exist.

### 6. [Easyclose, Close dashboard](https://easyclose.nl/en/afsluitdashboard)

- **Seen:** a widget board; the example has progress on top, financial checks below and bottlenecks on the right. Widgets can be scoped to team, entity or person.
- **Claimed:** works on phones and tablets; bottlenecks are calculated from checklist history. No drill-down is described.
- **Layout:** progress, checks, side column.
- **Widgets:** progress, filtered task list, bottlenecks, financial checks, text.
- **Drill-down:** only a link to the checklist.
- **Fits:** keep "work not done" apart from "figures that do not agree". **Does not fit:** drag-and-drop boards.

### 7. [Oracle Close Manager, Dashboard view](https://docs.oracle.com/cd/E64585_01/FCLUS/cm_navigating_view_dashboard.htm)

- **Seen:** portlets for My Worklist, Schedule Tasks, Status Chart and Status Overview; it is for running periods, not history; users see only what they have access to.
- **Claimed or stated:** nothing about mobile.
- **Layout:** resizable portlets.
- **Widgets:** my worklist, schedule tasks, status chart, daily workload.
- **Drill-down:** the chart opens the schedule filtered the same way.
- **Fits:** put "waiting on you" first. **Does not fit:** schedules and alerts across many teams.

### 8. [Infor, Close Management dashboards](https://docs.infor.com/ifsm/2026.x/en-us/ifsmanalyticslib/ifsmanalyticsug/oou1709015416614.html)

- **Seen:** Metric Analysis (scheduled against actual by task, owner, team) and Days to Close (scheduled against actual days), filters on top, detail table below, coloured early, on time, late.
- **Claimed or stated:** nothing about mobile.
- **Layout:** filters, chart, table.
- **Widgets:** days to close, variance by owner, detail tasks.
- **Drill-down:** summary level 1, then level 2.
- **Fits:** "days from month end to lock" is a useful single figure, and `locked_at` already exists. **Does not fit:** hours variance and team comparisons.

### 9. [Odoo 19, Tax return view](https://www.odoo.com/documentation/19.0/applications/finance/accounting/reporting/tax_returns.html)

- **Seen:** a chronological list of returns with period, deadline and Review, Submit, Pay steps; a passed deadline is red; checks are counted as passed or pending (bank matching, bill attachments, draft entries and others). Submitting sets a lock date.
- **Claimed or stated:** nothing about mobile.
- **Layout:** one row per return.
- **Widgets:** period, deadline, steps, check counts, lock date.
- **Drill-down:** each check can be opened and fixed or validated with an approver; the report opens from the row.
- **Fits:** a dated list with checks beside each date. **Does not fit:** filing from the ERP, and manual "validate anyway". Its moving of late entries into the next open period differs from Aghora, which refuses them.

### 10. [Financial Cents, tracking the status of work](https://help.financial-cents.com/en/articles/6833411-how-to-track-the-status-of-client-work)

- **Seen:** one dashboard of who is doing what, status (tags), progress and due date; stacked filters and saved views.
- **Claimed:** real time. Layout, columns and mobile are not described.
- **Layout:** not described.
- **Widgets:** status, assignee, progress, due date.
- **Drill-down:** not described.
- **Fits:** show the person responsible for each waiting document. **Does not fit:** free tags and client groups.

Also read and not counted: [TallyPrime overview](https://help.tallysolutions.com/tally-prime/welcome-to-tally-prime/get-familiar-with-tally-prime/) lists GST reconciliation states and a graphical dashboard, without a layout. [Zoho Books transaction locking](https://www.zoho.com/za/books/help/accountant/transaction-lock.md) locks by module with a reason and allows a partial unlock. [Zoho ERP GSTR-3B help](https://www.zoho.com/en-in/erp/help/filing-and-compliance/filing-gstr-3b.html) gives the 20th of the following month as the due date (only the first part of the page was read). [Sage Close Workspace overview](https://www.intacct.com/ia/docs/en_US/help_action/Copilot/Close_Automation/Close_workspace/about-close-workspace.htm), [Ramp close checklist](https://support.ramp.com/advisor-console-close-checklist) and [ClearTax GSTR-3B](https://docs.cleartax.in/product-help-and-support/clear-finance-cloud/gst-compliance/gstr-3b-filing) say too little about a screen. The [Oracle Fusion Close Monitor link](https://docs.oracle.com/en/cloud/saas/financials/25c/faigl/overview-of-close-monitor.html) returned a generic landing page. Two Numeric help articles redirected to a login page and were not read.

## Proposed design 8: Month close

**Name:** Month close (registry id `month-close`, pass 8). The eighth dashboard choice. All earlier choices stay.

**Purpose:** answer "Can last month be locked, what is still open, and what must be paid to the government next?" Checks come from the books. Nobody ticks a box.

**Month shown:** the oldest month with postings that is not locked, among the months before the current one; a picker changes it. If all are locked, show the previous month as closed.

### Desktop

```
Month close                              Month: Nov 2026   Not locked   [Refresh]
[Checks clear 4 of 7] [Open documents 9] [Unmatched bank lines 14] [TDS due 7 Dec  OVERDUE]

CHECKS FOR NOVEMBER (in order)                        | TAX DATES
1 Entries   9 documents dated in Nov not posted  Open | 07 Dec  TDS for Nov      Rs 41,200  Overdue
2 Entries   Attendance not on a wage sheet: 23   Open | 20 Dec  GSTR-3B for Nov  est. Rs 1,18,000
3 Bank      HDFC: 14 lines unmatched             Open | 07 Jan  TDS for Dec      Rs 12,300  so far
            Axis: statement ends 24 Nov          Open | Filing is not recorded in this system.
4 Bank      HDFC: books and statement differ     Open |
5 Purchases Goods received, not billed: Rs 3.2 L Open | SUPPLIERS UNDER THE 45-DAY LIMIT
6 GST       No GSTR-2B imported                  Open | 3 late, Rs 2.4 L; 2 due in 7 days    Open
7 GST/TDS   Retention without contractor: none   Clear|

OPEN DOCUMENTS DATED IN NOV                           | OTHER UNLOCKED MONTHS
Type    Date    Party / narration   Amount   Waiting  | Oct 2026   2 open documents    [View]
Bill    28 Nov  Supplier A          84,000   approval | Sep 2026   all checks clear    [View]
(draft, submitted, verified; oldest first; first 20)  |

[ Lock November 2026 ]   owner and accountant; asks to confirm and repeats the checks still open
```

### Phone (390 px)

```
Month close · Nov 2026
NOT LOCKED · 4 of 7 checks clear

Next tax date
TDS for Nov   Rs 41,200
Overdue since 7 Dec          [Open register]

To do (3)
9 documents not posted        >
14 bank lines unmatched       >
No GSTR-2B imported           >

Clear (4)                     v
Tax dates (3)                 v
Open documents (9)            v
[ Lock November 2026 ]
```

One column, open checks first, each row a full-width tap target. Tables become cards. No horizontal scrolling. Status is written in words, not colour alone.

### Widgets and their data

Paths are under `apps/api/src`.

| Widget | Source | State |
|---|---|---|
| Locked or not | `GET /api/periods`, `accounting/periods.ts` (returns locked months only) | Exists |
| Lock button | `POST /api/periods/:month/lock`, same file; permission `periods.lock` | Exists; no web caller yet |
| Open documents dated in the month | `listByStatus(['draft','submitted','verified'])` of each posting type, with `mayRead`, `approvals/workflow.ts`. `GET /api/approvals/inbox` and `pendingApprovals` in `analytics/analytics.ts` leave out drafts and are not filtered by month | Needs new query |
| Attendance not on a wage sheet | `attendance.wage_sheet_id`, `db/schema/labour.ts` | Needs new query |
| Unmatched lines and last statement date per bank | `bankAccounts` in `bank/reco.ts`, `GET /api/bank/accounts` (counts all months) | Needs new query for the month |
| Books against statement | `GET /api/bank/reconciliation?accountId=&asOf=`, `reconciliationStatement` in `bank/reco.ts`: `differencePaise`, `statementBalanceDate` | Exists, one call per account |
| Goods received, not billed | Balance of account `2170` (`db/seed.ts`), posted by `procurement/grns.ts`, cleared by `bills/purchase.ts` | Needs new query |
| GSTR-2B state, open issues, ITC at risk | `GET /api/gst/summary?period=`, `gst/routes.ts`: `reconciliation.import`, `openIssues`, `staleCount`, `itcAtRiskPaise` | Exists |
| GST estimate for the month | Same: `netPayablePaise` | Exists |
| Retention without project or contractor | `GET /api/reports/retention-untagged`, `reports/routes.ts` | Exists |
| TDS by month, short amount, due date, status | `GET /api/reports/tds-register?fy=`, `reports/tdsRegister.ts` | Exists; January to March needs the right financial year, and the previous year while March is unpaid |
| MSME dues late and due soon | `GET /api/reports/msme-dues`, `reports/msmeDues.ts` | Exists |
| GSTR-3B date | Computed: 20th of the next month. GSTR-1 (11th) may be added. The accountant must confirm the filing frequency; quarterly filers have other dates | Needs a small shared helper |
| Other unlocked months | Journal months with no lock | Needs new query |

Put the month's checks behind one read, `GET /api/dashboard/month-close?month=`, for `reports.view`, in a repeatable-read, read-only transaction with `Cache-Control: no-store`, so counters and rows agree. It should call the existing functions (`reconciliationStatement`, `gstMonthSummary`, `tdsRegister`, `msmeDues`, `untaggedRetention`) and add these:

```sql
-- open documents: one branch per posting type (vouchers shown)
select 'voucher' as doc_type, id, date, status from vouchers
where status in ('draft','submitted','verified') and date between $from and $to;
-- likewise purchase_bills.bill_date, sales_invoices.invoice_date, and the other posting types

-- direct labour not yet on a wage sheet
select project_id, count(*) from attendance
where date between $from and $to and status <> 'absent' and wage_sheet_id is null
group by project_id;

-- bank lines and statement coverage up to month end
select account_id, count(*) from bank_statement_lines
where date <= $to and status in ('unmatched','voucher_pending') group by account_id;
select account_id, max(to_date) from bank_statements group by account_id;

-- goods received not billed, at month end (positive = still to be billed)
select l.project_id, sum(l.credit_paise - l.debit_paise)
from journal_lines l
join journal_entries e on e.id = l.entry_id
join accounts a on a.id = l.account_id
where a.system_key = '2170' and e.date <= $to
group by l.project_id having sum(l.credit_paise - l.debit_paise) <> 0;

-- unlocked months that have postings
select date_trunc('month', e.date)::date as month
from journal_entries e
left join fiscal_periods p
  on p.month = date_trunc('month', e.date)::date and p.locked_at is not null
where e.date < date_trunc('month', $today::date) and p.month is null
group by 1 order by 1;
```

The matched-after-month-end case must follow `reconciliationStatement`, not the line status alone. A statement that ends a day or two early may only mean no transactions, so say "statement ends 29 Nov", not "missing". Goods not billed is information, not a failed check: a delivery late in the month is often billed the next. A negative balance means billed ahead of receipt.

The checks advise; they do not enforce. The existing lock accepts a month with open documents, and those documents can then not be posted with that date. The confirmation must say so with the count.

### Roles

- **Owner:** everything, including Lock. Unlock stays owner only and is not on this screen.
- **Accountant:** everything, including Lock.
- **Manager:** read only (has `reports.view`, not `periods.lock`).
- **Supervisor:** no data; the new read returns 403. If this is the company default, show "This dashboard is for the office" and a link to choose another.

### Empty, error and timing states

- No postings yet: "Nothing to close yet." No counters of zero.
- Month locked: "Locked on 5 Dec by name", checks still shown for reference, no Lock button.
- No bank ledger: "No bank accounts set up", not "Reconciled". No statement imported: "Not imported".
- No GSTR-2B: "Not imported", never "0 issues".
- No TDS deducted: "No TDS recorded for this month".
- The system does not record that a GST return was filed, so never show GSTR-3B as "Filed" or "Overdue". After the 20th say "date passed, check the portal". TDS can be "Paid" or "Overdue" because payments to TDS Payable are in the books.
- A failed or denied read clears the figures and offers Retry. A failed check is "Could not check", never "Clear". Roll the month at IST midnight with `apps/web/src/dashboards/rollover.ts`.

### Drill-down targets

| From | To | State |
|---|---|---|
| An open document | its own page (`/vouchers/$id`, `/bills/$id`, `/invoices/$id`, wage sheet, delivery, RA bill) | Exists |
| Bank check | `/bank-reco?accountId=` | Exists; the page takes no date |
| GST check | `/gst?period=` | Exists |
| GST estimate | `/reports?tab=gst&month=` | Exists |
| TDS row | `/reports?tab=tds&fy=` | Exists |
| MSME, retention | `/reports?tab=msme`, `/reports?tab=retention` | Exists |
| Attendance not on a sheet | `/labour/wage-sheets` | Exists; no month filter |
| Goods not billed | ledger of account 2170 on `/reports?tab=ledger&accountId=` with the range | Exists; a list by delivery needs new work |

### Checks before release

Retain every earlier choice and verify personal selection and restoration. Test a clean month, a draft voucher dated in the month, a payment made in the next month and matched to a book entry in this one, a bill after its delivery and before it, TDS part paid, March TDS in April, no GSTR-2B, a re-imported GSTR-2B with stale rows, a locked month, a lock attempt by a manager, each role's response body, IST midnight on the 1st, 390 px and desktop widths.

### Not covered

The API has no depreciation run, hire-charge accrual or filing register, so the screen does not claim the books are complete, only that these checks pass.
