# Pass 11 · Whole-ERP pass: the first person on each screen

Pass 11 started from Pass 10 (76ec54d) at migration 0112. Release-1, which is live, has since moved to bb061b8 (Pass 10, plus website enquiries, plus email sign-in), and this branch has it merged. The question behind it: **what will stop, confuse or mislead a person who is using this part for the first time?** In the next weeks the owner sets up the firm, the accountant brings in what already exists (balances, dues, stock, tools, work half done), a supervisor signs in on a new phone for the first villa, and everyone has to find things. The [research](../research/erp-crm/pass-11.md) found 33 gaps across the 13 modules. The [implementation checklist](../superpowers/plans/2026-12-25-pass-11.md) turned each one into a test-first item for four groups, and Group 2b added trade-wise quotations on the owner's ask of 25 Dec. An [independent review](../../.superpowers/review-pass-11.md) found 1 Critical, 3 Important and 17 Minor findings. All of them are fixed, each from a test that failed on the old code, apart from one half of M-5, which is kept with the reason [below](#review-and-fixes).

The work is on branch `pass-11`: 63 commits from a306bbc to e42b633 for the plan and the groups (two of them, 3b88f2a and 97a82b5, came in with release-1), then the review fixes from dc7086f, the pre-check, the stale browser checks and this document, then the [re-review](#re-review) fixes from 8d8dce5. Nothing has been deployed: release-1 (bb061b8) is still live. Migrations 0113 to 0133 (0116 and 0117 are not used) all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-11.md](../research/erp-crm/pass-11.md). Each gap names its code location, its source and an acceptance test. Items marked (U) come from its usability sweep.
- Dashboard design 11, Getting started: [docs/research/dashboards/pass-11.md](../research/dashboards/pass-11.md).
- Plan: [docs/superpowers/plans/2026-12-25-pass-11.md](../superpowers/plans/2026-12-25-pass-11.md).

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations | The firm's address and GSTIN before a quotation goes out, with a recorded confirmation for a missing GSTIN (2.1, migration 0118). The rate card checked by the owner, with our cost (2.2, migration 0119). **Group 2b, trade-wise quotations** (below). Review fixes: M-2, M-3, M-11, M-17. | 5c5fb33, 7a3cb6a, 4f39c86, af44108 |
| 2 · Sales and bookings | Stage money taken before the ERP, as a section of the opening (2.3). The project's setup list after conversion (2.4). Review fixes: I-1 and I-2 (the client's final account), M-12, M-16. | f67ac8b, 1fb8828, 2549a85, 5cbfc83, 2c474ff, af44108, 2e0e5ee |
| 3 · JV land and RERA | A RERA number, or a recorded exemption, before a unit booking (2.5, migration 0120). A land payment made before the ERP (2.6). | 65679fd, 1e032c9 |
| 4 · Accounts and tax | Opening balances: one document, one journal on the start date, in sections (1.1, migration 0113). Rename or retire a ledger, and add the bank account (1.2, migration 0114). The firm's PAN and TAN (1.3). Tax dates from the registration dates (4.10). Review fixes: **C-1** (nothing posts before the opening), M-4, M-5, M-13. | 15a1a27, 26285ca, 57ec0ff, 6cc481b, dc7086f, cad757b, 2bd37f8, af44108 |
| 5 · Procurement | The starter item list from the screen (1.4). A party without a GSTIN starts in the firm's state, and the order can fix it (1.5). A late bill dated before the opening posts on its start day (C-1). | d450e6c, 03e450f, dc7086f |
| 6 · Vendors and items | One way to bring in a list: preview, row errors, retry-safe (1.6, migration 0115). Parties in and out by CSV (1.7). The same vendor twice without a GSTIN (1.8). Review fixes: M-1, M-9, M-10. | b4e77a9, c3c6a9b, 90dea52, 0c9cb75, 0bfa154, b60d0a9, 2e0e5ee |
| 7 · Stock and assets | Opening stock on a site (3.1, migration 0123). Tools and machines the firm already owns (3.2). Review fix M-4. | 66b7f11, 3fd1be1, cad757b |
| 8 · Civil contracts | Copy or import a contractor's rate card, from the work order (3.3). Work done and settled before the ERP (3.4, migration 0124). An RA bill posted into the first open month (3.8, migration 0126). Review fixes: C-1 (an RA bill before the opening), M-5, M-14 (migration 0132). | ceb5327, 203510b, 7c206e0, d895f7c, dc7086f, 2bd37f8, 1eb1ecd |
| 9 · Direct labour | A gang in one go, with rates (3.5). A headcount that may need a registration (3.6, migration 0125). Review fixes: M-1, M-8, M-10. | 85ffdb8, 7d76028, b867ae4, b60d0a9, 2e0e5ee |
| 10 · Site reporting and site cash | Give the site its first cash, and say when cash runs short (3.7, migration 0127). "Not saved" when the phone has no connection (3.9). Sign in with ten digits (4.1, migration 0128). A new supervisor gets a site, and the office sees who has signed in (4.2). Edit a user and reset a password (4.3). Review fixes: M-6, M-7. | d7b8f58, 8669daf, 7154757, 367ad15, 08b54b5, 04fae3f, 2e0e5ee |
| 11 · Quality and handover | One name for each place on a site (4.4, migration 0129). The inspections to do, in build order (4.5, migration 0130). | 60526a5, 5b41fb2 |
| 12 · Documents and escalation | An alert never goes to nobody (4.6). The waiting count on the app icon and the tab (4.7). Is the data backed up? (4.8). Who changed this? (4.9, migration 0131). | b4fc593, 341f272, 271a4c4, e8c118b, 8c3e44b |
| 13 · Analytics and dashboards | One search box, and a shorter menu at first (4.11). A line of help on each screen, and a word list (4.12). Design 11, Getting started (4.13, below). Review fix M-13. | b01d4ec, ef78d4d, 25bb43d, af44108 |

