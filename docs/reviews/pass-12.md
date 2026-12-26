# Pass 12 · Running a trade works job end to end

Pass 12 started from release-1 at 39a7109 (Pass 11, live on erp.urjaai.in and erp.aghorabuildcon.com) at migration 0133. The question behind it: **can the firm run a trade works job end to end?** Pass 11 made it possible to quote brickwork, painting, flooring or any mix from the trade rate list. But after the booking, nothing knew the quoted lines, and a works job could only be billed by percentage stage. Pass 12 gives the booking its own lines and builds the research's four steps in order:
1. the client's measurement against those lines;
2. running and final bills from the measurement;
3. extra work by quantity at list rate;
4. cost and profit per line, ending in design 12.

The [research](../research/erp-crm/pass-12.md) found 30 gaps across the 13 modules. The [implementation checklist](../superpowers/plans/2026-12-26-pass-12.md) turned each one into a test-first item for four groups. An [independent review](../../.superpowers/review-pass-12.md) found 1 Critical, 4 Important and 9 Minor findings. All of them are fixed, each from a test that failed on the old code, except M-9, which needs no code change and is a deploy note. A small part of M-5 is left as a known gap. Both are explained [below](#review-and-fixes). A [re-review of those fixes](../../.superpowers/review-pass-12.md#re-review-of-fixes-5ff32f0764acdc) found three new findings (N-1 Critical, N-2 Important, N-3 Minor), two related Minors and a query for the deploy. All of them are fixed in code, each from a test that failed first. See [Re-review](#re-review).

The work is on branch `pass-12`: 49 commits from 842e765 (research) to 5ff32f0 for the research, the plan and the four groups, then the review fixes from 1b350d2, then the re-review fixes 5ab102b, 5fd602f, ed68f59 and ba8f187. Nothing has been deployed: release-1 (39a7109) is still live. Migrations 0134 to 0158 all run on the next deploy (0138, 0143, 0152 and 0153 are not used). Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-12.md](../research/erp-crm/pass-12.md). Each gap names its code location, its source and an acceptance test. Items marked (U) come from its usability sweep.
- Dashboard design 12, Works jobs: [docs/research/dashboards/pass-12.md](../research/dashboards/pass-12.md).
- Plan: [docs/superpowers/plans/2026-12-26-pass-12.md](../superpowers/plans/2026-12-26-pass-12.md).

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations | Length, breadth and height under a works line, kept in the app and not printed (1.2, migration 0135). A copy of a works quotation for another lead, priced from today's list, with "the list has changed since" on each line that moved (1.3). The defect period on a works quotation, 0 months by default (3.11, migration 0151). A quotation for a land owner's own unit (3.3, migration 0145). | d659116, 74df1c3, e05734d, eb01e7d |
| 2 · Sales and bookings | **The job's own lines**, copied from the quotation at booking, with existing works bookings filled in by the migration (1.1, migration 0134). Works stages read from the site's records, and whether the job is billed by stages or by measurement (2.1, migration 0139). **The running bill** from what was measured, at the quoted rates, with the start-of-work advance recovered in proportion (2.2, migration 0140). **The final account by trade**, which raises the final bill or credit notes as drafts (2.4, migration 0141). Converting a works job: a free project code, a name from the trades, and the usual supervisor (2.6). **Extra work by quantity at list rate** (3.1, migration 0144). The list of works jobs, by status (4.8). Review fixes: **C-1, I-1, I-2, I-3**, M-2, M-3 (migration 0158). | b9a647a, 5937b97, d023d6b, 7f1b739, ea46034, 3a2f935, 5c5c2a2, 12e7ee6 |
| 3 · JV land and RERA | "Does this extra change the sanctioned plan?", asked on a RERA project, with the allottee's signed consent and the architect's note (3.2). Extra work for a land owner in their own unit, booked on the JV project and tagged with the unit (3.3). | 93d7a41, eb01e7d |
| 4 · Accounts and tax | Each line's SAC on the bill, and a tax summary by SAC and rate on the invoice (2.3). The 194C limits warn on the RA bill, CA to confirm (4.5). Review fixes: C-1 (stage money demanded before the ERP counts as billed), I-3 (the final account rounds as the invoices do). | 8a75213, 522acb6, 12e7ee6 |
| 5 · Procurement | A material list from the job's lines and the norms, as a draft indent (3.6, migration 0148). | 438e641 |
| 6 · Vendors and items | Contractors by trade from the trade list, with their rate beside our cost (4.1, migration 0154). | 102c84d |
| 7 · Stock and assets | The trade of a stock issue (3.7, migration 0147). Material the client supplies, by quantity only (3.9, migration 0149). | e883aee, 9bf5745 |
| 8 · Civil contracts | A work order from the job's lines, with the client's verified measurement copied into the contractor's book (4.2, migration 0155). An opening contractor advance applied to a work order (4.3, migration 0156; Pass 11 review M-5, second half). One payment for a contractor's bills on several jobs (4.4, migration 0157). Review fixes: M-4, M-7. | ec5c1db, c072ba7, 8c09204, ad6dcf2 |
| 9 · Direct labour | Half a day on each of two jobs: one attendance row, paid once, cost split (3.4, migration 0146). Our own labour cost by trade (3.5). Review fix M-6. | 5aa45d4, e8d10ab, 4e4d5a3, ad6dcf2 |
| 10 · Site reporting and site cash | **The client's measurement book** against the job's lines, with maker-checker and the `JM` series (1.4, migration 0136). The measurement sheet the client signs (1.5). **The supervisor's Job screen**: what the job includes, with no money (1.6). Daily report work against the job's lines (1.7, migration 0137). What site cash bought (3.8). Review fix M-1. | 30419f8, 5f892bb, aaa0731, a21bd01, 2a847d6, 62d3eb7, b9b3cb9, e6c3e28, 12e7ee6 |
| 11 · Quality and handover | Checklists by trade, suggested from the job's trades (3.10, migration 0150). A works completion note, and the defect period (3.11, migration 0151). | 0e9fd64, e05734d |
| 12 · Documents and escalation | Two reminders: measured and not billed after 7 days, and all measured with no final account after 14 days (2.5, migration 0142). | 3ed5142 |
| 13 · Analytics and dashboards | Budget from a works job's lines (4.6). One job's money, by line and trade (4.7). **Design 12, Works jobs** (4.9, below). Works jobs in Sales, and a line of help (4.10). Review fix M-5. | ee06e58, 2c851c3, 3111c78, 273bae3, 5ff32f0, ad6dcf2 |

Research and plan: 842e765 and 39374e3. Adoption and browser walks: 9ed67f3 (Group 1), 3f4de15 (Group 2), e8d10ab, 59c313b and 47afd5e (Group 3), 7b40444, 4ba669b and bf0f5bc (Group 4). 4a6a1b3 removed a test folder committed by mistake in 3.10. Review fixes: 1b350d2, 12e7ee6, ad6dcf2, 53f4275 and 4407145, then this document.

