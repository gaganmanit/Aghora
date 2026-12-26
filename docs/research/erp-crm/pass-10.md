# Pass 10 · The first quarter-end and the first handover

Research done on 24 December 2026 on branch `pass-10` at 78f627a. That commit is Pass 9, reviewed and not yet deployed. This file treats Pass 9 as delivered.

The first real job is one G+1 turnkey villa. In the next few months the office will, for the first time, reconcile a quarter, file the first GSTR-1 and GSTR-3B, file the quarterly TDS statement due 31 January 2027, close a year on 31 March 2027, settle a contractor's final bill, hand a house to a client and then look after it through the defect repair period. So Pass 10 asks one question of every module: **what will stop a clean quarter-end or a clean handover on that villa?** Most items finish or join something that already exists. Scale features wait.

How each gap was chosen:
- Every gap was confirmed in the code on `pass-10`. Its location is given as file and line.
- Nothing repeats a Pass 7, 8 or 9 delivery. Where a gap sits next to one (handover dues, handover pack, month close, retention held, client extras, the compliance calendar), the evidence says what exists and what is still missing.
- Each gap cites a page that was opened: help pages of Buildertrend, Procore, Zoho Books, ERPNext, Tally, Microsoft Dynamics 365 and ServiceTitan, or an official Indian source (GST portal tutorials, CBIC, the Income Tax Department, India Code, the Ministry of Labour). Pages were read as text through a page reader, which may serve a stored copy. A product page shows what a product does; it is not advice on Indian law.
- Tax rates, sections and treatments are "CA to confirm", following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10. Every TDS label carries "CA to confirm: section 393 mapping".
- The owner's phone flows are swept at the end ([Usability sweep](#usability-sweep)). Items found there are marked **(U)**.

The dashboard study for design 10 is a separate file, [dashboards/pass-10.md](../dashboards/pass-10.md).

**Read this before the January filing.** The Income-tax Act, 2025 replaced the 1961 Act on 1 April 2026. The Income Tax Department's page on [Forms 130 to 133](https://www.incometaxindia.gov.in/documents/d/guest/fn-130-131-132-133) says the statement formerly numbered 26Q is now **Form 140** and the certificate formerly 16A is now **Form 131**. The app still says "26Q" (`packages/shared/src/compliance.ts:16` and `:24`, `apps/api/src/reports/tdsRegister.ts:164`), with a note to confirm the form. The CA should confirm which form and utility apply to the quarter ending 31 December 2026 before 31 January. See A5.

---

## M1 Quotation

### Q1. The promised start and completion dates are typed into the agreement and never watched

