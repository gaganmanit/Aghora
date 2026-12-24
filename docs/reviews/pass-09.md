# Pass 9 · Whole-ERP pass: making the first projects run well

Pass 9 started from `release-1` at b2a42b1, which is Pass 8 and live on erp.urjaai.in at migration 0076. The [research](../research/erp-crm/pass-09.md) went through all 13 modules for the first real jobs: a flow that stops short, a daily task with a step too many, or a gap that puts the books at risk. The [implementation checklist](../superpowers/plans/2026-12-24-pass-09.md) turned each one into a test-first item for four groups, which ran one after another. An [independent review](../../.superpowers/review-pass-09.md) found 1 Critical, 5 Important and 10 Minor findings. All 16 are fixed, each from a test that failed on the old code. The entry script was split by route on the way, so it now sits far below the service worker's precache limit.

The work is on branch `pass-09`: 45 commits from a52d60e to b990829 for the groups, then 17 commits from 5c5f788 to 24eb140 for the review fixes, the code splitting, the browser specs and the pre-check, plus this document, then the [re-review fixes](#re-review-and-fixes) from 1b755bb. Nothing has been deployed: Pass 8 (b2a42b1) is still live. Migrations 0077 to 0093 (0080 and 0084 are not used) all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-09.md](../research/erp-crm/pass-09.md). Each gap names its code location, its source and an acceptance test. Items marked (U) come from its usability sweep.
- Dashboard design 9, Collections: [docs/research/dashboards/pass-09.md](../research/dashboards/pass-09.md). It reads the public pages of real-estate collection tools (Sell.Do and others) and a filed Haryana RERA quarterly report. No vendor account was used.
- Plan: [docs/superpowers/plans/2026-12-24-pass-09.md](../superpowers/plans/2026-12-24-pass-09.md).

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations and leads | Send the quotation on WhatsApp (2.1). Photos and files on a lead (2.2). | c7c9362, 3316bb3 |
| 2 · Sales and bookings | Client stages linked to site milestones, and the stages ready to demand (2.3, migration 0081). Send the demand on WhatsApp with our bank details (2.4). The client's choices of tiles, fittings and paint, with dates and allowances (2.5, migration 0082). | c944cf9, 63bad0c, 7d748a6 |
| 3 · Joint ventures and RERA | The RERA account counts from its designation date (2.6, migration 0083). The RERA quarterly list of units booked (2.7). | f799a6d, bc27437 |
| 4 · Accounts and tax | One share helper for every WhatsApp link and file (1.1). Cash limits: payments over ₹10,000 a day to one person warn; cash receipts of ₹2 lakh or more need the owner's reason (1.2). Every TDS section carries the section 393 note (1.3). The quarterly TDS statement working (1.4). PAN agrees with the GSTIN (1.8). Payment advice to the supplier or contractor (1.9). Review fixes: I-3, M-1, M-3, M-4, M-5, M-6. | 79e1ff1, ee96274, 49d1558, 383b0c0, aa825f3, a398fd8, 27e3c39, fcb8f8a, bec0542, 3949f88, 06bccc8, 9613f2e |
| 5 · Procurement | A delivery recorded at site with no order, and the order made from it (1.5, migration 0077). Enter the supplier's bill from the order or the delivery (1.6). Send the order on WhatsApp (1.7, migration 0078). Review fixes: I-4 (retry protection on a delivery with no order), M-9. | be7cbfb, 065a47d, 745baa0, de0f647, 69dc737 |
| 6 · Vendors and items | GSTIN checked on the portal, with the date (1.8, migration 0079). Add items from a list (1.10). | aa825f3, 046db36 |
| 7 · Stock and assets | Several items issued on one slip (3.1, migration 0085). Return an issue to stock (3.2, migration 0086). Review fixes: I-4 (retry protection on a return), I-5 (the stock record is the true count), M-2, M-8. | 3753d44, c4a7383, de0f647, 02bcdcf |
| 8 · Civil contracts | Send the work order and the RA bill summary to the contractor (3.3). Pay the agreed advance from the work order (3.4, migration 0087). Construction cess status per project (3.5, migration 0088). Contracts name the TDS section with its note (3.8). Review fixes: I-1 (advance per work order), I-5 (material check reads the stock record), M-1. | 083bda8, 317c0a4, 3d9606f, d66d166, 80fb767, 02bcdcf, fcb8f8a |
| 9 · Site reporting and site cash | Issue material and Cash spend in the supervisor's New menu (3.6). Checked site cash in the accountant's Approvals inbox (3.7). The cash limit on a site cash spend, and the progress update link through share.ts (3.8). Review fix M-5: site cash is added up for the day. | dac720f, f8a5162, 11e04e7, e581bb2, 06bccc8 |
| 10 · Direct labour | Add a new labourer from attendance; the wage sheet waits for his rate (4.1). This week's days per labourer (4.2). Review fix I-4: retry protection on a new labourer, with a check for the same name. | f0a50cd, e89a2c6, de0f647 |
| 11 · Quality and handover | A handover with money due needs the owner (4.3, migration 0089). The handover pack for the client (4.4). Review fixes: C-1 and I-2 (migration 0091), M-10. | 0bb1437, 8372cfb, 5c5f788, a841836, fba5d55 |
| 12 · Documents and escalation | Quarterly TDS statements and quarterly GST filing on the due list (4.5, migration 0090). Share a document version with a contractor (4.6). Summary lines for stages ready to demand, client choices and TDS statements (4.7). | a97a4e6, ed1ee92, 114f7c7 |
| 13 · Analytics and dashboards | A default dashboard per role (4.8). Design 9, Collections (4.9, below). share.ts everywhere and TDS labels with the note (4.10). Review fix M-7: timestamps show the day in India. Route-level code splitting. | c4011a1, 2245a97, 5908832, dd5edb2, efca347 |

Research and plan: a52d60e, ea8af92, da4f23c. Group 2's share helper, TDS label and cash warning: 164419e. Walk screenshots: 419672d, 275c525, 803fff7, b990829. Browser specs: 90c6716. Pre-check: 24eb140.

## Collections dashboard (design 9)

[Design 9, "Collections"](../research/dashboards/pass-09.md) follows a demand from "the stage is done on site" to "the money is in the right bank account". Designs 1 to 8 did not. It shows what buyers owe and from whom, oldest due first, with Remind on WhatsApp and Call. It also shows the age of what is owed since the invoice date, stages done on site with no demand yet, demands raised and waiting for approval, what falls due in the next 30 days, collections by month, and units, money and the RERA 70% by project. The owner and the accountant raise demands from it. A manager reads it. A supervisor gets 403 from `GET /api/dashboard/collections`, and a `?design=collections` preview link shows a supervisor their own dashboard instead (2245a97).

![Collections for the owner at 1440 px](pass-09/group-4/collections-owner-1440.png)

More: [owner, phone](pass-09/group-4/collections-owner-390.png), [accountant](pass-09/group-4/collections-accountant-1440.png), [manager](pass-09/group-4/collections-manager-1440.png), [supervisor refused](pass-09/group-4/collections-supervisor-403-390.png).

## Owner rulings

These rulings came from earlier passes, and Pass 9 keeps each one:

1. **Messages outside the app** go only through a WhatsApp share button. There is no email and nothing is sent automatically.
2. **Inspection before billing** stays off by default, per project.
3. **Margin** is shown and never blocks.
4. **Site cash for supervisors:** a supervisor sees the site cash balance (1160) of their own sites only, and no other money.
5. **Client extras** need "Client agreed" with the client's reply filed in Documents before a demand. Pass 9 applies the same rule to client choices (2.5).
6. **Partners' 40(b):** the books carry the capped amount, and the screen shows the deed's amount beside it.
7. **TDS labels** carry "CA to confirm: section 393 mapping", now on every screen and checked by a repository test (M-6).

### My three calls, built as recommended

The plan left three decisions to the owner. The groups built the recommended option of each:

1. **Cash receipts of ₹2 lakh or more** are refused at approval unless the owner approves with a reason. The reason is kept in the audit log for the CA. Cash payments over ₹10,000 a day to one person only warn. Since review M-5, the limit counts the cash itself: a receipt net of the client's TDS counts the cash received. A cash receipt that names no party warns "name who paid".
2. **The RERA account counts from its designation date.** Paid in and taken out count from that day. What was in the account before shows on its own line, "not counted; CA to confirm". Migration 0083 dates an existing account from the audit row that chose it.
3. **Site staff can add a new labourer and record a delivery with no order. The office completes both.** The labourer has no rate until the office sets it, and the wage sheet waits until it does. The delivery stays a draft "waiting for an order" until the office makes the order from it and approves it.

### Ruling on review I-5: the stock record is the true count

The material a contractor was given is what the stock record says: issues to the contractor less returns from him. The material check (`contracts/materialCheck.ts`) now reads stock movements, not the material rows of the daily reports, so a return is subtracted once. The daily report's prefill shows the net of a same-day return ("20 issued, 8 returned"). An issue with no same-day return shows unchanged. Tests cover both: `contracts/materialCheckStockRecord.test.ts` and `site/dpr.test.ts`, plus `routes/site/dpr.test.tsx` on the web (02bcdcf).

### Ruling on re-review N-3: the stock record is the truth where it exists

The stock record stays the count, and material from issues that named no contractor still counts when a posted daily report gave it to the contractor. Before 0051 no issue named a contractor, and "direct work" issues still do not. The material check is now: issues tagged to the contractor less their returns, plus what posted daily reports gave the contractor beyond those tagged issues, up to what untagged issues (less their returns) put on the site. No bag is counted twice: the tagged issues, before returns, first cover the report rows of their own order, then any others. A return comes off the tagged part only. See `reportedFromUntagged` in `contracts/materialCheck.ts`.

### Ruling on advances paid the old way

Pay advance must never offer the full agreed advance again when it was already paid by an ordinary payment voucher. Migration 0093 links such a payment to the contractor's one work order on the site with an agreed advance, within that advance. Where an unlinked advance remains for the contractor on the site, Pay advance refuses with a plain message ("… were paid without naming a work order. Link that payment to its work order first …") until the office links it. The owner or the accountant does that with "Link to this order" in the Pay advance dialog. The link is audited, and it must stay within the order's agreed advance.

## CA to confirm

These show in the app as "CA to confirm". Check them before filing any return from the system.

- **Section 393 mapping:** TDS sections still use the 1961 Act numbers. Every screen that shows one adds "CA to confirm: Income-tax Act 2025 section 393 mapping".
- **40A(3) and 269ST under the 2025 Act:** the cash limits use the 1961 Act's sections and amounts. The CA confirms the 2025 Act sections and the Rule 6DD exceptions. The day's site cash warnings (M-5) use the same limit.
- **Construction cess:** whether the 1% building workers' cess applies to each project (Code on Social Security 2020, section 100). Each project shows a status with a reason, and nothing is posted.
- **TDS on contractor advances:** the Pay advance dialog says "TDS on advances: CA to confirm. TDS is deducted on the running bills."
- **Quarterly GST days:** the due list knows quarterly GSTR-1 (with IFF) and GSTR-3B if the firm files quarterly. The days are a setting for the CA to confirm.
- **RERA refunds:** money refunded to a buyer from the RERA account, and what was in the account before its designation date, are shown, not counted. The CA confirms the treatment.
- Carried from Pass 8: the Rule 37 month, the 40(b) slabs, GST and TDS in RERA collections, and the minimum wage rates. The Form 26Q statement under the 2025 Act is also for the CA.

## Review and fixes

The [review](../../.superpowers/review-pass-09.md) read b2a42b1..b990829, ran the full API suite (1,954 tests green) and the upgrade from 0076 to 0090 on a live-like database. Its verdict was "not safe to deploy as is". Each finding below was first reproduced as a failing test.

| Finding | Fix | Commit |
| --- | --- | --- |
| **C-1** Handover gate bypassed once the last demand is raised and not approved | Owed is everything agreed (stages and agreed extras, with GST) not yet received. A stage or extra counts as demanded only once its demand is posted. The dues card shows "Of which demand raised, waiting for approval". | 5c5f788 |
| **I-1** Pay advance read the contractor's whole 1140 balance on the site | Paid is what was paid against this work order with Pay advance (the voucher's payable link), less reversals. Older advances paid with no link show as a warning, "not linked to any work order". | 80fb767 |
| **I-2** The gate assumed nothing was owed when it found no booking | A handover that does not match exactly one live booking is refused (HANDOVER_BOOKING_UNCLEAR). The office picks the booking, or the owner records "Not for a booking" with a reason (migration 0091). | 5c5f788, a841836 |
| **I-3** Parties with a PAN not matching the GSTIN could not be edited | The rule applies only when the PAN or the GSTIN is changed. Deactivating or editing other fields works. Office users see "PAN does not match the GSTIN". | 27e3c39 |
| **I-4** Return to stock, delivery with no order and new labourer had no retry protection | Each takes the request id and operator check that issues already use. A retry returns the first result, and a changed request is refused (migration 0092). A new labourer with the same name as one already listed asks "Add anyway". | de0f647 |
| **I-5** The material check subtracted returns that the daily report may already have netted | Ruling above: the check reads the stock record. The daily report shows the net of same-day returns. | 02bcdcf |
| **M-1** A Pay voucher could be edited above what is due | At submit and approval, a voucher linked to a bill or an advance must not pay more than is still due, less other payments waiting. | fcb8f8a |
| **M-2** A return could be future-dated, and a zero-value return skipped the period lock | A future date is refused. A supervisor returns today only. The period lock is always checked. | de0f647 |
| **M-3** The 26Q working rewrote a past quarter when a bill was cancelled later | A deduction stays in its quarter. A cancellation in a later quarter shows there as a negative row, "correction statement needed for 26-27 Q2". | bec0542 |
| **M-4** Payment advice named the wrong bills on same-day payments | The allocation runs as it stood right after this payment: later payments of the same day are left out. | 3949f88 |
| **M-5** Cash-limit holes | Receipts and payments count the cash moved, shared pro rata over the other side, so TDS-net receipts and wages net of kharchi count the cash. A receipt with no party warns. The receipt guard locks the parties' rows. Site cash: the office sees the day's total of kharchi to one labourer, and of spends to one head at one site, with a 40A(3) warning. | 06bccc8 |
| **M-6** The TDS label test could be fooled | It scans all of `apps/web/src`, ignores comments, catches every 192–195 code and catches sections rendered from data. The bill totals and the RA posting now carry the note. | 9613f2e |
| **M-7** The UTC-day bug in older screens | The 18 places listed, and two local copies, use the one shared helper (`formatIstDate` / `istDateOf`). A repository test flags any timestamp shown as its UTC day. The API's lead date is the India day. | dd5edb2 |
| **M-8** Supervisors could return only same-day issues by the issue's business date | An issue keyed today (India time) can be returned today, whatever its date. The office returns any issue. | de0f647 |
| **M-9** A waiting delivery's date could move before its order's date | Refused once an order is made from it. The order's approval checks the dates again. | 69dc737 |
| **M-10** "DLP" in the client's handover pack | "Defect repair period till {date} (defects repaired free)". Office screens keep their names. The other M-10 items (pre-check, this record, migration locks) are covered below. | fba5d55 |