## Works jobs (design 12)

[Design 12, "Works jobs"](../research/dashboards/pass-12.md) (registry id `works-jobs`, commit 3111c78) lists the firm's small trade jobs side by side, with the money on each. Before it, no design showed small jobs: the villa has Project performance, and a painting job had nowhere to appear.
- **Which jobs:** works bookings that are not cancelled and not closed. A filter shows the closed ones.
- **Counters:** Running, To bill, To collect and To pay labour. Under them, "{n} accepted works quotations wait to be booked".
- **Columns:** job, client, trades, days running, Quoted, Measured ("Not yet" when nothing is measured, never 0%), Billed, Received, To collect, Labour due, Margin and Next.
- **Next:** the first of Assign a supervisor, Measure, Bill, Collect, Pay labour, Final account, Close the project, or Nothing due. Each opens its own screen.
- **Roles:**
  - The owner and the manager see everything, including the estimated margin.
  - The accountant sees the money with no cost rate and no estimated margin.
  - A supervisor sees **My jobs**: each line as "{description} {measured} of {agreed} {unit}", with **Measure**, **Attendance** and **Report**. The server builds his body from a list of fields with no money in it.
- **How it reads:** one repeatable-read, read-only transaction with `Cache-Control: no-store`. Each figure is worked out inside its own guard, so one failure reads "Cannot check" with Retry, and its counter says it leaves that job out.
- **The limits, written on the screen:** cost is only what is posted, cost by trade is only as good as the trades recorded, and Received includes tax the client deducted.
- **Who gets it:** it is offered to every role, and nobody is moved to it. A design someone chose is kept.

![Design 12 for the owner at 1280 px](pass-12/group-4/1280-design-12-owner.png)

More: [manager](pass-12/group-4/1280-design-12-manager.png), [accountant](pass-12/group-4/1280-design-12-accountant.png), [supervisor](pass-12/group-4/1280-design-12-supervisor.png), [supervisor, phone](pass-12/group-4/390-design-12-supervisor.png), [owner, phone](pass-12/group-4/390-design-12-owner.png).

## Owner rulings

These rulings came from earlier passes, and Pass 12 keeps each one:

1. **Messages outside the app** go out only through a WhatsApp share button or the phone's share sheet for a file. There is no email about the business, and nothing is sent automatically. The measurement sheet (1.5) and the extra's sheet (3.1) follow this.
2. **Inspection before billing** stays off by default, per project. The checklists picked from the job's trades (3.10) are a list, not a gate.
3. **Margin** is shown and never blocks. That covers a work order line above our cost (4.2), the job page (4.7) and design 12 (4.9).
4. **Site cash for supervisors:** a supervisor sees the site cash balance (1160) of his own sites only, and no other money. The Job screen (1.6), the measurement (1.4) and design 12's My jobs (4.9) carry no rate and no amount. The server leaves them out.
5. **Client extras** need "Client agreed", with the client's reply filed in Documents, before a demand. An extra by quantity (3.1) keeps this. A plan change (3.2) needs the signed consent and an architect's note as well. Since review I-2, an extra demanded when the final account is signed was already agreed with its reply filed.
6. **Partners' 40(b):** unchanged.
7. **TDS labels** carry "CA to confirm: Income-tax Act 2025 section 393 mapping" on every screen, including the 194C note (4.5). `apps/web/src/tdsLabels.test.ts` enforces it.
8. **The stock record is the truth, plus untagged daily-report quantities.** A trade on a stock issue (3.7) only tags it. Client material (3.9) is not stock.
9. **Pay advance refuses while old unlinked advances remain** (409 `ADVANCE_UNLINKED`). 4.3 lets the office apply an opening advance to a work order, which clears it the right way. It adds no way round the refusal.
10. **A cash receipt of ₹2 lakh or more is refused unless the owner gives a reason.** No Pass 12 item adds a way round it.
11. **RERA is counted from its designation date.** Unchanged. A plan change on a registered project (3.2) needs the allottee's papers.
12. **Site staff can add a new labourer and record a delivery with no order. The office completes both.** Unchanged.
13. **Trade-wise quotations** (Gaggan, 25 Dec 2026): every trade alone, in any mix, or a full turnkey house. The list rate is copied to the quote and can be edited there, and editing the quote never changes the list. The job's lines (1.1) copy the quote's lines. A copied quotation (1.3) takes today's list rate and lets it be edited. No Pass 12 route writes `trade_rates`.
14. **Nothing posts before the opening date** (Pass 11 review C-1). `assertPeriodOpen` refuses it, and every Pass 12 posting goes through it.

Pass 11's thirty "Claude's call" decisions, and its review calls, stand, with one exception. Pass 12 replaces the review call "the final account of a works booking is hidden, not built (I-1)" with the final account by trade (2.4).

### Claude's call (owner can change)

The owner was away and asked for speed. Each decision below is **Claude's call (owner can change)**. Each can be changed later without a schema change, unless it says otherwise. The first four are the calls the owner was asked about.