Plan: a306bbc, with Group 2b added in d9f38a2. Adoption and browser walks: 9a730c4, 4fffcf1, 2549a85, e4e6222, 35df7c4, e507ffc, 1354691, e42b633. The release-1 merges brought in 3b88f2a (website enquiries) and 97a82b5 (email sign-in). Review fixes: dc7086f to 4f423fb, and the stale browser checks after them. Re-review fixes: 8d8dce5 to f43c741.

### Group 2b: trade-wise quotations (Gaggan, 25 Dec)

The owner asked on 25 Dec: *"does erp allows us to add small works other than building construction and plotting? like someone only wants brick works? or painting and flooring only? or combination of 8-10 works. do we remember rates from all of them? like we add our costing of painting and edit it when giving to customer?"* and then *"all aspects of building construction can be done using this method. individually, combination and full turnkey project."*

Before Pass 11, a quotation needed at least one floor and exactly three tiers, priced on the built-up area. Any other work fitted only as a typed extra, with no saved rate and no cost. Group 2b adds:

| Item | What it does | Commit |
| --- | --- | --- |
| 2b.1 | **The trade rate list** (`/trade-rates`, migration 0121): 22 fixed trades, each line with a description, a unit, our cost and our selling rate, and the SAC and GST rate (CA to confirm). Owner and accountant edit it; the cost is shown to the owner and the manager only. | d5f261e |
| 2b.2 | The starter trade list (about 40 common lines), and trade rates in and out by CSV on the import runner of 1.6. | 6f44e46 |
| 2b.3 | **A works quotation** (migration 0122, `quotations.kind`): any number of priced lines picked from the list or typed. Each rate is copied from the list and can be edited on the quote; the list's rate and our cost are kept on the line, so a later edit of the list does not move the quote. One trade, eight to ten trades together, or a whole house by trade are all one works quotation. | c09cf4e |
| 2b.4 | Our cost and the margin per line and in total, for the owner and the manager only, never on the print. | b4c7b83 |
| 2b.5 | Trade lines from the list as extras on a whole-house (three-tier) quotation. | 254d278 |
| 2b.6 | Accept, book and convert a works quotation; the booking takes the payment schedule. | 2c92733 |
| 2b.7 | The PDF and the proposal print a works quotation as a priced bill of quantities. | f3dea25 |
| 2b.8 | The kind on the quotation list, the lead, the inbox and the WhatsApp text. | 67c03da |
| 2b.9 | Browser walk on a production build: a painting-only quotation and a nine-trade one, to booking and its stages. | 35df7c4 |