**Minor findings skipped:** none. Two parts are covered by a note, not code: the real-phone supervisor walk is still open (see [Known gaps](#known-gaps)), and the CHECK constraints that 0086, 0087 and 0090 re-add take an ACCESS EXCLUSIVE lock. That lock lasts milliseconds at today's sizes, and the app is stopped for migrations as usual.

## Re-review and fixes

The [re-review](../../.superpowers/review-pass-09.md) ("Re-review of fixes") read b990829..a9a2d7f and found three new Important issues. A manager could still issue a handover with money owed and no owner tick, by linking the wrong booking (N-1) or by changing the unit after a "no booking" (N-2). The I-5 switch dropped material that daily reports gave from untagged issues (N-3). Its deploy note 2 was that Pay advance would offer an agreed advance again when it had been paid the old way. Each item was first reproduced as a failing API test, using the reviewer's probes A and B and the 40-bag probe.

| Finding | Fix | Commit |
| --- | --- | --- |
| **N-1** A manager could link any live booking, and the gate trusted the link | A manager may link only while the handover matches no single booking, and only to a live booking on the project whose unit is the handover's (spaces, dashes and a bracketed note aside) or has no unit. Anything else needs the owner (403 HANDOVER_LINK_OWNER). A booking already on another live handover is refused for everyone (409 HANDOVER_BOOKING_TAKEN), with the booking row locked while it is linked. The `link_booking` audit row keeps `before` and `after`. The choices list shows which bookings a manager may pick and which are taken. | 1b755bb |
| **N-2** The booking link and "no booking" survived a change of unit | When a draft's unit changes, `booking_id`, `no_booking_reason` and the dues acknowledgement are cleared, and the clearing is audited (`clear_booking`, before and after). The dues gate runs again on approve for the new unit. | 1b755bb |
| **N-3** Daily-report material from untagged issues no longer counted | The owner's ruling above. The reviewer's 40-bag probe now shows 40. A tagged issue also in the report counts once. A return reduces only the tagged part. Pre-check section 7b is the reviewer's report-against-stock query. | 9b5ac47 |
| **Deploy note 2** Pay advance offered an agreed advance again when it had been paid the old way | The owner's ruling above. (a) Migration 0093 links what it can tie to one order and records each link. (b) Pay advance refuses (409 ADVANCE_UNLINKED) while unlinked advances remain, and so do submit and approval of a waiting Pay advance voucher. "Link to work order" is for the owner and the accountant, audited, and stays within the agreed advance (ADVANCE_LINK_MORE_THAN_AGREED). Pre-check section 13 lists what 0093 links and what stays. | addabd0 |
| **I-4 (minor)** The dialogs made a new request id after a refusal | The return to stock, the delivery without an order and the new labourer keep the same request id after a 409 or any error, until the form is changed or the dialog is closed (`components/useRequestId.ts`). A second tap on the same form cannot save twice. | 4c3c22f |
| **M-7 (minor)** Four screens still showed the UTC day | VendorDetailPage (two places), documents/parts.tsx and DocumentsPage use `formatIstDate`. The guard test also catches `(x.recordedAt ?? x.createdAt).slice(0, 10)` and a timestamp in a field named `at`. | 293e73b |
| **Pre-check gaps** | Section 4 uses the office's chosen booking and the owner's "no booking" (after 0091), and shows owed as blank, not 0, where no booking is read. Section 7b (N-3) and section 13 (0093) are added. | 466f55c, 9b5ac47, addabd0 |
| **e2e gaps** | `e2e/pass-09.spec.ts` checks the manager's 409 on the C-1 handover with money owed, and a new check covers the N-1 refusal in the API and on screen. | 57cb9cd |
| **M-4 (minor)** A payment entered later with an earlier date still changes an earlier payment's advice | Kept as it is, and listed in Known gaps. | — |

On the seeded upgrade database (below), 0093 linked the one payment it could tie to one order: PV/26-27/00001 (₹50,000, Verma) to WO/26-27/00001, whose agreed advance is ₹50,000. Two payments stayed for the office. Gupta's ₹50,000 stayed because Gupta has two orders with an agreed advance. Mishra's ₹30,000 stayed because it is more than the ₹20,000 agreed on Mishra's order.

## Bundle size

| | Entry script (`assets/index-*.js`) | Precache limit |
| --- | --- | --- |
| Before (b990829, e2e note) | 2,041,706 bytes | 2,097,152 bytes |
| Before the split, with the review fixes | 2,046,980 bytes | |
| After (efca347) | 117,025 bytes | |

Every page the router opens is now loaded on first use (`apps/web/src/lazyPage.tsx`), and the PDF code was already loaded on demand. Login, SSO, the layout and the not-found page stay in the entry. The service worker still precaches every chunk, so pages open offline as before. The lead-order-review check now also requires the entry under 1.5 MB, every precached script under 2 MiB, and the split pages and PDF code in the precache. The largest chunk is the lazy PDF fonts and jsPDF (1,955,378 bytes), which is under the limit and never on the first screen.

## Screenshots

Walk-through screenshots by group, at 1440 and 390 px:
- [Group 1](pass-09/group-1/): cash limits, TDS labels, deliveries without an order, bills from orders, the order on WhatsApp, the PAN check, the payment advice and adding items from a list.
- [Group 2](pass-09/group-2/): the quotation and demand on WhatsApp, lead files, stages ready to demand, client choices, and the RERA account and quarterly list.
- [Group 3](pass-09/group-3/): the issue slip, returns, the contractor's WhatsApp, Pay advance, cess, the supervisor's New menu, checked site cash and the site cash limit.
- [Group 4](pass-09/group-4/): new labourer, this week, the handover gate and pack, quarterly filings, document sharing, default dashboards and Collections.
- [Review fixes](pass-09/review-fixes/): from `e2e/pass-09.spec.ts`, including the handover with a demand in approval, Pay advance on a second order, and a ₹2 lakh cash receipt with the owner's reason.

![Handover with the last demand in approval](pass-09/review-fixes/handover-demand-in-approval.png)

## Migrations 0077 to 0093

0080 and 0084 are not used. Every file is hand-written, can be re-run, and is in `db/pass8MigrationsRerun.test.ts`.

| Migration | What it does |
| --- | --- |
| 0077 | A delivery may have no order while it is a draft waiting for one, and an order names the delivery it was made from (one live order per delivery). |
| 0078 | When the order was last sent to the supplier, and by whom. |
| 0079 | When the party's GSTIN was checked on the portal, and by whom. |
| 0081 | A client stage may name the site milestones that finish it. Escalation rule for stages done and not demanded. |
| 0082 | Client choices, with the reply filed. Escalation rule for open choices needed soon. |
| 0083 | `projects.rera_account_from`, set for existing accounts from the audit row that chose them. |
| 0085 | `stock_movements.slip_id` for several items on one slip. |
| 0086 | RETURN movements against the issue they undo (re-adds the type and contractor checks). |
| 0087 | A payment voucher's payable may be a work order's advance (re-adds the payable check). |
| 0088 | `project_cess`: status, rate and reason per project. |
| 0089 | The owner's acknowledgement on a handover issued with money due. |
| 0090 | Quarterly filings: `tds_return` and `iff`, and a period of `YYYY-Qn` (re-adds the checks). |
| 0091 | Review I-2: `handovers.booking_id` and `no_booking_reason`. |
| 0092 | Review I-4: request ids on returns (widens the request check) and `labourer_requests`. |
| 0093 | Re-review, advances paid the old way: links a posted payment voucher that names no payable, whose 1140 lines are all for one contractor on one site, to that contractor's one issued work order on the site with an agreed advance, while the advance covers it (older payments first). Each link goes in `audit_log` as `link_work_order_advance` (by "migration 0093"). Data only: it sets `vouchers.payable_kind` and `payable_id` and never touches the ledger. A second run links nothing (`db/oldWayAdvanceMigration.test.ts`). |

## Before deploying: run the pre-check

[docs/reviews/pass-09/precheck.sql](pass-09/precheck.sql) is read-only and ends in ROLLBACK:

```
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
```

It lists:
- the parties whose PAN differs from characters 3 to 12 of their GSTIN (they get a warning, not a lock);
- deliveries by status, and the rows 0077's check reads;
- issued work orders with an agreed advance, with the contractor's 1140 balance on the site, and the vouchers 0087's check reads;
- open handovers, with the booking each matches, the booking the office chose or the owner's "no booking" (after 0091), or "unclear: the office picks the booking", and what the client still owes, including demands in approval (blank where no booking is read);
- RERA accounts and the date 0083 gives them;
- the stock movements and filings that the 0086, 0090 and 0092 checks read again;
- labourers with no rate, and TDS cancelled after its quarter;
- row counts;
- section 7b (re-review N-3): contractors whose posted daily reports give more material than the issues tagged to them. After the deploy that difference is counted from untagged issues;
- section 13 (0093): every advance paid the old way, and whether 0093 links it ("links to WO/…") or leaves it for the office, with the reason.

Every "expect 0" must be 0. It was run on an empty database at 0076 built from b2a42b1's migrations (with one fictional mismatched party), again after this branch's migrator took it from 75 to 89 entries, and on the browser-check database with Pass 9 data. All three runs finished with no error.

For the re-review fixes it was run again on a database built from b2a42b1's migrations (75 entries, 0076). That database was seeded with three advances paid the old way, 40 untagged bags given to a contractor by a posted report, and two open handovers on a booked unit that owes ₹6 lakh. At 0076 the run exited 0 and ended in ROLLBACK. Section 4 showed both handovers as unclear with owed blank, section 7b listed the contractor (report 50, stock 10), and section 13 listed the three payments: one "links to WO/26-27/00001" and two staying. This branch's migrator then took the database from 75 to 90 entries with no error, and 0093 linked that one payment and wrote one audit row. Each file from 0077 to 0093 was run a second time by hand, in one transaction per file: all exited 0, and 0093 linked nothing more. The pre-check after the deploy exited 0 and ended in ROLLBACK. One handover had been linked and the other marked "no booking". Section 4 showed "booking chosen by the office" with ₹6,00,000 owed and "no booking (owner): …" with owed blank, and section 13 listed only the two payments that stayed.

### Deploy notes

1. Run `precheck.sql` on production first, sections 7b and 13 included, and keep the output.
2. **Section 7b (N-3):** each row is a contractor whose next RA bill counts material from untagged issues that the reports gave them. It is counted again after the deploy, as it was before b990829. Nothing needs doing unless the owner wants to check those bills by hand.
3. **Section 13 (0093):** tell the accountant before the first Pay advance which payments stay unlinked. For those contractors on those sites Pay advance refuses until the accountant or the owner presses "Link to this order" on the order each was paid for. If an advance only shows in a journal entry, not in a payment voucher, it cannot be linked there: correct the journal first.
4. **I-2 / N-1:** open handovers in section 4 that are "unclear" will not issue until the office picks the booking. A manager can pick only a booking of the same unit or one with no unit; the owner picks any other.
5. **Stop the app while 0077 to 0093 run.** The CHECK constraints that 0086, 0087, 0090 and 0092 re-add take ACCESS EXCLUSIVE locks on `stock_movements`, `vouchers` and `compliance_filings`, and 0093 updates `vouchers` rows.

## Verification

After the re-review fixes, as one full run after the last code change:
- `pnpm typecheck`: green.
- `pnpm -r test`: 3,960 tests, all green. API 251 files and 2,026 tests (2,003 before the re-review fixes), web 182 files and 1,503 tests (1,500 before), shared 29 files and 431 tests.
- `pnpm build`: green. The web entry is 117,071 bytes.

New tests for the re-review: `quality/handoverLinkReview.test.ts` (N-1, N-2), `contracts/materialCheckUntagged.test.ts` (N-3), `contracts/advanceOldWay.test.ts` and `db/oldWayAdvanceMigration.test.ts` (old-way advances and 0093, with pre-check section 13 compared against what 0093 links). On the web: `HandoverDues.test.tsx` (a manager's choices), `PayAdvance.test.tsx` (refusal and "Link to this order"), `IssueReturn.test.tsx` and `NewLabourer.test.tsx` (the request id is kept after a refusal), and `istDates.test.ts` (the two new shapes).

Before the re-review: 3,934 tests (API 247 files and 2,003 tests, web 182 files and 1,500 tests, shared 29 files and 431 tests), and a web entry of 117,025 bytes.

### New browser specs

`e2e/pass-09.spec.ts`, 8 checks after the re-review fixes, run on a production build (`vite preview` on 5970, the built API on 3970 with a fresh database): **8 of 8 passed**. (Before the re-review fixes: 7 of 7, on 5960 and 3960.)
1. The handover gate with the last demand still a draft (C-1). A manager's approve gets 409 HANDOVER_DUES_OWNER, and the screen says the owner issues it.
2. Re-review N-1: a manager cannot link an exact-match handover, or an unclear one, to another unit's booking (403 HANDOVER_LINK_OWNER). On screen that booking is shown but cannot be chosen, and the same unit's booking is taken with the money still for the owner.
3. Pay advance across two orders of one contractor (I-1).
4. A supervisor at 390 px adds a labourer. The office cannot make the wage sheet until it sets his rate from the same screen.
5. A supervisor records a delivery with no order, and the office makes the order from it.
6. A two-item issue slip, then a return retried with the same request id (one return).
7. The Collections dashboard for the owner. A supervisor gets 403.
8. A cash receipt of ₹2 lakh is refused for the accountant and for the owner without a reason, then approved by the owner with a reason.

Full suite on one fresh database after the re-review fixes: **131 passed, 1 failed, out of 132**. Before them it was 130 passed and 1 failed, out of 131. The one failure is the known lead-order-review header case: `vite preview` serves scripts with `Cache-Control: no-cache`, not the `immutable` that Caddy sends in production. The same build's sizes were checked separately: the entry is 117,025 bytes, the framework 334,268 bytes, and no precached script is over 2 MiB (294 precache entries, 5,115 KiB in all).

## Known gaps

- **The real-phone supervisor walk** that Passes 6 to 9 left open is still not done. The browser checks run at 390 px in Chromium, not on a phone.
- The TDS section numbers wait for the CA's section 393 mapping. TDS on contractor advances, the cess and the Rule 37 month also wait for the CA.
- Site cash records no shop, so the day's spend warning groups by head and site, and the office judges whether it was one person.
- A delivery's order date and a bill's same-day ordering use the time each was saved. Two payments saved in the same millisecond fall back to the entry number.
- Advances paid the old way that 0093 cannot tie to one order make Pay advance refuse until the office links them. An unlinked advance that only shows in a journal entry, or a payment voucher with 1140 lines for more than one party or site, cannot be linked with "Link to this order". The office corrects that entry first, or pays that advance with an ordinary payment voucher. An advance recovered in full through running bills before the deploy still shows as unlinked until it is linked to its order.
- **M-4 (backdated payments), kept:** when a payment is entered later with an earlier date, the payment advice of an earlier payment can change if that advice is generated again. Same-day order is right (review M-4).
- A booking is "already on another handover" only when the office linked it there. A handover that matches a booking by its unit alone does not hold that booking against an unclear handover.
- N-3 counts material from untagged issues up to what untagged issues put on the site, per material. Two contractors given the same untagged bags in different reports can each count them; each is still judged only on its own orders.
- Carried: MP RERA's quarterly form and due date are not tracked; one reorder level per item, not per site; no offline queue for site forms; M-11 from Pass 7 (supervisors see hire supplier names) stays accepted; the 28 timing-based lock tests noted in Pass 6 are unchanged.

## Release status

Built on `pass-09`, not deployed. Pass 8 (b2a42b1) is still live on erp.urjaai.in at migration 0076. The deploy needs the owner's go-ahead, the pre-check run on production (sections 7b and 13 included), and the app stopped while 0077 to 0093 run.
