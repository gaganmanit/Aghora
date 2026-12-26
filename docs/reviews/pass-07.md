# Pass 7 · Daily work a small builder does

Pass 7 started from `release-1` at ea0350e, which is Pass 6 and live on erp.urjaai.in. The [research](../research/erp-crm/pass-07.md) looked for gaps that the office or a site supervisor hits in a normal week, after the code check of 14 Dec said the accounting core is sound and to "simplify before building more". The [implementation checklist](../superpowers/plans/2026-12-22-pass-07.md) turned each gap into a test-first item for four groups, which ran one after another. An [independent review](../../.superpowers/review-pass-07.md) found 0 Critical, 9 Important and 12 Minor findings. All were fixed or accepted, and a scoped re-review then found four new Minor items, N-1 to N-4, plus cosmetic points. Those are fixed here too.

The work is 68 commits on `release-1`, 110b146 to 4f0bc95, plus this document. Each fix started from a reproduction and a test that failed on the old code. Nothing has been deployed. Pass 6 (ea0350e) is still the live version. Migrations 0040 to 0057 all run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Research

- ERP and CRM gaps: [docs/research/erp-crm/pass-07.md](../research/erp-crm/pass-07.md). Each gap names its code location, a vendor's help page or the Income Tax Department page it came from, and an acceptance test.
- Dashboard design 7: [docs/research/dashboards/pass-07.md](../research/dashboards/pass-07.md). These are text readings of public product pages (Raken, Procore and others). No vendor account was available and no screenshot was inspected.

## Coverage by module