1. **Running bills to clients are tax invoices (2.2, 2.3),** raised through the existing sales invoice path, with GST at the quote's rate. The per-line GST rate and SAC are CA to confirm.
2. **The defect period for works jobs is 0 months by default (3.11),** editable per quote. Turnkey is unchanged.
3. **The 194C limits only warn (4.5),** with "CA to confirm". The deduction is unchanged.
4. **A clashing project code takes -2, -3 and so on (2.6).**
5. **The job's own lines (1.1).** Measurements, bills and costs work on the booking's copy of the quoted lines, not on the quotation.
6. **Measurement rows stay in the app (1.2),** not on the quotation's print.
7. **A copy of a quotation takes today's list rate (1.3),** and each changed line says so.
8. **The client's measurement is its own book (1.4).** A verified sheet is never edited. Measuring past the agreed quantity needs the verifier's reason.
9. **The client signs a PDF on paper, which is photographed back (1.5).** There is no client login.
10. **The supervisor sees quantities and places, never money (1.6, 1.4, 4.9).** The server leaves money out.
11. **Daily report quantities are a guide, and are never billed (1.7).**
12. **A new works booking bills by measurement, and "Start of work" is the advance (2.1).** Older works bookings keep billing by stages until someone switches them.
13. **A running bill bills up to the agreed quantity (2.2).** More needs an agreed extra.
14. **The start-of-work advance is recovered in proportion (2.2).** How GST on it is shown: CA to confirm.
15. **An invoice from a running bill is discarded and raised again, never edited (2.2).**
16. **The final account by trade starts at the measured total, capped at the agreed quantity, and raises drafts (2.4).** This replaces the Pass 11 review call I-1.
17. **The reminders come after 7 and 14 days, then go to the owner (2.5).**
18. **The project code is proposed, never changed by the server, and only the owner assigns a supervisor at conversion (2.6).**
19. **An extra holds lines by quantity, and a reduction names its line (3.1).**
20. **The plan-change question is asked only on a RERA project (3.2).**
21. **A land owner's job is a works booking on the JV project, tagged with the unit (3.3).** Tax: CA to confirm.
22. **Half a day on two jobs is one row, paid once, with the cost split (3.4).**
23. **Cost is tagged by trade, not by line (3.5, 3.7, 3.8).**
24. **The material list is a draft indent (3.6).**
25. **Cash purchases are recorded against the job, not taken into stock (3.8).**
26. **Client material is recorded by quantity only (3.9).**
27. **Contractors' trades come from the trade list, and old text is shown, not converted (4.1).**
28. **A work order rate above our cost warns and saves with a reason. Only the owner or a manager builds a work order from the job (4.2).**
29. **The client's measurement is copied into the contractor's book as a draft, for matching units only (4.2).**
30. **An opening advance is applied to one order and recovered from its bills (4.3).** Ruling 9 is kept.
31. **One payment for several bills is one voucher, with a 2110 line per project. Settlement stays oldest first (4.4).**
32. **A line with no cost rate is left out of the budget and named (4.6).**
33. **Cost is shown per trade, and the margin per line is an estimate (4.7).**
34. **There are five job statuses, including "Settled", and closed jobs are hidden by default (4.8).**
35. **Design 12 is offered to every role, and nobody is moved to it (4.9).**

The review fixes made five more calls of the same kind:
- **A switch to billing by measurement is refused while any stage was demanded before the ERP (C-1).** That covers an advance stage too, and it holds even when the demand was fully received. Netting those demands could be proved only for an advance stage demanded in the ERP. So the switch is refused, with the stage named. The job stays billed by stages, and its final account counts the old demand as billed. One case is allowed: an advance demanded in the ERP. Running bills recover it, and a test proves the job nets to nothing left to bill.
- **An opening row for a non-advance stage of a job billed by measurement is refused (C-1).** It is the same rule from the opening's side: running bills recover only an advance.
- **Signing the final account demands each agreed lump-sum extra that is not yet demanded, on an invoice of its own (I-2).** Each is a draft, dated on the day the account was signed, and the final bill carries the job's lines only. An extra's demand is its own document with its own "Client agreed" proof (ruling 5). Reopening the account discards these demands with the final bill (migration 0158 records which demands signing raised).
- **The final account's total is exact to the invoices' rounding, with no tolerance (I-3).** What the client owes is the posted invoices' totals (rounded to the rupee, less posted credit notes, plus demands before the ERP), plus each invoice still to raise, rounded as it will be. A job paid in full reads Settled with a balance of exactly 0. The card shows "Rounding on the invoices".
- **Cash spent on a site is split by its account (M-5):** 5200 counts as labour, 5300 to 5399 as contractor, and anything else as material. Site cash cannot be spent on 5200 today (`SITE_CASH_HEAD`), so the reviewer's case cannot arise. The split keeps it right if that ever changes.

## CA to confirm

These show in the app as "CA to confirm". Check them before filing any return from the system.

- **GST and SAC per trade.** A works job charges one GST rate, the quote's, on every line (decision 1). Each invoice line carries the job line's SAC (9954 by default), and the invoice has a tax summary by SAC and rate (2.3). Per-line rates and SACs wait for the CA's answer on each trade, with and without material. The change is then in `works/bills.ts` alone, with no schema change.
- **The timing of running-bill invoices.** A running bill is a tax invoice dated on its bill date, raised as the work is measured (2.2). The time of supply for a works contract billed in stages, and the month it counts in, are for the CA. CGST section 31(5) could not be read.
- **GST on the start-of-work advance,** and how its recovery shows on each running bill: each line net of the advance (2.2, decision 14).
- **The 194C limits (4.5),** their amounts, and their section under the Income-tax Act 2025. They warn only, and do nothing until the CA fills them in. The section 393 note is on the screen.
- **The value of client material (3.9).** Material the client supplies is recorded by quantity only. Whether its value belongs in the taxable value of the service is for the CA.
- A credit note raised from the final account, and the month it counts in (2.4).
- An agreed extra demanded on signing the final account, dated on the signing day (review I-2).
- The taxable value of a demand made before the ERP. It is read from the demanded figure with GST, at the booking's rate (review C-1). Within a rupee of the stage's amount with GST, it is the stage's amount.
- How a land owner's work in their own unit is taxed (3.3).
- Carried: one GST rate on a works quotation (Pass 11 decision 28), forms 140 and 131 under the Income-tax Act 2025, the section 393 mapping, TDS on contractor advances, the cess, the Rule 37 month, the 2025 Act sections for the cash limits and Rule 6DD, the 40(b) slabs, GST and TDS in RERA collections, the minimum wage rates, the Rule 88A split, depreciation rates, work in progress at 31 March (now including works bookings), and a negative B2C others row.

## Review and fixes

The [review](../../.superpowers/review-pass-12.md) read 39a7109..5ff32f0 (49 commits, migrations 0134 to 0157). It ran the three suites (API 2,889, web 1,825, shared 501, all green), and the upgrade from 0133 on a live-like database. Its verdict was "not ready to deploy as it stands". Each finding below was first reproduced as a failing test, most of them in `apps/api/src/works/reviewFixes.test.ts`, which uses the reviewer's own figures (interior paint, 1,000 sq ft at ₹12, stages of ₹6,000).

