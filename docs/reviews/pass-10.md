# Pass 10 · Whole-ERP pass: the first quarter-end and the first handover

Pass 10 started from Pass 9 (78f627a), which is live on erp.urjaai.in at migration 0093. The question behind it: **what will stop a clean quarter-end or a clean handover on the first villa?** In the next months the office files its first GSTR-1 and GSTR-3B, files the quarterly TDS statement due 31 January 2027, closes a year on 31 March 2027, settles a contractor's final bill, and hands a house to a client and looks after it through the defect repair period. The [research](../research/erp-crm/pass-10.md) found 32 gaps across the 13 modules. The [implementation checklist](../superpowers/plans/2026-12-24-pass-10.md) turned each one into a test-first item for four groups. An [independent review](../../.superpowers/review-pass-10.md) found no Critical finding, 6 Important and 14 Minor. All 6 Important and 12 of the 14 Minor findings are fixed, each from a test that failed on the old code. Two Minor findings are kept, with the reasons [below](#review-and-fixes).

The work is on branch `pass-10`: 45 commits from cf255f1 to e09314c for the plan and the groups, then the review fixes from 605c49d, the pre-check and this document. Nothing has been deployed: Pass 9 (78f627a) is still live. Migrations 0094 to 0112 (0099 and 0109 are not used) all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-10.md](../research/erp-crm/pass-10.md). Each gap names its code location, its source and an acceptance test. Items marked (U) come from its usability sweep.
- Dashboard design 10, Handover readiness: [docs/research/dashboards/pass-10.md](../research/dashboards/pass-10.md). It reads the public pages of close-out and handover tools (Dalux and others). No vendor account was used.
- Plan: [docs/superpowers/plans/2026-12-24-pass-10.md](../superpowers/plans/2026-12-24-pass-10.md).

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations | The promised start and completion dates are watched on the booking, with a revised date that needs a note (2.1, migration 0100). The defect repair months come from the signed agreement (4.1). | be94024, 98b18e2 |
| 2 · Sales and bookings | Agreed credits with the client's signed reply, and the sales credit note in its own CN series (2.2, migration 0101). The client's final account, signed with its scan (2.3, migration 0102). Review fixes: I-5 (credit notes in GSTR-1 table 9B), M-4 (a credit after the last demand), M-5 (a credit whose note was cancelled), M-12 (a double tap on a new credit). | 73050ea, 69aa760, 605c49d, 709aeb7 |
| 3 · JV land and RERA | The RERA account for the financial year, for the CA (2.6). Five years for a development unit (4.2). Review fix M-10 (older development drafts can be edited). | a888149, 21a8a56, 709aeb7 |
| 4 · Accounts and tax | GST credit carried from earlier months, and the portal's figure (1.3, migration 0095). Tax on advances in the month's payable (1.4). The set-off journal and the GST payment after GSTR-3B is filed (1.5). GSTR-1 tables 12 and 13 as the portal has them now (1.6). Depreciation at the year end at the CA's rates (1.7, migration 0096). Report tables read as a list on a phone (1.10). Bank reconciliation as a CSV (1.11). TDS deducted from us, checked against Form 168 (2.4, migration 0103). TDS certificates to give, with both form names (4.6, migration 0111). Review fixes: I-1, I-2, I-3, I-6, M-2, M-3, M-7, M-13. | d531c1a, 69a7a18, b07c369, 2df9da7, 99ea9aa, 950d323, 7481801, 3c6f2b8, 357820b, 605c49d, 709aeb7 |
| 5 · Procurement | A late supplier bill is posted on the first open day, keeping its own date (1.1, migration 0094). Goods received, not billed, delivery by delivery (1.2). Review fixes: M-6 (a late bill into another financial year) and M-14 (migration 0112, the rollback trap). | 17f5cec, 4343a68, 709aeb7 |
| 6 · Vendors and items | Balance confirmations as on 31 March (1.8, migration 0097). Micro and small supplier dues as on 31 March (1.9, migration 0098). Review fix M-13 (the reply must be the party's). | 0bb860f, 1e3a0e7, 709aeb7 |
| 7 · Stock and assets | Stock as on a date (3.1). The expected return date on a hire, and a hire left on (3.2, migration 0105). | 1b5f609, c234123, e725dee |
| 8 · Civil contracts | The contractor's final account, and closing the order with the owner's acknowledgement (3.3, migration 0106). Retention falling due (3.4). Review fix M-9 (material over the norm in the close figure). | 0745352, 3beff04, 709aeb7 |
| 9 · Direct labour | The register of wages and attendance per labourer (3.7). Wage sheets unpaid past their time limit, and labourers leaving with a balance (3.8, migration 0108). Review: the confirm step for making an owed labourer inactive. | 184ef9f, 3f04f6b, 709aeb7 |
| 10 · Site reporting and site cash | Site cash counted against the books (3.5, migration 0107). A project closes only after a check (3.6). Review fix M-1 (the count compares with the balance on the count date). | e2dc469, dfb2c63, 709aeb7 |
| 11 · Quality and handover | The signed certificate and test records filed, and a checklist that starts unticked (4.3, migration 0110). A defect ticket past its date (4.4). The end of the defect repair period (4.5). Review fix M-10. | 1a4073e, b165e5e, cffb197, 709aeb7 |
| 12 · Documents and escalation | Advance tax and the firm's own dates on the due list (4.7, migration 0111). The project file, every record of a finished house in one list (4.8). Escalation summary lines and money sources (4.10). | 5e9f385, 4585e68, ea399b6 |
| 13 · Analytics and dashboards | Work in progress at 31 March (2.5, migration 0104). The owner's phone tabs and the summary on the dashboard (4.9). Design 10, Handover readiness (4.11, below). Review fix I-4 (the WIP pair). | aa892f4, e35f263, 4cf615b, 605c49d |

Plan: cf255f1. Adoption and screenshots: 6ec08b8, 9e3c7c3, d775d13, 0cb976a, 779950c. Browser checks: 1b0e93a, e09314c, and 3b58866 for the review. Pre-check: f8d710f.

## Handover readiness dashboard (design 10)

[Design 10, "Handover readiness"](../research/dashboards/pass-10.md) (registry id `handover-readiness`) follows **one house** from "work finished" to "defect period over". Designs 1 to 9 are each organised by module, and none of them says whether a house can be handed over. For each house it shows each gate as Done, Open (with a count or an amount) or Cannot check (with the reason), and never a percentage. The gates are site work, snags, client money, contractors (with retention held shown, not counted against the gate), site cleared (stock, hires and site cash), papers (the signed certificate and test records), the handover itself, and after handover (the defect repair period). Each gate links to the screen that clears it and names who does it. The owner, the accountant and the manager read it. A supervisor is refused its figures (403). It reads in a read-only repeatable-read transaction (4cf615b).

![Handover readiness for the owner at 1440 px](pass-10/group-4/design-10-owner-1440.png)

More: [owner, phone](pass-10/group-4/design-10-owner-390.png), [accountant](pass-10/group-4/design-10-accountant-1440.png), [manager](pass-10/group-4/design-10-manager-1440.png), [supervisor refused](pass-10/group-4/design-10-supervisor-refused-390.png), [picked in Settings](pass-10/group-4/settings-design-10-1280.png).

## Owner rulings

These rulings came from earlier passes, and Pass 10 keeps each one:

1. **Messages outside the app** go out only through a WhatsApp share button. There is no email and nothing is sent automatically.
2. **Inspection before billing** stays off by default, per project.
3. **Margin** is shown and never blocks.
4. **Site cash for supervisors:** a supervisor sees the site cash balance (1160) of their own sites only, and no other money. The site cash count (3.5) follows this.
5. **Client extras** need "Client agreed" with the client's reply filed in Documents before a demand. Pass 10 applies the same rule to agreed credits (2.2) and the signed final account (2.3). Since review M-13 a confirmed supplier balance needs the reply filed under that party too.
6. **Partners' 40(b):** the books carry the capped amount, and the screen shows the deed's amount beside it. Unchanged.
7. **TDS labels** carry "CA to confirm: Income-tax Act 2025 section 393 mapping" on every screen, including the new screens in 2.4, 3.3 and 4.6. `apps/web/src/tdsLabels.test.ts` enforces it.
8. **The stock record is the truth, plus untagged daily-report quantities** (Pass 9, N-3). The contractor's final account reads `materialCheck`, and stock as on a date reads only stock movements.
9. **Pay advance refuses while old unlinked advances remain** (409 `ADVANCE_UNLINKED`, Pass 9). The contractor's final account shows "Cannot check: an advance was paid without naming a work order", and closing the order refuses with the same code until the office links the payment. Review M-8 is kept for this reason.
10. **A cash receipt of ₹2 lakh or more is refused unless the owner gives a reason.** No Pass 10 item adds a way round it. The GST payment is a bank payment and never takes cash.
11. **RERA is counted from its designation date.** The yearly statement (2.6) counts from that date, and shows what was in the account before it on its own line, "not counted; CA to confirm".
12. **Site staff can add a new labourer and record a delivery with no order. The office completes both.** Goods received, not billed (1.2) lists a delivery still waiting for an order as "Waiting for an order", with no value.

### Claude's call (owner can change)

The owner was away and asked for the build to continue. Each decision below is **Claude's call (owner can change)**. Each can be changed later without a schema change unless it says otherwise.

1. **Late bill's month (1.1).** Input tax and TDS count in the bill's posting month. Matching, Rule 37 and ageing keep the bill date. Since review M-6, a posting date in a later financial year shows "This bill is dated in 25-26 and posts in 26-27. CA to confirm."
2. **Carried GST credit (1.3).** Worked out from the books each time, from the `gst.itc_opening` setting or the first GST month. There is no stored balance to go stale.
3. **GST payment (1.5).** Paid straight from the bank to the output ledgers, as a draft the owner approves. There is no middle "cash ledger" account.
4. **GSTR-1 table 13 (1.6).** Invoices, receipt vouchers and credit notes only: the series issued to clients today.
5. **Depreciation (1.7).** Credited straight to each asset ledger, with a new 5970 expense ledger and rates typed from the CA. This is the one call that adds an account (migration 0096).
6. **Client TDS (2.4).** Matched by hand per ledger line against Form 168, with no import.
7. **Booking dates (2.1).** They live on the booking. A revised completion date needs a note, not a filed document.
8. **Agreed credits (2.2).** A credit lowers the last stage's demand while that stage is not demanded, and otherwise raises a GST credit note. Since review M-4 that note goes against the newest invoice with room for it.
9. **Final account (2.3).** It does not change the booking value or raise a demand. A difference is added as an extra or a credit.
10. **Work in progress (2.5).** The journal is optional, owner-approved, and drafted with its 1 April reversal. Accounts 1196 and 2180 are added. Since review I-4 the two move together.
11. **Defect months from the agreement (4.1).** Shorter needs a reason, and longer is free.
12. **Development units (4.2).** At least 60 months, with no override, and a 30-day ticket target (RERA section 14(3)).
13. **Handover papers (4.3).** Filed in Documents and linked, and the checklist starts unticked.
14. **End of the defect period (4.5).** The ticket resolves on the recorded end inspection, or 30 days after the end.
15. **Contractor's final account (3.3).** Only the owner closes an order with an advance, a recovery or (since review M-9) material over the norm outstanding, typing the exact figure.
16. **Project close (3.6).** The owner may close with items open, with a reason. The manager may not. A running defect period counts as open.
17. **Site cash count (3.5).** A record only. The accountant books any difference by voucher.
18. **Wage time limits (3.8).** A sheet of up to 16 days is due two days after it ends, and a longer one by the 7th of the next month. A leaving labourer with a balance needs a confirmation, now asked on the Parties screen too.
19. **Advance tax (4.7).** The cumulative share of one yearly estimate typed from the CA.
20. **Owner's phone tabs (4.9).** Reports replaces Vouchers for the owner only. The owner approves from Approvals.

Group 4 made three more calls of the same kind:
- **Advance tax raises a ticket only with an estimate.** With no estimate typed, the due list shows the instalment with a note, and no ticket is raised (`alerts/statutoryDue.ts`).
- **Retention held is not counted** against the contractors' gate on Handover readiness. It is shown beside it ("retention held ₹…"), because it is due later by the order's terms.
- **"Cannot check" when nothing is recorded.** A gate with nothing to read (no work orders, no stock movement on the site, a booking with no stages or no site evidence) reads "Cannot check" with the reason, never "Done".

## CA to confirm

These show in the app as "CA to confirm". Check them before filing any return from the system.

- **Form 140 and Form 131:** the TDS certificate and statement names under the Income-tax Act 2025. Both the 2025 and the 1961 names show until the CA confirms (4.6).
- **Section 393 mapping:** TDS sections still use the 1961 Act numbers, with the section 393 note on every screen.
- **Rule 88A order (review I-6):** the set-off uses IGST credit in full first, against IGST and then CGST and SGST, before any CGST or SGST credit. The split of IGST credit between CGST and SGST, which the rule leaves to the taxpayer, is the app's choice: IGST first covers what CGST and SGST credit cannot, and any IGST left is split evenly. The dialog says "CA to confirm", and the set-off journal copies what the portal did.
- **Depreciation rates:** typed from the CA per block. The sheet takes the written-down value, and half the rate on an addition the accountant ticks. The CA confirms the rates, the blocks and which additions take half.
- **Work in progress at 31 March:** whether to post the worksheet's journal at all, and how the CA wants it valued. The journal is optional and moves no profit until the owner approves it.
- **Advance tax:** the yearly estimate is the CA's. The app works out no tax, only the cumulative share by instalment.
- **A late bill's month:** input tax and TDS by posting month (decision 1), and a bill that posts in a later financial year (M-6).
- **B2C others below zero (re-review N-4):** a credit note netted into "B2C others" in a month with no matching B2C sale at that place of supply and rate makes a negative B2CS row in GSTR-1 and its CSV. The CA confirms that the portal accepts it, or how the firm wants it amended instead.
- Carried: the Rule 37 month, the 40(b) slabs, GST and TDS in RERA collections, the minimum wage rates, the construction cess, TDS on contractor advances, and the 2025 Act sections for the cash limits.

## Review and fixes

The [review](../../.superpowers/review-pass-10.md) read 78f627a..e09314c, ran the full API suite (2,236 product tests green) and the upgrade from 0093 to 0111 on a live-like database. Its verdict was "not yet safe to deploy as is". Each finding below was first reproduced as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| **I-1** The GST set-off journal could not post once its month was locked | **Posting date, as for late bills.** The journal is dated the month's last day, or the first open day after it when the month is locked. The GST month stays on the set-off (`gst_set_offs.period`), and the GST working is by document month, so no figure moves. A journal made before the lock can be re-dated to the first open day and posted (the re-review's N-2 narrowed the guard from "any later day up to today" to that day only). The dialog says "Dated 1 Sep 2026, the first open day: Jul 2026 is locked. Its GST month stays Jul 2026." The other option, refusing the lock, would have tied month close to a filing that comes three weeks later. | 605c49d |
| **I-2** Re-making a cancelled set-off dropped the payment link | The set-off row is kept and updated on re-make, with an audit row `remake` that keeps the old journal, payment, CPIN, CIN and challan date. A re-make is refused (409 SET_OFF_PAYMENT_LIVE) while the month's GST payment is not cancelled, and a second payment for a month already paid is refused (GST_PAYMENT_EXISTS). | 605c49d |
| **I-3** The depreciation sheet counted a reversed addition as an addition and its reversal as a sale | Entries reversed by the year end, and the reversals of entries in the year, count as neither. A reversal of an earlier year's entry lowers the opening, shown on its own line. The reviewer's ₹1,00,000 case gives ₹15,000. | 605c49d |
| **I-4** The WIP reversal could post without its 31 March journal, and the pair then blocked a fresh one | The 1 April reversal cannot be approved until its journal is posted (WIP_MAIN_FIRST). Cancelling or discarding the journal cancels or discards its reversal. The reversal cannot be cancelled while its journal is posted (WIP_PAIR_POSTED). After both are cancelled the pair can be made again. | 605c49d |
| **I-5** GSTR-1 credit notes (table 9B) were shown nowhere, and HSN and B2CS were not netted | The Outward tab shows "Credit notes (table 9B)": CDNR for a registered buyer, CDNUR for an inter-state invoice over the B2CL limit, and otherwise netted in B2C others. The CSV downloads `GSTR1-CDNR` and `GSTR1-CDNUR` in the portal's columns. HSN and B2CS are reduced by the notes, so GSTR-1's tax equals the GSTR-3B working's output. | 605c49d |
| **I-6** The set-off used CGST and SGST credit before IGST credit (Rule 88A) | The order above, labelled "CA to confirm". The carried-forward figure stays per head. | 605c49d |
| **M-1** The site cash count compared with today's balance | It compares with the book balance on the count date. | 709aeb7 |
| **M-2** The GST payment was unbalanced if a head's cash was negative | Only heads with something to pay are paid, and the bank is credited their sum. | 605c49d |
| **M-3** More credit notes than output did not carry forward | A head's negative liability is added to that head's credit and carried. | 605c49d |
| **M-4** An agreed credit after the last demand went against the latest invoice | It goes against the newest stage or extra invoice with enough creditable value left. If none has, it is refused with the most any one invoice can take. | 709aeb7 |
| **M-5** A cancelled credit note left its credit with no way to apply it | "Make credit note again" for the owner and the accountant, while the last stage is demanded. Audited. | 709aeb7 |
| **M-6** A late bill could post in a later financial year with no warning | The bill form and the bill page say "This bill is dated in 25-26 and posts in 26-27. CA to confirm." | 709aeb7 |
| **M-7** A TDS quarter filed before Pass 10 read as done with 0 certificates | It reads "List not made yet" while the quarter has deductees and no list. | 709aeb7 |
| **M-9** Material over the norm was not in the contractor close figure | The unrecovered excess is part of the figure the owner types, and is named in the message. | 709aeb7 |
| **M-10** Older draft development handovers refused any edit | The defect period is checked on a change of the period, its reason or the unit, and on submit, not on every edit. | 709aeb7 |
| **M-12** No retry protection on a new booking credit | A proposed credit identical to an open one (same description and amount) is refused (409 CREDIT_SAME_OPEN). | 709aeb7 |
| **M-13** A balance was "confirmed" by any document | The reply must be filed under the same party and not archived. | 709aeb7 |
| **M-14** Rolling back the image after 0094 broke purchase bills | Migration 0112: a trigger fills `posting_date` from the bill date when a bill is saved without one, and moves an unchanged posting date with an edited bill date when the check would refuse it. A row Pass 10 writes is never changed. Tested with a Pass 9 style insert. | 709aeb7 |
| **e2e** Three browser checks asserted less than their names | Late bill: the journal date and the GST working's month. Set-off: line amounts against the 3B working, and both vouchers approved. Final account: 5% GST. | 3b58866 |
| **PartiesTab** No confirm step for making an owed labourer inactive | A dialog shows the balance message and sends `confirmBalanceDue: true` on "Make inactive anyway". | 709aeb7 |