- **Source:** Buildertrend, [job management](https://buildertrend.com/help-article/job-management/). A job's details hold Projected start, Actual start, Projected completion and Actual completion.
- **Evidence:** the construction agreement takes `startDate` and `completionDate` (`packages/shared/src/agreements.ts:64-65`, form at `apps/web/src/routes/sales/AgreementFields.tsx:303-304`). No alert, escalation source or analytics query reads them. The project has only `status` and `createdAt` (`apps/api/src/db/schema/masters.ts:89-103`), with no actual start or completion.
- **Limitation:** Buildertrend drives these from its schedule. Aghora has no Gantt schedule and should not grow one for this.
- **Gap:** the one date the client will ask about at handover is inside a PDF. Nobody is warned as it nears, and the final account has no record of when work really finished.
- **Proposed workflow:** show the signed agreement's two dates on the booking and project pages, with **Actual start** and **Actual completion** beside them. Open a ticket to the owner and manager 30 days before the promised completion while actual completion is empty. An agreed change of date (from a change order) is typed with its note and replaces the watched date; the signed text is not edited.
- **Acceptance test:** with completion 2027-06-30 and none recorded, a run on 2027-05-31 opens one ticket with no rupee figure. Typing actual completion resolves it. A revised date of 2027-07-31 moves the ticket to 2027-07-01.

### Q2. The defect repair period at handover does not come from the signed agreement

- **Source:** Buildertrend, [job management](https://buildertrend.com/help-article/job-management/). "Warranty" is a job status of its own, for a finished job still inside its warranty period (paraphrase).
- **Evidence:** the agreement the client signs says "For 12 months after handover" (`packages/shared/src/agreements.ts:198`). The handover form takes its months from the setting `dlp.default_months`, else 12 (`apps/web/src/routes/quality/HandoverPages.tsx:217`), accepts 0 to 120 (`packages/shared/src/schemas/quality.ts:230`), and the certificate prints whatever was typed (`HandoverPages.tsx:655`). The booking is linked to the handover (`schema/quality.ts:255`) but its agreement is not read.
- **Limitation:** the period is a contract term, so the system can suggest it and flag a difference. It cannot decide which document governs.
- **Gap:** a mistyped 1 or 6 gives the client a signed certificate that contradicts the signed agreement.
- **Proposed workflow:** when the booking has a signed agreement, fill the months from it, show "From agreement {no}", and ask for a reason to type a shorter period. Print the agreement number on the certificate.
- **Acceptance test:** a booking with a signed standard agreement fills 12 even if the setting is 6. Typing 6 without a reason returns 422; with a reason the handover saves and records it. A handover with no booking keeps today's behaviour.

---

## M2 Sales and bookings

### B1. There is no final account to give the client at handover

- **Source:** ServiceTitan, [close out and hand over projects](https://help.servicetitan.com/docs/close-out-hand-over-projects): the close-out covers the punch list, lien waivers, releasing retainage after acceptance and a turnover package, then sets the job to Completed.
- **Evidence:** the firm's own agreement promises it: "Final value equals measured area at the agreed rate, plus priced extras and approved additions, less agreed credits, plus applicable GST. ... Both parties sign the final account. Any undisputed balance or refund is due within seven days" (`packages/shared/src/agreements.ts:178`), and it is among the things delivered at handover (`:194`). The client statement shows stage demands and the ledger with "Balance due today" (`apps/web/src/routes/sales/ClientStatement.tsx:139`). Pass 9's dues gate totals what is still owed (`handoverClientBalance`, `apps/api/src/quality/handovers.ts:308`). Neither shows measured area, the floor-by-floor sheet, credits, or a signature block.
- **Limitation:** ServiceTitan's page is about its own billing, not a measured-area house contract.
- **Gap:** the office will build the final account in a spreadsheet, and it will not agree with the books.
- **Proposed workflow:** the booking gains **Final account**: measured area per floor (typed, with the joint measurement sheet attached), rate, agreed extras, credits (B2), GST, amounts demanded, received and TDS deducted, and the balance or refund. It prints with two signature lines. The signed scan is filed on the booking and its date starts the seven days.
- **Acceptance test:** 1,820 sq ft measured at ₹2,000 (₹36,40,000), extras ₹1,50,000 and a ₹30,000 credit give ₹37,60,000 before GST. At 18% (CA to confirm) the total is ₹44,36,800; with ₹40,00,000 received the balance is ₹4,36,800. A supervisor gets 403.

### B2. Omitted or downgraded work cannot be credited

- **Source:** CBIC, [CGST Act section 34](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section34_v1.00.html). A credit note applies where the taxable value or tax charged exceeds what is due, and is declared not later than 30 November after the financial year or the annual return, whichever is earlier. CA to confirm.
- **Evidence:** the agreement says "A signed omission or downgrade earns the agreed credit" (`packages/shared/src/agreements.ts:186`). A client extra must be above zero (`packages/shared/src/schemas/sales.ts:469-476`), and the document types have no sales credit note (`packages/shared/src/permissions.ts:99-132`).
- **Limitation:** whether a given reduction needs a GST credit note or only a lower last demand depends on what was already invoiced. CA to confirm.
- **Gap:** if the client drops an item after the stage was invoiced, the books cannot show the reduction except as a hand journal, which GSTR-1 will not see.
- **Proposed workflow:** an agreed **credit** beside extras, with the signed change filed. Before the last demand it reduces that demand. After invoicing, it raises a sales credit note against the invoice, which flows to the ledger, GSTR-1 and GSTR-3B.
- **Acceptance test:** a ₹30,000 credit after the invoice posts creates a credit note with ₹5,400 GST at 18%, reduces the client balance by ₹35,400 and lowers that month's output tax. A credit without a filed signed change returns 422.

---

## M3 JV land and RERA

These two apply to development projects only. The villa on the client's own plot is a works contract; the CA should confirm that RERA does not apply to it.

### J1. The CA has no yearly statement of the RERA account to certify

- **Source:** India Code, [Real Estate (Regulation and Development) Act, 2016](https://www.indiacode.nic.in/bitstream/123456789/19012/1/reraact.pdf), section 4(2)(l)(D) proviso: the promoter gets the project accounts audited within six months after the end of every financial year by a chartered accountant, with a certified statement.
- **Evidence:** `reraAccount` (`apps/api/src/jv/rera.ts:30`) gives the position to date from designation. It takes no financial year, has no opening and closing balance, and does not list the withdrawals the certificate is about.
- **Limitation:** MP RERA's own form was not read. This is a working statement for the CA, not the certificate.
- **Gap:** at 31 March the accountant has to rebuild collections, the 70% requirement, deposits and withdrawals from the ledger.
- **Proposed workflow:** the RERA account gains a financial-year picker: opening balance, collected, 70% required, deposited, each withdrawal with its voucher, closing balance, as CSV and print.
- **Acceptance test:** for FY 2026-27, opening plus deposits less withdrawals equals the designated bank ledger's balance on 31 March 2027. A receipt dated 1 April 2027 is not counted.

### J2. A development unit would be handed over with a 12-month defect period

- **Source:** India Code, the same Act, section 14(3): for a structural or workmanship defect brought to notice within five years of handing over possession, the promoter rectifies it within thirty days.
- **Evidence:** the handover form's default is `dlp.default_months` or 12 for every project type (`apps/web/src/routes/quality/HandoverPages.tsx:217`); the server only checks 0 to 120 (`packages/shared/src/schemas/quality.ts:230`). A defect reported after `dlpEndsOn` is refused (`apps/api/src/quality/defects.ts:558`).
- **Limitation:** the CA or a lawyer should confirm which units the Act covers.
- **Gap:** on the first development unit the app would print a one-year promise and later refuse a ticket the Act requires the firm to act on.
- **Proposed workflow:** for a `development` project default to 60 months and block a shorter period. Ticket target 30 days for these.
- **Acceptance test:** a handover on a development project opens with 60; saving 12 returns 422. A turnkey handover is unchanged.

---

## M4 Accounts and tax

### A1. The GSTR-3B figure ignores credit carried from earlier months

- **Source:** GST portal, [ITC balance as on date](https://tutorial.gst.gov.in/userguide/ledgers/How_can_I_view_the_ITC_balance_as_on_date_.htm) (the credit ledger shows the balance on any date) and [create and submit GSTR-3B](https://tutorial.gst.gov.in/userguide/returns/Create_and_Submit_GSTR3B.htm) (liability is set off against the ledger before any cash is paid).
- **Evidence:** `gstSummary` (`apps/api/src/reports/gst-summary.ts:152`) reads one month and calls `utilise(output.totals, input.totals)` (`:233`). `utilise` returns `carryForward` (`:117-142`) but no later month reads it. The GST page shows it as a note (`apps/web/src/routes/gst/GstPage.tsx:67`), and month close estimates the 3B payment from the same figure (`apps/api/src/analytics/monthClose.ts:247`).
- **Limitation:** the portal's ledger is the truth. The app can hold its own running balance and ask for the portal's figure to compare.
- **Gap:** a builder buys material before billing, so the first months build up credit. The next month's estimate will overstate the cash to pay.
- **Proposed workflow:** carry each head's unused credit into the next month from the first GST month (with an opening balance setting), and show "Portal credit balance" typed by the accountant with the difference.
- **Acceptance test:** November has ₹90,000 CGST credit and no output. December has ₹1,50,000 output and ₹40,000 input. December's CGST cash is ₹20,000, not ₹1,10,000.

### A2. The month's GST payable leaves out tax on advances

- **Source:** GST portal, [GSTR-3B](https://tutorial.gst.gov.in/userguide/returns/GSTR3B.htm): table 3.1(a) includes advances received (GSTR-1 table 11A) less advances adjusted (11B). [CGST Act](https://cbic-gst.gov.in/pdf/CGST-Act-2017-amended-01012022.pdf) section 13(2) puts the time of supply of a service at the earlier of invoice or receipt. Tally, [advances received](https://help.tallysolutions.com/tally/advances-received/): "You need to pay GST on advance received for goods or services, if the supply is not fulfilled in the same period." CA to confirm for this contract.
- **Evidence:** `gstSummary` builds output only from posted sales invoices (`apps/api/src/reports/gst-summary.ts:157-166`). `gstMonthSummary` returns `netPayablePaise` from books alone and the advances beside it (`apps/api/src/gst/routes.ts:38-52`; `advancesForMonth`, `gst/advances.ts:371`).
- **Limitation:** only advances the accountant has marked are known.
- **Gap:** the client pays a booking token and advances before the first stage invoice. The headline payable omits that tax.
- **Proposed workflow:** show the payable as invoices, plus advances received, less advances adjusted, as three lines that add up, and feed the same total to month close. List client receipts not set against an invoice and not marked either way.
- **Acceptance test:** an advance of ₹1,18,000 including 18% and no invoice adds ₹18,000 to the month. Adjusting it next month against an invoice does not tax it twice.

### A3. Nothing records the set-off and the GST challan after filing

- **Source:** Zoho Books, [offset input and output tax after GSTR-3B](https://www.zoho.com/in/books/kb/gst/how-do-i-offset-my-input-and-output-tax-account-after-filing-gstr-3b.html): "When you mark the GSTR 3B return as filed in Zoho Books, a journal will be created automatically for offsetting the ITC." GST portal, [create challan](https://tutorial.gst.gov.in/userguide/payments/Create_Challan_(Post_Login).htm): a challan expires 15 days after it is generated.
- **Evidence:** filings record that GSTR-3B was filed (Pass 9 quarterly filings, `packages/shared/src/compliance.ts:10`), but no code posts the set-off or a GST payment voucher with challan details; a search of the API and web found none. Input and output tax ledgers therefore only grow.
- **Limitation:** the set-off must copy what the portal did, so it stays a draft the accountant checks.
- **Gap:** by the second quarter the balance sheet shows large input and output balances that mean nothing, and the bank payment to the GST department has no home.
- **Proposed workflow:** on marking 3B filed, offer a draft journal setting input tax off against output tax by head, with any cash part to a GST payment with CPIN, CIN and date.
- **Acceptance test:** output ₹1,50,000 and input ₹90,000 CGST give a draft that clears ₹90,000 of both and leaves ₹60,000 payable. After the ₹60,000 payment both ledgers for that month are zero. A second set-off for the same month is refused.

### A4. The GSTR-1 worksheet does not match the portal's current tables 12 and 13

- **Source:** GSTN, [advisory on table 12, 25 April 2025](https://tutorial.gst.gov.in/downloads/news/updated_advisory_hsn_table12_25042025.pdf): "Table 12 of GSTR-1/1A is now bifurcated into two tabs, namely, "B2B Supplies" & "B2C Supplies"." Table 13 "is now mandatory from May,2025 return period."
- **Evidence:** `gstr1Summary` keeps one HSN map for all buyers (`apps/api/src/gst/outward.ts:52-66`) and the CSV has no B2B or B2C column (`apps/web/src/routes/gst/OutwardTab.tsx:78`). The documents-issued list holds only "Invoices for outward supply" (`outward.ts:88`).
- **Limitation:** which other series (receipt, refund and payment vouchers, debit notes) belong in table 13 for this firm is for the CA.
- **Gap:** the client is unregistered and a later company client would not be, so the accountant must split the HSN figures by hand.
- **Proposed workflow:** two HSN tables and two CSVs; add the other numbered series to documents issued, with cancelled counts.
- **Acceptance test:** one invoice to a GSTIN buyer and one to an unregistered buyer appear in different tables, and the two add up to the month's taxable value. A credit note (B2) appears in documents issued.

### A5. TDS certificates due to contractors are not tracked, and the form numbers are old

- **Source:** Income Tax Department, [Forms 130 to 133](https://www.incometaxindia.gov.in/documents/d/guest/fn-130-131-132-133): Form 131 replaces 16A; the statements formerly 26Q and 27Q are Forms 140 and 144; certificate dates are 15 August, 15 November, 15 February and 15 June. [Rule 31(6)](https://www.incometaxindia.gov.in/w/rule-31-6) under the old rules gave 15 days from the statement's due date. CA to confirm: section 393 mapping.
- **Evidence:** the calendar kinds are deposit, GSTR-1, GSTR-3B, TDS statement and IFF (`packages/shared/src/compliance.ts:10`). The quarter working ends at deductions and challans (`apps/api/src/reports/tdsRegister.ts:232-319`). Nothing records that a certificate was downloaded and given.
- **Limitation:** certificates come from the department's portal; the app cannot make one.
- **Gap:** the contractor on the first villa will ask for his certificate for the December quarter, due by 15 February 2027, and nothing reminds anyone.
- **Proposed workflow:** after a quarter's statement is marked filed, list each deductee with PAN and amount, **Certificate given** with date and the file attached; add the due date to the calendar. Rename the labels once the CA confirms, showing both numbers meanwhile.
- **Acceptance test:** filing the Oct to Dec 2026 statement creates one row per deductee due 2027-02-15. On 2027-02-10 the calendar lists the open ones. Every label carries the section 393 note.

### A6. TDS that clients deducted is never checked against the department's statement

- **Source:** Income Tax Department, [view Form 168 (earlier 26AS)](https://www.incometaxindia.gov.in/tax-services/online-26as-e-filing-website) and [Form 168 FAQs](https://www.incometaxindia.gov.in/documents/d/guest/form-168-faqs): TDS credits appear there and the taxpayer should cross-check them against own records. CA to confirm: section 393 mapping.
- **Evidence:** a client receipt with TDS debits 1180 TDS Receivable (`apps/api/src/sales/bookings.ts:650-667`, account at `apps/api/src/db/seed.ts:40`). Nothing lists those entries by deductor and quarter or marks them matched; no 26AS, Form 168 or certificate code exists.
- **Limitation:** manual ticking against the portal; no file import in this pass.
- **Gap:** at year end the firm claims what is in 1180. A client who deducted and never deposited is found too late to chase.
- **Proposed workflow:** a **TDS deducted from us** list by deductor, PAN and quarter, with **Seen in Form 168** (date, amount) and a WhatsApp share to ask for the certificate.
- **Acceptance test:** two receipts of ₹5,000 TDS each in one quarter show ₹10,000. Marking ₹5,000 leaves ₹5,000 unmatched. The list total equals the 1180 balance.

### A7. Plant and tools are never depreciated

- **Source:** ERPNext, [depreciation methods](https://docs.frappe.io/erpnext/depreciation-methods): Straight Line, Double Declining Balance, Written Down Value and Manual, with each posted row linked to a journal entry.
- **Evidence:** fixed asset accounts 1200, 1210 and 1220 are seeded (`apps/api/src/db/seed.ts:46-48`). No file in the API, web or shared package mentions depreciation.
- **Limitation:** rates, blocks and the half-year rule are the CA's. The app should post the CA's figures, not choose them.
- **Gap:** profit for FY 2026-27, the partners' shares and the balance sheet are all overstated by whatever depreciation should be.
- **Proposed workflow:** a year-end sheet listing each fixed asset ledger with opening, additions with dates, sales, a typed rate and a half-rate tick, producing one draft journal dated 31 March.
- **Acceptance test:** ₹1,00,000 at a typed 15% drafts ₹15,000, or ₹7,500 with the half-rate tick. A second run for the same year is refused. The expense appears in the profit and loss.

---

## M5 Procurement

### P1. A supplier bill that arrives after the month is locked cannot be entered

- **Source:** ERPNext, [purchase invoice](https://docs.frappe.io/erpnext/purchase-invoice): Supplier Invoice Date is the date on the bill, while "Posting Date is the accounting date", which closed periods and frozen accounts can restrict.
- **Evidence:** a purchase bill has one date. It sets the financial year and number (`apps/api/src/bills/purchase.ts:126-148`) and the journal is posted on it (`:655`); the posting engine refuses a locked period (`apps/api/src/accounting/periods.ts:32`).
- **Limitation:** when the credit may be claimed for a late bill is for the CA.
- **Gap:** after the first quarter is locked, a December cement bill turning up in February can only be entered by reopening the month or by typing a false bill date, which breaks GSTR-2B matching.
- **Proposed workflow:** bills gain **Posting date**, default the bill date; when that month is locked it offers the first open day. The bill date stays as printed and drives matching and ageing.
- **Acceptance test:** with December locked, a bill dated 2026-12-20 posts on 2027-01-01, shows both dates, matches December's 2B line, and leaves December's trial balance unchanged.

### P2. "Goods received, not billed" is one total with no list (U)

- **Source:** Dynamics 365 Business Central, [ad-hoc analysis of purchasing](https://learn.microsoft.com/en-nz/dynamics365/business-central/ad-hoc-analysis-purchasing): an overview of goods received but not invoiced across vendors, using the amount received and not invoiced.
- **Evidence:** month close shows one ledger total and links to `/reports?tab=ledger` with no account chosen (`apps/api/src/analytics/monthClose.ts:194-205`), so the ledger opens empty (`apps/web/src/routes/reports/ReportsPage.tsx:100-101`).
- **Limitation:** none of note.
- **Gap:** at quarter end the accountant cannot say which deliveries are waiting for a bill, and the owner's tap leads nowhere.
- **Proposed workflow:** a list of posted GRNs not fully billed (supplier, GRN, date, age, value) with "Create bill"; month close links to it.
- **Acceptance test:** two unbilled GRNs list two rows whose values add to the 2170 balance. Billing one removes it. The month-close link opens the list.

---

## M6 Vendors and items

### V1. There is no list of all balances to confirm with suppliers and contractors at 31 March

- **Source:** ERPNext, [process statement of accounts](https://docs.frappe.io/erpnext/process-statement-of-accounts): statements are generated and sent for several parties at once (the page text read mentions customers).
- **Evidence:** the statement page takes one party (`apps/web/src/routes/reports/PartyStatementPage.tsx:76`), with its own WhatsApp link (`:56`).
- **Limitation:** by the owner's ruling nothing is sent automatically; each share is a tap.
- **Gap:** balance confirmations for the year-end file mean opening each party in turn, and remembering which replied.
- **Proposed workflow:** **Balance confirmations** as on a date: every party with a balance, the amount, retention, a share button, and a "Confirmed" date with the reply filed, or "Differs" with a note.
- **Acceptance test:** as on 2027-03-31, parties with zero balance are absent; the debit and credit totals tie to the ledger control accounts. A confirmed row keeps its amount, and a later back-dated entry marks it "Changed since".

### V2. Micro and small supplier dues that affect the year's deduction are shown only as of today

- **Source:** Income Tax Department, [treatment of income](https://www.incometaxindia.gov.in/w/treatment-of-income-from-different-sources-1): under section 43B(h), a sum payable to a micro or small enterprise beyond the MSMED section 15 time limit is allowed only when actually paid. CA to confirm the 2025 Act section.
- **Evidence:** `msmeDues` takes `today` and reports Due or Late as of now (`apps/api/src/reports/msmeDues.ts:37`); there is no 31 March view or warning.
- **Limitation:** the CA decides the disallowance.
- **Gap:** the owner can still pay before 31 March if told in February. Nothing tells him.
- **Proposed workflow:** the report gains "As on 31 March": bills unpaid and past, or passing, their limit by then, with the amount. A ticket to owner and accountant on 1 March while any remain.
- **Acceptance test:** a micro supplier's bill due 2027-03-20 and unpaid appears on 2027-03-01 under "Pay before 31 March"; paying it removes it. A medium supplier's bill never appears.

---

## M7 Stock and assets

### S1. Stock cannot be shown as on 31 March

- **Source:** TallyPrime, [stock summary](https://help.tallysolutions.com/docs/te9rel65/Reports/Display_Inventory_Reports/displaying_stock_summary.htm): change the period to view inward, outward and closing balance.
- **Evidence:** `stockBalances` accepts a project and no date (`apps/api/src/procurement/stock.ts:340`); it gives the current figure only.
- **Limitation:** the valuation method is unchanged; this only dates it.
- **Gap:** on 5 April the CA asks for closing stock at 31 March, and April issues are already in the number.
- **Proposed workflow:** an **As on** date on stock, with opening, received, issued, wasted, closing quantity and value, CSV and print, compared with the stock ledger balance.
- **Acceptance test:** 100 bags in on 20 March and 30 issued on 2 April show 100 on 31 March and 70 today. The 31 March value equals the ledger on that date, or the difference is printed.

### S2. Hired equipment left on hire is not flagged

- **Source:** Procore, [equipment record](https://support.procore.com/products/online/user-guide/project-level/equipment/tutorials/create-an-equipment-record-in-the-project-equipment-tool): a record holds Rental Start Date and Rental End Date.
- **Evidence:** `equipment_hires` has `on_hire` and a nullable `off_hire` (`apps/api/src/db/schema/inventory.ts:420-442`), and no expected return date. No escalation source reads it (the registered sources include none for hire).
- **Limitation:** the hire company's own records decide the charge.
- **Gap:** shuttering and a mixer stay "on hire" after the slab, and after handover, with rent running.
- **Proposed workflow:** an **expected off hire** date; a ticket when it passes, and at handover list every hire still open on the project.
- **Acceptance test:** expected 2027-02-15 and no off hire opens a ticket on 2027-02-16 naming the item and days, with no rate for a supervisor. Recording off hire resolves it.

---

## M8 Civil contracts

### C1. A work order closes without a final account for the contractor

- **Source:** Procore, [set or release retainage on a subcontractor invoice](https://support.procore.com/products/online/user-guide/project-level/invoicing/tutorials/set-or-release-retainage-on-a-subcontractor-invoice): each line shows retainage held and released. ServiceTitan's [close-out](https://help.servicetitan.com/docs/close-out-hand-over-projects) releases retainage after acceptance.
- **Evidence:** `closeWorkOrder` checks open measurements, open RA bills and unbilled measurements only (`apps/api/src/contracts/work-orders.ts:489-512`). It does not show unrecovered advance, retention held, open recoveries (`contractor_recoveries`, `schema/inventory.ts:208`), open snags or material used above the norm. The close button is at `apps/web/src/routes/contracts/WoDetailPage.tsx:277`.
- **Limitation:** release of retention keeps its existing gate.
- **Gap:** the labour contractor's final bill is where money is lost: an advance not fully recovered is hard to get back once the order is closed and he has left.
- **Proposed workflow:** **Final account** on the order: work value, billed, paid, TDS, retention held, advance given and recovered, recoveries open, snags open. Closing with an unrecovered advance or open recovery needs an owner's reason. Printed with the contractor's signature line.
- **Acceptance test:** an advance of ₹1,00,000 with ₹70,000 recovered shows ₹30,000 outstanding and blocks a plain close. The sheet's payable plus retention equals the contractor's ledger balance for that project.

### C2. Retention falling due raises nothing

- **Source:** Procore, the retainage page above: release is a distinct step on an invoice, with its own total.
- **Evidence:** `retentionHeld` works out the due date (`apps/api/src/contracts/retentionDue.ts:33-75`), and no escalation source uses it. The page is reached from a button on Work orders (`apps/web/src/routes/contracts/WorkOrdersPage.tsx:127`).
- **Limitation:** due does not mean payable; snags and defect tickets still hold it.
- **Gap:** a year after handover nobody remembers, and the contractor's first reminder is a dispute.
- **Proposed workflow:** a ticket 15 days before the due date to owner and accountant: amount, open snags and tickets, link to the release draft.
- **Acceptance test:** due 2028-03-31 opens a ticket on 2028-03-16; releasing resolves it. With one open defect ticket the text says "held: 1 defect ticket". No supervisor sees it.

---

## M9 Direct labour

### L1. There is no register of wages and attendance per labourer for the quarter or year

- **Source:** Ministry of Labour, [Occupational Safety, Health and Working Conditions Code, 2020](https://www.labour.gov.in/static/uploads/2025/07/36fcfa5d8e6b9145e282bf7b950d6c47.pdf), section 33: the employer maintains registers, issues wage slips and files returns. Which registers apply to this firm is for the CA.
- **Evidence:** the printable register is one wage sheet (`apps/web/src/routes/labour/WageRegisterPrint.tsx:26`). Balances show money to date per person (`apps/web/src/routes/labour/BalancesPage.tsx:14-18`), with no dates or days.
- **Limitation:** this is a working register, not a claim of a prescribed form.
- **Gap:** to answer "what did this man earn and when was he here" for the quarter means opening every weekly sheet.
- **Proposed workflow:** a register by date range: labourer, days, overtime, earned, advances, kharchi, paid, balance, site; CSV and print.
- **Acceptance test:** two sheets in January add to one row per person; the earned total equals the two sheets' totals; a cancelled sheet is left out.

### L2. A wage sheet unpaid past its time limit is not flagged

- **Source:** India Code, [Code on Wages, 2019](https://www.indiacode.nic.in/indiacode/bitstream/123456789/15793/1/aA2019-29.pdf), section 17: monthly wages are paid before the expiry of the seventh day of the following month, and wages of a worker who is removed or resigns within two working days. Shorter wage periods have their own limits. CA to confirm.
- **Evidence:** a posted wage sheet carries `paymentVoucherId` (`apps/api/src/db/schema/labour.ts:51`). No escalation source looks for posted sheets without payment, and there is no "leaving" action for a labourer with a balance.
- **Limitation:** the wage period agreed with each worker is not recorded; take it from the sheet's dates.
- **Gap:** around 31 March and around the end of the villa, the last sheet and leaving workers' dues are the ones forgotten.
- **Proposed workflow:** a ticket when a posted sheet is unpaid after its limit; marking a labourer inactive with a balance asks to pay it first.
- **Acceptance test:** a January monthly sheet unpaid opens a ticket on 2027-02-08 with no amount in the supervisor's view; payment resolves it. Deactivating a labourer owed ₹2,000 returns a warning naming the two working days.

---

## M10 Site reporting and site cash

### R1. A project closes on one press with stock, cash, orders and hires still open (U)

- **Source:** Procore, [close out a project](https://v2.support.procore.com/product-manuals/admin-project/tutorials/close-out-a-project): extract the project information, then change its status from Active to Inactive. ServiceTitan's close-out offers to lock transactions on a completed job.
- **Evidence:** **Close** on the projects list patches the status with no question (`apps/web/src/routes/masters/ProjectsTab.tsx:17` and `:57`), and the server checks nothing about open items (`apps/api/src/masters/projects.ts:68-85`). Afterwards orders, receipts and stock moves are refused as `PROJECT_CLOSED`.
- **Limitation:** work in the defect period still needs costs booked, so closing must not come at handover.
- **Gap:** stock stranded on a closed site can no longer be transferred out, and site cash in the box has no home.
- **Proposed workflow:** a close check listing stock on hand, site cash balance, open purchase and work orders, hires on, unpaid wage sheets, retention held, open snags and tickets, each linked. Closing with any open needs the owner's reason.
- **Acceptance test:** closing with 12 bags on site returns 409 `PROJECT_HAS_OPEN_ITEMS` naming them. After transfer it closes. Reopen is unchanged.

### R2. Site cash is never counted against the books

- **Source:** Dynamics 365 Commerce, [cash management](https://learn.microsoft.com/en-us/dynamics365/commerce/cash-mgmt): **Count** opens the denominations and **Tender declaration** records what is actually held; an unbalanced reconciliation needs a reason.
- **Evidence:** the site's cash is the ledger balance of the imprest account (`cashHeld`, `apps/api/src/site/siteCash.ts:70`). The site cash record has only spends and kharchi (`apps/api/src/db/schema/site.ts:242-264`); nothing records a physical count.
- **Limitation:** denominations are more than one villa needs; one total is enough.
- **Gap:** at quarter end and at 31 March the books say what should be in the box, and nobody has to say what is.
- **Proposed workflow:** **Count cash** on Site cash: the supervisor types the amount, the server stores book figure, count and difference with a reason; the accountant books any difference. Month close lists a site not counted that month.
- **Acceptance test:** book ₹8,450, counted ₹8,200 stores −₹250 and requires a reason. No journal posts by itself. The supervisor sees only his own site.

---

## M11 Quality and handover

### QA1. A defect ticket past its date never escalates

- **Source:** Buildertrend, [warranty overview](https://buildertrend.com/help-article/warranty-overview/): a claim's Follow-Up Date is "A scheduled date to check on the status of the claim, keeping progress on track and clients informed."
- **Evidence:** a ticket gets a due date from `dlp.ticket_sla_days` (`apps/api/src/quality/defects.ts:561-565`). The quality escalation sources cover snags and inspections only (`apps/api/src/quality/escalationSources.ts:21-46`).
- **Limitation:** none of note.
- **Gap:** after handover the site team has moved on. The client's leaking joint sits in a list, and the agreement promised inspection within seven days.
- **Proposed workflow:** source "Defect ticket overdue", to the manager then the owner, like `snag_overdue`.
- **Acceptance test:** a ticket due 2027-03-08 and open produces one escalation on 2027-03-09; closing it resolves. The text names unit and defect and no money.

### QA2. The signed handover certificate cannot be filed, and the checklist starts ticked (U)

- **Source:** ServiceTitan, [close out and hand over](https://help.servicetitan.com/docs/close-out-hand-over-projects): a turnover package of project documents goes to the customer. The agreement also says "Both parties sign a dated handover record" (`packages/shared/src/agreements.ts:194`).
- **Evidence:** the handover pages have no upload control; the word "attach" does not occur in `apps/web/src/routes/quality/HandoverPages.tsx`, and the detail read returns no attachments, although `handover` is a document type (`packages/shared/src/permissions.ts:121` and `:158`). A new handover marks every checklist line as handed (`HandoverPages.tsx:217`), including drawings and completion papers (`packages/shared/src/schemas/quality.ts:93-100`). The Pass 9 pack lists certificate and warranties, not test records or documents (`apps/web/src/routes/quality/HandoverPack.tsx:28-96`).
- **Limitation:** a scan of a signed paper, not an e-signature.
- **Gap:** the one paper that proves what the client received stays in a drawer, and the screen claims things were handed over before anyone looked.
- **Proposed workflow:** upload **Signed certificate** and **Test records** on the handover; lines start unticked with "Tick all" for those who want it; the pack lists attached documents.
- **Acceptance test:** a new handover has no line ticked and cannot be issued until each is ticked or noted. An uploaded scan appears on the handover and the booking. A supervisor cannot delete it.

### QA3. The end of the defect repair period passes unnoticed

- **Source:** Buildertrend, [job management](https://buildertrend.com/help-article/job-management/): a job stays in Warranty status until it is closed, so jobs inside the period are visible as a group.
- **Evidence:** `dlpEndsOn` is stored (`apps/api/src/db/schema/quality.ts:239`), shown on the handover page and used to refuse late tickets. No escalation source reads it.
- **Limitation:** the end inspection is good practice, not a term of the standard agreement.
- **Gap:** no last joint inspection is arranged, so late complaints arrive by phone after the period and retention has already gone out, or is still held with no reason.
- **Proposed workflow:** a ticket 30 days before the end: inspect with the client, list open tickets and warranties, and retention still held.
- **Acceptance test:** an end date of 2028-03-31 opens a ticket on 2028-03-01 once. A development unit with 60 months is not raised until its own date.

---

## M12 Documents and escalation

### D1. The due list stops at GST and TDS

- **Source:** Income Tax Department, [advance tax](https://www.incometaxindia.gov.in/documents/20117/42998/Advance-Tax_2026-01-20_03-07-13_495aed_en.pdf/42a03004-aef2-b348-ff9e-fb3b81769c8a): payable when the liability is ₹10,000 or more, 15% by 15 June, 45% by 15 September, 75% by 15 December, 100% by 15 March. CA to confirm for the firm.
- **Evidence:** `COMPLIANCE_KINDS` is deposit, GSTR-1, GSTR-3B, TDS statement and IFF (`packages/shared/src/compliance.ts:10`; `dueDates`, `:89`).
- **Limitation:** audit, income-tax return and GST annual return dates depend on turnover and audit status; no page giving them for this firm was read, so the CA types them.
- **Gap:** 15 March 2027 and the TDS certificate date are not on any list the owner sees.
- **Proposed workflow:** add advance tax with a typed estimate, TDS certificates (A5), and **Our own date** (title, date, note) for audit and return dates.
- **Acceptance test:** advance tax appears for 2027-03-15 with no amount until the CA's figure is typed. A typed audit date escalates like any statutory due, and marking it done needs a filing note.

### D2. A finished villa leaves no single set of its records

- **Source:** Procore, [close out a project](https://v2.support.procore.com/product-manuals/admin-project/tutorials/close-out-a-project): extract project information before making the project inactive.
- **Evidence:** documents, the handover pack (`HandoverPack.tsx:28`) and each report's CSV are separate; nothing lists, for one project, the signed agreement, final account, certificate, warranties, drawings, approvals and test records with what is missing.
- **Limitation:** a list with links first; a zip file can wait.
- **Gap:** eighteen months later, in a dispute, the set is assembled from memory and phones.
- **Proposed workflow:** **Project file** on the project: an expected list, each entry "Filed" with a link or "Missing".
- **Acceptance test:** a villa with no signed certificate shows that entry Missing; filing it (QA2) turns it to Filed. Roles see only the documents they may already open.

---

## M13 Analytics

### AN1. A part-built villa distorts the year's profit

- **Source:** Income Tax Department, [ICDS FAQs](https://www.incometaxindia.gov.in/documents/d/guest/FAQs-on-ICDS): construction contracts follow the percentage of completion method (paraphrase). Buildertrend, [work in progress report FAQs](https://buildertrend.com/help-article/work-in-progress-report-faqs/): Over/Under Billing is "The difference between what you've billed and what you've earned."
- **Evidence:** the profit and loss counts income as invoiced and cost as posted (`apps/api/src/reports/financialStatements.ts:118`), and the partners' year end shares that profit (`apps/api/src/reports/partnersYearEnd.ts:127`). No work-in-progress or completion figure exists.
- **Limitation:** method and applicability are the CA's decision. The app supplies a worksheet.
- **Gap:** if 31 March falls mid-villa, billing ahead or behind the work moves profit between years and between partners.
- **Proposed workflow:** a 31 March worksheet per contract: value, cost to date, estimated cost to finish (typed), percent, earned, billed, difference; an optional draft journal and its reversal on 1 April.
- **Acceptance test:** value ₹40,00,000, cost to date ₹18,00,000, to finish ₹14,00,000 gives 56.25% and ₹22,50,000 earned. With ₹20,00,000 billed the draft adds ₹2,50,000. No estimate typed means no figure.

### AN2. No one screen says whether the house can be handed over and what stays open afterwards

- **Source:** Dalux, [coordinating open tasks at project close-out](https://support.dalux.com/hc/en-us/articles/29255490356380-Coordinating-open-tasks-at-project-closeout): a dashboard of open tasks, unfinished inspections and missing handover information, available on mobile.
- **Evidence:** the facts are spread over the handover page (snags), `handoverClientBalance` (client money), work orders and retention, stock, site cash, hires and documents. Design 5 (site quality and handover) covers snags and inspections only (`apps/web/src/dashboards/registry.ts`, id `site-quality-handover`).
- **Limitation:** it reports the books; it does not certify the building.
- **Gap:** the owner asks three people before he promises the client a date.
- **Proposed workflow:** dashboard design 10, **Handover readiness** ([dashboards/pass-10.md](../dashboards/pass-10.md)).
- **Acceptance test:** see that file's checks.

---

## Usability sweep

Walked in the code at a 390 px width for the owner's phone flows: opening the app, approving, checking money and tax dates, and looking at a handover. No real phone was used.

| # | What the owner meets | Where | Fix |
| --- | --- | --- | --- |
| U1 | The bottom tabs are Home, Approvals, Vouchers and Labour. Reports and Receivables are under More | `apps/web/src/nav.ts:131-132` | Put Reports in place of Vouchers for the owner |
| U2 | Profit and loss, balance sheet and other report tables are forced 640 to 760 px wide, so he scrolls sideways | `routes/reports/statements.tsx:130`, `:151`, `:190`; `panels.tsx:242`, `:287` | Stacked rows under 640 px: name and amount first |
| U3 | "Goods received, not billed" opens an empty ledger | `apps/api/src/analytics/monthClose.ts:194` | P2 |
| U4 | "Send today's summary on WhatsApp" is only on the Escalations page | `routes/escalations/EscalationsPage.tsx:308` | Put it on the dashboard header |
| U5 | The bank reconciliation can be printed but not saved as a file to send the CA | `routes/bank/BankRecoPage.tsx:463` | CSV beside Print |
| U6 | A new handover shows everything already ticked | `routes/quality/HandoverPages.tsx:217` | QA2 |
| U7 | **Close** on a project acts on the first tap | `routes/masters/ProjectsTab.tsx:57` | R1 |

---

## Pass 9 carry-overs

- **Real-phone walk:** still open from Passes 6 to 9. P2, R2 and QA2 add phone screens to it.
- **MP RERA quarterly form and date:** still not read. J1 is the yearly statement only.
- **Rule 37 month, TDS on contractor advances, cess, cash limit sections under the 2025 Act:** still wait for the CA.

## Known gaps after this research

- Form numbers under the 2025 Act (140 and 131) need the CA's confirmation before labels change.
- No page was read for audit, income-tax return or GST annual return dates; D1 lets them be typed.
- GSTR-2B to books matching exists and was not re-studied.
- Importing Form 168 or the GST ledgers from files is left out; A1 and A6 use typed figures.
- One reorder level per item and no offline queue, as before.