| Finding | Fix | Commit |
| --- | --- | --- |
| **C-1** (Critical) Stage money demanded before the ERP was ignored by works billing, so the same work was invoiced again | **Counted as billed, and the switch is refused.** `beforeErpBilled` (`sales/beforeErp.ts`) reads the posted opening's client-stage rows of kind `stage` for the booking. Each row's taxable value is the stage's amount when the demand is within a rupee of the amount with GST. Otherwise it is the demand less GST at the booking's rate, never above the stage. The works final account adds these to Billed, and their demanded totals to what the client owes. Running bills add an advance stage demanded before the ERP to the advance they recover. The stages' lock refuses the switch to measurement while any stage was demanded before the ERP (409 `BILLING_MODE_LOCKED`: "The On completion stage was demanded before the ERP, so this job stays billed by stages. Billing it by measurement would bill that work again."). It also refuses while a non-advance stage has a live demand in the ERP. The booking's page shows the same message. The opening refuses a non-advance stage row for a job already billed by measurement (422 `OPENING_STAGE_BY_MEASUREMENT`). Tests: `works/reviewFixes.test.ts` (C-1: by stages, the before-ERP stage is billed and signing raises no final bill; the switch is refused, for an advance stage too; by measurement, running bills recover a before-ERP advance and the account nets to nothing; the opening's refusal; an advance demanded in the ERP nets after the switch), `BillingMode.test.tsx`. | 12e7ee6 |
| **I-1** An extra by quantity demanded by stages was billed again after a switch to measurement | **The switch is refused** while an agreed extra with lines has a live demand (409 `BILLING_MODE_LOCKED`: "Extra 1 is already demanded, so how this job is billed cannot change now. Cancel it first, then change the billing."). Both sides are tested. The switch is refused. Then, still billed by stages, the final account counts the extra's demand as billed, and the final bill bills only the job's lines (gross ₹12,900, the ₹900 extra recovered, ₹12,000 taxable). Test: `works/reviewFixes.test.ts` (I-1). | 12e7ee6 |
| **I-2** Signing left an agreed lump-sum extra off the final bill | **Signing demands it.** The final account counts each agreed lump-sum extra that has no demand as still to bill. Signing raises the final bill for the job's lines, and a draft demand for each such extra through the extra's own demand path (`raiseExtraDemand`, `sales/extras.ts`). Each demand is dated on the signing day and linked to the account (migration 0158). The response and the card list "Extras demanded on signing". With an advance still to recover, the final bill recovers it and the extra is billed in full. Reopening discards the demands with the final bill, and refuses once any of them has gone for approval. A final account that would need a negative final bill is refused (409 `WORKS_FINAL_BILL_SHORT`). The test checks every agreed rupee once: the final bill (₹2,400) plus the extra (₹5,000) equals the ₹7,400 left to bill, and the posted invoices make the account Settled. Tests: `works/reviewFixes.test.ts` (I-2 ×3), `WorksFinalAccount.test.tsx`. | 12e7ee6 |
| **I-3** A job paid in full never read "Settled", because the invoices round to the rupee and the account did not | **Made exact** (no ₹1 tolerance). `worksFinalMoney` (`packages/shared/src/works.ts`) takes the billed totals as posted (each invoice rounded to the rupee, less posted credit notes, plus demands before the ERP). It adds what is still to bill as the invoices or credit notes will come out: drafts in approval at their totals, each undemanded lump extra as its own invoice, and the rest as one invoice, or a credit note when below zero. `roundOffPaise` is the difference from the exact figure, shown as "Rounding on the invoices". Settled needs every bill posted, nothing left to bill and a balance of exactly 0. The reviewer's 333 sq ft at ₹12.50 (₹4,162.50 + GST) reads Settled once ₹4,912 is received. Tests: `works/reviewFixes.test.ts` (I-3 ×2), `packages/shared/src/works.test.ts`. | 12e7ee6 |
| **I-4** The deploy pre-check and this document were missing | [docs/reviews/pass-12/precheck.sql](pass-12/precheck.sql) and this document. See [the pre-check](#before-deploying-run-the-pre-check). Its C-1, I-1 and I-2 sections (4a, 4b, 4c, 5 and 6) are run as written in `works/reviewFixes.test.ts`, against rows that should and should not be found. | 53f4275 |
| **M-1** Cancelling a measurement sheet could race a running bill | The sheet's cancel guard takes `lockBooking` first, as `createRunningBill` does, so the two run one after the other. | 12e7ee6 |
| **M-2** The billing mode could change after the final account was signed | Refused in both directions while the account is signed (409 `BILLING_MODE_LOCKED`: "The final account by trade is signed, so how this job is billed cannot change now. The owner can reopen it while its final bill and credit notes are still drafts."). Test: `works/reviewFixes.test.ts` (M-2). | 12e7ee6 |
| **M-3** An extra by quantity took a list rate no longer in use | Refused (422 `TRADE_RATE_INACTIVE`, "Line 1: this line of the trade rate list is no longer in use. Choose another line, or type the work."), as a quotation does. Test: `works/reviewFixes.test.ts` (M-3). | 12e7ee6 |
| **M-4** One request id used for two contractors' payments at once gave 500 | An advisory lock on the request id comes before the party's lock, so the second request waits and gets 409 `PAY_BILLS_REQUEST_CHANGED`. Test: `contracts/payBills.test.ts` (two parties, one id, at once: 201 and 409). | ad6dcf2 |
| **M-5** A cash spend on a non-material account counted as material in profit by trade | `cashSpendByTrade` (`works/costs.ts`) splits spends by account: 5200 is labour, 5300 to 5399 is contractor, and the rest is material. Site cash on 5200 is already refused (`SITE_CASH_HEAD`). The test shows that, so the reviewer's case cannot arise. Test: `works/jobMoney.test.ts`. | ad6dcf2 |
| **M-6** Marking a shared half-day row as anything but P removed the other job's half with no audit row | The row goes through `removeShare`, which writes the audit row. The answer carries a note: "Marked A here, so the half day on JOB-B is taken off". Test: `labour/attendanceShares.test.ts`. | ad6dcf2 |
| **M-7** A contractor book copied from a client sheet did not follow a later cancel of that sheet | The client sheet's cancel is refused while a contractor book copied from it is live (409 `JOB_MEASUREMENT_COPIED_LIVE`: "The contractor's measurement book was copied from this sheet. Cancel that copy first, then cancel this measurement."). Test: `works/workOrderFromJob.test.ts`. | ad6dcf2 |
| **M-8** Test fixtures that write journals and import `vitest` sat in `src/` and shipped in the build | Every fixture moved under `src/test/`: `worksBills.ts`, `worksJobs.ts`, `signedBooking.ts`, `agreement.ts`, `bills.ts` and `gst.ts` (the last two were found by the new check). The opening fixture posts through `postEntry`, like every other posting. A new test, `test/appCodeBoundary.test.ts`, keeps it that way. It checks that no app file imports `vitest` or a test helper, that no fixture sits outside `src/test`, and that only `accounting/posting.ts` inserts into `journal_entries` or `journal_lines`. | 1b350d2 |
| **M-9** 0147 and 0151 take full-table locks | No code change, as the review advised. They take milliseconds on today's data. The deploy stops the app while migrations run ([deploy note 4](#deploy-notes)). | this document |

**Minor findings not fixed in full:**
- **M-9:** no code change (above).
- **M-5, a small remainder:** a spend on transport, hire or a site expense that carries a trade still counts as material in profit by trade. Splitting those would need a cost kind on the spend (a new column) for a case the totals already get right, so it is a known gap.
- **M-1** has no race test. The fix is the same lock the running bill takes, and a test that depends on timing would be flaky.

## Re-review

The [re-review](../../.superpowers/review-pass-12.md#re-review-of-fixes-5ff32f0764acdc) read the fixes (5ff32f0..764acdc). It found C-1, I-1 to I-4 and M-1 to M-8 fixed, the migrations idempotent and the pre-check sound. Its verdict was **"not ready to deploy as it stands"**, because of N-1. Each finding below was first reproduced as a failing test in `apps/api/src/works/reReviewFixes.test.ts`, on the reviewer's own figures (interior paint, 1,000 sq ft at ₹12, stages of ₹6,000).

| Finding | Fix | Commit |
| --- | --- | --- |
| **N-1** (Critical) After the works final account was signed, its stages and extras by quantity could still be demanded, and Ready to demand asked for it, so the same work was invoiced twice | **Refused once signed.** The stage demand route and the extra demand route refuse with 409 `WORKS_FINAL_ACCOUNT_SIGNED`: "The final account by trade is signed, and it already bills this work. Reopen the final account first, then raise the demand." Both read the final account `FOR UPDATE` right after the booking row (`works/signedAccount.ts`), the order signing takes, so a demand and a signature run one after the other. Ready to demand leaves out every works booking with a signed account. The booking page shows "On the final account" in place of Raise demand, on the stages and on an extra by quantity, and offers no "Client agreed" for an extra by quantity. The other paths: **running bills** were already refused. **Extras:** agreeing an extra by quantity is refused (it would add lines to a signed job). A **lump-sum extra** is still demanded on its own: the final bill never carries one (signing demands each undemanded lump sum on an invoice of its own, review I-2), and a second demand of the same extra is refused (`EXTRA_ALREADY_DEMANDED`). So its own demand stays its one invoice. It is also the correction `WORKS_FINAL_ACCOUNT_IN_USE` names once the account cannot be reopened, and that message now says "a lump-sum extra". **Credits:** a credit agreed after signing drafts its credit note at once, since no stage demand will follow to take it off; the account still nets to nothing to bill. A waiting credit the signed account already took off gets no second note (409, "...it already took this credit off. Reopen the final account first..."), and is no longer offered "Make credit note again". A sales credit note is raised only by these two routes and by signing. **What the account counts stays:** while it is signed, an agreed credit cannot be withdrawn (409, "...it counts this credit. Reopen the final account first, then withdraw the credit.") and nor can an agreed extra by quantity ("...the job's lines are fixed..."); otherwise the account would be left short and never read Settled. A proposed credit or extra can still be withdrawn. The booking page hides those Withdraw buttons. **Openings:** a client-stage row for a booking whose account is signed is refused (see the Minors). Tests: the reviewer's three scenarios (by stages, by measurement with the advance, an extra by quantity by stages), reopening then demanding, agreeing an extra by quantity, a lump sum and a credit after signing, a waiting credit's second note, withdrawing an agreed credit or extra by quantity, and a demand that waits on the booking lock while signing runs and is then refused; `BillingMode.test.tsx`. | 5ab102b, ba8f187 |
| **N-2** (Important) Paisa rounding across running bills blocked signing with `WORKS_FINAL_BILL_SHORT` | **Priced by value.** Each final-bill line is its value in the account less `liveAmountPaise` from `billedByLine`. A line's value is what its live bills carry plus the rest of its final quantity at the rate (`lineValuePaise`, `works/finalAccount.ts`); a line billed above its final quantity is its final quantity at the rate, and the difference goes on credit notes. So the gross is exactly the lines' unbilled value, and `recovered = gross − jobToBill` is exactly the advance and stage demands. No paisa is left that no line can bill. `worksFinalFigures` takes each line's value when given. Tests: the reviewer's 200.002 sq ft at ₹12.50 billed as two bills of 100.001 sq ft (₹1,250.01 each) signs with no final bill and reads Settled once paid, and on the works jobs list too; 300.003 sq ft with the same two bills signs with a final bill of ₹1,250.01 for the rest and settles; `packages/shared/src/works.test.ts`. | 5fd602f |
| **N-3** (Minor) By measurement, an advance stage's trigger could be changed after it was entered as demanded before the ERP, which dropped its recovery | `PUT …/works-trigger` calls `assertNotBeforeErp` (409 `STAGE_BEFORE_ERP`). Test: N-3. | ed68f59 |
| **Minor:** the opening's client-stage check read `billing_mode` without `lockBooking` | The opening's save now locks each booking its client-stage rows name, `FOR UPDATE` and in id order, before it checks them (a `lockForSave` hook on the section, run by the save route after the opening's own row). The switch to measurement and signing lock the booking first too, so a save sees a switch made meanwhile. The same check refuses a stage of a booking whose works final account is signed (409 `WORKS_FINAL_ACCOUNT_SIGNED`: "Row 1: the final account by trade of this job is signed, so none of its stages can be entered as demanded before the ERP now. Reopen the final account first."). Test: a save that waits on a held booking lock while the job is switched to measurement, then is refused with `OPENING_STAGE_BY_MEASUREMENT`. | ed68f59 |
| **Minor:** signing did not refuse while an opening not yet posted held a before-ERP row | Refused (409 `WORKS_FINAL_ACCOUNT_OPENING_OPEN`: "The opening balances hold money of this booking from before the ERP, and they are not approved yet. Approve the opening, or take that row out, then sign."), for any client-stage row of the booking in an opening that is not posted or cancelled. Test: signing is refused, then signs once the row is taken out. | ed68f59 |
| **Deploy note 2** Old client invoices in the opening's dues of a works client were not counted as billed | The reviewer's query is [section 18 of the pre-check](pass-12/precheck.sql) (**expect 0 rows**). **Signing is refused while such a row exists**, rather than counting it: a dues row keeps only what was still due on the start day, not what the old invoice billed before GST nor which work it was for, so counting it would be a guess. The refusal (409 `WORKS_FINAL_ACCOUNT_OLD_INVOICE`) names the bills: "The opening balances hold old invoice B-7 of this client, for this site or for no site. The final account cannot tell what work it billed, so signing could bill that work again. Correct the opening first: enter that bill as a stage demanded before the ERP, or put it on its own site." It looks at openings that are not cancelled, for the booking's client, on the booking's site or on no site. Test: refused for the job's site and for no site, not for another site; section 18 lists the row as written. | ed68f59 |
| **M-7** doc nit | This document said 422; the code and its test say 409. Corrected above. | this document |

**Verdict.** Every re-review finding is fixed in code, each with a test that failed on 764acdc. The office rules of the review (its deploy note 5) and of the re-review (its deploy note 3) are now enforced in code; see [deploy note 8](#deploy-notes). The three suites, the build and `e2e/pass-12.spec.ts` are green ([Verification](#verification)). These fixes have not been re-reviewed yet.

## Bundle size

Built from this branch after the review fixes:

| | Bytes |
| --- | --- |
| Entry script (`assets/index-*.js`) | 137,745 (Pass 11: 132,981; the review measured 137,745). With its 53 modulepreloads: 778,003, under 1.5 MB |
| Framework chunk | 334,296 |
| Largest chunk (lazy PDF fonts and jsPDF) | 1,955,377, unchanged from Pass 11, under the 2 MiB precache limit. Next: `src` at 219,778 |
| Precache | 385 entries (5,735.35 KiB). All 366 JS and CSS files are in it |

## Screenshots

Walk-through screenshots by group, at 1280 and 390 px, from a production build:
- [Group 1](pass-12/group-1/): a works line with length, breadth and height; a copy with changed rates; "the list has changed since"; the Job screen for the office and the supervisor; the measurement form, draft, submitted and verified; the over-quoted reason; the signed sheet; a daily report row from the job; and the measurement sheet PDF, with and without rates.
- [Group 2](pass-12/group-2/): stage triggers and how the job is billed; running bill 1 with the advance recovered; running bill 2 with the new quantity only; the invoice's tax summary by SAC; the final account with a balance due, with a credit due, and signed with its final bill and its credit note; the print; the reminder tickets; and the convert drawer with the code and the trade name.
- [Group 3](pass-12/group-3/): an extra by quantity (office and dialog); an extra for the excess; a running bill with the extra and the excess; the plan-change refusal without papers; a land owner's quotation and booking; half a day on two jobs (both sides); Set work for all; a stock issue with its trade; a site cash spend and what it bought; client material; the material list and its draft indent; suggested checklists; and the works completion note.
- [Group 4](pass-12/group-4/): contractors by trade; a work order from the job above our cost; a copy of the client's measurement into the contractor's book; an opening advance applied; Pay of three bills and its voucher; the RA bill's 194C note; the budget from the job; the job's money by trade; the works jobs list; and design 12 for each role.

![The final account by trade, signed, with its final bill](pass-12/group-2/1280-final-account-signed-final-bill.png)

## Migrations 0134 to 0158

There are 21 files. 0138, 0143, 0152 and 0153 are not used. Every file is hand-written and can be re-run. 0158 was added by the review fixes (I-2). No pushed migration's SQL was changed.

| Migration | What it does |
| --- | --- |
| 0134 | `job_lines`, and the lines of works bookings that already exist, copied from their quotations (1.1). |
| 0135 | `quotation_line_measures`: length, breadth and height under a works line (1.2). |
| 0136 | `job_measurements` and their lines, with the `JM` series (1.4). |
| 0137 | `dpr_work.job_line_id` (1.7). |
| 0139 | `booking_stages.works_trigger` and `bookings.billing_mode`, both null on existing rows, so an existing works booking reads as billed by stages (2.1). |
| 0140 | `works_bills` and their lines (2.2). |
| 0141 | `works_final_accounts` and their lines (2.4). |
| 0142 | Two escalation rules: `works_measured_not_billed` and `works_final_account_due` (2.5). |
| 0144 | `booking_extra_lines` (3.1). |
| 0145 | `for_unit_id` on quotations and bookings (3.3). |
| 0146 | `attendance_shares` (3.4). |
| 0147 | `trade` on project tasks, stock movements and site cash entries, and `item_id` on site cash entries, with CHECKs validated by a full scan (3.5, 3.7, 3.8). |
| 0148 | `trade_rate_norms` (3.6). |
| 0149 | `client_material_moves` (3.9). |
| 0150 | `qa_templates.trade`, and the starter checklists tagged with their trade where none is set (3.10). |
| 0151 | `quotations.defect_months`, `handovers.kind` (default `unit`), and the `handovers_dlp_source_check` dropped and re-added, wider (3.11). |
| 0154 | `contractor_profiles.trade_keys` (default `{}`, with a GIN index) and `rate_card_items.trade` (4.1). |
| 0155 | `work_order_items.job_line_id` and `over_cost_reason`, and `measurement_books.job_measurement_id` (4.2). |
| 0156 | `work_order_opening_advances` (4.3). |
| 0157 | `voucher_payables` and `party_payment_requests` (4.4). |
| 0158 | Review I-2: `works_final_account_extras`, the extra demands that signing raised (journal idx 146, `when` 1797311400000). |

`_journal.json`: release-1's 126 entries are unchanged. idx runs from 126 to 146 with no gap, and `when` rises strictly in number order (`1797304900000 + (n − 93) × 100000`). `db/worksFinalAccountExtrasMigration.test.ts` runs 0158 twice, as the other Pass 12 migration tests do for their files.

## Before deploying: run the pre-check

[docs/reviews/pass-12/precheck.sql](pass-12/precheck.sql) is read-only and ends in ROLLBACK:

```
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
```

It checks whether each later table or column exists before reading it (`\gset` and `\if`), so the same file runs before and after the deploy. It lists:
- **0:** where the database is (migrations applied, the last one's time), and which Pass 12 changes are there yet;
- **1:** **row counts** of every table the migrations touch, and whether the new tables exist yet;
- **2:** works quotations by status. Works bookings that are not cancelled, with their quotation lines (0134 copies these). After the deploy: bookings whose job lines differ from their quotation (**expect 0**), and turnkey bookings with job lines (**expect 0**);
- **3:** the stages of works bookings and their demands. After the deploy: works bookings by billing mode (null reads as by stages), and stages by trigger;
- **4 (review C-1):** **the number of works bookings with a stage demanded before the ERP**, and those rows (booking, stage, opening, old bill, demanded and received). After the deploy: works bookings billed by measurement with a non-advance stage demanded before the ERP (**expect 0**);
- **5 (review I-1):** after the deploy, **works bookings billed by stages with a demanded extra that has lines**. Before the deploy it is 0 by construction, since extras have no lines until 0144;
- **6 (review I-2):** **agreed lump-sum extras not yet demanded** on works bookings, and extras by status and demand;
- **7:** QA templates by code. After the deploy, their trade (0150);
- **8:** handovers by DLP source, and the rows 0151's wider check would refuse (**expect 0**);
- **9:** stock movements by type and site cash entries by kind. After the deploy, the rows that break 0147's checks (**expect 0**);
- **10:** the posted opening's 1140 rows by contractor and project (4.3 offers them). After the deploy, the opening advances applied to work orders;
- **11:** posted RA bills by contractor and financial year, with gross (4.5's year totals);
- **12:** vouchers with a `payable_kind` (unchanged by 0157);
- **13:** projects that share a code stem, such as `TK-SHARMA` (2.6), and projects by status;
- **14:** the escalation rules for the two new sources (**expect 0 and 0 before, 1 and 1 after**);
- **15:** contractor profiles with free-text trades. After the deploy, profiles by the number of trades from the list;
- **16:** attendance by status, and project tasks;
- **17:** after the deploy: works bills by kind and invoice status, works final accounts by status, and the extras demanded on signing (0158);
- **18 (re-review deploy note 2):** old client invoices in an opening's dues for a client with a works booking, on that job's site or on no site (**expect 0 rows**). Signing that job's final account is refused while one exists.

**Before (0133).** It was run on a scratch database built from origin/release-1's 126 migrations (0000 to 0133), with live-like fictional rows:
- the chart of accounts and users;
- a client, a vendor, and a contractor with free-text trades;
- five projects, including `TK-SHARMA` and `TK-SHARMA-2` and a closed one;
- a works quotation, a turnkey one and a draft;
- four bookings: a live works booking with two lines, a turnkey booking, a cancelled works booking and a second works booking;
- the works booking's stages, with a posted invoice for its Start of work;
- **a posted opening** with a client-stage row for its On completion (old bill B-9, ₹23,010 demanded and received), and a contractor advance on 1140;
- extras: a lump sum agreed and not demanded, a lump sum demanded, and one proposed;
- QA templates BRICK, FINISH, FLOOR and PLASTER;
- a stock issue, a site cash spend, a half-day attendance row, a project task, and a handover with its DLP source from the agreement.

The result: exit 0, ended in ROLLBACK; 126 migrations; every `has_*` false.
- **4a:** 1 works booking with a stage demanded before the ERP (BK/26-27/00001, On completion, B-9).
- **5:** 0, by construction.
- **6:** 1 agreed, undemanded lump sum (Grill painting, ₹5,000).
- Handovers that would fail: 0.
- 1140: Kishan, `TK-SHARMA`, ₹25,000.
- The stem `TK-SHARMA` is shared.
- Escalation rules: 0 and 0.
- 1 contractor with free-text trades.

**Migrating.** This branch's migrator then took the database from 126 to 147 entries with no error. Each file from 0134 to 0158 was run a second time by hand, one transaction per file, with no error.

**After (0158).** Exit 0, ended in ROLLBACK; 147 migrations; every `has_*` true.
- 2d and 2e: 0 and 0.
- 3b: 2 works bookings with a null billing mode (read as by stages), and 4 stages with a null trigger.
- 4a and 4b: unchanged. **4c: 0.** 5: no rows.
- 6: the same lump sum.
- 7b: BRICK is brickwork, FLOOR is flooring_tiling, PLASTER is plaster, and FINISH is null.
- 9b: 0 and 0. 10b: 0 applied.
- 14: 1 and 1. 15b: 1 profile with 0 trades from the list.
- 17 and 17b: empty.

**Again, for the re-review fixes (ed68f59).** A new scratch database was built from origin/release-1's 126 migrations, and the same live-like rows were loaded into it at 0133. The pre-check (with section 18) gave exit 0 and ended in ROLLBACK: 126 migrations, every `has_*` false, 4a 1 booking (B-9), 6 the Grill painting lump sum, **18: 0 rows** (the opening's one dues row is a contractor advance, which section 18 leaves out). This branch's migrator then took it to 147 entries in 169 ms with no error. Run again: exit 0, ROLLBACK, 147 migrations, every "expect 0" at 0 (2d, 2e, 4c, 8, 9b), 14 one rule each, 17b 0, and **18: 0 rows**.

`works/reviewFixes.test.ts` also runs sections 4a, 4b, 4c, 5 and 6, as the file has them after the deploy, on a test database:
- With a posted opening, 4a counts its 4 works bookings, 4b lists the four old bills, and 4c is 0.
- 5 lists an extra by quantity once its demand is posted on a job billed by stages.
- 6 lists an agreed lump sum until it is demanded.
- The same test checks that the file is read-only, ends in ROLLBACK, and holds no insert, update, delete or DDL.

### Deploy notes

1. **Merge the latest release-1 into `pass-12` first.** Other threads deploy to the same VPS, so release-1 may have moved since 39a7109. Re-run the three suites after the merge. If release-1 gained a migration numbered 0134 or later, renumber this branch's files before deploying.
2. Take the usual encrypted backup, and tag the running images `pre-<sha>` (the live SHA) for rollback.
3. Run `precheck.sql` on production **before** the deploy, and keep the output. Every "expect 0" must be 0. The fixes handle any count in section 4 (stages demanded before the ERP): those jobs stay billed by stages, and the old demands count as billed. Section 6 lists the lump-sum extras that signing a final account will demand. Section 18 (old client invoices in the opening for a works client) must have 0 rows; a row it finds would stop that job's final account from being signed until the opening is corrected.
4. **Stop the app while 0134 to 0158 run** (21 files):
   - **0147 and 0151 take locks.** 0147 adds CHECKs to `stock_movements` and `site_cash_entries` and validates them with a full scan. 0151 drops and re-adds `handovers_dlp_source_check` and adds a NOT NULL column with a default. Both hold ACCESS EXCLUSIVE locks on those tables while they run (review M-9).
   - 0134 inserts the job lines of existing works bookings.
   - 0150 updates the starter checklists' trade.
   - 0154 builds a GIN index, not concurrently.
   - The test run took under a second.
5. Run `precheck.sql` again **after** the deploy, and keep the output:
   - every "expect 0" at 0;
   - one rule each for `works_measured_not_billed` and `works_final_account_due`;
   - each existing works booking with as many job lines as its quotation, and billed by stages (billing mode null);
   - the QA templates' trades as in 7b.
6. New settings keys are seeded null or with their defaults, so nothing changes until the office uses them. There is no host change, no new container and no new cron.
7. **Rollback:** restoring the database is the clean rollback. The migrations only add, so an image-only rollback to 39a7109 runs. But job lines, measurements, running bills, works final accounts, extras by quantity and payments of several bills made in the meantime would be invisible to Pass 11 code.
8. The office rules of the review (its deploy note 5) and of the re-review (its deploy note 3: "once a works final account is signed, raise no stage demand or extra demand on that booking") are enforced in code now. C-1, I-1, I-2 and I-3: the switch is refused with a plain message, signing demands undemanded extras, and Settled is exact. N-1: once the account is signed, a stage demand or the demand of an extra by quantity is refused, Ready to demand no longer lists the job, and the booking page offers no Raise demand for them. The one demand still allowed on a signed job is a lump-sum extra's own, which the final bill never carries.
9. Old free-text trades on contractor profiles need tidying by hand (4.1). Section 15 lists them.

## Verification

**After the re-review fixes**, as one full run after the last code change (ba8f187):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **5,261 tests, all green.** API 419 files and 2,930 tests, web 297 files and 1,828 tests, shared 37 files and 503 tests. The re-review counted API 2,915, web 1,827 and shared 502 before these fixes.
- `pnpm build`: green. The web entry is 137,745 bytes, and the precache 385 entries (5,737.31 KiB).
- `docs/reviews/pass-12/precheck.sql`, with section 18, at 0133 (rebuilt from origin/release-1, with live-like data) and again at 0158: exit 0, ends in ROLLBACK, section 18 at 0 rows both times (see [the pre-check](#before-deploying-run-the-pre-check)).
- **e2e:** `e2e/pass-12.spec.ts` on a production build of ba8f187 and a fresh database: the built API on 3997 and `vite preview` on 5997, `company.gstin` 23AAAFA1234B1Z9, an address, `approval.owner_self_approve` on, `E2E_P12_OPENING=post-opening`, and the fixture variables as below. **30 passed out of 30.** No e2e file was changed.
- New tests for the re-review: `works/reReviewFixes.test.ts` (15 tests: N-1 ×9, N-2 ×2, N-3 and the Minors ×3, deploy note 2 ×1), and new cases in `BillingMode.test.tsx` and `packages/shared/src/works.test.ts`.

**Before the re-review**, as one full run after the last code change (4407145):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **5,244 tests, all green.** API 418 files and 2,915 tests, web 297 files and 1,827 tests, shared 37 files and 502 tests. The review counted API 2,889, web 1,825 and shared 501 before the fixes.
- `pnpm build`: green. The web entry is 137,745 bytes, and the precache 385 entries (5,735.35 KiB).
- `docs/reviews/pass-12/precheck.sql` at 0133 (built from origin/release-1, with live-like data) and again at 0158: exit 0, ends in ROLLBACK (see [the pre-check](#before-deploying-run-the-pre-check)).
- PR #8's checks (`test` and `docker-images`) passed on 12e7ee6, ad6dcf2, 53f4275 and 4407145.

**e2e.** The full suite ran on one fresh database, on a production build:
- the built API on 3995, and `vite preview` on 5995;
- `company.gstin` 23AAAFA1234B1Z9, an address, and `approval.owner_self_approve` on;
- `E2E_P3_RECORDS`, `E2E_P4_RECORDS` and `E2E_P5_RECORDS` set to `disposable-company`, and every other fixture variable the specs read;
- `E2E_BACKUP_STATUS_FILE` naming the API's status file.

The result: **188 passed, 1 failed and 1 skipped, out of 190.**
- The one failure is the known lead-order-review header case: `vite preview` serves scripts with `Cache-Control: no-cache`, not the `immutable` that Caddy sends in production.
- The one skipped test is the opening advance walk (4.3), which posts the company's opening. It ran with `e2e/pass-12.spec.ts` on a second fresh database with `E2E_P12_OPENING=post-opening`: **30 passed out of 30**.

No e2e file was changed by the review fixes, and no assertion was removed or loosened.

New tests for the review:
- `works/reviewFixes.test.ts`: 17 tests, covering C-1 ×5, I-1, I-2 ×3, I-3 ×2, M-2, M-3, and the I-4 pre-check ×3;
- `test/appCodeBoundary.test.ts` (M-8);
- `db/worksFinalAccountExtrasMigration.test.ts` (0158);
- new cases in `contracts/payBills.test.ts` (M-4), `works/jobMoney.test.ts` (M-5), `labour/attendanceShares.test.ts` (M-6), `works/workOrderFromJob.test.ts` (M-7), `packages/shared/src/works.test.ts` (I-3), `WorksFinalAccount.test.tsx` and `BillingMode.test.tsx`.

## Known gaps

- **Supervisors do not see the works reminders.** Per plan 2.5, "Measured, not billed" and "All measured, no final account" go to the manager, then the owner, and never to a supervisor. A supervisor learns that a job needs a bill only from the office. His design 12 view shows **Measure**, not Bill.
- **The real-phone supervisor walk** from the review checklist has not been done. Until then, the Job screen, the measurement form, half days and the daily report rows are checked at 390 px in Chromium only.
- **One GST rate per works job** (decision 1). Per-line rates and SACs wait for the CA. The change is then in `works/bills.ts` alone.
- **Cost by trade, not by line** (decision 33). A job with two lines of one trade shows one cost for both.
- **A spend on transport, hire or a site expense with a trade counts as material** in profit by trade (the remainder of review M-5). The totals are right.
- **No browser check covers C-1, I-1, I-2, I-3 or the re-review's N-1 to N-3.** Posting an opening in the shared e2e database would refuse every later spec's earlier dates. They are covered by API and web tests. The opening advance walk (4.3) runs only with `E2E_P12_OPENING=post-opening` on a database of its own.
- **Work in progress of a works booking** at 31 March: a works booking is stored as turnkey, and how the worksheet treats it is for the CA (carried).
- No push to phones and no offline queue (carried). Pass 11's "Not saved" message stays the only help when a phone has no connection, including on the measurement form.
- CPWD's measurement book rules, the MP PWD schedule of rates and CGST section 31(5) could not be read. Nothing here claims to follow them. The measurement sheet (1.5) is our own layout.
- Old free-text trades of contractors need tidying by hand (4.1).
- The 194C limits do nothing until the CA fills them in (4.5).
- Hindi labels were not studied.
- Carried: forms 140 and 131 under the Income-tax Act 2025, the section 393 mapping, TDS on contractor advances, the cess, the Rule 37 month and the 2025 Act sections for the cash limits wait for the CA. MP RERA's quarterly and yearly forms are still not read. A negative B2C others row waits for the CA. Also carried: one reorder level per item, M-11 from Pass 7 (supervisors see hire supplier names), the 28 timing-based lock tests from Pass 6, and Pass 9's M-4.

## Third check (d807934)

A third, scoped check of 5ab102b, 5fd602f, ed68f59 and ba8f187 found N-1, N-2 and N-3 and both Minors fixed, with no new Critical issue. Verdict: deployable. It found two new issues, neither of which gets money wrong. Both are carried to Pass 13:

- **T-1 (Important, refuses, never misbills).** `WORKS_FINAL_ACCOUNT_OLD_INVOICE` refuses signing whenever the opening's party dues hold an old invoice of the client with no site, or on the job's site, whatever the dates. A posted opening can't be edited, so that client's works jobs can never sign a final account. Office rule until fixed: bill such a client's works jobs by stages or running bills. Pre-check section 18 lists the bookings affected at deploy time. Live has no opening posted yet.
- **T-2 (Minor).** If the draft credit note of a credit agreed after signing is discarded while the final bill is posted, the credit can't be redrafted, withdrawn or reopened. Office rule until fixed: don't discard that draft; send it back to draft and correct it instead.

## Release status

**Built and checked three times, not deployed.** Branch `pass-12` (draft PR #8 into release-1) holds the four groups, the review fixes, the re-review fixes and this record. Release-1 (39a7109, Pass 11) is still live on erp.urjaai.in and erp.aghorabuildcon.com, and has no commit that `pass-12` lacks. Deploying needs the owner's approval, the pre-check run before and after, and the app stopped while 0134–0158 run.