**Minor findings kept:**
- **M-8** (an unlinked old advance blocks closing every order of that contractor on the site). Owner ruling 9 says closing refuses until the office links the payment. An owner override would undo that ruling, so it waits for the owner. Production has 0 old advances.
- **M-11** (goods not billed counts waiting deliveries only in draft). Not a defect: a delivery with no order can only be draft or cancelled (`grns_order_needed_check`, 0077), so `status = 'draft'` already lists every waiting delivery.

## Re-review

The [re-review](../../.superpowers/review-pass-10.md#re-review-of-fixes-e09314cd3ecbe1-migrations-00940112) read e09314c..d3ecbe1, ran the three suites, the upgrade from 0093 to 0112 on a live-like database, each of 0094 to 0112 again by hand, and Pass 9's own bill code against 0112. **Verdict: ready to deploy.** All six Important findings are closed, with no new Critical or Important one. It found four Minor ones. Each fix below was first reproduced as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| **N-1** The WIP pair could still split when the owner approved the 1 April reversal while the 31 March journal was cancelled in another session | Every step on a reversal locks its 31 March journal before its own row (a `lockBefore` hook on voucher guards, run by `loadForUpdate`), and the reversal's approval reads the journal's status under that lock. A cancel or discard of the journal locks the journal, then the reversal. The pair is always locked in the same order, so the two steps queue and cannot deadlock. When the journal is cancelled, the reversal is locked and read again: a posted one is cancelled through `transition` (so it is reversed), an unposted one is discarded. Tested with two concurrent transactions in both orders, and with an approve queued behind a cancel (the naive lock deadlocks there). | 8f365af |
| **N-2** The set-off guard accepted any later day up to today, and the dialog said "is locked" whenever the date was in a later month | The journal is dated the month's last day, or the first open day after it while that month is locked, and no other day. This is checked when it is made, submitted and approved (422 SET_OFF_DATE names the day). A month locked or unlocked in between moves the day. The GST summary sends `postingDate` and `monthLocked`, and the dialog words the date from the lock state. | 44c389d |
| **N-3** A roll-back to the Pass 9 image could leave a bill's posting date behind its journal (rollback window only) | Covered by the pre-check: section 11 of [precheck.sql](pass-10/precheck.sql) counts and lists posted purchase bills whose journal is not dated their posting date (expect 0). Run it after any roll-forward from a Pass 9 image. It is tested as written in the file (`db/precheckRollForward.test.ts`). | 45d2cf0 |
| **N-4** GSTR-1 CSV dates were "20 Dec 2026"; the offline tool reads dd-mmm-yyyy | The B2B, CDNR and CDNUR CSVs write "20-Dec-2026" (`formatPortalDate`, next to `formatDate`). The B2B CSV had the same old format, so there was no helper to reuse; on-screen dates are unchanged. The negative B2C others row is under [CA to confirm](#ca-to-confirm). | 048c605 |

No migration was added (the next would be 0113).

## Bundle size

Built from this branch after the review fixes:

| | Bytes |
| --- | --- |
| Entry script (`assets/index-*.js`) | 121,847 (Pass 9: 117,071) |
| Framework chunk | 334,268 |
| Largest chunk (lazy PDF fonts and jsPDF) | 1,955,378, under the 2 MiB precache limit |
| Precache | 313 entries, 5,426,202 bytes (5,299 KiB); all 296 JS and CSS files are in it |

## Screenshots

Walk-through screenshots by group, at 1280 or 1440 and 390 px:
- [Group 1](pass-10/group-1/): the bill's two dates, goods not billed, carried GST credit and the portal figure, set off and pay, GSTR-1 tables, depreciation, balance confirmations, MSME dues at 31 March, report tables on a phone and the bank reconciliation CSV.
- [Group 2](pass-10/group-2/): booking dates, agreed credits, the credit note, the final account and its print, client TDS, the WIP worksheet and journal, and the RERA year.
- [Group 3](pass-10/group-3/): stock as on a date, hires, the contractor's final account, retention, the site cash count, project close, the wage register, labour balances and the new tickets.
- [Group 4](pass-10/group-4/): handover papers and defect months, development handovers, the end of the defect period, TDS certificates, advance tax and the firm's own dates, the project file, the owner's tabs and design 10.

![Set off and pay](pass-10/group-1/set-off-and-pay-1280.png)

## Migrations 0094 to 0112

0099 and 0109 are not used. Every file is hand-written, can be re-run, and is in `db/pass8MigrationsRerun.test.ts`. 0112 was added after the review; no pushed migration was edited.

| Migration | What it does |
| --- | --- |
| 0094 | `purchase_bills.posting_date`, back-filled from the bill date, NOT NULL, never before the bill date. |
| 0095 | `gst_portal_credit` (the portal's closing credit, typed) and `gst_set_offs` (a month's set-off journal and payment). |
| 0096 | Account 5970 Depreciation, and `depreciation_runs`. |
| 0097 | `balance_confirmations`. |
| 0098 | Escalation rule for micro and small supplier bills before 31 March. |
| 0100 | Booking dates (revised completion with its note, actual start and completion), and the completion-near rule. |
| 0101 | `sales_credit_notes` and their lines, and `booking_credits`. |
| 0102 | `booking_final_accounts`. |
| 0103 | `client_tds_checks`. |
| 0104 | Accounts 1196 and 2180, and `wip_worksheets`. |
| 0105 | `equipment_hires.expected_off_hire`, and the hire-overdue rule. |
| 0106 | `work_orders.close_ack_paise` and `close_ack_by`, and the retention-due rule. |
| 0107 | `site_cash_counts`, with request ids. |
| 0108 | The wages-unpaid rule. |
| 0110 | Handover defect-period source and reason, the signed certificate and test records, the end inspection, and two rules. |
| 0111 | `tds_certificates`, `advance_tax` as a filing kind (re-adds the kind check), and `compliance_own_dates`. |
| 0112 | Review M-14: the `purchase_bills_fill_posting_date` trigger. |

## Before deploying: run the pre-check

[docs/reviews/pass-10/precheck.sql](pass-10/precheck.sql) is read-only and ends in ROLLBACK:

```
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
```

It lists:
- where the database is, and which Pass 10 changes are there yet;
- row counts of the tables 0094 to 0112 change or read, and whether the new tables exist;
- the purchase bills 0094 back-fills, by year and status, and those dated in a locked month;
- every filed GSTR-3B, whether its month is locked, and the date its set-off journal will take (I-1), with the locked months;
- filings by kind, and those the 0111 kind check would refuse (expect 0);
- TDS statements filed before the deploy, which need "Make list" afterwards (M-7);
- the parent groups and any account already using 5970, 1196 or 2180;
- the escalation rules for the Pass 10 sources;
- bookings, hires, work orders and handovers that get new columns, and hires that would fail the 0105 check (expect 0);
- after the deploy: bills with no posting date or one before the bill date (expect 0), late bills and late bills into another financial year; set-offs with their journal date and payment, and any whose journal is cancelled while the payment is not (expect 0); WIP reversals posted without their journal (expect 0); certificates listed per filed quarter; the 0112 trigger; and posted purchase bills whose journal is not dated their posting date (N-3, expect 0).

It was run on a database built from 78f627a's migrations and seed (90 entries, 0093), seeded with three fictional draft bills (one in a locked month), three locked months, three GSTR-3B filings (two in locked months) and one TDS statement. It exited 0 and ended in ROLLBACK, and showed the two locked months' set-offs dated 1 Sep 2026. This branch's migrator then took the database from 90 to 107 entries with no error. A Pass 9 style insert with no posting date then saved, dated on its bill date. The pre-check run again exited 0 and ended in ROLLBACK, with every "expect 0" at 0, one row each for 5970, 1196 and 2180, one rule for each of the 7 sources, and the trigger present.

### Deploy notes

From the re-review, which replace the review's notes:

1. Take the usual encrypted backup, and tag the running images `pre-<sha>` (the live SHA) for rollback.
2. Run `precheck.sql` on production **before** the deploy, and keep the output. Every "expect 0" must be 0. Note the months section 3a marks locked: their set-off journals take the date shown.
3. **Stop the app while 0094 to 0112 run.** 0094 updates every purchase bill and adds a NOT NULL and a CHECK (ACCESS EXCLUSIVE on `purchase_bills`). 0111 re-adds the `compliance_filings` kind check, 0106 and 0110 add foreign keys, and 0112 adds a trigger on `purchase_bills`. All tables are small; the re-review's full run took under 0.4 s.
4. Run `precheck.sql` again **after** the deploy, and keep the output: every "expect 0" at 0, and the trigger true.
5. Press **"Make list"** on TDS certificates for each quarter section 5a lists (M-7). The due list shows "List not made yet" until then.
6. **Rollback:** restoring the database is the clean rollback, because Pass 9 does not read the new tables. If only the image is rolled back, Pass 9 can still save, edit and post purchase bills (0112). Before rolling forward again, run section 11 of `precheck.sql` (N-3, expect 0) and correct any bill it lists. If the image is rolled back to one without 0112 (for example after 0094 to 0111 only), run `ALTER TABLE purchase_bills ALTER COLUMN posting_date DROP NOT NULL;` before it takes bills.

The re-review's office notes for N-1 and N-2 (approve the WIP pair one voucher at a time, do not re-date the set-off journal) are no longer needed: both are fixed. The first review's deploy notes 3 to 6 were already dropped.

## Verification

After the re-review fixes, as one full run after the last change:
- `pnpm typecheck`: green.
- `pnpm -r test`: 4,301 tests, all green. API 300 files and 2,275 tests, web 218 files and 1,585 tests, shared 31 files and 441 tests.
- `pnpm build`: green. The web entry is 121,855 bytes.
- `docs/reviews/pass-10/precheck.sql` on a database migrated to 0112 and seeded: exit 0, ends in ROLLBACK, section 11 gives 0.

New tests for the re-review: `sales/wipPair.test.ts` (N-1: three concurrency cases), `gst/setOffDate.test.ts` (N-2), `db/precheckRollForward.test.ts` (N-3, the pre-check's section 11 as written), and `gst/setOffReview.test.ts` updated for SET_OFF_DATE. On the web: `SetOff.test.tsx` (N-2, the date note for each lock state) and `OutwardTables.test.tsx` (N-4, the three CSVs).

`e2e/pass-10.spec.ts` after the re-review fixes, on a production build (`vite preview` on 5997, the built API on 3997 with a fresh database, `company.gstin` set, `E2E_P4_RECORDS=disposable-company` and the other fixture variables): **7 of 7 passed**.

Before the re-review fixes, as one full run after the last code change:
- `pnpm typecheck`: green.
- `pnpm -r test`: 4,293 tests, all green. API 298 files and 2,269 tests, web 218 files and 1,583 tests, shared 31 files and 441 tests.
- `pnpm build`: green. The web entry is 121,847 bytes.

New tests for the review: `gst/setOffReview.test.ts` (I-1, I-2, I-6, M-2), `reports/depreciationReversed.test.ts` (I-3), `sales/wipPair.test.ts` (I-4), `gst/gstr1CreditNotes.test.ts` (I-5), and in `reports/reports.test.ts` (I-6, M-3). Minor fixes: `site/cashCount.test.ts`, `sales/bookingCreditsReview.test.ts`, `alerts/tdsCertificates.test.ts`, `contracts/woFinalAccountMaterial.test.ts`, `quality/dlpDevelopment.test.ts`, `reports/balanceConfirmations.test.ts`, `db/billPostingDateMigration.test.ts`, and `schemas/bills.test.ts` in shared. On the web: `SetOff.test.tsx`, `OutwardTables.test.tsx`, `BookingCredits.test.tsx`, `PostingDate.test.tsx`, `DueDatesSetOff.test.tsx` and `masters.test.tsx`.

The review counted 2,236 API tests, 1,576 web tests and 440 shared tests before the fixes.

### Browser checks

`e2e/pass-10.spec.ts`, 7 checks, run on a production build (`vite preview` on 5995, the built API on 3995 with a fresh database, `company.gstin` set): **7 of 7 passed**.
1. A late supplier bill is refused on its own date, offered the first open day, and posted there. Its journal on the 5100 ledger is dated the posting date, and the GST working counts its input tax in the posting month, not the locked month.
2. Set off and pay from the due list: the journal's lines equal the 3B working's credit used head by head, the payment's lines equal its cash to pay with the bank credited the same, and the owner approves both.
3. The client's final account at 5% GST takes off the agreed credit (₹39,70,000 before GST, ₹1,98,500 GST), and is signed with its scan.
4. A project with site cash: the manager is refused, the owner closes it with a reason.
5. A supervisor counts site cash on a phone, and a shortfall needs a reason.
6. Handover readiness opens for the owner, and a supervisor is refused its figures.
7. Design 10 is picked in Settings and becomes the dashboard.

Full suite on one fresh database, with every fixture variable set: **138 passed, 1 failed, out of 139**. The one failure is the known lead-order-review header case: `vite preview` serves scripts with `Cache-Control: no-cache`, not the `immutable` that Caddy sends in production. The same build's sizes are in [Bundle size](#bundle-size).

## Known gaps

- **The real-phone supervisor walk** that Passes 6 to 9 left open is still not done. The browser checks run at 390 px in Chromium.
- The form names under the Income-tax Act 2025 (140 and 131), the section 393 mapping, TDS on contractor advances, the cess, the Rule 37 month and the 2025 Act sections for the cash limits wait for the CA.
- RA bills keep one date. A contractor's bill that arrives after its month is locked still needs the month reopened, or a bill dated in the open month. Only purchase bills and the GST set-off journal take a later open day.
- GSTR-2B to books matching was not re-studied. Form 168 and the GST ledgers are typed, not imported.
- The audit, income-tax return and GST annual return dates are typed as the firm's own dates.
- The final account does not change the booking's agreed value (decision 9).
- Work in progress is per turnkey booking only. A development project's unsold units are not valued as stock.
- MP RERA's quarterly and yearly forms are still not read (2.6 is a working statement).
- The project file is a list with links, with no zip.
- **M-8 kept:** an unlinked old advance blocks closing every order of that contractor on the site until the office links it (owner ruling 9).
- A credit note against a B2C invoice netted in "B2C others" is reported in the month of the note. The CA confirms that this matches how the firm amends B2C others on the portal.
- Carried: one reorder level per item, no offline queue for site forms, M-11 from Pass 7 (supervisors see hire supplier names) accepted, the 28 timing-based lock tests from Pass 6, and Pass 9's M-4 (a backdated payment can change an earlier payment advice).

## Release status

Built on `pass-10`, not deployed. Pass 9 (78f627a) is still live on erp.urjaai.in at migration 0093. The deploy needs the owner's go-ahead, the pre-check run on production, and the app stopped while 0094 to 0112 run.