Review fixes for 2b: M-2 (a line keeps the trade, unit, SAC and GST it had on the quote), M-3 (the approval limit is checked line by line), M-11 and M-12 (labels), M-17 (the form names each line whose list GST differs from the quote's one rate). I-1: the final account by trade is not built yet; see [Known gaps](#known-gaps).

## Getting started (design 11)

[Design 11, "Getting started"](../research/dashboards/pass-11.md) (registry id `getting-started`, research AN1 and U1) replaces "You're all caught up" on day one. It lists the steps that set up the firm in six groups, each step read from the records: **Firm** (name, address and GSTIN; the client payment bank details; the tax tracking start), **Books** (a bank ledger; opening balances, optional), **People** (staff added; a supervisor with a site; the supervisor signed in), **Lists** (items; the rate card checked; our trade rates, optional), **First project** (a booking and its project; the site's location and budget; the first site float; the first attendance; the first daily report) and **Safety** (the backup good and off the server). Each step reads Done, To do (naming what is missing) or Cannot check (with Retry, not counted), names who does it, and links to the screen that does it; the next step is shown on top. Done means the record exists, not that it is right, and the screen says so; tax steps say "CA to confirm". A supervisor sees "Your first day" with only their own steps and no money. A user who has not chosen a design starts on it until a posted voucher names a project; a design someone chose is kept. It reads in a read-only repeatable-read transaction with `Cache-Control: no-store`, each step inside its own guard (25bb43d).

![Getting started for the owner at 1280 px](pass-11/group-4/1280-design-11-owner.png)

More: [owner, phone](pass-11/group-4/390-design-11-owner.png), [supervisor, phone](pass-11/group-4/390-design-11-supervisor.png), [picked in Settings](pass-11/group-4/1280-settings-design-11.png).

## Owner rulings

These rulings came from earlier passes, and Pass 11 keeps each one:

1. **Messages outside the app** go out only through a WhatsApp share button. There is no email and nothing is sent automatically. The waiting count (4.7) shows on the app icon and the tab title; nothing is pushed to phones. (The email sign-in code from release-1 is a sign-in step the user asks for, not a message about the business.)
2. **Inspection before billing** stays off by default, per project. The inspections to do (4.5) are a list, not a gate.
3. **Margin** is shown and never blocks, including the margin per line on a works quotation (2b.4).
4. **Site cash for supervisors:** a supervisor sees the site cash balance (1160) of their own sites only, and no other money. "Cash short" (3.7) and "Your first day" (4.13) follow this.
5. **Client extras** need "Client agreed" with the client's reply filed in Documents before a demand. Pass 11 asks the same of money before the ERP: each row carries a filed proof (2.3, 2.6, 3.4).
6. **Partners' 40(b):** the books carry the capped amount, and the screen shows the deed's amount beside it. Unchanged.
7. **TDS labels** carry "CA to confirm: Income-tax Act 2025 section 393 mapping" on every screen, including the new screens in 1.3 and 3.4. `apps/web/src/tdsLabels.test.ts` enforces it.
8. **The stock record is the truth, plus untagged daily-report quantities.** Opening stock (3.1) enters as stock movements, so every stock reading sees it.
9. **Pay advance refuses while old unlinked advances remain** (409 `ADVANCE_UNLINKED`). Nothing in Pass 11 adds a way round it. This is why half of review M-5 is kept.
10. **A cash receipt of ₹2 lakh or more is refused unless the owner gives a reason.** Opening balances are not receipts, and no Pass 11 item adds a way round it.
11. **RERA is counted from its designation date.** Unchanged. A unit is now booked only on a project with a RERA number or a recorded exemption (2.5).
12. **Site staff can add a new labourer and record a delivery with no order. The office completes both.** The gang grid (3.5) is the office's way, beside this.

Pass 10's twenty "Claude's call" decisions stand. Pass 11 applies its decision 1 (a late bill's month) to RA bills (3.8).

### Claude's call (owner can change)

The owner was away and asked for the build to continue. Each decision below is **Claude's call (owner can change)**. Each can be changed later without a schema change unless it says otherwise.

1. **One opening document (1.1).** Every amount that exists on the start date is a section of one document, posted as one journal (OB/{fy}/{seq}) on the start date after the owner approves it.
2. **No difference account (1.1).** An opening whose debits and credits differ is refused with the difference named, and nothing is parked.
3. **Old dues allocated first-in-first-out (1.1).** A payment settles the oldest bill first, as for every bill.
4. **Cancel the opening only until something else posts (1.1).** After that, correct it with a voucher. Since review C-1, once the opening is posted nothing else posts before its start day either.
5. **Vendor state from the firm's state (1.5).** A party without a GSTIN gets `company.state_code` (23 today).
6. **Bank details never imported (1.7).** They leave only in the owner's and accountant's export.
7. **A missing GSTIN on a quotation needs a recorded confirmation, not a stop (2.1).** A missing address stops approval.
8. **The owner's edit keeps a tier checked (2.2).** An edit by anyone else clears it.
9. **Stage money before the ERP (2.3).** A fully paid stage posts nothing, a part-paid one posts its unpaid part as an old due, and an advance posts to 2160. Since review I-2 the client's final account counts it as received.
10. **Project setup steps (2.4).** Five steps read from the records. A supervisor sees two, with no money.
11. **RERA exemption typed by the owner (2.5).** The app does not judge the limits; the RERA consultant does.
12. **A land payment before the ERP skips the approvals gate (2.6).** The money was already paid.
13. **Tools under the capitalisation limit go in as stock, not assets (3.2).**
14. **Nothing posts for work settled before the ERP (3.4).** Its quantity counts in measurements and the contractor's final account.
15. **Headcount counts contractors' workers (3.6).** The labour consultant confirms.
16. **The site float is a draft contra voucher, and a spend below zero saves with a note (3.7).**
17. **RA bills post late like purchase bills (3.8).** Pass 10 decision 1 applies. Since review M-14, migration 0132 keeps the posting date right if the image is rolled back.
18. **Phone numbers stored as ten digits, clashes left alone (4.1).** The pre-check lists clashes for the owner. Since review M-6, both users of a clash pair can still sign in.
19. **Attendance without location is saved and marked (4.2).**
20. **No push to phones this pass (4.7).**
21. **Backup status on the files volume, old after 36 hours (4.8).**
22. **The audit log is for the owner and the accountant, with secrets hidden and bank numbers cut to four digits (4.9).**
23. **Tax tracking starts at the earlier of the deploy month and the registration month (4.10).**
24. **The menu folds; nothing hides (4.11).** Search results carry no amounts. Since review M-13 a voucher's narration shows with its numbers cut out, and only to those who can open vouchers.
25. **Help is one line per screen from `Layout` (4.12).**
26. **New users start on Getting started until a posted voucher names a project (4.13).** Opening balances and staff per role are the optional steps.

Group 2b made four more:

27. **The trade list is fixed in code, 22 trades (2b.1).** The description carries the detail.
28. **A works quotation charges one GST rate on its total (2b.3).** The list's GST and SAC are kept per line for the record, and since review M-17 the form names each line whose list rate differs. CA to confirm.
29. **Single trades, combinations and a whole house by trade are all one works quotation (2b.3).** The three-tier quotation stays for a house sold by the sq ft.
30. **A works job is booked as a turnkey-kind booking with no tier (2b.6).** It is signed on the priced quotation, not the in-app agreement.

The review fixes made three more calls of the same kind:
- **The final account of a works booking is hidden, not built (I-1).** The card says "The final account by trade comes in a later pass. For trade works, work out the balance from the quotation lines by hand." Building it from the quotation lines (quoted quantity and rate per line, measured value editable per line) needs its own table and screens; it is listed as a known gap.
- **A late bill before the opening posts on the start day (C-1),** as Pass 10 does for a locked month, keeping its own bill date. Other documents dated before the start day are refused with a plain message.
- **Opening assets are the opening block in the depreciation sheet (M-4),** not additions of the year. CA to confirm.

## CA to confirm

These show in the app as "CA to confirm". Check them before filing any return from the system, or using any opening figure.

- How old dues, client money taken before the ERP and its GST, and partners' capital are carried in the opening (1.1, 2.3). Retention held before the ERP now goes in the old dues with its contractor and site (M-5).
- The GST rates of the starter items (1.4), and the GST rates and SAC codes on the trade rate list (2b.1).
- **One GST rate on a works quotation (2b.3, decision 28).** Lines at different GST rates on one quotation (a works contract and a separate sale of goods) are not split; the form names them (M-17).
- Unregistered purchases and the state of supply (1.5).
- The Income-tax Act 2025 provision that replaces the TAN rules of the 1961 Act (1.3).
- Whether a firm without a GSTIN may show GST on a quotation (2.1).
- Whether a development project is exempt from RERA registration (2.5: "CA or RERA consultant to confirm").
- Material already charged to a client or expensed, and partners' own tools brought in as capital, with their values (3.1, 3.2). Opening assets count as the opening written-down value, not additions (M-4).
- TDS already deducted on work settled before the ERP (3.4), with the section 393 note.
- Whether workers employed through contractors count towards the registration headcount (3.6: "labour consultant or CA to confirm").
- Which month an RA bill posted late counts in (3.8, Pass 10 decision 1), and a late bill dated before the opening that posts on its start day (C-1).
- The filing frequency and the registration dates the tracking starts from (4.10).
- The audit trail the books must keep (4.9).
- Carried: forms 140 and 131 under the Income-tax Act 2025, the section 393 mapping, TDS on contractor advances, the cess, the Rule 37 month, the 2025 Act sections for the cash limits and Rule 6DD, the 40(b) slabs, GST and TDS in RERA collections, the minimum wage rates, the Rule 88A split, depreciation rates, work in progress at 31 March, and a negative B2C others row (Pass 10 re-review N-4).

## Review and fixes

The [review](../../.superpowers/review-pass-11.md) read bb061b8..e42b633, ran the three suites (API 2,569, web 1,718, shared 475, all green) and the upgrade from 0112 to 0131 on a live-like database. Its verdict was "not ready to deploy as it stands". Each finding below was first reproduced as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| **C-1** After the opening was posted, entries dated before it still posted, so the opening counted them twice | **One check every posting goes through.** `assertPeriodOpen` (`accounting/periods.ts`), which `postEntry` and `reverseEntry` call, refuses a date before the posted opening's start day (422 `BEFORE_OPENING`: "The books start on 1 Dec 2026. Anything before that is in the opening balances. Date this on 1 Dec 2026 or later."). The opening's own journal and its reversal are the only exceptions. Postings take a shared advisory lock and the opening's approval an exclusive one, as Pass 10 does for locked months, so neither slips past the other. `firstOpenDay` moves a date before the opening to its start day, so **a late purchase bill or RA bill posts on the start day with its own bill date kept**, and the bill forms say "The books start on 1 Dec 2026, so this bill posts on that day." Other documents are refused with the message. A supplier bill, or a contractor's RA bill number, already in the opening's party dues for that party is refused (409 `BILL_IN_OPENING`, naming the opening). Tests: `opening/beforeOpening.test.ts` (10), `PostingDate.test.tsx`, `RaPostingDate.test.tsx`. | dc7086f |
| **I-1** A trade works booking's final account valued the work at nothing and showed a refund | **Hidden, with a plain note** (the smaller of the two fixes the brief allowed). The final account is refused for a works booking (409 `FINAL_ACCOUNT_BY_TRADE_LATER`), on read, save and sign. The card says "The final account by trade comes in a later pass. For trade works, work out the balance from the quotation lines by hand." Listed as a known gap. Test in `sales/worksBooking.test.ts` and `FinalAccount.test.tsx`. | 2c474ff |
| **I-2** The client's final account left out money received before the ERP | Received adds the stage money and advances of the posted opening's client stages for the booking. The card and the print show "Received before the ERP (opening OB/26-27/00001)" and "Received in the app" on their own lines. Test: `sales/finalAccountBeforeErp.test.ts` (3), `FinalAccount.test.tsx`. | 2c474ff |
| **I-3** The deploy pre-check and the item review were missing | [docs/reviews/pass-11/precheck.sql](pass-11/precheck.sql) and this document. See [the pre-check](#before-deploying-run-the-pre-check). Its sections 2b, 4d, 4e and 7g are tested as written (`db/precheckPass11.test.ts`). | 4f423fb |
| **M-1** A party phone with +91 was refused by the import, and the export did not import back | A phone column takes +91, spaces, dashes and the apostrophe the export puts before a leading +, as a phone, read as its ten digits. A formula in it is still refused. A +91 export now imports back with nobody added. | b60d0a9 |
| **M-2** Editing a list rate's unit, trade, SAC or GST changed a quotation on its next save | A list line keeps the trade, unit, SAC and GST it had on the quote, as it already kept the list rate and our cost. An extra from the list keeps its unit the same way. | 4f39c86 |
| **M-3** The works discount was taken on the total, so one deep cut hid behind a line above list | The approval limit is checked against the deepest cut on any list line, as a turnkey quote takes its deepest tier. The form names the line ("Line 2 is 25% below the list, above the 10% managers may approve, so only the owner can approve it."). | 4f39c86 |
| **M-4** Opening assets counted as additions of the year in the depreciation sheet | Lines of the opening entry on the asset ledgers are the opening written-down value, so they never take half-rate depreciation. CA to confirm. Test: `reports/depreciationOpening.test.ts`. | cad757b |
| **M-5** Opening retention payable carried no contractor | A new kind of old due, **"Retention we hold"**, posts on 2150 with the contractor and the site, so it shows on the contractor's page and in Retention held and can be released from there. 2150 is refused under Other ledgers. Test: `opening/openingRetention.test.ts`. The 1140 advance's link to a work order is kept (below). | 2bd37f8 |
| **M-6** The second of a clashing phone pair could not sign in with a password | When the ten-digit match's password fails and another user is saved exactly as typed, that user's password is tried too. The pre-check lists the pairs (section 2b, expect 0). | 04fae3f |
| **M-7** "Float given" counted a cancelled float | Only Site Imprest debits that were not reversed and are not reversals count. The posted opening's site cash still counts. | 2e0e5ee |
| **M-8** Headcount routes gave 500 for a malformed id | The site id is parsed (400), and the day counts filter by site and day inside each scan. | 2e0e5ee |
| **M-9** The import runner gave 500 when one request id was used for two kinds at once | A lock on the person's request id comes before the kind's lock, so the second gets 409 `IMPORT_REQUEST_CHANGED`. | 2e0e5ee |
| **M-10** Party import read every party of the type for each row | Party and gang lists read the parties once per list and match each row in memory. Tested by counting the queries. | 2e0e5ee |
| **M-11** The agreements page showed "undefined" for a works agreement and listed works quotes | It reads "Trade works", and lists no open works quotation (which has no in-app agreement). | af44108 |
| **M-12** The bookings list called a works booking "Turnkey house" | It reads "Trade works", as the booking page does. `GET /api/bookings` carries the quotation's kind. | af44108 |
| **M-13** Search showed voucher narrations | Numbers are cut out of a narration, and only those who can open vouchers see it. | af44108 |
| **M-14** Rolling back the image after 0126 left RA bill posting dates behind | Migration 0132 replaces 0126's fill function: when the bill date changes, the posting date is unchanged and the bill was on its own date, the posting date follows, unless the writer sets posting dates itself (this pass's code marks its transaction with `aghora.ra_posting_date_aware`). A bill posted late keeps its posting date. The pre-check's section 7g lists RA bills whose journal date differs from their posting date (expect 0). Test: `db/raPostingDateFollow.test.ts` (4). | 1eb1ecd |
| **M-15** Migration numbers 0116 and 0117 are skipped | Documentation only: the files are 0113 to 0132, 18 files (0133 came with the re-review), and 0116 and 0117 are not used. `_journal.json` idx is consecutive and `when` strictly rising, so the migrator is unaffected. | this document |
| **M-16** A before-ERP client stage's demand was not checked against the stage | A demand above the stage's amount plus GST is refused (422 `DEMANDED_MORE_THAN_STAGE`, naming the most). | 2e0e5ee |
| **M-17** The trade list's GST per line was stored and shown but never charged | Decision 28 stands (one rate on the total, CA to confirm). The form and the quote name each line whose list GST differs ("Line 3: the list says 12%, this quotation charges 18%."). | 4f39c86 |
| **e2e** 14 stale browser checks | Nine development projects get a RERA number before a unit is booked. Quotations (×2) and agreements press **Go to the booking** in the "Booking X created" drawer and then check the booking page as before. The vendor form picks **State** from the list. Pass 10's late bill check also expects why the first open day moved (C-1 added it to the answer). The opening stock check dates its draft opening on or before the first entry already in the shared database. No assertion was removed or loosened. | 4bb4f36 |

**Kept:**
- **M-5, second half** (an opening contractor advance on 1140 is not offered for recovery on the work order's RA bills). Linking it means choosing a work order for an opening row and changing how RA bills find advances to recover. Owner ruling 9 already refuses a new advance while old unlinked ones remain, and an unlinked opening advance would block in the same way. Production has no opening yet. Until it is built, the office recovers an opening advance with a journal voucher. Listed as a known gap.

## Re-review

The [re-review](../../.superpowers/review-pass-11.md) read e42b633..21e0ef8: the fixes above, the pre-check and the e2e changes. It found C-1, I-1, I-2, I-3 and the Minor findings fixed (M-5's second half kept, as above), the migrations clean and in order, and no e2e assertion loosened. It found three new issues and three nits. Each was first reproduced as a failing test, then fixed.

**Verdict: ready.** Nothing from the re-review is left open. Its deploy note for N-1 (an owner rule and a query to run before approving the opening) is no longer needed, because the app now refuses the double count itself; its note on section 10 is no longer needed either, because the file is corrected. The office note on M-5 stays (deploy note 9 below).

| Finding | Fix | Commit |
| --- | --- | --- |
| **N-1** (Important) An old bill was still counted twice when it reached the app before the opening was approved: a bill waiting in approval and approved after the opening, or a late bill already posted on or after the start day | **Both directions are checked.** The opening's approval, after its exclusive lock, refuses (409 `OPENING_BILLS_IN_APP`) while an old bill in its party dues is also in the app, as a supplier bill or as an RA bill by the contractor's own bill number, and is not cancelled: posted, waiting in approval or a draft. It matches as `BILL_IN_OPENING` does (the same party, bill number and financial year), and names each bill: "These old bills are also entered in the app: supplier bill OLD-30 of Verma Traders (verified). Each would be counted twice. Take it out of the old dues, or cancel the bill in the app, then approve the opening." The purchase bill's and the RA bill's approval repeat the `BILL_IN_OPENING` check after taking the opening lock shared, so a bill entered while the opening was being approved is refused at its own approval. The pre-check's new section 4f lists such bills (expect 0), before the opening is approved too. Tests: `opening/openingBillsEntered.test.ts` (the reviewer's probe; a supplier bill and an RA bill posted before the opening; a bill entered during the approval), and `db/precheckPass11.test.ts` now expects the refusal. | 8d8dce5 |
| **N-2** Pre-check section 10 counted every quotation with no outcome as "would fail" | The count is 0122's check itself: `not coalesce(case when kind = 'works' then accepted_tier is null else (outcome = 'accepted') = (accepted_tier is not null) end, true)`. The line the re-review suggested would still have counted every accepted works quotation after the deploy, since those have no tier. `kind` is read through `to_jsonb`, so the same line runs before 0122 and after it. Test: section 10 as written, in `db/precheckPass11.test.ts`. | f31c360 |
| **N-3** A stock issue and the opening's approval took their locks in opposite orders, so PostgreSQL could abort one with a deadlock | `lockStock` takes the opening lock shared before the stock lock, so every transaction takes them in the order opening, then stock. The reviewer's two-session case, run again with psql on the exact keys: before, "deadlock detected"; after, the issue waits for the approval and both finish. Test: `procurement/stockLockOrder.test.ts`. | 07596a9 |
| Nit: a late bill's refusal named the first open day as the start day when the opening's own month is locked | The API message and the forms' note give both days: "The books start on 1 Dec 2026, but that month is locked. Post this bill on 1 Jan 2027; its bill date stays as written." Tests: `opening/beforeOpening.test.ts`, `PostingDate.test.tsx`. | 1f8f360 |
| Nit: handover readiness said "Final account: not signed" for a works booking | It says "Final account by trade: comes later". Test: `sales/worksBooking.test.ts`. | 444bad0 |
| Nit: 0128 left a phone saved with spaces (`+91 98000 00008`) as it was | Migration 0133 takes out spaces, dashes and brackets, as sign-in does, and moves an Indian mobile to its ten digits unless another user has (or would get) the same ten digits. A clash is left as it is and listed by the pre-check's 2b, which now reads these phones as their ten digits too; 2a counts them. Tests: `db/phoneSpacesMigration.test.ts`, `db/precheckPass11.test.ts`. | f43c741 |

## Bundle size

Built from this branch after the review fixes:

| | Bytes |
| --- | --- |
| Entry script (`assets/index-*.js`) | 132,981 (Pass 10: 121,855; the review measured 132,928). With its 53 modulepreloads: 755,264, under 1.5 MB |
| Framework chunk | 334,268 |
| Largest chunk (lazy PDF fonts and jsPDF) | 1,955,377, under the 2 MiB precache limit. Next: `src` at 202,738 |
| Precache | 365 entries, 5,687,506 bytes (5,539.69 KiB); all 347 JS and CSS files are in it. The `inter-*.woff2` fonts are left out by `globPatterns`, as in Pass 10 |

## Screenshots

Walk-through screenshots by group, at 1280 and 390 px:
- [Group 1](pass-11/group-1/): the opening (start, a difference, balanced, posted), the bank account, renaming a ledger, PAN and TAN, the starter item list, the vendor's state, the party import (preview, row errors, a lost answer, done) and the duplicate warning.
- [Group 2](pass-11/group-2/): the firm's details on a quotation, the rate card check, stage money before the ERP, the setup list, the RERA exemption and the land payment before the ERP.
- [Group 2b](pass-11/group-2b/): the trade rate list, a painting-only quotation, a nine-trade quotation with the owner's margin, its bill of quantities, acceptance, conversion, the setup list and the booking's stages.
- [Group 3](pass-11/group-3/): opening stock, tools and machines, the rate card copy, work before the ERP, the gang grid, the headcount ticket, the site float and cash short, the RA bill's two dates, and "Not saved".
- [Group 4](pass-11/group-4/): sign-in with +91, a new user with a site, edit user and reset password, search and the folded menu, the help line and word list, the audit log, each backup state, and design 11.

![A nine-trade works quotation with the owner's margin](pass-11/group-2b/1280-nine-trades-quotation-owner-margin.png)

## Migrations 0113 to 0133

0116 and 0117 are not used (review M-15): 19 files. Every file is hand-written, can be re-run, and is in `db/pass8MigrationsRerun.test.ts`. 0132 was added after the review and 0133 after the re-review; no pushed migration's SQL was changed (0132's own comment was corrected before it was deployed anywhere).

| Migration | What it does |
| --- | --- |
| 0113 | `opening_balances` and `opening_balance_rows` (1.1). |
| 0114 | `accounts.bank_ifsc` and `bank_last_digits` (1.2). |
| 0115 | `import_runs`, with request ids (1.6). |
| 0118 | The recorded confirmation of a missing GSTIN on a quotation (2.1). |
| 0119 | `quote_tiers.checked_by` and `checked_at` (2.2). |
| 0120 | `projects.rera_exempt_reason` and its document (2.5). |
| 0121 | `trade_rates`, and `trade_rates` as an import kind (2b.1). |
| 0122 | `quotations.kind` (`turnkey` on every existing row) and the works totals, the widened accepted check, and `quotation_lines` (2b.3). |
| 0123 | `OPENING` as a stock movement type (re-adds the check with a full scan), and `site_assets.opening_id` (3.1, 3.2). |
| 0124 | `work_order_items_before_erp` (3.4). |
| 0125 | `headcount_answers`, and the `headcount_reached` escalation rule (3.6). |
| 0126 | `ra_bills.posting_date`, back-filled from the bill date, NOT NULL, never before the bill date, with a fill trigger (3.8). |
| 0127 | `site_float_requests` (3.7). |
| 0128 | Phones to ten digits, clashes left as they are, and `attendance.location_missing` (4.1, 4.2). |
| 0129 | `project_places`, and `place_id` on snags and inspections (4.4). |
| 0130 | `project_inspection_plan` (4.5). |
| 0131 | An index on `audit_log (actor_id, at)` (4.9). |
| 0132 | Review M-14: the RA bill fill function follows a changed bill date (journal idx 124, `when` 1797308800000). |
| 0133 | Re-review nit: a mobile saved with spaces, dashes or brackets becomes its ten digits, clashes left as they are (journal idx 125, `when` 1797308900000). |

`_journal.json`: release-1's 107 entries are unchanged, idx runs from 107 to 125 without a gap, and `when` rises strictly.

## Before deploying: run the pre-check

[docs/reviews/pass-11/precheck.sql](pass-11/precheck.sql) is read-only and ends in ROLLBACK:

```
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
```

It lists:
- where the database is, and which Pass 11 changes are there yet;
- row counts of the tables 0113 to 0133 change or read, and whether the new tables exist;
- users by how their phone is saved (with spaces, dashes or brackets too), and **the phone clash pairs 0128 and 0133 would leave (expect 0)**, by name and role;
- attendance rows (each gets `location_missing` false);
- **posted journal entries and the earliest date** (an opening must be on or before it), by source;
- bank ledgers under 1120 and the codes 1121 to 1149 in use;
- projects with stock movements (opening stock is refused there), and movements the 0123 check would refuse (expect 0);
- **the RA bills 0126 back-fills**, by year and status, those that could stop it (expect 0), those dated in a locked month, and posted ones whose journal is not on their bill date (expect 0);
- **development projects with bookings but no RERA number** (and, after the deploy, no exemption);
- quote tiers with no cost rate; quotations the 0122 accepted check would refuse (expect 0; a quotation with no outcome yet, and an accepted works quotation, pass it: re-review N-2);
- the company settings design 11 reads (set or not; values are not printed);
- escalation levels whose role has no active user (their alerts now go to the owner), and the `headcount_reached` rule;
- the `audit_log` rows and its new index;
- the company's default design, the role defaults, and users with their own design;
- snags, inspections and active QA templates; import runs the 0121 check would refuse (expect 0);
- after the deploy: the opening by status, **entries dated before the posted opening other than its own (C-1, expect 0)**, posted supplier bills already in its old dues (C-1, expect 0), **bills in the app, not cancelled, that an opening not cancelled also lists in its old dues (N-1, expect 0; run it before approving the opening too)**, listed, attendance with no location, RA bills with no posting date or one before the bill date (expect 0), the fill trigger and its 0132 function, and **RA bills whose journal date differs from their posting date (M-14 roll-forward, expect 0)**, listed.

It was run on a database built from origin/release-1's 107 migrations (0000 to 0112, byte-identical to this branch's), seeded with the chart of accounts and settings, and live-like fictional rows: six users with phones saved as `+91…`, `91…`, `0…`, ten digits and a foreign number, including the clash pair `9800000003` and `+919800000003`; a client, a contractor, a turnkey project and two development projects, one without a RERA number and with a held unit booking; a work order with a posted RA bill (its journal on the bill date, in a locked month) and a draft one; an attendance row; and a dashboard design chosen by one user. **Before (0112):** exit 0, ended in ROLLBACK; 107 migrations; every "expect 0" at 0 except the clash pairs, which listed the one pair by name (as it should); earliest entry 20 Oct 2026; D-001 listed with one live booking; the RA bills by status and the one in a locked month. This branch's migrator then took the database from 107 to 125 entries with no error, and each file from 0113 was run a second time by hand, one transaction per file, with no error. **After (0132):** exit 0, ended in ROLLBACK; every new table present; phones moved to ten digits except the clash pair; one `headcount_reached` rule; the audit index present; RA bills with no posting date 0, before the bill date 0, trigger and 0132 function true, journal date not on posting date 0; C-1 checks 0. `db/precheckPass11.test.ts` runs sections 2b, 4d, 4e and 7g against rows that should and should not be found.

**After the re-review fixes** it was run again on a new database built the same way from origin/release-1's 107 migrations, with the chart of accounts, settings and the first owner from release-1's own seed, and live-like fictional rows: eleven users with phones saved as ten digits, `+91…`, `91…`, `0…`, `+91 98000 00008` (spaces), `98000-00009` (dashes) and a foreign number, with the clash pair `9800000003` / `+919800000003` and a spaced clash pair `9800000006` / `+91 98000 00006`; a contractor, a vendor, a client and a labourer; a turnkey and a development project; a work order with two posted RA bills (journals on their bill dates, one in a locked October) and a draft one; a posted supplier bill; an attendance row; and two leads, one with a **draft quotation with no outcome** and one with a quotation accepted on a tier. **Before (0112):** exit 0, ended in ROLLBACK; 107 migrations; every `has_*` false; 2a counts three phones with spaces or dashes; 2b lists both clash pairs by name (2, as it should); **section 10: 0** (N-2); 7b and 7d 0. This branch's migrator took it from 107 to 126 entries with no error, and 0133 run a second time by hand changed nothing. **After (0133):** exit 0, ended in ROLLBACK; every `has_*` true; the spaced and dashed phones are ten digits, the clash pairs and the foreign number are as they were; 4d, 4e and **4f** 0; 7e 0/0/0, 7f true/true, 7g 0; section 10 0; one `headcount_reached` rule; the audit index present; 16 0. Inside a transaction that was rolled back, a draft opening listing the supplier bill and an RA bill by the contractor's number made 4f count 2 and list both, and an old bill of the year before with the same number was not counted.

### Deploy notes

1. **Merge the latest release-1 into `pass-11` first.** Other threads deploy to the same VPS, so release-1 may have moved since bb061b8. Re-run the three suites after the merge.
2. Take the usual encrypted backup, and tag the running images `pre-<sha>` (the live SHA) for rollback.
3. Run `precheck.sql` on production **before** the deploy, and keep the output. Every "expect 0" must be 0. If section 2b lists a clash pair, the owner changes one phone of each pair first (M-6: both can still sign in, but each person should have their own number). Section 2b also lists the clashes of phones saved with spaces or dashes, which 0133 leaves as they are. Note the earliest entry date (4a): the opening's start date must be on or before it.
4. **Stop the app while 0113 to 0133 run** (19 files; 0116 and 0117 do not exist). 0126 and 0132 update every RA bill and add a NOT NULL, a CHECK and a trigger (ACCESS EXCLUSIVE on `ra_bills`). 0123 re-adds the `stock_movements` check with a full scan. 0128 and 0133 update users, and 0128 adds a column to `attendance`. 0131 builds a plain (not concurrent) index on `audit_log`. The test run took under half a second.
5. Run `precheck.sql` again **after** the deploy, and keep the output: every "expect 0" at 0, the trigger and the 0132 function true, one `headcount_reached` rule.
6. **Backup status:** the host's cron runs `deploy/backup.sh` from the repository, so the new script takes effect with the deploy. Settings → Backup shows **"Not reported"** until the next nightly run writes the status file. That is expected for the first night.
7. **Rollback:** restoring the database is the clean rollback, because Pass 10 does not read the new tables. With an image-only rollback to bb061b8: users still sign in, but phones are now stored as ten digits, so a user who types +91 on Pass 10 code is not found (tell staff to type ten digits); RA bills still save and post, and 0132 keeps their posting dates following the bill date. Before rolling forward again, run section 7g of `precheck.sql` (M-14, expect 0) and correct any RA bill it lists.
8. The review's office notes 6 and 7 (enter nothing before the opening's date; do not use the final account on a works booking or one with money before the ERP) are no longer needed as rules: C-1 and I-2 are fixed in code, and I-1 is refused with a plain note. The re-review's owner rule for N-1 is not needed either: the opening's approval refuses an old bill that is also in the app, and names it. Section 4f lists such bills before the approval.
9. **Office note for the skipped half of M-5:** an opening advance to a contractor on a site blocks Pay advance, and closing that contractor's work orders on that site (409 `ADVANCE_UNLINKED`, owner ruling 9), until a journal voucher recovers it: credit 1140 for that contractor and site.

## Verification

After the re-review fixes, as one full run after the last code change (f43c741):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **4,823 tests, all green.** API 360 files and 2,618 tests, web 267 files and 1,727 tests, shared 36 files and 478 tests. The re-review counted API 2,610, web 1,726 and shared 478 before these fixes.
- `pnpm build`: green. The web entry is 132,981 bytes, and the precache 365 entries (5,540.14 KiB).
- `docs/reviews/pass-11/precheck.sql` at 0112 (built from origin/release-1, with phones saved with spaces and dashes) and again at 0133: exit 0, ends in ROLLBACK (see [the pre-check](#before-deploying-run-the-pre-check)).
- `e2e/pass-11.spec.ts` on a production build and a fresh database (the built API on 3997, `vite preview` on 5997, `company.gstin` 23AAAFA1234B1Z9, an address, `approval.owner_self_approve` on, `E2E_P3_RECORDS`, `E2E_P4_RECORDS` and `E2E_P5_RECORDS` set to `disposable-company`, `E2E_BACKUP_STATUS_FILE` naming the API's status file): **21 passed out of 21**.

New tests for the re-review: `opening/openingBillsEntered.test.ts` (N-1, 3 tests), `procurement/stockLockOrder.test.ts` (N-3), `db/phoneSpacesMigration.test.ts` (0133), and new cases in `db/precheckPass11.test.ts` (sections 2a, 2b, 4f and 10), `opening/beforeOpening.test.ts`, `sales/worksBooking.test.ts` and `PostingDate.test.tsx`.

After the review fixes, as one full run after the last code change (4bb4f36):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **4,814 tests, all green.** API 357 files and 2,610 tests, web 267 files and 1,726 tests, shared 36 files and 478 tests. The review counted API 2,569, web 1,718 and shared 475 before the fixes.
- `pnpm build`: green. The web entry is 132,981 bytes, and the precache 365 entries (5,539.69 KiB).
- `docs/reviews/pass-11/precheck.sql` at 0112 (built from origin/release-1) and again at 0132: exit 0, ends in ROLLBACK (see [the pre-check](#before-deploying-run-the-pre-check)).
- PR #7's checks (`test` and `docker-images`) passed on 4bb4f36.

New tests for the review: `opening/beforeOpening.test.ts` (C-1, 10 tests), `sales/finalAccountBeforeErp.test.ts` (I-2), `sales/worksBooking.test.ts` (I-1, M-12), `db/precheckPass11.test.ts` (I-3: the pre-check's sections 2b, 4d, 4e and 7g as written, and that it is read-only), `reports/depreciationOpening.test.ts` (M-4), `opening/openingRetention.test.ts` (M-5), `auth/phoneTenDigits.test.ts` (M-6), `site/siteFloat.test.ts` (M-7), `labour/headcount.test.ts` (M-8), `imports/importRuns.test.ts` (M-9), `masters/partyImport.test.ts` (M-1, M-10), `search/search.test.ts` (M-13), `db/raPostingDateFollow.test.ts` (M-14, 4 tests), `sales/beforeErp.test.ts` (M-16), `sales/worksQuotation.test.ts` and `sales/turnkeyTradeExtras.test.ts` (M-2, M-3, M-17), and `bills/postingDate.test.ts` (C-1, strengthened). In shared: `imports.test.ts` (M-1) and `trades.test.ts` (M-3, M-17). On the web: `PostingDate.test.tsx` and `RaPostingDate.test.tsx` (C-1), `FinalAccount.test.tsx` (I-1, I-2), `WorksQuotation.test.tsx` (M-3, M-17), `AgreementPage.test.tsx` (M-11) and `BookingsList.test.tsx` (M-12).

### Browser checks

Full suite on one fresh database, on a production build (`vite preview` on 5995, the built API on 3995, `company.gstin` 23AAAFA1234B1Z9, an address, `approval.owner_self_approve` on, `E2E_P3_RECORDS`, `E2E_P4_RECORDS` and `E2E_P5_RECORDS` set to `disposable-company`, and every other fixture variable the specs read, with `E2E_BACKUP_STATUS_FILE` naming the API's status file): **159 passed, 1 failed, out of 160**. The one failure is the known lead-order-review header case: `vite preview` serves scripts with `Cache-Control: no-cache`, not the `immutable` that Caddy sends in production. All 14 checks the review listed as stale pass, and so do `e2e/pass-11.spec.ts`'s Group 1 to 4 and 2b walks.

The first full run, before two last spec fixes, had 157 passed and 3 failed: the header case; the vendor form's **State**, which is a list inside its label, so the check now finds it by its role and name; and Pass 10's late bill check, whose first-open-day answer now also says why the day moved. Both fixed checks passed on a re-run and in the full run above.

## Known gaps

- **The final account of a trade works booking** (review I-1) is not built: it is refused with a plain note. Building it from the quotation lines (quoted quantity and rate per line, with the measured value editable per line) is the next step.
- **One GST rate per works quotation** (decision 28). Lines at different GST rates on one quotation are not split; the form names them (M-17). CA to confirm.
- **An opening contractor advance on 1140 is not linked to a work order** (review M-5, second half), so it is not offered for recovery on the order's RA bills. Recover it with a journal voucher.
- **"The list has changed since"** is not shown on a works quotation whose list line was edited after it was quoted (M-2 keeps the quote's own values; the quote does not say the list moved).
- **The real-phone supervisor walk** that Passes 6 to 10 left open is still not done. R1, R2 and R4 are checked at 390 px in Chromium only.
- **No push to phones** (decision 20). The badge shows only where the browser has the Badging API.
- No browser check covers C-1, I-1 or I-2: posting an opening in the shared e2e database would refuse every later spec's earlier dates. They are covered by API and web tests.
- No offline queue for site forms. Item 3.9 only says plainly that an entry was not saved.
- The opening can be cancelled only until something else posts (decision 4). A wrong opening found later is corrected with vouchers and a stock audit.
- A labourer's trade is not recorded (3.5). The unit on a snag stays typed text, and places cover rooms only (4.4).
- The owner's full export is separate CSV files, not one zip (4.8). The live server's backup set-up was not inspected.
- Hindi labels were not studied (4.12). EPF, BOCW registration and MP's own labour rules were not read (3.6 only prompts the question). Importing Tally data is left out.
- Carried: forms 140 and 131 under the Income-tax Act 2025, the section 393 mapping, TDS on contractor advances, the cess, the Rule 37 month and the 2025 Act sections for the cash limits wait for the CA. MP RERA's quarterly and yearly forms are still not read. Pass 10's M-8 is kept (ruling 9). One reorder level per item, M-11 from Pass 7, the 28 timing-based lock tests from Pass 6, and Pass 9's M-4 are carried.

## Release status

Built on `pass-11`, not deployed. Release-1 (bb061b8) is still live at migration 0112. The deploy needs the owner's go-ahead, the latest release-1 merged in, the pre-check run on production, and the app stopped while 0113 to 0133 run.