| Module | What changed | Commits |
| --- | --- | --- |
| 1 · Quotations | The approver sees the margin over our cost per sq ft, which is never printed (2.2, migration 0044). Sending a quotation books a follow-up call for the lead's owner (2.3). A revision shows what changed from the previous version (2.4). A sent version shows as sent, and an expired one as expired (M-6). | 0d9cd57, 279a8ac, 8ffa15e, 3cdf9d7 |
| 2 · Sales and bookings | Withdrawing the last signed copy undoes the execution: the booking waits for the signed agreement again, and an eligible commission goes back to accrued (2.1, migration 0043 repairs older bookings). A stage demand asks why when the site has not done the stage (2.5). A booking receipt records the TDS the client deducted (2.6, migration 0045). Recovery messages are said once (2.9). | d551410, 6529f8b, dddebbe, 0ceb1c6 |
| 3 · Joint ventures | Units kept for the landowners under an area-share JV cannot be booked and are left out of the stock for sale (2.7, migration 0046). A read-only landowner statement for a revenue-share JV shows collections, the landowners' share, the land advance and the balance, with "TDS under 194-IC at 10% … CA to confirm" (2.8). | 04a811a, 2ee8cdb, 802ea8d |
| 4 · Accounts and tax | Profit and loss and a balance sheet (3.1). A TDS register by section (3.2). Purchase bills deduct TDS under 194J and 194I, with "CA to confirm rate" (3.3, migration 0047 keeps the owner's 194C rates). The GST summary takes debit-note tax off input credit (I-7), and a month where debit notes outweigh input now pays the shortfall instead of carrying a negative credit forward (N-3). The TDS register shows a cancelled challan as a lower deposit (M-4). | 1d71483, d4b176c, 7f20a80, 0438165, 078840b, d24a737, 3cdf9d7, b3c9563 |
| 5 · Procurement | An issued purchase order can be changed with a reason and a fresh approval, and the print lists the change (3.4, migration 0048). Supplier debit notes against a posted bill, numbered in the DN series (3.5, migration 0049). Review fixes: supervisors never get a pending change's rates (I-1), no rate change after receipt (I-2), quantity never below what is received or billed (I-3), the approver approves the change they looked at (I-4), IST dates (M-5), changes in the Approvals inbox (M-7), debit notes value returns at the PO rate, serialise on the bill and cannot be future-dated (M-1 to M-3). Migration 0057 gives an id to any waiting change saved without one (N-4). The dashboards show a waiting change as "Change waiting" and count only what it adds. | a2da165, 85294e1, f334a79, 1ea705b, aa1ddac, d8bd5a4, d24a737, fef0450, b7f1706 |
| 6 · Vendors and items | A supplier's MSME type and Udyam number, and a "small suppliers paid within 45 days" list under section 43B(h) (3.6, migration 0050). A warning before creating a party with a GSTIN or PAN already on file, or an item with the same name, with "Create anyway" (3.7). Delivery and vendor visit photos are shrunk before upload (3.8). | 1d71483, d4b176c, 76e26cc, 937f66b, 7556471 |
| 7 · Stock and assets | An issue to work names the labour contractor who took the material (4.1, migration 0051). Hired machinery and shuttering with on-hire, off-hire and the expected charge (4.2, migration 0052). A supervisor records a hire without a rate; the office enters it, corrects a hire with a reason and audit row, and can undo an off-hire (I-9, migration 0056). | 6a5c3f5, e78955a, 8c54ba0, b7e95ce |
| 8 · Civil contracts | A variation of an issued work order goes through the order's own approval, and asks for the approver's note only when a rate leaves the rate card (4.3, migration 0053). The running bill shows material issued against the norm and offers an excess deduction (4.4). With more than one of the contractor's orders on an item it shows the contractor total and suggests 0 (I-8). The check also shows when a draft bill is edited (M-8), and the preview is not refetched after save (M-9). | bf422a6, 054ca55, c1629f0, 4fbeba3 |
| 9 · Direct labour | A posted wage sheet is paid in one voucher, with advance set-off (4.5, migration 0054). The attendance draft survives the app closing, for 48 hours (4.6). Pay pays only what is still owed and sets an advance off once (I-5, I-6, migration 0055). Wage vouchers no longer deadlock with ordinary payments (N-1). The owner confirms the earlier payments of an older sheet once, then the accountant pays (N-2, migration 0057). | 2b8fbb1, a1d88a3, 141544b, cc9007f, bea9986 |
| 10 · Site reporting | The daily report starts with the day's issues split by contractor (4.1) and can start from the last submitted report (4.7). A weekly progress update for the client, to send on WhatsApp (4.8). Site photos are shrunk, and recovery messages are said once (4.9). | 6a5c3f5, e78955a, 97ba1e0, 8d0e97f, d98c834, dd5e943 |
| 11 · Quality and handover | A project can require a passed inspection before chosen stages are marked done or billed. This is off by default (1.3, migration 0040). Overdue snags and failed inspections not re-inspected escalate (1.4). Each recovery message is said once on the quality screens (1.1). | 4cc33e2, 47dabc7, f9c9f24 |
| 12 · Documents and escalation | Sites with no daily report by 7 pm and client demands past due escalate (1.5, migration 0041). "Send today's summary on WhatsApp" opens wa.me with a plain summary that has no money for supervisors (1.6). Phone photos are shrunk to 1,600 px before upload (1.2). | 47dabc7, 82ad18e, 45cdd8e |
| 13 · Analytics | Committed cost, expected cost, contract value and expected margin per project (1.7). Design 7, Site day (1.8, below). A supervisor sees only their own sites (ab069f1). The Site day "Attendance" button opens the right site and day (4.10). A past date counts the blockers open on that day (M-10), and a capped list says "Showing first 50" (N-5). | 2f5b427, e537f0b, d94617e, ab069f1, 95a5e05, 091ab93, 5a4ea98 |

Screenshots of the group walks were added in 6de7715, cde944f, 9d1b158 and c7eff2b, and those of the review fixes in 74f15e4.

## Site day dashboard (design 7)

[Design 7, "Site day"](../research/dashboards/pass-07.md#proposed-design-7-site-day) first answers one question: did each active site report today, who was there, and what stopped work? It shows no money. For each site the user may see, it shows the report state, direct labour from attendance (present, half day, absent, outside the boundary), contractor labour from the submitted report, open blockers, material checks and the last seven days. Owners and managers also get the reports awaiting review. One read, `GET /api/dashboard/site-day?date=`, runs in one repeatable-read transaction so the counters and rows agree (e537f0b). A supervisor gets only their own sites and no review list (ab069f1). Each site is a card, and on a phone the three lists start collapsed. Migration 0042 was reserved for it and is unused, because the research needed no table.

![Site day at 1440 px](pass-07/group-1/site-day-1440.png)

More: [phone](pass-07/group-1/site-day-390.png), [past date](pass-07/group-1/site-day-past-date-1440.png), [row expanded](pass-07/group-1/site-day-row-expanded-1440.png), [supervisor](pass-07/group-1/site-day-supervisor-390.png), [Settings card](pass-07/group-1/settings-site-day-card-1440.png) and [Attendance link](pass-07/group-4/09b-site-day-attendance-link-390.png).

## Owner rulings

The plan asked three questions. Pass 7 built the recommended answer to each.

1. **Alerts outside the app:** a WhatsApp summary button, and no email. Nothing is sent automatically and no number is stored ([screenshot](pass-07/group-1/escalations-whatsapp-1440.png)).
2. **Inspection before billing:** the stages are off by default, and the owner ticks them per project. Suggested first ticks are the plinth beam, each roof slab and waterproofing ([screenshot](pass-07/group-1/quality-stages-1440.png)).
3. **Thin margins:** the margin is shown on approval and does not block it. Decide on a floor after a month of real quotations ([screenshot](pass-07/group-2/quotation-margin-approval-1440.png)).

## CA to confirm

These are shown in the app as "CA to confirm". They should be checked before any return is filed from the system.

- **194J and 194I rates** on purchase bills: 194J professional fees 10%, 194J technical services 2%, 194I machinery or equipment hire 2%, 194I land or building rent 10% (3.3).
- **TDS on debit notes:** the bill's TDS is not changed by a debit note. The screen says "TDS on the original bill is unchanged. CA to confirm." (3.5).
- **194-IC** at 10% on money paid to landowners under a joint development agreement, on the landowner statement (2.8).
- **Section 43B(h):** the small supplier list covers micro and small suppliers only. Medium suppliers are shown but not listed (3.6).

## Review and fixes

The [independent review](../../.superpowers/review-pass-07.md) covered ea0350e..c7eff2b. It found 9 Important and 12 Minor findings and confirmed most of them with a test on a scratch database.

| Finding | Fix | Commit |
| --- | --- | --- |
| I-1 Supervisors got a pending PO change's rates in the order list | The list sends only `hasPendingAmendment` to supervisors | aa1ddac |
| I-2 A rate change after receipt left 2170 open | `PO_RATE_RECEIVED` once a line has received goods, checked again at approval | aa1ddac |
| I-3 A change could bring the quantity below what is billed | Floor at `max(received, billed)`, in the API and the dialog | aa1ddac, d8bd5a4 |
| I-4 The approver could approve a different change from the one they saw | Each change has an id, and the decision must name it (`PO_AMENDMENT_CHANGED`) | aa1ddac |
| I-5 Pay paid a wage sheet again that ordinary vouchers had paid | Pay is capped per labourer at what is still owed on 2120 (see [below](#wage-sheets-paid-before-pass-7)) | 141544b |
| I-6 The same advance was set off on two waiting vouchers | Set-off is reduced by waiting vouchers, and a guard re-checks at submit and approval | 141544b |
| I-7 The GST summary ignored debit-note tax | Debit-note GST is taken off input by note date, ITC-eligible lines only | d24a737 |
| I-8 The material check counted the contractor's other orders against one order's norm | With more than one order on the item, show the contractor total and suggest 0 | 4fbeba3 |
| I-9 Supervisors had to type the hire rate, and nobody could correct a hire | Rate optional for supervisors; office edit with reason and audit; undo off-hire | b7e95ce |

The Minor findings M-1 to M-10 and M-12 were fixed in d24a737 (M-1 to M-3), 3cdf9d7 (M-4, M-6), aa1ddac (M-5, M-7), 4fbeba3 (M-8, M-9), 091ab93 (M-10) and 6f6189a (M-12). M-11 was accepted and is carried as a known gap.

![A PO change waiting for review](pass-07/fixes/po-change-review-1440.png)

More: [change dialog](pass-07/fixes/po-change-dialog-1440.png), [quantity floor](pass-07/fixes/po-change-floor-1440.png), [in Approvals](pass-07/fixes/approvals-po-change-1440.png), [approved](pass-07/fixes/po-change-approved-1440.png), [GST summary less debit notes](pass-07/fixes/gst-summary-debit-notes-1440.png), [material check across two orders](pass-07/fixes/ra-material-check-two-orders-1440.png), [the check on an edited draft](pass-07/fixes/ra-draft-edit-material-check-1440.png), [supervisor hire without a rate](pass-07/fixes/hire-supervisor-form-390.png), [rate to enter](pass-07/fixes/hire-rate-to-enter-1440.png), [office correction](pass-07/fixes/hire-correct-dialog-1440.png) and [corrected](pass-07/fixes/hire-corrected-1440.png).

### Re-review

A scoped re-review of c7eff2b..74f15e4 closed every finding (I-8 as a mitigation) and said the release was ready to deploy. It ran 1,592 API and 1,263 web tests, applied 0000–0039 then 0040–0056 to a scratch database, and ran the pre-check on both. It raised four new Minor items and some cosmetic points. They are fixed in this pass, each from a failing test.

| Item | Problem | Fix | Commit |
| --- | --- | --- | --- |
| N-1 | A wage voucher's approval locked the labourer `FOR UPDATE`, which blocks the foreign-key check of a journal line for that labourer. A wage approval (labourer, then PV series) and an ordinary payment to the same labourer (PV series, then journal line) deadlocked, and Postgres killed one with a 500. | The lock is `FOR NO KEY UPDATE`. Pay and the guards still take turns, but foreign-key checks pass. The new test holds the PV series, queues both approvals in the deadlocking order and releases it. It failed with 500 before and both post now. | cc9007f |
| N-2 | With `approval.owner_self_approve` off, an older wage sheet could not be paid through Pay: only the owner could make the voucher, and then could not approve it. | See [below](#wage-sheets-paid-before-pass-7). | bea9986 |
| N-3 | When a month's debit-note tax at a head was more than its input, the negative credit was skipped in the set-off and carried forward as a negative amount. | The shortfall is added to that head's payable and the credit is taken as 0. Liability CGST 1,000 with debit-note CGST −360 gives payable 1,360 and carry forward 0. A reversed SGST can still be covered by IGST credit, in the Rule 88A order. | b3c9563 |
| N-4 | A PO change proposed before the I-4 fix had no id, so it could be neither approved nor rejected and blocked new changes. Production is at 0039 and has none. | Migration 0057 gives each such change a random id. Only changes without one are touched, so running it twice changes nothing. | fef0450 |
| Cosmetic | A PO change on the dashboard showed "Approved". | It shows "Change waiting" and "Purchase order change". | b7f1706 |
| Cosmetic | The approvals totals added the PO's whole new total. | The inbox sends `changePaise`, and the totals on the classic dashboard, Procurement control and the Approvals page add only what the change adds. A change that lowers an order adds nothing. | b7f1706 |
| Cosmetic | Site day cut its lists at 50 (the reports to review silently). | Both lists say "Showing first 50 of N, oldest first". | 5a4ea98 |
| Cosmetic | The Pay dialog counted waiting vouchers as "Paid already". | `/payable` returns `paidPaise` (posted) and `waitingPaise` per line, and the dialog shows "Paid already" and "Waiting for approval" apart. | bea9986 |

The pre-check also shows the self-approval setting now (4f0bc95).

## Wage sheets paid before Pass 7

**I-5 rule.** Before Pass 7 a posted wage sheet was paid with ordinary payment vouchers that were not linked to it. Migration 0055 marks every sheet not cancelled as paid the old way (`legacy_payment`). On any sheet, Pay pays each labourer the sheet's wage, but never more than is still owed on 2120: posted wages, less posted payments (kharchi and hand payments), less what other waiting vouchers already pay. When nothing is owed, Pay refuses with "Nothing is left to pay on this wage sheet" and the sheet shows "Paid by earlier vouchers". The voucher guard checks again at submit, counting other submitted and verified vouchers, and at approval, counting posted entries only. The cap works on the labourer's balance across all sheets, so it never pays twice. It can attribute a payment to the wrong week, which shows "Paid by earlier vouchers" on the other sheet.

**N-2 owner confirmation.** On an older sheet the owner now uses **Confirm earlier payments checked**, once. Only the owner can take this action (403 for others), and only on a posted older sheet (409 `NOT_LEGACY_WAGE_SHEET`). The dialog lists the payment vouchers to the sheet's labourers since its first day. Confirming records who and when on the sheet (`earlier_payments_confirmed_by` and `_at`, migration 0057). It writes an audit row, `confirm_earlier_payments`, listing those vouchers. The sheet then shows "Earlier payments checked: name, date". A second press changes nothing. After that the accountant, as the normal maker, presses Pay, and the owner approves the voucher as checker. With self-approval on, the owner may still confirm, pay and approve alone. Until the owner confirms, Pay refuses with 409 `WAGES_OWNER_CONFIRM` for everyone. The 2120 cap is unchanged. Tests: `apps/api/src/labour/wagePaymentBalance.test.ts` and `apps/web/src/routes/labour/WagePayment.test.tsx`.

The screenshots [accountant](pass-07/fixes/wage-pay-legacy-accountant-1440.png) and [owner](pass-07/fixes/wage-pay-legacy-owner-390.png) show the Pay dialog from 74f15e4, before the N-2 change, when the owner ticked a box inside Pay. No screenshot was taken of the new confirm dialog. The Group 4 walk shows the wage sheet [Pay dialog](pass-07/group-4/07-pay-wage-sheet-dialog-1440.png) and the [paid sheet](pass-07/group-4/07d-wage-sheet-paid-1440.png).

## Screenshots

All screenshots are of synthetic data in the running app, at 1440 px (desktop) and 390 px (phone).

- [Group 1](pass-07/group-1/): Site day, stages that need a pass, the WhatsApp summary and the cost outlook.
- [Group 2](pass-07/group-2/): margin on approval, follow-up after send, what changed, booking after withdrawal, receipt TDS, demand reason, landowner units and statement.
- [Group 3](pass-07/group-3/): supplier with Udyam, duplicate GSTIN warning, PO change and print, delivery, bill with 194J, debit note, payment, TDS register, small supplier dues, profit and loss, and balance sheet.
- [Group 4](pass-07/group-4/): the supervisor walk at 390 px (issue to a contractor, report from the last one, attendance draft kept, hire and off-hire), and the office at 1440 px (variation, material check, wage sheet paid in one voucher, client update).
- [Fixes](pass-07/fixes/): the review fixes listed above.

| | |
| --- | --- |
| ![Cost outlook](pass-07/group-1/analytics-cost-outlook-1440.png) | ![Debit note](pass-07/group-3/debit-note-1440.png) |
| ![Profit and loss](pass-07/group-3/profit-loss-1440.png) | ![Report started from the last one](pass-07/group-4/02b-dpr-started-from-last-report-390.png) |
| ![Landowner statement](pass-07/group-2/jv-landowner-statement-1440.png) | ![Variation approved](pass-07/group-4/05d-variation-approved-1440.png) |

## Migrations 0040 to 0057

Production is at 0039, so all of these run in one deploy. Drizzle runs every pending migration in one transaction. A failure rolls back the whole batch. Run it with the API stopped, as the runbook says. 0042 was reserved for design 7 and is unused.

| Migration | What it does | Existing rows |
| --- | --- | --- |
| 0040 `qa_billing_stages` | Stages that need a passed inspection | New table, empty |
| 0041 `pass07_escalation_rules` | One rule per new escalation source | Inserts only where no rule exists |
| 0043 `withdrawal_undo_repair` | Repairs bookings left executed after the last copy was withdrawn | Expect 0 rows (pre-check 3) |
| 0044 `quote_cost_rate` | Our cost per sq ft on rate card and quotation tiers | Nullable |
| 0045 `receipt_tds` | Client TDS on booking receipts, with CHECK `tds_paise < amount_paise` | Default 0; needs every receipt > 0 (pre-check 1) |
| 0046 `unit_landowner_share` | Units kept for landowners | Default `sale` |
| 0047 `tds_sections` | 194J and 194I sections and rates | Keeps the owner's rates (pre-check 2, 4) |
| 0048 `po_amendments` | Pending change on the order, append-only amendments | Nullable, new table |
| 0049 `debit_notes` | Supplier debit notes, DN series | New tables |
| 0050 `party_msme` | MSME type and Udyam number | Nullable |
| 0051 `stock_issue_contractor` | Contractor on an issue | Nullable |
| 0052 `equipment_hires` | Hired equipment | New table |
| 0053 `work_order_variations` | Work order variations | New tables |
| 0054 `wage_sheet_payment` | `payment_voucher_id` on wage sheets | Nullable |
| 0055 `wage_sheet_legacy_payment` | Marks sheets paid the old way | Every sheet not cancelled (pre-check 5) |
| 0056 `equipment_hire_rate_optional` | Hire rate optional | No hires exist yet (pre-check 6) |
| 0057 `pass7_rereview_fixes` | N-4 id backfill for waiting PO changes; N-2 confirmation columns | No-op backfill on production; new nullable columns. Idempotent (`IF NOT EXISTS`) |

Migrations that change existing rows have their own tests: 0041 (`alerts/siteAndMoneySources.test.ts`), 0043 (`sales/withdrawalRepairMigration.test.ts`) and 0057 (`procurement/poAmendment.test.ts`, which runs it twice). In this pass 0000–0039 were applied with psql to a scratch database, then the pre-check, then 0040–0057, then 0057 again, then the pre-check again. All ran cleanly.

## Before deploying: run the pre-check

[`pass-07/precheck.sql`](pass-07/precheck.sql) is read-only. It opens a read-only transaction, contains only SELECT and psql meta-commands, and ends in `ROLLBACK`. Run it on the server before pulling the new images:

```sh
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < ../docs/reviews/pass-07/precheck.sql > precheck-$(date +%F).txt
```

It lists:

1. Booking receipts with amount ≤ 0 (expect 0, or 0045 fails).
2. Purchase bills with a TDS section that 0047's check refuses (expect 0).
3. Bookings that 0043 moves back to waiting (expect 0).
4. The current TDS rates, which 0047 keeps.
5. Wage sheets: by status (5a), linked to a voucher (5b), each posted sheet with what is still owed and earlier payments (5c), and totals (5d). 5c and 5d cap per sheet and do not share a labourer's balance across sheets, so with shared labourers they overstate what is owed. They are for information.
6. Equipment hires (none before the deploy).
7. Row counts of the tables the migrations alter.
8. `select value from settings where key='approval.owner_self_approve'`, for the N-2 record.
9. Waiting PO changes without an id (the column is missing before the deploy).

If a section returns unexpected rows, give them to the owner and accountant before the deploy.

## Verification

All runs were local, on throwaway databases with fictional records.

- `pnpm typecheck`: 3 successful. `pnpm build`: 2 successful.
- `pnpm -r test` with `TEST_DATABASE_URL=…/test_p7fin`:
  - shared: "Test Files 25 passed (25) / Tests 396 passed (396)"
  - web: "Test Files 110 passed (110) / Tests 1267 passed (1267)"
  - API: "Test Files 166 passed (166) / Tests 1598 passed (1598)"
  - 3,261 tests in all. Against the re-review's run, that is 6 more API tests (N-1, N-2 three, N-3, N-4) and 4 more web tests (paying an older sheet after the owner confirms, the dashboard badge and totals, and the review list cap).
- Playwright in Chromium against a production build (`vite preview`) and the API on a fresh database, at c7eff2b: **116 of 119 passed**. Each of the 3 failures was re-run, failed the same way and was explained:
  - `smoke.spec.ts` and `input-period.spec.ts` used the fixed PAN ABCDE1234F, which `finance.spec.ts` had already given a party. The new duplicate warning (3.7) stopped them, as intended. Both passed on a fresh database. The specs now make a PAN per run (dd37c45).
  - `lead-order-review.spec.ts` › precache limit expects `cache-control: immutable`, which Caddy sets (`deploy/Caddyfile`) and `vite preview` does not. It is environment-only, and passed through a local proxy that added the header.
- After the review fixes, 24 specs (53 tests) covering procurement, finance, labour, contracts and site reporting were run again: **52 of 53 passed**. The one failure is the same environment-only `lead-order-review` header check. Browser specs were not run again after N-1 to N-4 and the cosmetics. Those are covered by the API and web tests above.

## Known gaps

- **M-11:** `GET /api/equipment-hires/suppliers` gives supervisors every active vendor's name for the hire form. No money is shown. Accepted in the review.
- **I-8 workaround:** when a contractor holds more than one order with a norm on the same item, the running bill shows the contractor total and suggests no deduction. It does not split issues per order. Closed orders are still counted.
- **Wage Pay attribution:** the 2120 cap works on the labourer's balance, so a hand voucher meant for one week can show as "Paid by earlier vouchers" on another week's sheet. A stale draft voucher counts as waiting. If it is discarded after Pay made a reduced voucher, the rest stays open on 2120 and is paid with an ordinary voucher.
- **N-3 display:** a negative input credit is folded into that head's payable. It is not shown as its own "ITC reversal" line.
- GSTR-2B matching of supplier credit notes against debit notes.
- Partner year-end entries (interest on capital and remuneration within the section 40(b) limits), due before 31 March 2027.
- An offline queue for site forms (Android-app scope).
- The 28 timing-based lock tests and the operator checks noted in Pass 6 are unchanged.
- The supervisor flows were walked in a browser at 390 × 844 px, not on a real phone. The plan asked for a person to walk attendance draft restore, issue to a contractor, report prefill, start from the last report and photo upload on mobile data on a real phone.
- No screenshot of the N-2 confirm dialog or the split Pay dialog columns.

## Release status

Built and pushed to `release-1`, not deployed. Production still serves Pass 6 (ea0350e, migrations to 0039). Deploying needs the owner's approval, a backup and the pre-check above. Main remains unmerged.
