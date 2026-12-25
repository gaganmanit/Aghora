# Pass 11 dashboard research

## Getting started: from an empty system to the first live project

The pages below were opened on 25 December 2026. They are text readings returned by a page reader that summarises each page and sometimes serves a stored copy from earlier weeks. No vendor account or interactive screen was available, and no screenshot was inspected. "Seen" means read in the page text. "Claimed" means a description that nothing here confirms. None of the ten URLs occurs in the earlier dashboard research files.

**Why this theme.** Designs 1 to 10 all report on work that is already running. With no project and no voucher, every one of them shows zeros or "nothing to do". The firm's real question this week is what to set up, in what order, and whether it has been done. A data health screen (missing GSTINs, duplicate vendors) was the other candidate; it needs data first, so its few checks are folded into the steps here.

### 1. [GOV.UK Design System, task list and "complete multiple tasks"](https://design-system.service.gov.uk/patterns/complete-multiple-tasks)

- **Seen:** tasks grouped into stages; as few statuses as possible ("Completed", "Incomplete"); "Cannot start yet" for a task waiting on another, in grey and not linked; finished tasks in plain text so that open ones stand out; on the [component page](https://design-system.service.gov.uk/components/task-list), the whole row is the link.
- **Claimed or stated:** users should be able to do tasks in any order where possible.
- **Layout:** headed groups of one-line rows with a status at the end.
- **Widgets:** task row, status.
- **Drill-down:** the row opens the task.
- **Fits:** almost all of it. **Does not fit:** an unlinked blocked row; here it links to the step that blocks it.

### 2. [Shopify, setup guide pattern](https://shopify.dev/docs/api/app-home/patterns/compositions/setup-guide)

- **Seen:** a line such as "0 out of 3 steps completed"; each step has a checkbox and expands to a description, picture and action button; the guide can be closed. The companion [onboarding page](https://shopify.dev/docs/apps/design/user-experience/onboarding) advises no more than five steps and marking steps complete automatically.
- **Claimed or stated:** progress is encouraging.
- **Layout:** a card on the home page.
- **Widgets:** count, expandable steps, dismiss.
- **Drill-down:** action button to the page.
- **Fits:** one expanded next step; automatic completion. **Does not fit:** ticking by hand; dismissing the whole guide (the design is a choice the user can change instead).

### 3. [Shopify Help Center, general setup checklist](https://help.shopify.com/en/manual/intro-to-shopify/initial-setup/new-to-shopify-checklists/general-checklist)

- **Seen:** sections in order (before you start, set up, organise, test, launch, add channels, promote); prerequisites stated; optional items marked "if applicable".
- **Claimed or stated:** nothing about progress tracking.
- **Layout:** a long document.
- **Widgets:** none.
- **Drill-down:** links to articles.
- **Fits:** "test before launch" as a stage, and naming items that apply only to some. **Does not fit:** a document separate from the software.

### 4. [Microsoft Dynamics 365 Business Central, onboarding checklist](https://learn.microsoft.com/en-my/dynamics365/business-central/dev-itpro/administration/onboarding-checklist)

- **Seen:** a banner with "Get started"; items open pages or guides; kinds such as assisted setup, manual setup and tour; mapping to roles and users; automatic completion; progress; can be minimised and resumed. The advice is to keep the list short, "preferably six items or less". A related [administration page](https://learn.microsoft.com/dynamics365/business-central/admin-checklist) separates steps any one person in a role may finish from steps each person must finish.
- **Claimed or stated:** mobile behaviour not described.
- **Layout:** banner over the role's home page.
- **Widgets:** item list, progress.
- **Drill-down:** item to page.
- **Fits:** different lists by role; shared steps against personal ones. **Does not fit:** more than six items in one view, so steps are grouped and done groups fold away.

### 5. [QuickBooks Online, get started](https://quickbooks.intuit.com/learn-support/en-ca/help-article/product-setup/get-started-quickbooks-online/L9viDdPJB_CA_en_CA)

- **Seen:** an ordered list: company info, bank accounts, import lists (suppliers, customers, inventory, chart of accounts), sales tax with registration number, payroll and employees, invoice template, users, reports.
- **Claimed or stated:** the dashboard shows current income and expenses; no setup guide is mentioned.
- **Layout:** an article.
- **Widgets:** none.
- **Drill-down:** links.
- **Fits:** the order of accounting setup, with import before entry. **Does not fit:** users last; here the supervisor is needed on day one.

### 6. [HubSpot, onboarding checklists](https://knowledge.hubspot.com/help-and-resources/manage-onboarding-to-do-lists-with-checklists)

- **Seen:** tasks with assignee, due date, description, attachments and discussion; completed tasks hidden by default; filters by assignee and status.
- **Claimed or stated:** nothing about mobile.
- **Layout:** task table with tabs.
- **Widgets:** checkbox, assignee, due date.
- **Drill-down:** open a task.
- **Fits:** name who does each step; hide what is done. **Does not fit:** a general to-do system with hand ticks.

### 7. [GitHub, community profile checklist](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/about-community-profiles-for-public-repositories)

- **Seen:** each recommended file reads "Added" with a green check or "Not added yet" with an orange circle, decided by whether a valid file exists; a maintainer gets **Add**, others get **Propose**.
- **Claimed or stated:** nothing about mobile.
- **Layout:** a flat list.
- **Widgets:** state per item, action button.
- **Drill-down:** the button opens the draft.
- **Fits:** state read from what exists, and a different action by permission. **Does not fit:** presence alone is not enough for some steps (an empty address still "exists").

### 8. [Xero, get set up](https://www.xero.com/us/get-set-up/)

- **Seen:** three steps in order: opening balances, add a bank account, learn to reconcile, each with a short video and its length.
- **Claimed or stated:** no progress indicator.
- **Layout:** three cards.
- **Widgets:** video per step.
- **Drill-down:** "Watch now".
- **Fits:** opening balances and bank first. **Does not fit:** videos; one sentence of help per step is enough.

### 9. [Zoho Books, navigating](https://www.zoho.com/books/help/getting-started/navigating-zoho-books.html)

- **Seen:** the home dashboard has a "Getting Started" tab beside recent updates; a search bar; a help menu.
- **Claimed or stated:** the tab is the entry point for new users. Its contents are not listed.
- **Layout:** tab on the home page.
- **Widgets:** not described.
- **Drill-down:** not described.
- **Fits:** setup lives on the home page and stays reachable. **Does not fit:** nothing further can be taken from the page.

### 10. [Procore, set up a project](https://support.procore.com/getting-started-with-procore/set-up-a-project-in-procore)

- **Seen:** stages: initial training, then project setup (project, directory, documents, mobile), then resources.
- **Claimed or stated:** nothing about progress tracking.
- **Layout:** a numbered guide.
- **Widgets:** none.
- **Drill-down:** links.
- **Fits:** people and phone are part of setting up a project, not a later task. **Does not fit:** training as a gate.

Also read and not counted: [Salesforce, five steps for a new org](https://admin.salesforce.com/set-new-salesforce-org-5-steps) (logo, company information, security, a test copy) and [ERPNext, getting started](https://docs.frappe.io/erpnext/getting-started-with-erpnext.md) (needs, hosting, company details, train and go live).

## Proposed design 11: Getting started

**Name:** Getting started (registry id `getting-started`, pass 11). The eleventh dashboard choice. All earlier choices stay selectable under Settings.

**Purpose:** answer "What must be done before we can run the first project here, what is next, and who does it?"

**Rule:** a state is read from the data wherever data can show it. Each step reads **Done**, **To do**, **Waiting** (names the step it needs) or **Cannot check** (with the reason). "To do" can carry a note ("2 of 3 tiers"). There is no score. The only hand entry is **Not needed**, by the owner, with a reason, and only on steps marked optional. The screen shows "3 of 16 done". "Not needed" steps leave both numbers, and are stored with who and when in a new setting, `setup.not_needed`.

The steps, in five groups:

| # | Group and step | Done when | Who |
| --- | --- | --- | --- |
| 1 | **Firm:** name, address, GSTIN | the three settings are filled | Owner |
| 2 | Client payment bank details | `company.client_bank` is set | Owner |
| 3 | Tax tracking start month | `compliance.start_period` set | Owner |
| 4 | **Books:** a bank ledger | an active cash or bank ledger exists under 1120 | Accountant |
| 5 | Opening balances (optional) | A1's record exists; until A1, Cannot check | Accountant |
| 6 | **People:** staff added | an active user in each role the firm uses (optional per role) | Owner |
| 7 | Supervisor has a site | every active supervisor has a `user_projects` row (Waiting on 11) | Owner |
| 8 | Supervisor has signed in | every active supervisor has a session row | Supervisor |
| 9 | **Lists:** items | at least one active item | Accountant |
| 10 | Rate card checked | every tier confirmed (Q2) and has a cost rate; until Q2, cost rate only | Owner |
| 11 | **First project:** a booking and its project | a booking not cancelled, after a quotation | Manager |
| 12 | Site location and budget | the project has `geofence_lat` and a budget row | Manager |
| 13 | First site float | a posted entry on Site Imprest for the project (Waiting on 11) | Accountant |
| 14 | First attendance | an attendance row on the project (Waiting on 7) | Supervisor |
| 15 | First daily report | a submitted report (Waiting on 7) | Supervisor |
| 16 | **Safety:** last backup good and off the server | D3's status file; until D3, Cannot check | Owner |

No group has more than five rows. A finished group folds to one line. Lead and quotation entry are not steps: the firm has already begun them.

### Desktop

```
Getting started                                   25 Dec 2026      3 of 16 done   [Refresh]

NEXT  Add a bank account
      Payments and receipts need a bank ledger. The accountant does this.      [Add bank]

FIRM                                                         1 of 3
  Name, address, GSTIN          To do: address, GSTIN        Owner        >
  Client payment bank details   To do                        Owner        >
  Tax tracking start month      Done: 2026-12                Owner        >
BOOKS                                                        0 of 2
  Bank ledger                   To do                        Accountant   >
  Opening balances              Cannot check                 Accountant   >
PEOPLE                                                       1 of 3
  Staff added                   Done: 1 supervisor           Owner        >
  Supervisor has a site         Waiting: first project       Owner        >
  Supervisor has signed in      To do                        Supervisor   >
LISTS                                                        1 of 2    v
FIRST PROJECT                                                0 of 5    v
SAFETY
  Backup                        Cannot check: not reported   Owner
```

### Phone (390 px)

Office:

```
Getting started
3 of 16 done

NEXT
Add a bank account      >

Firm           1 of 3   v
Books          0 of 2   v
People         1 of 3   v
Lists          1 of 2   v
First project  0 of 5   v
Safety         ?        v
```

Supervisor, his own steps only:

```
Your first day
1 of 4 done

Signed in               DONE
Your site               WAITING
Ask the office to add you
Mark attendance         WAITING
Send today's report     WAITING
Add to home screen      How to
```

One column, words for every state, full-width tap targets, no horizontal scrolling. "Add to home screen" is help, not a counted step, because the server cannot know it.

### Widgets and their data

Paths are under `apps/api/src`.

| Widget | Source | State |
| --- | --- | --- |
| Count and Next | The first step in table order that is To do and not Waiting, preferring the viewer's role | Computed |
| Firm | `settings` (`key`, `value`): `company.name`, `company.address`, `company.gstin`, `company.client_bank`, `compliance.start_period` | Exists |
| Books | `accounts.system_key = '1120'` and children by `parent_id`, `is_cash_bank`, `active` | Exists; opening balances need A1 |
| People | `users.role`, `users.active`; `user_projects`; `sessions.user_id` | Exists |
| Lists | `items.category`; `quote_tiers.cost_rate_paise` | Exists; "checked" needs Q2 |
| First project | `bookings.stage`, `projects.geofence_lat`, `project_budgets`, `journal_lines` on 1160, `attendance.date`, `daily_reports.status` | Exists |
| Safety | Backup status file | Needs D3 |

One read, `GET /api/dashboard/getting-started`, in a repeatable-read, read-only transaction with `Cache-Control: no-store`. Each step is computed inside its own guard, so one failure shows "Cannot check" and leaves the rest.

```sql
-- bank ledger
select count(*) from accounts a
join accounts p on p.id = a.parent_id
where p.system_key = '1120' and a.is_cash_bank and a.active and not a.is_group;

-- supervisors: with a site, and ever signed in
select count(*) as supervisors,
       count(*) filter (where exists (select 1 from user_projects up where up.user_id = u.id)) as with_site,
       count(*) filter (where exists (select 1 from sessions s where s.user_id = u.id)) as signed_in
from users u where u.role = 'supervisor' and u.active;

-- first project, from the oldest live booking
select b.project_id, pr.geofence_lat is not null as located,
       exists (select 1 from project_budgets pb where pb.project_id = pr.id) as budgeted,
       exists (select 1 from journal_lines jl join accounts a on a.id = jl.account_id
               where a.system_key = '1160' and jl.project_id = pr.id and jl.debit_paise > 0) as floated,
       exists (select 1 from attendance t where t.project_id = pr.id) as attended,
       exists (select 1 from daily_reports d where d.project_id = pr.id
               and d.status not in ('draft', 'cancelled')) as reported
from bookings b join projects pr on pr.id = b.project_id
where b.stage <> 'cancelled'
order by b.booking_date, b.booking_no limit 1;
```

Limits to state on screen:
- "Signed in" means a session was once created. It does not prove that a phone's location or camera works.
- "Done" means the record exists. It does not mean a GSTIN, bank detail or rate is right.
- A cancelled or reversed float still counts in the simple query; the build should net the site's balance or ignore reversed entries.
- The backup line must never read Done from the schedule alone; only from a reported success.
- Tax steps say "CA to confirm". Any TDS wording carries "CA to confirm: section 393 mapping".

### Roles

- **Owner:** all steps, and **Not needed** on optional ones.
- **Manager and accountant:** all steps as states; an action button only where their permission allows, else "Ask the owner". No bank numbers or balances are shown to anyone here.
- **Supervisor:** only his four steps, for his own user and projects. No money, no other people.
- `DESIGN_ROLES` (`packages/shared/src/schemas/workspace.ts`) gets all roles.
- New users start on this design until the first project has a posted voucher; after that the role default applies. A user who has already chosen a design is not moved.

### Empty, error and timing states

- Nothing done: the first Firm step is Next.
- All done: "Set up is complete", with links to choose Site day, Month close or Handover readiness.
- No supervisor user: People reads "To do: add a supervisor", not "Done: 0 of 0".
- No booking: the First project group reads Waiting, with a link to Quotations.
- A step that fails reads "Cannot check" with Retry and is not counted.
- A failed or denied read clears the figures.
- A step can return to To do (a supervisor deactivated, a new tier). Show it plainly.

### Drill-down targets

| From | To | State |
| --- | --- | --- |
| Firm steps | `/settings` | Exists; a link to the section is new |
| Bank ledger | `/masters` | Exists; Add bank account needs A2 |
| Opening balances | new screen | Needs A1 |
| Staff, supervisor site | `/users` | Exists |
| Items | `/items` | Exists; starter button needs P1 |
| Rate card | `/rate-card` | Exists |
| Booking | `/quotations`, `/bookings` | Exists |
| Location and budget | the project in `/masters`, `/analytics` | Exists |
| Site float | `/vouchers` | Exists; prefilled contra needs R4 |
| Attendance, daily report | the supervisor's screens | Exists |
| Backup | `/settings` | Needs D3 |

### Checks before release

Retain every earlier choice and verify personal selection and restoration. Test: a freshly seeded database (no step may read Done except those the seed truly fills; the seeded company name alone is not step 1); a blank string address; a bank group with no child; an inactive bank ledger; a supervisor deactivated after signing in; a cancelled booking; a float posted then reversed; a draft daily report; each role's response body, especially the supervisor's; "Not needed" on a step that is not optional (422); 390 px and desktop widths; one step forced to fail.

### Not covered

The screen cannot know whether the CA has confirmed any tax setting, whether a phone has the app installed, or whether a backup restores. It does not show these as done.
