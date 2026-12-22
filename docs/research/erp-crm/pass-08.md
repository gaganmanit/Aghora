# Pass 8 · Finishing the flows a small builder uses every week

Research done on 22 December 2026 on branch `pass-08` at 2f93430. That commit is Pass 7 on `release-1`, built and waiting for the owner's deploy approval. Production still runs Pass 6 (ea0350e).

Pass 7 added several flows that stop one step short of the end. A supervisor can see an indent is late, but nobody is told. A posted bill cannot be paid from its own page. The reorder level is stored on every item and never read. A work-order milestone keeps a due date that nothing checks. Pass 8 therefore favours **finishing and joining what exists** over new machinery, as the 14 Dec code check asked.

How each gap was chosen:
- Every gap was confirmed in the code on `pass-08`. Its location is given.
- Product examples come from the vendors' own help pages. Indian law comes from the GST portal, CBIC, India Code or the regulator.
- Two sources are secondary: a reproduction of a Haryana RERA order (for the wording of the 70% rule) and an ITAT Online summary of the Budget 2024 limits for partners. Each is marked where it is used, with its limitation.
- Some pages would not load, because the Income Tax Department's site blocks automated readers. This file says so wherever that happened, and leaves those figures for the CA to confirm.
- Tax rates, sections and treatments remain "CA to confirm", following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10.
- Nothing here repeats a Pass 7 item. The Pass 7 known gaps that matter are taken up: GSTR-2B credit notes (A1), the I-8 material check (S1 and C1), closed orders counted in that check (C1), and the N-3 display (A3).

The [implementation checklist](../../superpowers/plans/2026-12-23-pass-08.md) turns each gap into a test-first item. Research for dashboard "design 8" is a separate file, [dashboards/pass-08.md](../dashboards/pass-08.md), which another agent is writing.

