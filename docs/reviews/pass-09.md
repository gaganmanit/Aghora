# Pass 9 · Whole-ERP pass: making the first projects run well

Pass 9 started from `release-1` at b2a42b1, which is Pass 8 and live on erp.urjaai.in at migration 0076. The [research](../research/erp-crm/pass-09.md) went through all 13 modules for the first real jobs: a flow that stops short, a daily task with a step too many, or a gap that puts the books at risk. The [implementation checklist](../superpowers/plans/2026-12-24-pass-09.md) turned each one into a test-first item for four groups, which ran one after another. An [independent review](../../.superpowers/review-pass-09.md) found 1 Critical, 5 Important and 10 Minor findings. All 16 are fixed, each from a test that failed on the old code. The entry script was split by route on the way, so it now sits far below the service worker's precache limit.

The work is on branch `pass-09`: 45 commits from a52d60e to b990829 for the groups, then 17 commits from 5c5f788 to 24eb140 for the review fixes, the code splitting, the browser specs and the pre-check, plus this document. Nothing has been deployed: Pass 8 (b2a42b1) is still live. Migrations 0077 to 0092 (0080 and 0084 are not used) all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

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

## Migrations 0077 to 0092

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

## Before deploying: run the pre-check

[docs/reviews/pass-09/precheck.sql](pass-09/precheck.sql) is read-only and ends in ROLLBACK:

```
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < precheck.sql
```

It lists:
- the parties whose PAN differs from characters 3 to 12 of their GSTIN (they get a warning, not a lock);
- deliveries by status, and the rows 0077's check reads;
- issued work orders with an agreed advance, with the contractor's 1140 balance on the site, and the vouchers 0087's check reads;
- open handovers, with the booking each matches (or "unclear: the office picks the booking") and what the client still owes, including demands in approval;
- RERA accounts and the date 0083 gives them;
- the stock movements and filings that the 0086, 0090 and 0092 checks read again;
- labourers with no rate, and TDS cancelled after its quarter;
- row counts.

Every "expect 0" must be 0. It was run on an empty database at 0076 built from b2a42b1's migrations (with one fictional mismatched party), again after this branch's migrator took it from 75 to 89 entries, and on the browser-check database with Pass 9 data. All three runs finished with no error.

## Verification

At the final commit, as one full run after the last change:
- `pnpm typecheck`: green.
- `pnpm -r test`: 3,934 tests, all green. API 247 files and 2,003 tests (the review counted 1,954), web 182 files and 1,500 tests, shared 29 files and 431 tests.
- `pnpm build`: green. The web entry is 117,025 bytes.

### New browser specs

`e2e/pass-09.spec.ts`, 7 checks, run on a production build (`vite preview` on 5960, the API on 3960 with a fresh database): **7 of 7 passed**.
1. The handover gate with the last demand still a draft (C-1).
2. Pay advance across two orders of one contractor (I-1).
3. A supervisor at 390 px adds a labourer. The office cannot make the wage sheet until it sets his rate from the same screen.
4. A supervisor records a delivery with no order, and the office makes the order from it.
5. A two-item issue slip, then a return retried with the same request id (one return).
6. The Collections dashboard for the owner. A supervisor gets 403.
7. A cash receipt of ₹2 lakh is refused for the accountant and for the owner without a reason, then approved by the owner with a reason.

Full suite on one fresh database: **130 passed, 1 failed, out of 131**. The one failure is the known lead-order-review header case: `vite preview` serves scripts with `Cache-Control: no-cache`, not the `immutable` that Caddy sends in production. The same build's sizes were checked separately: the entry is 117,025 bytes, the framework 334,268 bytes, and no precached script is over 2 MiB (294 precache entries, 5,115 KiB in all).

## Known gaps

- **The real-phone supervisor walk** that Passes 6 to 9 left open is still not done. The browser checks run at 390 px in Chromium, not on a phone.
- The TDS section numbers wait for the CA's section 393 mapping. TDS on contractor advances, the cess and the Rule 37 month also wait for the CA.
- Site cash records no shop, so the day's spend warning groups by head and site, and the office judges whether it was one person.
- A delivery's order date and a bill's same-day ordering use the time each was saved. Two payments saved in the same millisecond fall back to the entry number.
- Older advances paid without Pay advance are shown as "not linked" and not assigned to an order. The office checks them by hand (pre-check section 3).
- Carried: MP RERA's quarterly form and due date are not tracked; one reorder level per item, not per site; no offline queue for site forms; M-11 from Pass 7 (supervisors see hire supplier names) stays accepted; the 28 timing-based lock tests noted in Pass 6 are unchanged.

## Release status

Built on `pass-09`, not deployed. Pass 8 (b2a42b1) is still live on erp.urjaai.in at migration 0076. The deploy needs the owner's go-ahead, the pre-check run on production, and the app stopped while 0077 to 0092 run.
