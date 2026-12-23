# Pass 8 · Whole-ERP pass: finishing the half-done flows

Pass 8 started from `release-1` at 2f93430, which is Pass 7 and live on erp.urjaai.in at migration 0057. The [research](../research/erp-crm/pass-08.md) went through all 13 modules looking for flows that stop halfway: a bill that cannot be paid from its own page, a client extra with no demand, cash at site that no one can see. The [implementation checklist](../superpowers/plans/2026-12-23-pass-08.md) turned each one into a test-first item for four groups, which ran one after another. An [independent review](../../.superpowers/review-pass-08.md) found 0 Critical, 4 Important and 14 Minor findings. All 4 Important findings are fixed. Of the Minor ones, 12 are fixed in full and 2 in part: the rest of those 2 waits for the owner or the CA.

The work is on branch `pass-08`: 47 commits from eadda00 to 658ca0f, then 21 commits from 66feb0b to b794d7d for the review fixes, the browser specs and the pre-check, plus this document (ba79a05). Four more commits, f63eb0e to d2bbe96, fix the [re-review](#re-review)'s N-1 to N-3 and add its escalation counts to the pre-check. Each fix started from a reproduction and a test that failed on the old code. Nothing has been deployed: Pass 7 (2f93430) is still live. Migrations 0058 to 0076 (0062 is not used) all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-08.md](../research/erp-crm/pass-08.md). Each gap names its code location, the source it came from and an acceptance test.
- Dashboard design 8, Month close: [docs/research/dashboards/pass-08.md](../research/dashboards/pass-08.md). It reads the public help pages of ten close and tax-return tools (Dynamics 365, NetSuite, QuickBooks, Sage Intacct, Oracle, Odoo and others). No vendor account was used.
- Plan: [docs/superpowers/plans/2026-12-23-pass-08.md](../superpowers/plans/2026-12-23-pass-08.md).

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations | Why we lose, from a short list on a lost lead or a declined quotation, with a "Why we lost" view (2.2, migration 0064). | cfe6d08 |
| 2 · Sales and bookings | Client extras after the agreement: add, "Client agreed" with the client's WhatsApp reply filed in Documents, then a demand as a draft GST invoice (2.1, migration 0063). A printable receipt for the client (2.3). The client statement and a WhatsApp reminder, asked for only when a stage is overdue (2.4). | 04722c5, 1244888, 6129461, d1d2809, 71a27d5, f770b14, b71db74, 9915730 |
| 3 · Joint ventures and RERA | The RERA 70% account for a development project, with what was paid in and the shortfall (2.5, migration 0065). Land payments falling due escalate (2.6, migration 0066). Review M-3: one RERA account per project (migration 0075). | a7fc5fe, d5c29ae, c24d5fe |
| 4 · Accounts and tax | Cheque or UTR number on payment, receipt and contra vouchers (1.1, migration 0058). GSTR-2B credit notes matched to our debit notes (1.3, migration 0059). Partners' year-end entries within the 40(b) limit (1.4, migration 0060). Input credit to reverse on bills unpaid after 180 days (1.5, migration 0061). TDS sections say "CA to confirm: Income-tax Act 2025 section 393 mapping". Review fixes: I-2, M-5, M-11, M-13. | af58472, af73095, fda9c91, afe05df, e4538b2, 4fbd0ae, b61e438, 9780fe7 |
| 5 · Procurement | Pay a supplier bill from its page, with Unpaid, Part paid or Paid on the bill and in the list (1.2). An approved indent not ordered by its required date escalates (1.6). Review M-1 and M-2: payments already waiting for the party are shown on a new payment, and a bill cannot be cancelled while its Pay voucher waits (migration 0076). | 6e0e1c7, 0243d8e, 597c51e, 0664e78 |
| 6 · Vendors and items | What we last paid for an item, on the PO form (1.7). The party statement and "We owe" on the supplier page (1.8). Review M-7: retention held is shown apart from what is payable. | f108b3a, a74bcf4, 4f663e2, 4956dc0 |
| 7 · Stock and assets | The work order on a stock issue and on the daily report's material rows (3.1, migration 0067). Running low on site (3.2). Link a hire bill to its hire (3.3, migration 0068). Review M-9 (0067 re-runnable) and M-10 (a draft report naming a since-closed order can still be saved). | 72f5763, 49cea0e, 5d764a0, a8c537c, 95d6476 |
| 8 · Civil contracts | Material check per work order; closed orders drop out (3.4, Pass 7 I-8). Pay an RA bill from its page; "We owe" on the contractor page (3.5). Retention held and due for release (3.6). Review M-6: a release already waiting is taken off. | 0c5bc08, 06bdaf5, c038b47, 55a6e01 |
| 9 · Site reporting and site cash | Site cash: spends with a photo and kharchi, recorded by the supervisor, checked by the manager, approved by the accountant (3.7, migration 0069). Stage plan, late stages escalate, next stages for the client (3.8, migration 0070). Supervisors get no money in the new site answers (3.9). Review I-1 and M-8: site cash is kept per site, and the supervisor screen says "Cash at site". | fec972c, 65071ec, b85374e, e30cc32, 251c50b, 70128f5, 66feb0b |
| 10 · Direct labour | Wage register to print and sign, and a WhatsApp wage slip per labourer (4.1). Labourer skill and the minimum daily wage, as a warning (4.2, migration 0071). | 0f736f9, 3d22d8d |
| 11 · Quality and handover | Concrete cube register with 7- and 28-day results; a result below grade escalates (4.3, migration 0072). A contractor's snag list on WhatsApp (4.4). | c30e0a9 |
| 12 · Documents and escalation | New drawing versions reach the site, and the site presses "Seen on site" (4.5, migration 0073). GST and TDS due dates with a filing record (4.6). Summary lines for the new sources (4.9). Review I-4 (start month, migration 0074) and M-14 (the owner corrects a filing). A browser-check fix: turning "send to site" on no longer blocks the next upload. | ac7f0d7, 0053885, f65ca22, ce7f34d, 7612268, 292ad94 |
| 13 · Analytics | Budget filled from the quotation's cost; client money against spend; agreed extras in the contract value (4.7). Design 8, Month close, and a screen for the month lock (4.8, below). Review I-3 (every posting type counts as open), M-4 (estimate wording) and M-12 (a two-project payment is shared). | aac2941, 6bd3b9d, 6512079, 658ca0f, 8e2a7c1, 032dd6c, 043b576 |

Research and plan: eadda00, 44bcf4a, 226ffdf, 722838a. Browser specs: 9c4dd11, and the smoke spec fix 6959c88. Pre-check: 1d70512. Test follow-up for migration 0076: b794d7d.

## Month close dashboard (design 8)

[Design 8, "Month close"](../research/dashboards/pass-08.md#proposed-design-8-month-close) answers one question: can last month be locked, what is still open, and what must be paid to the government next? The checks come from the books, and nobody ticks a box. It shows the oldest unlocked month with postings before the current one, and a picker changes it. For that month it lists documents not yet posted, bank lines not reconciled, GST matching issues, MSME dues, and the TDS, GSTR-1 and GSTR-3B dates with their filing record. The owner and the accountant can lock from it, through the existing `POST /api/periods/:month/lock`. A manager reads it, and a supervisor gets 403 (6bd3b9d).

**My call, built as asked:** with documents open in the month, only the owner can lock it. The accountant sees "The owner locks a month with open documents" and no Lock button, and the API refuses the accountant with 409 `OPEN_DOCUMENTS_OWNER_LOCKS`. The owner's dialog lists the open documents and needs "As the owner, I lock the month with these documents open" ticked. Review I-3 made the open-document list come from every registered document type that posts (`postsToLedger: true` on each registration), including stock transfers and site cash. `analytics/monthLockCoverage.test.ts` fails if a new posting type is not counted or has no link (8e2a7c1).

![Month close for the owner at 1440 px](pass-08/group-4/month-close-owner-1440.png)

More: [owner, phone](pass-08/group-4/month-close-owner-390.png), [accountant](pass-08/group-4/month-close-accountant-1440.png), [accountant, phone](pass-08/group-4/month-close-accountant-390.png), [manager](pass-08/group-4/month-close-manager-1440.png), [supervisor refused](pass-08/group-4/month-close-supervisor-390.png), [lock dialog](pass-08/group-4/month-close-lock-dialog-owner-1440.png), [GSTR-3B filed](pass-08/group-4/month-close-gstr3b-filed-owner-1440.png) and [design picker](pass-08/group-4/settings-design-picker-1440.png).

## Owner rulings

The plan asked three questions, and the owner ruled on four points. Pass 8 builds each ruling.

1. **Site cash for supervisors:** a supervisor sees the site cash balance (1160) for their own sites only, and no other money. Review I-1 makes that figure right: every 1160 line names its site.
2. **Partners' remuneration above 40(b):** the books carry the capped amount, and the screen shows the deed's amount beside it ([screenshot](pass-08/group-1/partners-year-end-1440.png)).
3. **Client extras:** no demand without "Client agreed", and "Client agreed" needs the client's reply filed in Documents ([screenshot](pass-08/group-2/extras-agree-dialog-1440.png)).
4. **Messages to clients, contractors and labourers:** WhatsApp only. Nothing is sent automatically and no email is set up.

## CA to confirm

These show in the app as "CA to confirm". Check them before filing any return from the system.

- **Section 393 mapping:** TDS sections still use the 1961 Act numbers (194C, 194J, 194I, 194-IA, 194-IC, 194T). Mapping them to section 393 of the Income-tax Act 2025 waits for the CA.
- **40(b):** the 2024 slabs (90% of the first ₹6 lakh of book profit, with a ₹3 lakh floor, plus 60% of the rest; ₹3 lakh on a loss), and booking the capped amount.
- **Rule 37 month:** the 180-day reversal is listed in the month day 180 falls in. The reviewer reads Rule 37(2) as the following tax period (M-4). Month close now says its GSTR-3B figure is an "Estimate before Rule 37 reversals. CA to confirm."
- **GST and TDS in RERA collections:** whether the 70% is worked on collections with or without GST and the client's TDS. The RERA card says "CA to confirm whether GST and TDS count in collections."
- **Minimum wage rates:** the daily rates by skill follow the Madhya Pradesh notification and are a warning, not a rule. The screen says "CA or labour office to confirm the current rates."
- **Monthly filing:** due dates assume monthly GSTR-1 and GSTR-3B, and monthly TDS deposit. Quarterly filing (QRMP) is not covered.
- **Landowner share payment:** paying the landowners' share from their statement is deferred until the CA confirms the TDS and GST treatment.

## Review and fixes

The [independent review](../../.superpowers/review-pass-08.md) covered 2f93430..658ca0f. It ran the full API suite, tried the upgrade path on live-like data and confirmed I-1 with a probe test. Each fix below started from the reviewer's scenario as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| I-1 Site cash ignored top-ups with no site | Every 1160 line on a contra, payment, receipt or journal names its site. The posting engine refuses an untagged line with "Site cash (1160) is kept site by site. Choose the site on every line that uses site cash." The forms ask for the site once 1160 is chosen. A supervisor's "Cash at site" is the sum of 1160 lines tagged with that site. Office users see "Site cash not assigned to a site: ₹x" with "Assign it to a site", which opens a journal moving it. Nothing is assigned by guesswork. An untagged credit is allowed only to move that old cash out, up to what is unassigned. | 66feb0b |
| I-2 A supplier credit note number was needed for every debit note | Needed only when the note has tax and the supplier has a GSTIN. Otherwise the field is hidden and approval goes ahead. | 4fbd0ae |
| I-3 The month lock missed stock transfers | The open-document list comes from the registry, with a test that fails for an uncovered posting type | 8e2a7c1 |
| I-4 First run raised a ticket for every month since the first journal | Migration 0074 sets `compliance.start_period` to the month it runs, only if null. The code treats null as the current month, and the owner can change it in Settings. | ce7f34d |
| M-1 Pay-from-bill did not stop an ordinary payment to the same supplier | A new payment shows "₹x is already waiting for approval for this party". Payment creation for a creditor takes the party lock. | 597c51e |
| M-2 A Pay draft survived cancelling the bill | The voucher keeps the bill (`payable_kind`, `payable_id`, migration 0076), and the bill cannot be cancelled while it waits: "Discard that payment voucher first, then cancel the bill." | 597c51e, 0664e78 |
| M-3 One RERA account could serve two projects | Refused with a plain message, and a unique index (migration 0075) | c24d5fe |
| M-4 Rule 37 month | Month close says "Estimate before Rule 37 reversals. CA to confirm." | 032dd6c |
| M-5 The partners' journal could be edited after it was made | Refused at submit and approval if its lines differ from the working | b61e438 |
| M-6 Retention held ignored waiting releases | Shown as "₹x release waiting", and taken off what can be drafted | 55a6e01 |
| M-7 Two "We owe" figures on the supplier page | "Of which retention held ₹x, not yet due", kept out of "payable to you" in the WhatsApp text | 4956dc0 |
| M-8 Accounting words on the supervisor screen | "Cash at site" and "From the site’s cash". No Dr, Cr or "imprest" for supervisors. | 66feb0b |
| M-9 0067 could not be re-run | `IF NOT EXISTS` and a `duplicate_object` guard, same effect. `db/pass8MigrationsRerun.test.ts` re-runs every migration from 0058. | a8c537c |
| M-10 A draft report naming a since-closed order could not be saved | The order already stored on the draft is accepted | 95d6476 |
| M-11 Debit-note "missing in 2B" rows never went stale | Also matched when the note is reported in a later month | 9780fe7 |
| M-12 Client money paid out double-counted two-project payments | Shared by each project's share of the entry | 043b576 |
| M-13 Cheque numbers missed leading zeros | Leading zeros are ignored on both sides | 9780fe7 |
| M-14 A wrong ARN or challan could not be corrected | The owner has "Correct" on a filed row: change the date or reference, or remove it so it can be marked again. Both need a reason and write an audit row. | 7612268 |

**Not done, and why:**
- **M-3, second part:** counting RERA movements only from the designation date. It changes the figure the owner reads and needs an owner or CA decision on how to treat money already in the account.
- **M-4, second part:** moving the Rule 37 reversal to the following month. The review says it is not a defect while the month is "CA to confirm", so it waits for the CA.

**Found by the new browser checks:** an owner who turned "Send new versions to the site" on and then added the revised drawing was blocked with "Document changes need review". The switch's own save had moved the document's revision. The version form now moves on with the user's own switch when it replaced exactly the revision the form had. Anyone else's change still asks for review (292ad94, with a failing test first in `SiteVersions.test.tsx`).

## Re-review

A [scoped re-review](../../.superpowers/review-pass-08.md#re-review-of-fixes-658ca0fba79a05) of 658ca0f..ba79a05 closed all four Important findings and every Minor one fixed above. It upgraded a real 0057 database built from the 2f93430 tree, ran the pre-check before and after, and re-ran every migration. It found no Critical or Important issues and three new Minor ones, N-1 to N-3. All three are fixed. Each fix started from the reviewer's scenario as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| N-1 Two journals assigning the same unassigned site cash, approved at the same moment, both posted | The posting engine takes a transaction-scoped advisory lock before it reads the unassigned 1160 amount, only when an entry has an untagged 1160 credit. The second approval waits for the first to commit, then reads what is left and is refused with "assign more than is unassigned". `site/siteCashSites.test.ts`: two ₹7,000 moves from ₹7,000 unassigned, and one is refused. | f63eb0e |
| N-2 The send-to-site switch could take in a colleague's change made between its save and the re-read | The switch passes on the revision its own save made. The version form moves on only when the re-read document is at that revision. Otherwise "Document changes need review" stays. `documents/SiteVersions.test.tsx` covers the colleague's change. | 16e749b |
| N-3 The partners' year-end journal could be moved to 1 April or given a project | The M-5 guard also requires the journal's date to be the year's 31 March and the header project to be empty, at submit and at approval. | 5ca96e6 |

The pre-check also has a new section 12, for deploy note 4 below (d2bbe96).

### Deploy notes from the re-review

1. **Run the pre-check first** ([below](#before-deploying-run-the-pre-check)). If 1c shows rows, the accountant fixes or sends back those vouchers. If 2 shows `need_supplier_note`, tell the accountant. Keep 1a and 1b for the owner.
2. **Assign site cash right after the deploy.** On live, top-ups were made with contras that name no site, and spends with payment vouchers that name the project. So right after the deploy, each site's "Cash at site" is likely to be negative. It stays negative until the accountant splits the unassigned amount (pre-check 1a) across the sites from Site cash → "Assign it to a site". The journal it opens puts the whole amount on one site, so the accountant changes the amount and makes one journal for each site, using 1b for the figures. Do this before supervisors are pointed at the screen.
3. **Assignment journals can be approved in any order.** The re-review asked for them to be approved one at a time because of N-1. With N-1 fixed, two approved at the same moment queue, and the second is refused if it would assign more than is left. That rule no longer applies.
4. **Compliance start month.** Migration 0074 sets it to the month the migration runs, in IST. That is December 2026 if the deploy is this month. November's returns (GSTR-3B due 20 December) are then not tracked. If the owner wants them, set Settings → GST and TDS → "Track return due dates from (month)" to 2026-11 after the deploy. If the deploy slips into January, December's returns are not tracked unless the owner sets the month.
5. **Escalation counts before the first run.** Migrations 0061 and 0070 add active rules, and each ticket is dated from the document, so old items open tickets that are already old and can go straight to the owner. Pre-check section 12 counts them:
   - 12a, `itc_180_days`: posted bills with input credit over 150 days old with an amount still to pay. It also shows how many open a ticket on the first run (165 days and older), reach the owner on it, and are past day 180.
   - 12b, `stage_late`: pending stages of open, issued work orders past their due date.
   - 12c, `indent_not_ordered`: approved indents with a line not fully ordered by the day before it is needed.

   If the counts are large, raise those rules' level hours or pause them on the Escalations screen for the first day. The other new sources (land payments due, cube tests and return due dates) are not counted; return due dates start from the compliance start month. Run on the re-review's upgraded database `p8rr_live` (0076), section 12 found 0, 0 and 0, with exit 0.
6. **Migrations** 0058 to 0076 run in one transaction, with the API stopped and the usual backup.
7. **Still outstanding:** a person walking the supervisor flows on a real phone.

## Screenshots

All screenshots are of fictional data in the running app, at 1440 px (desktop) and 390 px (phone).

- [Group 1](pass-08/group-1/): UTR on payments, pay a bill and the paid badges, bills to pay, GSTR-2B credit notes, debit notes, partners' year-end, the 180-day reversal, indents not ordered, last prices, party statement and "We owe".
- [Group 2](pass-08/group-2/): client extras from proposed to demanded, why we lost, receipt print, client statement, WhatsApp reminder, RERA account and land payments due.
- [Group 3](pass-08/group-3/): issue to a work order, running low, hire bill link, RA bill pay, retention held, site cash from spend to approval, and the stage plan.
- [Group 4](pass-08/group-4/): wage register and minimum wage, cube results, drawings seen on site, filing due dates, and Month close for each role.

| | |
| --- | --- |
| ![Pay a bill](pass-08/group-1/pay-bill-dialog-1440.png) | ![Client extra agreed](pass-08/group-2/extras-agreed-1440.png) |
| ![Site cash, supervisor](pass-08/group-3/site-cash-after-approval-supervisor-390.png) | ![Drawing seen on site](pass-08/group-4/drawing-revision-seen-supervisor-390.png) |

The group screenshots were taken before the review fixes, so the site cash ones still show the old "Cash held" label. The new browser specs save their own screenshots under `e2e/test-results/` when run; they are not committed.

## Migrations 0058 to 0076

Production is at 0057, so all of these run in one deploy. Drizzle runs every pending migration in one transaction, and a failure rolls back the whole batch. Run it with the API stopped, as the runbook says. 0062 is not used: the journal's `idx` and `when` stay contiguous, so the gap is harmless. Every migration from 0058 is re-runnable, and `db/pass8MigrationsRerun.test.ts` runs each one a second time.

| Migration | What it does | Existing rows |
| --- | --- | --- |
| 0058 `voucher_instrument` | Cheque or UTR on vouchers | Nullable |
| 0059 `gstr2b_credit_notes` | Credit notes in 2B; the supplier's credit note on debit notes; a debit note as a reconciliation side | Defaults; the wider side check accepts every existing row (pre-check 6) |
| 0060 `partners_year_end` | Account 3300 and `partner_year_ends` | Inserts 3300 only if the code and key are free (pre-check 4) |
| 0061 `pass08_money_escalation_rules` | Rules for the 180-day and indent sources | Only where no rule exists (pre-check 5) |
| 0063 `booking_extras` | Client extras | New table |
| 0064 `lost_reason_codes` | Lost and declined reason codes | Nullable |
| 0065 `project_rera` | RERA number and account on a project | Nullable |
| 0066 `jv_tranche_rule` | Rule for land payments due | Only where none exists |
| 0067 `issue_work_order` | Work order on stock issues and report material rows | Nullable; now re-runnable (M-9) |
| 0068 `equipment_hire_bills` | Hire bill links | New table |
| 0069 `site_cash_entries` | Site cash entries, SC series | New table |
| 0070 `stage_late_rule` | Rule for late stages | Only where none exists |
| 0071 `labour_skill` | Labourer skill | Nullable |
| 0072 `concrete_cubes` | Cube register; snag notice columns; two rules | New table, nullable columns |
| 0073 `dms_site_and_filings` | "Send to site", acknowledgements, filing records, due-date rule | Default false; new tables |
| 0074 `compliance_start_period` | `compliance.start_period` = the month it runs, IST, only if null or missing (I-4) | One settings row (pre-check 3) |
| 0075 `rera_account_unique` | One project per RERA account (M-3) | Column new in 0065 |
| 0076 `voucher_payable` | The bill a Pay voucher pays (M-2) | Nullable, with a check |

**Upgrade run in this pass.** The 2f93430 API was started on an empty database, which applied its 57 migrations and seeded it. Through that old API: an untagged 1160 top-up of ₹10,000 and a tagged one of ₹5,000 were posted, an untagged draft top-up was left, and two debit notes were submitted (one taxed, from a supplier with a GSTIN; one nil-rated, from an unregistered supplier). The pre-check ran, then the current API applied 0058–0076 (75 rows) and seeded, then the pre-check ran again. Both runs exited 0. After the upgrade, the site showed ₹5,000 at site with ₹10,000 not assigned to a site, the untagged draft was refused with `SITE_CASH_NEEDS_SITE` when sent for approval, and only the taxed note from the registered supplier asked for the supplier's credit note. 0074 set `compliance.start_period` to "2026-12".

## Before deploying: run the pre-check

[`pass-08/precheck.sql`](pass-08/precheck.sql) is read-only. It opens a read-only transaction, contains only SELECT and psql meta-commands, and ends in `ROLLBACK`. Every part that needs a later table or column checks first, so it runs before and after the deploy. Run it on the server before pulling the new images:

```sh
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < ../docs/reviews/pass-08/precheck.sql > precheck-$(date +%F).txt
```

It lists:

1. Site cash (I-1): posted 1160 lines with no site and the balance they leave (1a), the balance by site (1b), and open vouchers with an untagged 1160 line (1c, expect 0; they are refused at their next step).
2. Debit notes submitted or verified, and how many will need the supplier's credit note (I-2).
3. `compliance.start_period` (expect none before the deploy).
4. The 3000 group and whether 3300 is taken (0060).
5. Escalation rules already on the new sources.
6. GST reconciliation rows with no side (expect 0).
7. RERA accounts: on non-development projects, and shared (after the deploy).
8. Documents not yet posted, by every posting type (8b: site cash, after the deploy).
9. Payment vouchers linked to a bill, and links to a missing bill (after the deploy).
10. Row counts of the tables the migrations alter (10b: the new tables).
11. Migrations applied (57 before, 75 after).
12. The first escalation run (re-review deploy note 4): posted bills with input credit over 150 days old with an amount still to pay, and how many open a ticket on the first run, reach the owner on it, or are past day 180 (12a, `itc_180_days`); late stages (12b, `stage_late`); and indents not fully ordered by the day before they are needed (12c, `indent_not_ordered`). `db/precheckEscalations.test.ts` runs these three queries from the file and checks them against the tickets the evaluator opens.

If 1a shows an unassigned balance, tell the owner. After the deploy, the accountant moves it to the right site from Site cash → "Assign it to a site". If 1c or 2 show rows, tell the accountant before the deploy.

## Verification

All runs were local, on throwaway databases with fictional records.

**After the re-review fixes,** at d2bbe96 plus this document:

- `pnpm typecheck`: 3 successful. `pnpm build`: 2 successful.
- `pnpm -r test` with `TEST_DATABASE_URL=…/test_p8n`:
  - shared: "Test Files 26 passed (26) / Tests 408 passed (408)"
  - web: "Test Files 141 passed (141) / Tests 1371 passed (1371)"
  - API: "Test Files 211 passed (211) / Tests 1821 passed (1821)"
  - 3,600 tests in all: 1 new web test (N-2) and 4 new API tests (N-1, N-3 and the two pre-check tests).
- `e2e/pass-08.spec.ts` in Chromium, one worker, `--trace off`, against a production build (`vite preview` on 5860) and the built API on 3860 with a fresh database: **5 of 5 passed** in 14.8 s.
- The pre-check on `p8rr_live`, the re-review's upgraded database at 0076: exit 0, ending in `ROLLBACK`. Section 12 read 0, 0 and 0 there; `db/precheckEscalations.test.ts` checks it on data that has candidates.

**Before the re-review,** at b794d7d:

- `pnpm typecheck`: 3 successful. `pnpm build`: 2 successful. Both ran in full at b794d7d, after the last code change.
- `pnpm -r test` with `TEST_DATABASE_URL=…/test_p8fix`:
  - shared: "Test Files 26 passed (26) / Tests 408 passed (408)"
  - web: "Test Files 141 passed (141) / Tests 1370 passed (1370)"
  - API: "Test Files 210 passed (210) / Tests 1817 passed (1817)"
  - 3,595 tests in all. The review's run had 1,772 API tests; the fixes add 45.
- Playwright in Chromium, one worker, `--trace off`, against a production build (`vite preview` on 5860) and the API on 3860 with a fresh database, at b794d7d: **123 of 124 passed** in 5.0 minutes. The one failure is the known environment case, `lead-order-review.spec.ts` › precache limit, which expects `cache-control: immutable` from Caddy and gets `no-cache` from `vite preview`. An earlier full run at 9c4dd11 also failed `smoke.spec.ts`: its bill status locator read "PostedUnpaid", because the Pass 8 pay badge sits in the same group. The earlier Pass 8 run passed only when the status was read before the payable figures arrived. The locator now reads the status badge alone (6959c88), and the spec passes.

### New browser specs

Pass 8 had added no browser specs. [`e2e/pass-08.spec.ts`](../../e2e/pass-08.spec.ts) adds five, each with fictional records and each signing in as the real role:

1. **Pay a bill from its page:** an approved supplier bill shows Unpaid; Pay drafts the payment voucher linked to the bill; while it waits, Pay is gone and cancelling the bill is refused with `BILL_PAYMENT_WAITING`; after approval the bill shows Paid.
2. **Client extra → demand:** add an extra on a booked unit; no "Raise demand" and the API refuses one until "Client agreed"; the agreement needs a note and the reply screenshot; the demand is a draft GST invoice "Extra 1: …".
3. **Site cash (I-1):** an untagged top-up is refused with `SITE_CASH_NEEDS_SITE`. The accountant's contra form asks for the site once 1160 is chosen. After the tagged ₹5,000 top-up the supervisor sees "Cash at site ₹5,000" and no Dr, Cr or "imprest". The supervisor records a ₹1,200 spend with a photo, the manager presses Checked, and the accountant approves and posts it. The supervisor then sees ₹3,800.
4. **Month close lock:** with a draft dated in May 2021, the accountant sees "The owner locks a month with open documents", no Lock button, and the API answers 409 `OPEN_DOCUMENTS_OWNER_LOCKS`. The owner's dialog lists the draft, needs the confirmation ticked, and locks; the draft then cannot be posted (`PERIOD_LOCKED`). The test unlocks the month and discards the draft at the end.
5. **Drawing revision → Seen on site:** the owner turns "Send new versions to the site" on and adds version 2; the supervisor presses "Seen on site: version 2"; the owner sees the supervisor under "Seen version 2 on site". This spec found the review-block fix above.

## Known gaps

- **Unassigned site cash** from before Pass 8 stays on 1160 with no site until the accountant moves it with the prefilled journal. The supervisor does not see it.
- **A blank compliance start month** means "this month", so with the setting cleared the start moves forward each month. Migration 0074 fills it, and Settings asks to keep a month there.
- **M-3, second part:** RERA "paid in" counts the account's whole history, not only movements from the designation date.
- **M-4, second part:** the Rule 37 reversal month waits for the CA.
- Quarterly GST (QRMP) and quarterly TDS return due dates are not covered.
- Paying the landowners' share from the statement waits for the CA.
- One reorder level per item, not per site.
- An offline queue for site forms (Android-app scope).
- M-11 from Pass 7 (supervisors see hire supplier names) stays accepted.
- The 28 timing-based lock tests and the operator checks noted in Pass 6 are unchanged.
- The supervisor flows were walked in a browser at 390 × 844 px, not on a real phone. The plan asks for a person to walk them on a phone on mobile data.
- The group screenshots predate the review fixes; no new screenshots were committed for the fixes.

## Release status

Built on `pass-08`, not deployed. Production still serves Pass 7 (2f93430, migrations to 0057). A draft pull request asks to merge `pass-08` into `release-1`. Deploying needs the owner's approval, a backup and the pre-check above.