**A legal change that affects every tax label.** The Income-tax Act, 2025 replaced the 1961 Act on 1 April 2026. "All TDS provisions now fall under Section 393, replacing the earlier 194-series structure" ([Zoho Books academy, Income Tax Act 2025 TDS and TCS changes](https://www.zoho.com/in/books/academy/taxes-and-compliance/income-tax-act-tds-tcs-updates-india.html)). The same page says "TDS rates remain unchanged based on the available information", but it does not map the old sections to new codes. Aghora still labels TDS "194C", "194J" and so on (`packages/shared/src/schemas/bills.ts`, `reports/tdsRegister.ts`). Pass 8 adds no new section labels. Mapping to the new codes is the first CA-to-confirm point in the plan.

---

## M1 Quotation

### Q1. Extra work for a turnkey client after the agreement has no price, approval or bill

- **Source:** [Buildertrend change order overview](https://buildertrend.com/help-article/change-order-overview/). Clients "can approve it directly from their email". With "Invoice upon client approval", "Buildertrend automatically creates and sends an invoice for the Change Order amount after the client approves."
- **Evidence:** after a booking is signed, its value is `bookings.agreement_value_paise` (`apps/api/src/db/schema/sales.ts:368`). Its payment plan is `booking_stages` rows. Each row is a share of that value (`bps`, with the check `bps > 0 and bps <= 10000`, `schema/sales.ts:409`). `sales/bookings.ts` has no route to add priced work to a booking. A search for `extra`, `variation` and `change order` in `sales/bookings.ts` and `sales/agreements.ts` finds only the quotation's own extras (`agreements.ts:32`). On the contractor side, Pass 7 added work-order variations. The client side has nothing like them.
- **Limitation:** Buildertrend's client portal lets the client approve. Aghora has no client login (design phase 6). Under the owner's ruling, messages go out only through a WhatsApp share button. So the client's agreement is recorded by the office as a note with a screenshot. It is not signed in the app.
- **Gap:** clients ask for extras all the time, for example a puja room, a higher parapet, or vitrified tiles instead of ceramic. Today the price is agreed on WhatsApp and billed through a hand-made invoice, or not billed at all. The project's contract value and expected margin (Pass 7, 1.7) leave it out.
- **Proposed workflow:** the booking page gains **Client extras**. The office adds an extra with a description and an amount before GST. **Send to client on WhatsApp** opens `wa.me` with the client's number and a plain text that asks for a yes. The owner or a manager then marks it **Client agreed**, with a note and an optional screenshot. An agreed extra gets **Raise demand**, which makes a tax invoice at the booking's GST rate through the same code as a stage demand. Agreed extras are added to the project's contract value in analytics.
- **Acceptance test:** an extra of ₹85,000 at 18% GST, once agreed, raises an invoice of ₹1,00,300 (₹85,000 + ₹7,650 CGST + ₹7,650 SGST). The booking shows "Extras agreed ₹85,000". An extra not yet agreed returns 409 `EXTRA_NOT_AGREED` on demand. Analytics contract value rises by ₹85,000.

### Q2. A lost lead or declined quotation records only free text, so nobody can see why sales are lost

- **Source:** [HubSpot default deal properties](https://knowledge.hubspot.com/properties/hubspots-default-deal-properties). "Closed lost reason" is "the reason the deal was lost", with options the account can set.
- **Evidence:** a lead moving to lost needs `reason: text(300)` (`packages/shared/src/schemas/sales.ts:95-98`), which is stored in `leads.lost_reason` (`sales/leads.ts:382`). A declined quotation stores `quoteDeclineSchema = { reason: text(500) }` (`schemas/sales.ts:208`). The sales summary counts won and lost leads (`sales/summary.ts:60`) but cannot group them by reason.
- **Limitation:** HubSpot reports on the property. Aghora needs one short count, not a report builder.
- **Gap:** after a month of quoting, the owner cannot answer "do we lose on price or on trust?" The answer also feeds the margin-floor decision carried from Pass 7.
- **Proposed workflow:** losing a lead or declining a quotation asks for one reason from a short list: price, chose another builder, budget or loan not ready, postponed, location or plot issue, no response, or other. The free-text note stays. The follow-up page shows "Why we lost, last 90 days" with a count per reason. Older rows show "Not given".
- **Acceptance test:** two leads lost on price and one on "no response" in the last 90 days give `{price: 2, no_response: 1}`. A lead lost 100 days ago is not counted. Losing a lead without a reason code returns 422.

---

## M2 Sales and bookings

### B1. The client gets no receipt for a payment

- **Source:** Zoho Books, [print a payment receipt](https://www.zoho.com/ke/books/kb/payments/print-payment.html): "Open the concerned payment and click on the icon … in order to print it out." [TallyPrime payments and receipts](https://help.tallysolutions.com/tally-prime/accounting/payments-and-receipts-tally/) records the instrument on bank lines: "In the **Inst No.** field enter the cheque number" (or, for e-fund transfers, "the transaction reference number").
- **Evidence:** booking receipts (`schema/sales.ts:415-448`) record kind, amount and TDS. Neither they nor `vouchers` (`schema/vouchers.ts:22-48`) hold a cheque or UTR number. The web app has no receipt print. A search for "receipt" print routes and `/receipts/` under `apps/web/src/routes` finds none. `BookingPrintPage.tsx` is the booking form or allotment letter, which lists receipts in a table.
- **Limitation:** Zoho prints from the payment record. Aghora also has to show the client's TDS (Pass 7, 2.6), because the client's 26QB or 194C credit must match.
- **Gap:** every client payment needs a receipt the same day, with the cheque or UTR number. Today the office types one in a word processor.
- **Proposed workflow:** each posted receipt on the booking page gets **Receipt**. This opens an A4 page with the RV number, date, client, booking, amount in figures and words, mode and reference, "TDS deducted by you ₹x under 194-IA (CA to confirm label)" when present, and the stage it was received against. **Send on WhatsApp** opens `wa.me/91{client mobile}` with a short text. The reference comes from the voucher's new instrument field (A4).
- **Acceptance test:** a ₹5,00,000 receipt by UTR `SBIN526351234567` with ₹5,000 TDS prints "Five lakh rupees only", the UTR and "TDS deducted ₹5,000". A receipt whose voucher is not posted returns 409 `RECEIPT_NOT_POSTED`. A draft is never printed as a receipt.

### B2. The client cannot be sent a statement or reminded of an overdue demand

- **Source:** Zoho Books, [customer and vendor statements](https://www.zoho.com/us/books/help/contacts/other-actions.html). "You can view your customer or vendor statement based on all the transactions that you have recorded". It can be downloaded as a PDF, printed or emailed, with an option to "Attach unpaid invoices list". [WhatsApp click to chat](https://whatsapp.com/faq/en/general/26000030) opens a chat from `https://wa.me/<number>?text=…`.
- **Evidence:** Pass 7 added the `demand_overdue` escalation for the office (`apps/api/src/alerts/siteAndMoneySources.ts`). Nothing reaches the client. `ReceivablesPage.tsx` lists ageing by client (`sales/receivables.ts:33`) with no statement or reminder. There is no `wa.me` link in `apps/web/src/routes/sales`. The only ones are in `site/ProgressUpdatePage.tsx` and `escalations/EscalationsPage.tsx`.
- **Limitation:** Zoho emails statements. By the owner's ruling, Aghora only offers a WhatsApp share button.
- **Gap:** a stage demand unpaid for two weeks needs a polite reminder with the figures. The office works them out from the ledger and types them on a phone.
- **Proposed workflow:** the booking page and each Receivables row gain **Statement** and **Remind on WhatsApp**. The statement covers the client's demands, receipts, TDS and running balance for the project, with the next stage due. It reads the party statement that M6 V2 builds, filtered to client ledgers. The reminder text is "Dear {client}, stage {name} of ₹{amount} was due on {date}. Balance due today ₹{balance}. – Aghora Buildcon". It contains no other client's data.
- **Acceptance test:** demands of ₹10,00,000 and ₹5,00,000 with ₹12,00,000 received give a balance of ₹3,00,000. The reminder text contains "₹3,00,000" and the overdue stage's name. With no client mobile number, the link is `https://wa.me/?text=`.

---

## M3 JV land

### J1. Development projects do not track the RERA 70% account

- **Source:** Real Estate (Regulation and Development) Act 2016, section 4(2)(l)(D), as set out in a [Haryana RERA direction on compliance with section 4(2)(l)(D)](https://www.haryanarera.gov.in/regulations/Directions_regarding_Compliance_of_Section_4_2_l_D.pdf). "seventy percent of the amounts realized for the real estate project from the allottees" is deposited in a separate scheduled-bank account. Money is "withdrawn by the promoter after it is certified by an engineer, an architect and a chartered Accountant in practice".
- **Evidence:** `projects` (`schema/masters.ts:85-100`) has no RERA number or designated account. A search for `rera` finds only the channel partner's `reraNo` (`sales/partners.ts:39`) and a DMS folder example (`schema/dms.ts:15`). Receipts post to whatever cash or bank ledger the user picks (`sales/bookings.ts:564`).
- **Limitation:** the source is a Haryana regulator's paraphrase of the central Act. MP RERA applies the same section, but its own procedure and forms were not read. Withdrawal certificates stay outside the system and are filed in the DMS. **CA to confirm** whether TDS and GST collected count in "amounts realised".
- **Gap:** the first development project must keep 70% of collections in the designated account. A shortfall breaks the registration, and today nobody can see it until the CA's certificate.
- **Proposed workflow:** a development project has **RERA number** and **RERA account** (a bank ledger under 1120). The project and its JV page show "RERA account: collections ₹X, 70% to hold ₹Y, paid in ₹Z, taken out ₹W, short ₹S". "Paid in" means receipts debited to that account plus contra transfers into it. "Taken out" means its credits. On a development project, a receipt posted to another account gets a one-line notice: "70% of this belongs in the RERA account."
- **Acceptance test:** collections of ₹1,00,00,000 require ₹70,00,000. Receipts of ₹40,00,000 into the RERA account plus a ₹20,00,000 contra give ₹60,00,000 paid in and a shortfall of ₹10,00,000. A turnkey project returns 404 `NOT_A_DEVELOPMENT_PROJECT` for this view.

### J2. A land payment falling due to the landowners reaches nobody

- **Source:** the same escalation design used in Pass 7. For external practice, [Procore punch list notifications](https://support.procore.com/products/online/user-guide/project-level/punch-list/tutorials/notify-assignees-of-punch-list-items) send assignees "daily notifications of overdue items". This is a pattern for due items, not a JV-specific feature.
- **Evidence:** `jv_tranches.due_date` (`schema/jv.ts:77`) is shown as `nextDue` on the JV list (`jv/routes.ts:210`). `trancheState` marks a tranche overdue (`jv/routes.ts:127`). No escalation source is registered for it. The registered sources are `approval_pending`, `document_expiry`, `gst_mismatch`, `bank_unreconciled`, `snag_overdue`, `qa_failure_open`, `dpr_missing` and `demand_overdue`.
- **Limitation:** some tranches depend on JV approvals (`requires`). A tranche blocked by an unsigned approval is listed as "Waiting for approval", not "Due".
- **Gap:** a land advance paid late can cost the deal, or the landowner's goodwill, and the owner hears of it from the landowner.
- **Proposed workflow:** a new source "Land payment due" opens a ticket 7 days before a tranche's due date if it is not fully paid. It goes to the accountant first, then the owner. It carries no project, so supervisors never see it. Paying the tranche resolves the ticket.
- **Acceptance test:** a ₹5,00,000 tranche due 2027-01-05 and unpaid opens a ticket when evaluated on 2026-12-29. Paying it in full resolves the ticket. A supervisor's ticket list is empty.

**Considered and deferred:** paying the landowners' share straight from the Pass 7 statement. The ledger to debit (land cost, revenue share or advance adjustment) and the 194-IC TDS under the new Act both need the CA first.

---

## M4 Accounts and tax

### A1. GSTR-2B credit notes are skipped, so supplier debit notes are never matched (Pass 7 known gap)

- **Source:** [GST portal, FAQs on viewing Form GSTR-2B](https://tutorial.gst.gov.in/userguide/returns/FAQ_gstr2b.htm). Credit notes appear in Table 3 Part B and Table 4 Part B. Credit in both "shall be reversed under Table 4(A)(5) of FORM GSTR-3B". The listed types include "B2B – Credit Notes" and "B2B – Credit Notes (Amendment)".
- **Evidence:** the parser reconciles "only B2B invoices … other sections are counted and reported as skipped" (`packages/shared/src/gstr2b.ts:14-15`, `:164-172`). `gstr2b_imports.skipped` holds only the counts (`schema/gst.ts:22`). Debit notes (`schema/bills.ts:199-227`) do not record the supplier's credit-note number or date, so there is nothing to match on.
- **Limitation:** the FAQ does not list the JSON field names of a credit-note record. The GSTR-2B layout comment in `gstr2b.ts:6-10` names the section `cdnr`. Its exact keys (note number, type, date) must be checked against a real downloaded file before the parser is written. The plan says so.
- **Gap:** when a supplier issues a credit note for returned cement, GSTR-2B shows it. Aghora cannot say whether the matching debit note was booked. The other direction is a risk too: a debit note booked without the supplier's credit note means ITC is reversed in the books but not on the portal.
- **Proposed workflow:** a debit note gains **Supplier's credit note no.** and **date**, required before approval. They are optional on older notes. The GSTR-2B import reads `cdnr` credit notes into the same records table with `doc_type = 'credit_note'`. Reconciliation matches them to posted debit notes by GSTIN and normalised note number. Statuses are matched, amount differs, in 2B only, and in books only. They reuse the existing review and resolve flow.
- **Acceptance test:** a 2B credit note `CN/45` from 23ABCDE1234F1Z5 for tax ₹1,368, against a posted debit note with supplier note `CN-45` and tax ₹1,368, is `matched`. A ₹1,000 difference is `amount_mismatch`. A posted debit note with no 2B record is `missing_in_2b`.

### A2. No partner year-end entries: interest on capital, remuneration and profit share (Pass 7 known gap)

- **Source:** section 40(b) limits as summarised by [ITAT Online, Budget 2024 changes for LLPs and partnership firms](https://itatonline.org/digest/wp-content/uploads/2024/08/BUDGET-2024-CHANGES-FOR-LLP-AND-PARTNERSHIP-FIRMS.pdf) (a secondary source):
  - "On the first Rs.6,00,000 of book profit or loss": "Rs.3,00,000 or 90% of the book profit, whichever is higher". "On the remaining balance of book-profit": "60% of the book-profit".
  - The limit "applies to the total salary of all partners".
  - It also describes section 194T: TDS at 10% on partner payments above ₹20,000 a year, "Effective from 1st April 2025".
  - The Income Tax Department's [section 40 page](https://www.incometaxindia.gov.in/w/section-40-48) confirms two conditions. Interest to a partner is allowed up to "twelve per cent simple interest per annum", and only if the deed authorises it. Remuneration is allowed only to a working partner. The slab text on that page is an older version (₹1,50,000 in a loss year), so the slab amounts come from the ITAT Online summary.
- **Evidence:** the chart has 5950 "Interest on Partners' Capital" and 5960 "Partners' Remuneration" (`db/seed.ts:98-99`). Partners have `profit_share_bps` (`schema/masters.ts:53`) and capital and current ledgers (`masters/parties.ts:41-55`). Nothing computes or posts them. The balance sheet keeps "Profit this year (not yet shared)" and "Profit of earlier years" until "partner year-end entries move them to the partners" (`reports/financialStatements.ts:128-133`).
- **Limitation:** the 12% interest cap and the remuneration limit are 1961 Act sections. The 2025 Act carries them under new numbers. **CA to confirm** the section, the 194T treatment, and whether the deed's remuneration or the capped amount is booked.
- **Gap:** the firm's first year ends on 31 March 2027. The books cannot close for the partners without these entries, and the CA will ask for them.
- **Proposed workflow:** Reports gains **Partners' year-end** for a financial year. It shows:
  - profit before partner interest and remuneration;
  - interest at the deed rate (`partners.interest_bps`, at most 1,200) on each partner's capital, weighted by the days held;
  - book profit;
  - the 40(b) remuneration limit;
  - the deed's remuneration and the amount to book (the lower of the two);
  - each partner's share of what remains.

  The owner presses **Make the year-end journal**. This drafts one journal dated 31 March: Dr 5950 and 5960, Cr each partner's current account, then Dr 3300 "Profit transferred to partners", Cr each partner's current account by share. It goes through normal voucher approval. A second run for the same year is refused.
- **Acceptance test:** profit before partners of ₹11,20,000, two partners each with ₹5,00,000 capital all year at 12%, and a deed remuneration of ₹9,00,000 give:
  - interest of ₹1,20,000;
  - book profit of ₹10,00,000;
  - a limit of ₹7,80,000 (₹5,40,000 + 60% of ₹4,00,000), so ₹7,80,000 is booked;
  - a remainder of ₹2,20,000, which is ₹1,10,000 each at 50:50.

  After posting, the balance sheet shows no "Profit this year (not yet shared)".

### A3. Bills unpaid 180 days after the invoice keep their input credit

- **Source:** [CBIC, CGST Rule 37](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter5/rule37_v1.00.html). If the supplier is not paid within "one hundred and eighty days from the date of the issue of the invoice", the credit is reversed, in proportion to the unpaid amount, in "FORM GSTR-3B" for the period that follows, with interest under section 50. It may be re-availed once the supplier is paid.
- **Evidence:** the GST summary takes input from bill and RA-bill lines less debit notes (`reports/gst-summary.ts`). Nothing reads the bill's age against payment. `openBills` already allocates supplier balances first in, first out and returns what is open on each bill (`analytics/outstanding.ts:86-101`). A search for `180` finds only the supplier dashboard's delivery window (`dashboard/summary.ts:100`).
- **Limitation:** interest under section 50 is left to the CA. This item lists the reversal and re-availment amounts. It does not post them.
- **Gap:** builders often hold a supplier's last 10% until snags are fixed. Past day 180, the GSTR-3B the accountant files from Aghora's summary overstates ITC.
- **Proposed workflow:**
  - The GST summary gains a section **ITC to reverse: bills unpaid after 180 days**. It lists each bill whose day 180 falls in or before the month and that is still open, with the tax to reverse. The tax is the bill's ITC × (open ÷ bill total).
  - A second line, "ITC you may take back", lists bills reversed earlier and since paid.
  - The same section shows Pass 7's negative debit-note credit as its own "ITC reversed by debit notes" line. This closes the N-3 display gap.
  - A new escalation source "Bill near 180 days unpaid" opens a ticket 15 days before day 180. It carries no project.
- **Acceptance test:** a bill of 1 June 2026 for ₹1,18,000 (ITC ₹18,000), with ₹59,000 unpaid, reaches day 180 on 28 Nov 2026. The November summary lists ₹9,000 to reverse. After a payment of ₹59,000 on 10 Dec, the December summary lists ₹9,000 to take back. The escalation opens on 13 Nov.

### A4. Payments and receipts carry no cheque or UTR number

- **Source:** [TallyPrime payments and receipts](https://help.tallysolutions.com/tally-prime/accounting/payments-and-receipts-tally/). "set **Transaction Type** to **Cheque**", with "the cheque number" or "the transaction reference number" in **Inst No.** and an **Inst Date**.
- **Evidence:** `vouchers` has no instrument column (`schema/vouchers.ts:22-48`). Bank reconciliation looks for the statement's reference inside the entry's narration (`bank/reco.ts:232-238`, `refHit`). It only works if someone typed the number into the narration.
- **Limitation:** TallyPrime's page does not say how the number is used in reconciliation. Aghora uses it only as a stronger match hint.
- **Gap:** two same-day payments of the same amount cannot be told apart by auto-match. The client's receipt (B1) has no reference to print.
- **Proposed workflow:** payment, receipt and contra vouchers gain an optional **Cheque / UTR no.** (up to 40 characters). Auto-match counts an exact match of the normalised number as a reference hit. Booking receipts, bill payments (P1) and wage Pay pass it through.
- **Acceptance test:** two ₹50,000 payments on the same date, one with UTR `HDFC0000123`, are matched to the statement line with ref `HDFC0000123`. That line goes to the voucher with that UTR, even when the other entry's date is closer.

---

## M5 Procurement

### P1. A posted bill says nothing about payment and cannot be paid from its page

- **Source:** [Zoho Books bill payments](https://www.zoho.com/in/books/help/payments-made/vendor-payments.html). In Record Payment, "you can view the unpaid bills", enter amounts against each, or "Click Pay in Full to pay the entire bill."
- **Evidence:**
  - There is no pay route for purchase bills or RA bills. The only pay routes are `/api/wage-sheets/:id/pay`, `/api/jv/tranches/:id/pay` and `/api/commissions/:id/pay`.
  - `BillDetailPage.tsx`, `BillsPage.tsx` and `RaBillDetailPage.tsx` show no paid, unpaid or outstanding figure.
  - `openBills` (`analytics/outstanding.ts:86`) already knows what is open per bill. It is used only by analytics, the MSME list and the supplier dashboard, and it ignores RA bills.
- **Limitation:** Zoho allocates a payment to named bills. Aghora allocates by party balance, first in, first out (`outstanding.ts:31-36`). So a payment made from one bill's page settles the oldest open bill first. That bill may not be the one whose page was used. This is the same attribution note as Pass 7's wage Pay.
- **Gap:** each week the accountant pays from a supplier's WhatsApp reminder. He opens Vouchers, picks the party, and works out the amount from the ledger. A bill already paid can be paid again by mistake.
- **Proposed workflow:**
  - Bills and RA bills show **Unpaid**, **Part paid (₹x left)** or **Paid**.
  - **Pay** drafts a payment voucher for what is still open. That is the bill's open amount, capped at the party's open balance less payment vouchers to the party still waiting for approval. The project and the narration "Payment against {bill no}" are filled in, and the UTR can be entered.
  - A **Bills to pay** list shows open bills due in the next 7 days, and MSME bills first.
- **Acceptance test:** a ₹54,000 bill with ₹20,000 paid shows "Part paid (₹34,000 left)". Pay drafts ₹34,000. A second Pay while that voucher waits returns 409 `NOTHING_LEFT_TO_PAY`. Asking for ₹40,000 returns 422 `PAY_MORE_THAN_DUE`.

### P2. An approved indent not ordered by its required date reaches nobody

- **Source:** [ERPNext material request](https://docs.frappe.io/erpnext/user/manual/en/material-request). A submitted request is "Pending", then "Partially Ordered", then "Ordered". "Required By" is the date by which items must be available.
- **Evidence:** the indent page already works out lateness (`IndentDetailPage.tsx:72`, `late = requiredBy < today && orderStatus !== 'ordered'`) and the ordered quantity (`:100`). No escalation source uses it, and nobody is told.
- **Limitation:** ERPNext does not escalate either. The escalation reuses Aghora's own matrix.
- **Gap:** the site waits for steel that was never ordered, and the supervisor finds out when the crew stands idle.
- **Proposed workflow:** a new source "Indent not ordered by the required date". An approved indent with any line less than fully ordered and a required date on or before tomorrow (IST) opens a ticket for the purchaser (manager), then the owner. It carries the project, so the site's supervisor sees it. It shows no money. Ordering the full quantity or cancelling the indent resolves it.
- **Acceptance test:** an indent required on 2026-12-23 with 0 of 100 bags ordered opens a ticket when evaluated on 2026-12-22. A PO for 100 bags resolves it. A PO for 60 does not.

---

## M6 Vendors and items

### V1. The buyer cannot see what we last paid for an item

- **Source:** [ERPNext buying settings](https://docs.frappe.io/erpnext/buying-settings). "Disable last purchase rate … Stops ERPNext from suggesting the last purchase rate on a new buying document." So by default ERPNext suggests it.
- **Evidence:** `GET /api/items/:id` returns vendor rate cards and stock (`procurement/items.ts:135-160`), but no past order rates. `PoForm.tsx` and `ItemDetailPage.tsx` show no history. A search for "last" or "history" in those files finds nothing relevant.
- **Limitation:** ERPNext fills the rate in. Aghora's rate comes from the vendor's agreed rate (Pass 2). So the last rate is shown as a hint, not used as the price.
- **Gap:** steel and cement prices move weekly. A buyer agreeing a new rate on the phone has no figure to push back with.
- **Proposed workflow:** the item page gains **Last 10 orders**, with date, supplier, project, quantity and rate. Each PO line shows "Last paid ₹380 on 12 Dec (Sharma Traders)". If the new rate is more than 5% above that, it adds "5.3% above the last order". This is shown only and never blocks. Supervisors never receive it.
- **Acceptance test:** posted POs at ₹370 (1 Dec) and ₹380 (12 Dec) give a last rate of ₹380. A new line at ₹400 shows 5.3% above. A supervisor's `GET /api/items/:id/purchase-history` returns 403.

### V2. A supplier or contractor's page has no balance and no statement to confirm

- **Source:** Zoho Books, [customer and vendor statements](https://www.zoho.com/us/books/help/contacts/other-actions.html). "You can view your customer or vendor statement based on all the transactions that you have recorded". It covers a chosen period and can be printed or downloaded as a PDF.
- **Evidence:** `VendorDetailPage.tsx` has the visit and rate cards (`:248`, `:256`) but no balance or bills. `ContractorDetailPage.tsx` lists work orders and RA bills (`:189`, `:192`) without what is owed. The ledger report can filter one account by party (`reports/ledger.ts:30-36`). A supplier, though, spans 2110, 1140 and 2150, and the report has no print for the party.
- **Limitation:** this is a statement, not a confirmation workflow. The supplier's reply stays outside the system.
- **Gap:** suppliers send their ledger every month, or before Diwali, and ask for confirmation. Differences are found by comparing two printouts by hand.
- **Proposed workflow:** one party statement API returns the opening balance, then each posted entry on the party's control ledgers (date, document, debit, credit, running balance), then the open bills. It serves suppliers, contractors and clients (M2 B2). The supplier and contractor pages show "We owe ₹x" with **Statement**, which opens a print page with **Send on WhatsApp**.
- **Acceptance test:** an opening balance of ₹0, a bill of ₹54,000, a payment of ₹20,000 and a debit note of ₹8,968 give a closing balance of ₹25,032 owed. The rows have running balances of 54,000, 34,000 and 25,032. A supervisor gets 403.

---

## M7 Stock and assets

### S1. An issue to a contractor does not say which work order the material is for (Pass 7 I-8)

- **Source:** [Procore, read a budget](https://support.procore.com/products/online/user-guide/project-level/budget/tutorials/read-a-budget), already cited in Pass 7. It ties costs to commitments such as subcontracts. The material check needs the same tie at issue time.
- **Evidence:** Pass 7 added `stock_movements.contractor_id` (migration 0051) and `dpr_materials.contractor_id` (`schema/site.ts:174`), but not the work order. `materialCheck` therefore adds up a contractor's issues across all their orders. With more than one order it "suggests 0" (`contracts/materialCheck.ts:24-28`, `:85-98`). The issue form already checks that the contractor has an open order on the site (`procurement/stock.ts:71-78`).
- **Limitation:** older issues and report rows have no order, so they stay in an "Order not given" bucket for good.
- **Gap:** a contractor with brickwork and plaster orders on one site is common. The excess cement deduction, the reason the check exists, then cannot be used.
- **Proposed workflow:** when the chosen contractor has exactly one open issued order on the site, the issue form fills it in. With more than one, it asks "For which work order?" and the field is required. The daily report's prefill carries the order onto each material row, and the supervisor can correct it.
- **Acceptance test:** for a contractor with WO-1 and WO-2 open, an issue without `workOrderId` returns 422 `WORK_ORDER_REQUIRED`. With one open order, it is filled in automatically. An order belonging to another contractor returns 422 `WORK_ORDER_NOT_CONTRACTORS`. The report prefill shows two rows, one per order.

### S2. The reorder level is stored on every item and never read

- **Source:** [ERPNext auto creation of material request](https://docs.frappe.io/erpnext/auto-creation-of-material-request). "When the stock level goes below the re-order level, a Material Request is created automatically". The levels "are set warehouse-wise".
- **Evidence:** `items.reorder_level` (`schema/procurement.ts:44`) is seeded (cement 50, steel 200 and so on, `procurement/items.ts:60-94`), but no code outside the item save and the seed reads it.
- **Limitation:** Aghora has one level per item, not one per site. A per-site level is left for later, if the owner wants it. Indents are not created automatically, because the supervisor raises them.
- **Gap:** a site runs out of cement on a slab day because nobody looked at the balance.
- **Proposed workflow:** the stock page shows **Running low**. It lists each item whose site balance, plus open indent and PO quantity not yet received, is below its reorder level. Each row has **Raise indent**, which opens a new indent for that site and item. The supervisor sees it for their sites, with no money.
- **Acceptance test:** cement level 50, balance 30 and nothing on order: listed. With an approved indent for 40 not yet ordered: not listed (30 + 40 ≥ 50). An item with no level is never listed.

### S3. A hire bill cannot be checked against the expected hire charge

- **Source:** [Procore equipment entries](https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-equipment-entries), cited in Pass 7, record hours on site. Pass 7 built the expected charge from on-hire and off-hire dates.
- **Evidence:** `equipment_hires` has a rate, dates and the expected charge (`inventory/hires.ts:32-61`). It has no link to a purchase bill. A search for `hire` in `bills/` finds only a test. Hire bills post to 5400 with nothing to compare against.
- **Limitation:** linking is done after the bill is posted, from the hire. The bill form does not change, so the bills code is left alone.
- **Gap:** a JCB billed for 12 days when the site logged 9 is paid unless someone counts by hand.
- **Proposed workflow:** on the Hired tab, the office uses **Link bill** to choose a posted bill of the same supplier and project, with the amount of it that is for this hire. The hire then shows "Billed ₹54,000 of ₹40,500 expected (₹13,500 more)". The difference is shown only.
- **Acceptance test:** a hire at ₹4,500 a day from 1 to 9 Dec expects ₹40,500. Linking ₹54,000 shows ₹13,500 more. Linking a bill of another supplier returns 422 `HIRE_BILL_PARTY`. The links cannot add up to more than the bill.

---

## M8 Contracts

### C1. The material check cannot split by order, and still counts closed orders (Pass 7 I-8 and known gap)

- **Source:** CPWD clause 42 as quoted in the [civil4m forum post](https://civil4m.com/posts/19566/) (secondary, cited in Pass 7). It reconciles material "with each running bill" of the contract concerned.
- **Evidence:** in `contracts/materialCheck.ts:58-98`, issued quantity comes from `dpr_materials` by contractor only. The related orders are those `eq(workOrders.status, 'posted')`, which includes closed ones, since closure keeps `status = 'posted'` and sets `work_status = 'closed'` (`schema/contracts.ts:165-179`).
- **Limitation:** rows from before S1 have no order. They are shown as one figure, "Given without an order: n bags", and are never split by guesswork.
- **Gap:** the I-8 workaround suggests 0 for exactly the contractors who need the check.
- **Proposed workflow:** "Issued" for an order counts the report rows that name that order. Unassigned rows are shown separately. The excess deduction is suggested whenever the unassigned quantity for the item since the order's date is 0. Closed orders with no issues after their closing date drop out of `orderCount`.
- **Acceptance test:** WO-1 (norm 8 bags per cum, 3%) has 25 cum measured, so it expects 200 bags and allows 206. With 218 bags issued to WO-1 and 100 to WO-2, the bill suggests 12 bags, ₹4,560 at ₹380, with `orderCount` 2. Adding 5 unassigned bags makes the suggestion 0 and shows "Given without an order: 5 bags".

### C2. An RA bill cannot be paid from its page

- **Source:** as P1 ([Zoho Books bill payments](https://www.zoho.com/in/books/help/payments-made/vendor-payments.html)).
- **Evidence:** as P1. `RaBillDetailPage.tsx` has no payment action or paid status. `ra_bills.net_payable_paise` (`schema/contracts.ts:354`) is what is owed after retention, TDS, advance recovery and deductions.
- **Limitation:** as P1 (first in, first out across the contractor's bills).
- **Gap:** Saturday payments to contractors are the largest weekly outflow, and each is typed by hand.
- **Proposed workflow:** the same **Pay** and paid status as P1, using the shared payables helper.
- **Acceptance test:** an RA bill with net payable ₹1,62,000 and nothing paid drafts ₹1,62,000, with the contractor and project filled in. After approval the bill shows "Paid".

### C3. Retention held from contractors has no "due for release" list

- **Source:** [Procore, set and release retainage on a subcontractor invoice](https://support.procore.com/faq/how-do-i-set-and-release-retainage-on-a-subcontractor-invoice-in-procore). "When work is substantially complete, the withheld amount can be released as a final payment."
- **Evidence:**
  - RA bills retain `retention_paise` to 2150 (`schema/contracts.ts:339-350`). Release goes through a voucher, guarded by `retentionBalance` (`accounting/retention.ts:25`, `:72-78`).
  - Handovers carry `dlp_ends_on` (`schema/quality.ts:233`).
  - Snags and DLP tickets name the contractor (`schema/quality.ts:176`, `dlp_tickets.contractor_id`).
  - No screen lists what is held per contractor and when it falls due. A search for `dlp` or `retention … release` outside quality finds nothing.
- **Limitation:** Aghora has no per-order release date. "Due" means every order of the contractor on the project is closed and the project's last issued handover has passed its DLP end. With no handover, it is due on the last closing date. The owner can release earlier.
- **Gap:** retention is either paid too early, before the defects period, or forgotten. The contractor then chases it for months.
- **Proposed workflow:** Contracts gains **Retention held**. It shows, for each contractor and project, the amount held, the due date, and open snags or DLP tickets assigned to that contractor. **Release** drafts the payment voucher (Dr 2150 with party and project, Cr bank). When snags are open it asks for a reason, which goes into the narration.
- **Acceptance test:** ₹45,000 held, the order closed on 1 Oct, and a handover whose DLP ends on 31 Dec give a due date of 31 Dec. With one open snag assigned to the contractor, Release without a reason returns 422 `OPEN_SNAGS_REASON`. With a reason it drafts ₹45,000.

---

## M9 Direct labour

### L1. A wage sheet cannot be printed as a register for labourers to sign, and no labourer gets a slip

- **Source:** [Code on Wages, 2019 (India Code)](https://www.indiacode.nic.in/bitstream/123456789/15793/1/aA2019-29.pdf), section 50:
  - (1) the employer "shall maintain a register containing the details with regard to persons employed, muster roll, wages";
  - (3) "Every employer shall issue wage slips to the employees in such form and manner as may be prescribed."
- **Evidence:** the wage sheet detail (`WageSheetDetailPage.tsx`) has no print or slip. A search for print or signature in `routes/labour` finds nothing. Since Pass 7, Pay pays a sheet in one cash voucher (`labour/wages.ts:556`). The cash is handed out on site with no signed record.
- **Limitation:** the prescribed register and slip forms come from the state rules under the Code. Those were not read. The print is a working register, not a statutory form. **CA or labour consultant to confirm** the format.
- **Gap:** cash wages with no signature or thumb impression are open to dispute, and to questions from an inspector.
- **Proposed workflow:** **Print register** on a posted sheet gives an A4 landscape page with each labourer's days present and half, overtime, rate, wages, advance set off, net paid, and an empty "Signature or thumb" column. **Wage slip** per labourer opens WhatsApp with their own figures only.
- **Acceptance test:** for a sheet with 3 labourers, the print has 3 rows and a total equal to the sheet's total. Labourer B's slip text contains B's net and no other labourer's name.

### L2. Daily rates are never compared with the notified minimum wage

- **Source:** [Code on Wages, 2019](https://www.indiacode.nic.in/bitstream/123456789/15793/1/aA2019-29.pdf), section 6. The government fixes minimum rates, which may be daily, taking account of skill category and area.
- **Evidence:** labour parties have `daily_rate_paise` (`schema/masters.ts:52`) and no skill. Wage sheets snapshot the rate (`schema/labour.ts:97`). Nothing checks it against a floor.
- **Limitation:** MP's rates change with the variable dearness allowance, usually every April and October. The owner enters the current figures from the MP notification. This file did not verify any rate.
- **Gap:** a rate agreed two years ago can fall below the notified minimum without anyone noticing.
- **Proposed workflow:** a labourer gains **Skill**: unskilled, semi-skilled, skilled or highly skilled. Settings gains **Minimum daily wage** per skill, with an "as notified from" date. The labour form and each wage sheet line show "Below the minimum for skilled (₹x)" when the rate is lower. This is a warning only.
- **Acceptance test:** with a skilled minimum of ₹500 and a rate of ₹450, the line warns. With no skill set, or no minimum set, nothing is shown.

---

## M10 Site reporting

### R1. Site cash spends and kharchi never reach the books from the site

- **Source:** [Frappe HR expense claim](https://docs.frappe.io/hr/expense-claim). The employee adds a row per expense. The approver may lower a row and approves or rejects it. On submission "each expense posts to its type's expense account", and advances are settled first. (This is a paraphrase from the tool. The page does not mention receipts.)
- **Evidence:**
  - The chart has 1160 "Site Imprest" as a cash account (`db/seed.ts:36`).
  - `vouchers.create` is owner and accountant only (`packages/shared/src/permissions.ts:8`).
  - No screen lets a supervisor record a spend. A search for `imprest`, `kharchi` or `petty` finds only a comment in `labour/wages.ts:227`.
  - Labour advances are 1150, which Pass 7's Pay already sets off.
- **Limitation:** Frappe settles against an employee advance. Here the cash is the site's imprest. Kharchi to a labourer is an advance to that labourer, not an expense.
- **Gap:** diesel, tea, auto fares, small hardware and Saturday kharchi are paid in cash on site every day. The office learns of them from a notebook at month end. Labour advances are understated until then.
- **Proposed workflow:**
  - The site menu gains **Site cash**. The supervisor adds a spend (date, head, amount, note, photo of the bill) or kharchi (labourer, amount).
  - Entries go through the shared approval workflow. On approval a spend posts Dr the head with the project, Cr 1160. Kharchi posts Dr 1150 for the labourer, Cr 1160.
  - The office tops up 1160 with an ordinary contra voucher.
  - The supervisor sees their own entries and the cash they hold (see owner decision 1). The office sees every site.
- **Acceptance test:** a ₹1,200 diesel spend with a photo, approved, posts Dr 5500 ₹1,200 (project A), Cr 1160. Kharchi of ₹500 to labourer B posts Dr 1150 (B), Cr 1160, and B's Pay set-off then offers ₹500. A spend without a photo cannot be submitted.

### R2. Stage due dates are recorded and never checked

- **Source:** [Buildertrend schedule overview](https://buildertrend.com/help-article/schedule-overview/). Schedule items have "Start/End Dates". A baseline "allows you to measure how your project is performing compared to the initial plan", and the schedule can be "live to … clients".
- **Evidence:** `work_order_milestones.due_date` (`schema/contracts.ts:228`) is saved (`contracts/work-orders.ts:203`) and read back only for editing (`:455`). Nothing compares it with `achieved_on`. Project tasks have no dates (`schema/site.ts:34-46`). The client's weekly update (`site/progressUpdate.ts:38-87`) lists stages done, but not what comes next.
- **Limitation:** this is not a Gantt chart. It uses the milestones the work orders already carry.
- **Gap:** the client's first question is "when will the slab be cast?" The owner cannot see that a site is three weeks behind until the client complains.
- **Proposed workflow:** each project gains **Stage plan**, listing every work-order milestone with its due date, the date done and the days late. A new escalation source "Stage past its due date" opens a ticket for a pending milestone past its due date. It carries the project and no money. The client update adds "Next stages: First floor slab, planned 15 Jan".
- **Acceptance test:** a milestone due 2026-12-15 and pending is 7 days late on 2026-12-22 and opens a ticket. Marking it achieved resolves the ticket. The progress update for 15–21 Dec lists it under next stages with its date, and has no field ending in `Paise`.

---

## M11 Quality and handover

### QA1. Concrete cube results have nowhere to go

- **Source:** [IS 456:2000](https://law.resource.org/pub/in/bis/S03/is.456.2000.pdf), clauses 15 and 16:
  - sampling frequency by quantity: 1–5 m³ one sample, 6–15 m³ two, 16–30 m³ three, 31–50 m³ four, more above that;
  - "Three test specimens shall be made for each sample";
  - "the 28 days compressive strength … shall alone be the criterion for acceptance or rejection".

  Clause 16 needs both the mean of four results and each individual result to meet Table 11.
- **Evidence:** the starter checklists ask for "cube samples taken and recorded" (`quality/starter-templates.ts:62`, `:79`, `:96`), but no table holds a sample, a test date or a strength. A search for `cube` finds only those checklist lines.
- **Limitation:** the OCR copy of Table 11's individual-result column was not legible. So Aghora flags a sample whose 28-day average is below the grade's fck ("Below grade"). The formal Table 11 check is left to the engineer.
- **Gap:** cubes sit in the curing tank and are forgotten. A weak slab is found only when something cracks.
- **Proposed workflow:** an inspection or a project gains **Cube samples**: cast date, element, grade (M15 to M30), volume, number of samples, and the 7-day and 28-day results (each the average of 3 cubes). The screen shows the samples IS 456 expects for the volume. A new source "Cube test result due" opens 2 days after day 28 with no result. A 28-day result below fck shows "Below grade" and raises a ticket under the existing `qa_failure_open` pattern.
- **Acceptance test:** an M20 sample cast on 1 Dec has its 28-day result due on 29 Dec, and is overdue on 31 Dec. A 28-day average of 18.5 N/mm² is "Below grade". 12 m³ expects 2 samples.

### QA2. A contractor's snag list cannot be sent to the contractor

- **Source:** [Procore, notify assignees of punch list items](https://support.procore.com/products/online/user-guide/project-level/punch-list/tutorials/notify-assignees-of-punch-list-items). Sending notifies assignees, and "Date Notified" records when the notice went out.
- **Evidence:** snags carry `assignee_contractor_id` and `due_date` (`schema/quality.ts:176-177`), but contractors have no login. The snag pages have no share action, and `routes/quality` has no `wa.me`.
- **Limitation:** Procore emails. By the owner's ruling, Aghora uses a WhatsApp share button only. "Date notified" is recorded when the button is pressed, not when the message is read.
- **Gap:** the supervisor photographs each snag again and forwards them one by one.
- **Proposed workflow:** on the snag list filtered by contractor, **Send to contractor on WhatsApp** opens `wa.me/91{contractor phone}` with a numbered list: snag number, unit, location, description and due date. It has at most 1,000 characters, ending with "…and N more in the list". The list records "Sent on WhatsApp 22 Dec by Ramesh".
- **Acceptance test:** for a contractor with 3 open snags, the text lists 3 lines in due-date order. Closed snags are not included. With 60 open snags the text ends "…and" plus the remaining count, within 1,000 characters.

---

## M12 Documents and escalation

### D1. A new drawing revision does not reach the site

- **Source:** [Procore, upload drawing revisions](https://support.procore.com/products/online/user-guide/project-level/drawings/tutorials/upload-drawing-revisions). The upload is marked "as a revision of the existing drawing", appears "under the Revision History", and "Notification emails are sent after the upload has completed processing."
- **Evidence:** `POST /api/dms/documents/:id/versions` (`dms/routes.ts:345-381`) stores the version and an audit row. It sends no notification. The only DMS notifications are expiry reminders (`:440-466`). DPR blockers already have a "drawing" category (`schema/site.ts:202`).
- **Limitation:** Aghora has no drawing sets or sheet numbers. A document marked "send new versions to site" stands in for a drawing.
- **Gap:** the site works from the old print of a revised drawing. That is a common and costly mistake for a small builder.
- **Proposed workflow:** a project document gains **Send new versions to site**. Uploading a new version of it notifies the project's supervisors and managers: "New version 3 of Ground floor plan". The supervisor presses **Seen on site**. The document shows who has seen each version. A version not seen within 24 hours is listed on the escalations page.
- **Acceptance test:** uploading v2 of a marked document creates one notification per supervisor of that project and none for other projects. "Seen on site" records the user and time once. A second press changes nothing. An unmarked document notifies nobody.

### D2. GST and TDS due dates are not tracked

- **Source:**
  - [GST portal, GSTR-1](https://tutorial.gst.gov.in/userguide/returns/GSTR_1.htm): due on the "11th day of the succeeding month in case of taxpayers filing it monthly".
  - [GST portal, GSTR-3B FAQ](https://tutorial.gst.gov.in/userguide/returns/GSTR3B.htm): "For monthly filers, due date for filing of Form GSTR-3B is 20th day of the month following the month". Both can be extended by notification.
  - TDS deposits are due on the 7th, as Pass 7's TDS register already computes.
- **Evidence:** escalation sources cover approvals, documents, GST mismatches, bank lines, snags, inspections, reports and demands. None covers a return or deposit date. A search for `gstr-3b`, `compliance` or `due_on` finds only the outward summary and advances code. Nothing records that a return was filed, or its ARN.
- **Limitation:** quarterly filers (QRMP) have state-specific dates (22nd or 24th), and the quarterly TDS return dates were not checked here. Pass 8 covers monthly GSTR-1, GSTR-3B and the TDS deposit only. **CA to confirm** the firm's filing frequency.
- **Gap:** with one CA and no reminders, a missed GSTR-3B costs late fees and interest, and blocks the supplier side of ITC.
- **Proposed workflow:** the GST page gains **Due dates** for the current and last month: GSTR-1 on the 11th, GSTR-3B on the 20th and TDS deposit on the 7th, each with **Mark filed** (date and ARN or challan number). A new source "Return or deposit due" opens 3 days before a due date if it is not marked filed. It carries no project, and goes to the accountant first, then the owner.
- **Acceptance test:** on 2026-12-17, GSTR-3B for November (due 2026-12-20) not marked filed opens a ticket. Marking it filed with an ARN resolves it. A supervisor sees no ticket. Marking the same return filed twice returns 409 `ALREADY_FILED`.

---

## M13 Analytics

### AN1. The project budget is typed by hand although the quotation carries our cost

- **Source:** [Buildertrend estimate overview](https://buildertrend.com/help-article/estimate-overview/), cited in Pass 7. Sending an estimate to the budget shows "the Total Price, Builder Cost, Profit, and Margin".
- **Evidence:** Pass 7 stores "our cost per sq ft" on `quotation_tiers.cost_rate_paise` (`schema/sales.ts:258`). It is used only for the margin on approval. A search for `costRate` outside `sales/` finds only the schema. `PUT /api/projects/:id/budget` takes hand-typed heads (`analytics/routes.ts:42-60`). A booking links its quotation and tier (`schema/sales.ts:361-362`), and the quotation has `built_up_sqft` (`:202`).
- **Limitation:** the quotation has one cost per sq ft, not one per head. The split into heads comes from percentages the owner sets once in Settings. Aghora has no default split and does not invent one.
- **Gap:** most projects have no budget, so Pass 7's "budget against committed" view shows nothing useful.
- **Proposed workflow:** a turnkey project with a live booking whose tier has a cost gains **Fill budget from the quotation**: cost per sq ft × built-up area, split by the Settings percentages. It refuses to overwrite an existing budget unless "Replace" is chosen. Until a split is set, the button says "Set the budget split in Settings first".
- **Acceptance test:** ₹1,800 per sq ft × 2,000 sq ft = ₹36,00,000. A 55/15/25/5 split for material, labour, subcontract and other gives ₹19,80,000, ₹5,40,000, ₹9,00,000 and ₹1,80,000. With a budget already present it returns 409 `BUDGET_EXISTS`, and 200 with `replace: true`.

### AN2. No figure says whether the client's money is funding the site, or we are

- **Source:** [Procore, construction cash flow](https://www.procore.com/library/cash-flow-construction). Project cash flow compares "the cash that flows in from clients and financing sources against the cash that flows out for project expenses". "A negative cash flow indicates that a project is spending more money than it is bringing in."
- **Evidence:** `budgetVsActual` (`analytics/analytics.ts:43-118`) returns posted revenue (4100), actual cost, commitments and margin, but no cash received or paid for the project. `cashFlowByMonth` (`:121`) can filter by project, but nothing compares the two per project.
- **Limitation:** cash paid out is counted only where the voucher line carries the project. Untagged overheads are left out, which the screen says.
- **Gap:** a turnkey builder must not finance the client's house. The owner decides how hard to chase a demand without knowing the site's cash position.
- **Proposed workflow:** each project row gains **Received from client** (posted booking receipts, gross, less refunds), **Paid out** (cash and bank credits with the project, not contra), and **Cash position**. A negative position shows "We are funding ₹x". It also adds approved client extras (M1 Q1) to the contract value. It is shown to roles with `reports.view` only.
- **Acceptance test:** receipts of ₹10,00,000 and project payments of ₹12,50,000 show a cash position of −₹2,50,000 and "We are funding ₹2,50,000". A contra between bank accounts tagged with the project is not counted.

### AN3. Dashboard design 8

See [docs/research/dashboards/pass-08.md](../dashboards/pass-08.md). The plan keeps a slot (4.8) and migration 0074 for it.

---

## Pass 7 carry-overs

- **I-8 material check:** S1 and C1.
- **GSTR-2B credit notes:** A1.
- **N-3 display:** A3 shows the debit-note shortfall as its own line.
- **Partner year-end entries:** A2.
- **Wage Pay attribution:** P1 and C2 have the same first-in-first-out attribution. Each says so on screen rather than pretending to pay one named bill.
- **Real-phone walk:** R1 (site cash), S1 (issue with order), S2 (Raise indent), D1 (Seen on site) and QA2 (share to contractor) change the supervisor's phone screens. The Pass 8 review must include the phone walk that Passes 6 and 7 left open.

## Known gaps after this research

- Mapping TDS labels to the Income-tax Act 2025 (section 393) waits for the CA.
- Paying the landowners' share from the statement waits for the CA (M3).
- Quarterly GST (QRMP) and quarterly TDS return dates are not covered (D2).
- One reorder level per item, not per site (S2).
- An offline queue for site forms remains Android-app scope.
- M-11 (supervisors see hire supplier names) stays accepted.
