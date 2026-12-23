# Pass 9 · Making the first projects run well

Research done on 23 December 2026 on branch `pass-09` at b2a42b1. That commit is Pass 8 on `release-1`, live on erp.urjaai.in since 23 December with migrations to 0076 (there is no 0062).

The company is new. Live data has 3 leads, 2 quotations and few documents, and the first real job is the Ruchika house, a G+1 turnkey villa in Bhopal. So Pass 9 asks one question of every module: **what will the office and the site hit in the next three months on that one villa?** Scale features (per-site reorder levels, bulk bank payments, client portals) wait. Most items finish or join something that already exists, and several remove a dead end or a step.

How each gap was chosen:
- Every gap was confirmed in the code on `pass-09`. Its location is given.
- Nothing repeats a Pass 7 or Pass 8 delivery. Where a gap sits next to one (stage demands, site cash, client extras, the compliance calendar), the evidence says what Pass 8 built and what is still missing.
- Product examples come from the vendors' own help pages: Buildertrend, Procore, Zoho Books, ERPNext and Frappe HR, Tally and Microsoft Dynamics 365 Business Central. Indian law comes from the Income Tax Department, the GST portal tutorials, India Code and the Press Information Bureau.
- Two sources are secondary, and each is marked where used: a Tally glossary page for the GSTIN layout, and a Studycafe report of the 1% construction cess notification (S.O. 2322(E)). Where only a secondary source was found, the item stays "CA to confirm".
- Tax rates, sections and treatments remain "CA to confirm", following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10. Every TDS label carries "CA to confirm: section 393 mapping".
- A usability sweep of the phone flows for the supervisor and the accountant is at the end ([Usability sweep](#usability-sweep)). Items found there are folded into the module they belong to and marked **(U)**.

The [implementation checklist](../../superpowers/plans/2026-12-24-pass-09.md) turns each gap into a test-first item for four groups. Research for dashboard "design 9" is a separate file, [dashboards/pass-09.md](../dashboards/pass-09.md), which another agent is writing.

**Two legal changes since the design.**
1. The Income-tax Act, 2025 replaced the 1961 Act on 1 April 2026, and TDS sections now fall under section 393 (cited in [Pass 8](pass-08.md)). The Income Tax Department's own [limit on cash transactions](https://www.incometaxindia.gov.in/w/prohibited-transaction-in-cash/limit-on-cash-transactions%E2%80%8B) page still describes the rules with 1961 Act numbers (40A(3), 269ST). This file uses those numbers and labels them "CA to confirm the 2025 Act section".
2. The four Labour Codes "have come into force with effect from 21st November 2025 across the country" ([PIB, 18 December 2025](https://pib.gov.in/PressReleasePage.aspx?PRID=2206144)). The building workers' cess now sits in the [Code on Social Security, 2020](https://www.indiacode.nic.in/bitstream/123456789/16823/1/aA2020-36.pdf), not the 1996 Cess Act. This matters for C3.

---

## M1 Quotation

### Q1. A quotation cannot be sent to the client from the app (WhatsApp)

- **Source:** Zoho Books, [WhatsApp integration](https://zoho.com/books/help/integrations/whatsapp-integration.html). Customers can be sent "invoices, sales orders, payment receipts, customer statements, quotes, retainer invoices, credit notes, and sales receipts". With a dynamic template, "the transaction related document will be automatically sent". MDN, [Navigator.share()](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share): "To share files, first test for and call `navigator.canShare()`. Then include the list of files in the call to `navigator.share()`." It needs a secure context and "must be triggered off a UI event like a button click".
- **Evidence:** `QuotationDetailPage.tsx` has the PDF export and a "Mark sent" action (`POST /api/quotations/:id/send`, `sales/quotations.ts:573`), but no WhatsApp button. The only `wa.me` links in the web app are on receipts, client statements, extras, wage slips, snags, party statements, the progress update and the escalation summary. Each builds the link itself: `waNumber` is written twice (`reports/PartyStatementPage.tsx:51`, `site/ProgressUpdatePage.tsx:29`) and imported by five other files.
- **Limitation:** Zoho sends through the WhatsApp Business API. By the owner's ruling Aghora offers only a share button: nothing is sent by the server and no email is set up. A `wa.me` link cannot carry a file, so the PDF goes through the phone's share sheet where `navigator.canShare({ files })` is true (Android Chrome). Elsewhere the PDF downloads and `wa.me` opens with the text.
- **Gap:** both live quotations were sent by hand: download the PDF, open WhatsApp, find the client, attach, type a message, then come back and press "Mark sent". The follow-up date (Pass 7) is set only if someone remembers the last step.
- **Proposed workflow:** a posted quotation gains **Send on WhatsApp**. One press builds the PDF the export already builds, shares it with a short text ("Dear {lead}, our quotation {QT no} v{n} for your {built-up} sq ft house at {location}: Essential ₹x, Smart ₹y, Premium ₹z per sq ft before GST. Valid till {date}. – Aghora Buildcon"), and calls the existing `/send`, which books the follow-up. The lead page gains **WhatsApp** beside Call, which logs a `whatsapp` activity. One shared helper (`whatsappHref`, `shareFile`) replaces the link code in eight files.
- **Acceptance test:** for a quotation to a lead with phone `98260 12345`, the link is `https://wa.me/919826012345?text=…` and the text contains "QT/26-27/0003 v2" and "Valid till 22 Jan 2027". With `canShare` true, `navigator.share` receives one `application/pdf` file named `QT-26-27-0003-v2.pdf`. After the press the quotation shows "Sent" and a follow-up is due in 3 days (`QUOTE_FOLLOW_UP_DAYS`). A draft quotation shows no button.

### Q2. A site visit to the client's plot leaves no photos on the lead

- **Source:** Buildertrend, [lead opportunities overview](https://buildertrend.com/help-article/lead-opportunities-overview/). Photos, videos and documents can be stored in each lead opportunity under Attachments, and "attachments carry over when the lead is converted to a job" (paraphrased on the page).
- **Evidence:** leads have plot area, dimensions and facing (`schemas/sales.ts:61-77`) and a `site_visit` activity kind (`packages/shared/src/sales.ts:119`), but `DOC_TYPES` (`packages/shared/src/permissions.ts:99`) has no `lead`, so nothing can be attached. The DMS cannot hold them either: a `client` document needs a party (`schema/dms.ts:38`), and a lead is not a party until it books.
- **Limitation:** Buildertrend carries the files to the job automatically. Aghora will list the lead's photos on the booking and the project's documents page by reading them, not copying them.
- **Gap:** the person who visits the plot takes photos of the road width, the levels, the neighbours' setbacks and the existing structure. They stay in one phone's gallery, and the estimator quoting from the office never sees them.
- **Proposed workflow:** the lead page gains **Photos and files**, using the existing attachment component with photo shrinking (Pass 7). Logging a site visit offers "Add photos" straight away. Once the lead books, the booking page shows "From the site visit: n photos".
- **Acceptance test:** an office user uploads two photos to a lead; `GET /api/leads/:id` returns `attachments.length === 2`. A supervisor's `POST /api/files` for `docType: 'lead'` returns 403. After conversion, the booking's `leadAttachments` has the same two ids.

---

## M2 Sales and bookings

### B1. A stage done on site is not offered for a demand, and a name mismatch makes every demand look "early" (U)

- **Source:** Buildertrend, [invoice overview](https://buildertrend.com/help-article/invoice-overview/). You can "link each draw to a schedule item, automatically creating Invoice dates for every draw", and "Link the Invoice Due Date to a Schedule Item so payment is due based on the timing of that item."
- **Evidence:** a booking stage's "done on site" comes from `siteEvidence` (`sales/bookings.ts:165-185`). It matches the **name** of the client's payment stage to a work-order milestone or an inspection's milestone key, after `normalizeMilestone`, which only trims and lower-cases (`schemas/quality.ts:138`). The client's default stages are "Plinth", "Slab", "Brick work and plaster" and so on (`packages/shared/src/sales.ts:155`), while a contractor's milestones are typed freely on the work order. When the names differ, the demand route asks for an early reason (`STAGE_NOT_DONE_ON_SITE`, `bookings.ts:714`), even though the site has finished. Nothing lists stages that are done and not yet demanded: the booking page shows "Done on site" per stage (`BookingDetailPage.tsx:245`), and the Pass 7 `demand_overdue` source only watches demands already raised.
- **Limitation:** Buildertrend links draws to schedule dates. Aghora links each client stage to one or more site milestones by choice, and the demand stays a manual press (the office decides when to bill).
- **Gap:** for a G+1 villa, "Slab" is really two slabs, and the contractor's milestones say "First floor roof slab cast". Either the accountant types a false "early" reason, or the demand waits until someone opens the booking. Each week a stage waits, the firm finances the client's house.
- **Proposed workflow:** each booking stage gets **Done when**, a pick from the project's milestone names and passing-inspection keys (several allowed). Without a pick, the name match stays as today. A stage whose site evidence is complete and which has no live demand shows on Receivables under **Ready to demand** with "Raise demand". A new escalation source "Stage done, not demanded" opens a ticket 3 days after the site evidence date, to the accountant then the owner. It carries no project (it names money), so supervisors never see it.
- **Acceptance test:** a booking stage "Slab 1" linked to milestone "Ground floor roof slab cast", achieved on 2027-01-10, appears in `GET /api/sales/ready-to-demand` from that day. Raising its demand needs no early reason. Evaluated on 2027-01-13 with no demand, the source opens one ticket; after the demand is raised it resolves. A supervisor's ticket list is empty.

### B2. A demand reaches the client only as an invoice print with no bank details

- **Source:** the Zoho Books WhatsApp list above includes invoices and payment receipts. [WhatsApp click to chat](https://whatsapp.com/faq/en/general/26000030) opens a chat from `https://wa.me/<number>?text=…` (cited in Pass 8).
- **Evidence:** raising a stage demand makes a draft GST invoice (`bookings.ts:698-740`). `InvoicePrintPage.tsx` prints it, but neither it nor any setting holds the firm's bank account, IFSC or UPI for clients: `DEFAULT_SETTINGS` (`db/seed.ts`) has `company.name`, `company.address`, `company.state_code` and `company.gstin` only. Pass 8 added a reminder only once a stage is overdue (`ClientStatement.tsx:38`).
- **Limitation:** the bank details are typed once by the owner in Settings and are not checked against the bank.
- **Gap:** after the demand is posted, the accountant sends the client a photo of the invoice and types the bank details by hand. Clients pay late because they wait to ask where to pay.
- **Proposed workflow:** Settings gains **Our bank details for clients** (account name, number, IFSC, bank, optional UPI ID). The posted demand invoice gains **Send demand on WhatsApp**, with text "Dear {client}, stage {name} of your house is done. Amount ₹{total} (₹{taxable} + GST ₹{gst}), due by {date}. Pay to {account name}, A/c {no}, IFSC {ifsc}{, UPI {id}}. – Aghora Buildcon", and the invoice PDF where files can be shared. The printed invoice shows the same bank block.
- **Acceptance test:** a ₹4,50,000 stage at 18% shows "₹5,31,000 (₹4,50,000 + GST ₹81,000)" and the IFSC typed in Settings. With no bank details in Settings, the button is replaced by "Add our bank details in Settings first". A draft invoice has no button.

### B3. The client's choices of tiles, sanitary ware and paint have no list, no date and no allowance check

- **Source:** Buildertrend, [selections and allowances overview](https://buildertrend.com/help-article/selections-and-allowances-overview/). "Allowances help you establish budgets for products or materials before final Options have been selected." "If approved Options exceed the Allowance, the Revised budget cost will reflect the overage amount." Options carry due dates.
- **Evidence:** the tier specifications carry allowances as text: "Vitrified tiles, allowance ₹45 per sq ft" (`packages/shared/src/sales.ts:58`), and "Tiles carry a rupee allowance per sq ft" (`:48`). After booking, nothing records what the client chose, by when the site needs it, or whether it costs more than the allowance. Pass 8's client extras (`sales/extras.ts`) price extra work, but nothing feeds them from a choice.
- **Limitation:** Buildertrend lets the client choose in a portal. Aghora has no client login; the client's choice comes on WhatsApp, and by the owner's ruling it is accepted only with the reply filed in Documents, as for extras.
- **Gap:** on a turnkey villa the site stops for the client's tile choice more often than for material. The upgrade is agreed on the phone and later disputed, or never billed.
- **Proposed workflow:** the booking page gains **Client choices**, started from the tier's specification lines (flooring, sanitary and CP fittings, electrical fittings, paint, doors and windows), each with **Needed by** and an optional allowance (₹ per unit and quantity). The office records the choice with the client's WhatsApp reply filed in Documents. When the choice costs more than the allowance, **Add the difference as a client extra** opens Pass 8's extra form filled in. A new escalation source "Client choice needed" opens a ticket 5 days before **Needed by**, to the manager then the owner. It names no money, so it carries the project and the supervisor sees "Waiting for the client's choice: Flooring tiles".
- **Acceptance test:** flooring with an allowance of ₹45 per sq ft on 1,800 sq ft, chosen at ₹60, offers an extra of ₹27,000 ((60 − 45) × 1,800). Recording a choice without a filed reply returns 422 `CHOICE_NEEDS_REPLY`. A choice needed by 2027-02-10 and still open opens a ticket when evaluated on 2027-02-05; the supervisor's text has no "₹".

---

## M3 JV land and RERA

There is no development project on live. These two items finish Pass 8's RERA card and are kept small.

### J1. The RERA account counts money from before it was designated (Pass 8 review M-3, second part)

- **Source:** RERA Act 2016, section 4(2)(l)(D), as in Pass 8 J1: seventy per cent of the amounts realised from allottees goes to a separate account.
- **Evidence:** `reraAccount` sums every debit and credit ever posted to the designated ledger (`jv/rera.ts:44-52`). `projects` stores `rera_account_id` but no date (`schema/masters.ts:101-103`). The Pass 8 review left this open because it "changes the figure the owner reads and needs an owner or CA decision".
- **Limitation:** whether money already in the account at designation may count toward the 70% is for the CA.
- **Gap:** a bank account that already held ₹10 lakh when designated shows no shortfall for the first ₹10 lakh of collections.
- **Proposed workflow:** a project gets **RERA account from (date)**, filled with today when the account is first chosen. "Paid in" and "taken out" count from that date. The card adds one line, "In the account before {date}: ₹x (not counted; CA to confirm)". (Owner decision 2.)
- **Acceptance test:** an account with ₹10,00,000 deposited on 2027-01-05, designated on 2027-01-10, then receipts of ₹7,00,000 on 2027-01-15 against collections of ₹10,00,000, shows paid in ₹7,00,000, short ₹0 and "before 10 Jan 2027: ₹10,00,000". Collections of ₹20,00,000 show short ₹7,00,000.

### J2. The quarterly list of units booked, which the RERA web page needs, is not available

- **Source:** RERA Act 2016, section 11(1) ([India Code](https://www.indiacode.nic.in/bitstream/123456789/19012/1/reraact.pdf)). The promoter must "create his web page on the website of the Authority" and update "quarterly up-to-date the list of number and types of apartments or plots, as the case may be, booked."
- **Evidence:** units have `unit_type` and bookings have dates (`schema/sales.ts`), and the Units page lists them, but no view counts booked units by type for a quarter.
- **Limitation:** MP RERA's own form and due date were not read. The view gives the counts; the filing stays on the portal, and no due date is invented.
- **Proposed workflow:** the JV page of a development project gains **RERA quarterly list**: for a chosen quarter, units by type with total, booked (live bookings at quarter end), booked in the quarter, and available. CSV and print.
- **Acceptance test:** 10 two-bedroom units with 3 booked by 31 December (one cancelled on 20 December) show booked 2, available 8. A turnkey project returns 404 `NOT_A_DEVELOPMENT_PROJECT`.

**Considered and deferred:** paying the landowners' share from the statement still waits for the CA (Pass 8).

---

## M4 Accounts and tax

### A1. Cash payments over ₹10,000 a day to one person, and cash receipts of ₹2 lakh, pass without a word

- **Source:** Income Tax Department, [limit on cash transactions](https://www.incometaxindia.gov.in/w/prohibited-transaction-in-cash/limit-on-cash-transactions%E2%80%8B). Section 40A(3) applies "if the payment or aggregate of payments for an expenditure to a person in a day exceeds Rs. 10,000". Section 269ST "restricts a person (recipient) from receiving an amount of Rs. 2 lakhs or more otherwise than by an account payee cheque" (or electronic means).
- **Evidence:** the voucher service checks site-cash tagging (`vouchers/service.ts:109-113`) and nothing about cash limits. A search for `40A`, `269ST` or a ₹10,000 limit in `vouchers/`, `site/siteCash.ts` and `labour/wages.ts` finds nothing. Cash leaves through 1110 Cash in Hand and 1160 Site Imprest (`db/seed.ts`), both `cashBank: true`.
- **Limitation:** the page names the 1961 Act. The 2025 Act sections and the exceptions in Rule 6DD are for the CA. A site cash spend paid to a shop with no party record cannot be summed by person; it is checked per entry.
- **Gap:** sand, aggregate and labour are paid in cash at site. A ₹12,000 cash payment to one tractor supplier is an expense the CA may disallow, and nobody is told until the tax audit. A client who pays ₹2 lakh in cash exposes the firm to a penalty equal to the amount.
- **Proposed workflow:**
  - On submit and approval of a payment voucher, and on approval of a site cash spend, if cash (1110 or 1160) paid to one party on one date adds up to more than ₹10,000, the screen shows "Cash paid to {party} on {date}: ₹x, above ₹10,000. This expense may be disallowed (section 40A(3), 1961 Act; CA to confirm the 2025 Act section)." It does not block.
  - A receipt (voucher or booking receipt) in cash of ₹2,00,000 or more from one party on one date is refused with 422 `CASH_RECEIPT_LIMIT`, unless the owner records a reason (owner decision 1).
  - Reports gains **Cash above the limits** for a month, listing both kinds.
- **Acceptance test:** cash payments of ₹6,000 and ₹5,000 to the same supplier on 2027-01-12 give one warning naming ₹11,000; ₹6,000 and ₹4,000 give none. A ₹2,00,000 cash booking receipt by the accountant returns 422 `CASH_RECEIPT_LIMIT`; the same by the owner with a reason returns 201 and an audit row; ₹1,99,999 passes.

### A2. TDS labels on bills, running bills and work orders lack the section 393 note (U)

- **Source:** owner ruling carried from Pass 8: "TDS labels carry 'CA to confirm: section 393 mapping'".
- **Evidence:** `TDS_SECTION_393_NOTE` (`packages/shared/src/compliance.ts:18`) is shown only by `escalations/DueDates.tsx` and `analytics/monthClose.ts`. `BillForm.tsx:409` shows "CA to confirm rate" for some sections; `RaBillForm.tsx`, `WoForm.tsx`, `RaBillPrintPage.tsx`, `WoPrintPage.tsx`, `ContractorDetailPage.tsx` and the TDS register show bare "194C". `ReceiptPrintPage.tsx:105` has its own wording.
- **Gap:** a ruling the owner made is applied on two screens out of about twelve.
- **Proposed workflow:** one `tdsSectionLabel(section)` in `packages/shared/src/tds.ts` returns e.g. "194C (CA to confirm: Income-tax Act 2025 section 393 mapping)", using the existing `TDS_SECTION_393_NOTE`. Every screen and print that names a TDS section uses it. A test fails if a `.tsx` file prints a TDS section without it.
- **Acceptance test:** `tdsSectionLabel('194C')` equals "194C (CA to confirm: Income-tax Act 2025 section 393 mapping)". The RA bill print of a bill with 194C TDS contains "section 393 mapping".

### A3. The quarterly TDS statement has no working: deductee rows with PAN and challan

- **Source:** Income Tax Department, [filing of TDS return](https://incometaxindia.gov.in/Documents/Tax-Calendar/Filing-of-TDS-return.htm): Form 26Q is due "31st July", "31st October", "31st January" and "31st May of Next Year". Tally, [Form 26Q](https://help.tallysolutions.com/docs/te9rel63/Tax_India/TDS/Form_26Q.htm): it is the "Quarterly return of TDS in respect of all payments other than salaries", with "details of deductee(s) and challan details relating to deposit of tax".
- **Evidence:** `reports/tdsRegister.ts` gives, for a financial year, months by section (deducted, deposited, due) and parties by section with PAN or "PAN missing" (`:21-45`, `:136-144`). It has no quarter, no row per credit with its date, and no link to the challan. Pass 8's filing record (`compliance_filings`, kind `tds_deposit`) holds the challan number per month.
- **Limitation:** the 2025 Act may rename the form; the statement is prepared by the CA or a TIN facilitation centre from this working. Aghora does not produce the upload file.
- **Gap:** the firm's first quarter with TDS (October to December 2026) is due on 31 January 2027. Its working is a hand-made spreadsheet.
- **Proposed workflow:** the TDS register gains a **Quarter** view and **Statement working (CSV)**: one row per deduction (section, deductee, PAN, date credited, amount credited, TDS, rate, document number), then the challans of the quarter's months from the filing record. Rows with no PAN are marked. Rows of a month with no challan recorded say "Challan not recorded".
- **Acceptance test:** an RA bill of ₹1,00,000 credited on 2026-11-15 with 194C TDS of ₹1,000, and a recorded November deposit with challan `0510308-07122026-00042`, give one deductee row and the challan line for Q3 2026-27. A contractor with no PAN gives the row with "PAN missing (higher TDS may apply)".

**Considered and deferred:** the Rule 37 month (Pass 8 M-4, second part) still waits for the CA.

---

## M5 Procurement

### P1. A delivery cannot be recorded without a purchase order

- **Source:** ERPNext, [buying settings](https://docs.frappe.io/erpnext/buying-settings): "Is Purchase Order required for Purchase Invoice & Receipt creation?" Setting it to "Yes" stops an unlinked purchase receipt, so by default a receipt can be made without one.
- **Evidence:** `grns.purchase_order_id` is `notNull` (`schema/procurement.ts:305`), and `/deliveries/new` takes a `poId` (`router.tsx:343-352`).
- **Limitation:** ERPNext values such a receipt at a rate typed on it. Aghora keeps stock valued at order rates, so the delivery waits as a draft until the office makes the order.
- **Gap:** sand, aggregate and bricks arrive by the tractor-load from local suppliers on a phone call. The supervisor cannot record the load until the office has raised and approved an order, so the challan photo and the count are taken later from memory, or not at all.
- **Proposed workflow:** **Delivery without an order** on the supervisor's phone: supplier (from the site supplier list), items and quantities received, challan number and photo, vehicle. It saves as a draft delivery with no order ("Waiting for an order"). The office sees these on the Deliveries list and Purchase orders, and **Make the order from this delivery** opens the order form filled in (supplier, project, items, quantities). Once that order is approved, the delivery is linked to it and can be posted as any other. A delivery with no order can never be posted (database check).
- **Acceptance test:** a supervisor saves a draft delivery of 3 brass of sand with no order; `POST /api/grns/:id/post` returns 409 `GRN_NEEDS_ORDER`. The office makes the order from it at ₹4,200 per brass; after approval the delivery shows the order, posts, and site stock rises by 3 brass valued ₹12,600.

### P2. No "Enter the supplier's bill" from an order or a delivery (U)

- **Source:** the same ERPNext setting treats the order and receipt as the parents of the invoice.
- **Evidence:** `BillForm.tsx:243-262` fills a bill from an order once the accountant has opened Bills → New, picked the supplier and the project and then the order. `/bills/new` takes no search parameter (`router.tsx:248`). `PoDetailPage.tsx:387` lists bills already made but has no button to make one; `GrnDetailPage.tsx` has none either.
- **Gap:** the accountant enters each supplier bill with four extra choices that the order already knows.
- **Proposed workflow:** the order page (when something is received and not fully billed) and the posted delivery page gain **Enter supplier's bill**, opening `/bills/new?poId=…` with the order's supplier, project and open lines filled in.
- **Acceptance test:** from an order with 100 bags received and 60 billed, the new bill form opens with that supplier and project and one line of 40 bags.

### P3. An approved order cannot be sent to the supplier from the app

- **Source:** Zoho Books' [WhatsApp integration](https://zoho.com/books/help/integrations/whatsapp-integration.html) sends documents to contacts (it names only vendor statements for vendors). MDN Web Share as in Q1.
- **Evidence:** `PoPrintPage.tsx` prints the order; there is no share or `wa.me` in `routes/purchase/`.
- **Proposed workflow:** an approved order gains **Send to supplier on WhatsApp**: the order PDF where files can be shared, and text "PO {no} from Aghora Buildcon for {site}: {n} items, deliver by {date}. Site contact {supervisor phone}." The order records "Sent {date} by {user}".
- **Acceptance test:** the text for an order with 2 lines contains the PO number and "2 items", and contains no rate. A draft order has no button.

---

## M6 Vendors and items

### V1. A GSTIN is checked only for shape, and its PAN is not compared with the party's PAN

- **Source:** Tally glossary, [GSTIN](https://tallysolutions.com/glossary/gstin/) (secondary): "First 2 digits: State code", "Next 10 characters: PAN of the taxpayer", "14th character: Default alphabet 'Z'", "15th character: Check code used for validation". GST portal, [search taxpayer FAQ](https://tutorial.gst.gov.in/userguide/taxpayersdashboard/Search_Taxpayer.htm): searching by GSTIN works "without logging" in and shows "GSTIN/UIN Status", "Legal Name of Business" and "Effective Date of Cancellation".
- **Evidence:** `gstinSchema` checks a regex (`schemas/masters.ts:57`) and the state code (`partyRules`). The PAN typed on the party is never compared with characters 3–12 of its GSTIN, and the check character is never verified. A search for a check-digit routine in `packages/shared` finds none.
- **Limitation:** the GST portal does not publish the check-character method on the pages read. The common mod-36 method is used as a **warning only**, so a wrong implementation can never block a real GSTIN. Whether a GSTIN is active is checked by a person on the portal.
- **Gap:** a GSTIN with one wrong character on a supplier means every bill's input credit fails to match GSTR-2B, and it is found a month later.
- **Proposed workflow:** the party form fills PAN from a new GSTIN, refuses a PAN that differs from the GSTIN's ("The PAN in this GSTIN is ABCDE1234F"), and warns when the check character does not fit ("Check this GSTIN on the GST portal"). A **Check on the GST portal** link opens the portal's search page; the person records "Checked active on {date}".
- **Acceptance test:** GSTIN `23ABCDE1234F1Z5` with PAN `ABCDE1234G` returns 422 `GSTIN_PAN_MISMATCH`. With no PAN, the saved party has PAN `ABCDE1234F`. A GSTIN with a changed last character saves with the warning `GSTIN_CHECK_CHARACTER`.

### V2. A supplier or contractor is not told that a payment was made

- **Source:** the Zoho Books WhatsApp list sends "payment receipts" to customers. For vendors it names only statements, so this is an extension of the same idea.
- **Evidence:** `VoucherDetailPage.tsx` has no share. Pass 8's party statement shares a balance (`PartyStatementPage.tsx:71`), not one payment.
- **Gap:** after each payment the supplier phones to ask whether it was sent and for which bills.
- **Proposed workflow:** a posted payment voucher to a supplier or contractor gains **Send payment advice on WhatsApp**: "Paid ₹{amount} on {date} by {mode} {UTR}. Against: {bill nos, oldest first, as allocated}. Balance with us after this: ₹{open}. – Aghora Buildcon". The bills come from the first-in-first-out allocation that Pass 8's Pay uses, and the text says "oldest bills first".
- **Acceptance test:** a ₹54,000 payment with UTR `HDFC0000123` against open bills of ₹30,000 and ₹40,000 gives "Against: PB-12 ₹30,000, PB-15 ₹24,000 of ₹40,000" and "Balance with us after this: ₹16,000". A payment to a labourer has no button.

### V3. Items must be typed one at a time

- **Source:** Zoho Books, [items](https://www.zoho.com/in/books/help/items/index.md): "If you already have a list of items, you can import them into Zoho Books in the CSV, TSV or XLS format", with Skip or Overwrite for duplicates. [The design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §8 names the Ruchika house quantities CSV as data to seed from.
- **Evidence:** `POST /api/items` takes one item (`procurement/items.ts:172`). There is no import route.
- **Gap:** a G+1 villa needs some 80 to 150 materials. Each takes a form with code, name, category, unit, HSN and GST rate.
- **Proposed workflow:** Items gains **Add from a list**: paste or upload CSV with `code,name,category,uom,hsn,gst_pct`. A preview marks each row New, Same name exists (skipped unless "Create anyway") or Error, and nothing is saved until **Add n items**. All rows go in one transaction.
- **Acceptance test:** three rows, one with GST 18, one with an existing name and one with GST 7, preview as New, Possible duplicate and "GST 7% is not one of the rates in Settings". Confirming adds 1 item. A supervisor gets 403.

---

## M7 Stock and assets

### S1. Material is issued one item per form (U)

- **Source:** ERPNext, [stock entry](https://docs.frappe.io/erpnext/stock-entry): "Select Items and enter a quantity." One entry carries a table of items, and for a Material Issue "The Items will be deducted from the Warehouse set under Source Warehouse."
- **Evidence:** `stockIssueSchema` has a single `itemId` and `qty` (`schemas/procurement.ts:324-341`), and `POST /api/stock/issues` posts one movement and one ST entry (`procurement/stock.ts:100-165`, `:359`).
- **Gap:** for a slab pour the supervisor issues cement, sand, aggregate, steel and binding wire to the same contractor and work order: five forms, each re-choosing project, contractor and order, on a phone with one free hand.
- **Proposed workflow:** the issue form becomes an **issue slip**: project, date, contractor and work order once, then lines of item and quantity. It posts one movement per line inside one transaction under one slip id, so a refusal on any line ("Only 12 bags of cement on hand") saves nothing. The single-item API stays for old clients.
- **Acceptance test:** a slip of cement 20 bags and sand 2 brass creates two ISSUE movements with the same `slipId` and two ST entries. With only 12 bags of cement on hand it returns 422 `INSUFFICIENT_STOCK` naming cement, and no movement is saved.

### S2. A wrong or returned issue cannot be undone

- **Source:** the ERPNext stock entry page: "Once a stock entry is submitted, it can be updated by cancelling and amending the entry."
- **Evidence:** issues post at once with no cancel or return route (`procurement/stock.ts:326-365`); `STOCK_MOVEMENT_TYPES` has no return (`schema/procurement.ts:29`). The only way back is a stock audit adjustment, which loses the contractor and work order.
- **Limitation:** ERPNext cancels and amends. Aghora keeps the posted issue and records a return against it, so the ledger never changes.
- **Gap:** a contractor returns 8 unused bags after the pour, or the supervisor types 50 instead of 5. The contractor's material check (Pass 8, 3.4) then charges him for material he gave back.
- **Proposed workflow:** an issue gains **Return to stock**: quantity up to what was issued less earlier returns, and a reason. It writes a `RETURN` movement with the issue's contractor and work order, at the issue's unit cost, and an ST entry reversing that value (Dr 1195, Cr 5100). The material check counts issues less returns. The supervisor may return on the same day; after that a manager does.
- **Acceptance test:** an issue of 20 bags at ₹380 with 8 returned leaves 12 bags against the order in the material check, and a journal of ₹3,040 Dr 1195 Cr 5100. Returning 13 more returns 422 `RETURN_MORE_THAN_ISSUED`. A supervisor returning a two-day-old issue gets 403.

---

## M8 Civil contracts

### C1. A work order cannot be sent to the contractor from the app

- **Source:** as Q1 and P3.
- **Evidence:** `WoPrintPage.tsx` prints; no share or `wa.me` in `routes/contracts/`. Pass 8 shares only a snag list with a contractor (`quality/defects.ts:171`).
- **Proposed workflow:** an issued work order gains **Send to contractor on WhatsApp** (PDF where files can be shared, text with order number, site, scope lines and quantities, start and finish dates). A posted RA bill gains **Send bill summary**: gross, deductions, TDS (with the section 393 note), net, and "Paid" or "To be paid".
- **Acceptance test:** the work order text contains its number and each line's description; the RA bill text contains "194C (CA to confirm: Income-tax Act 2025 section 393 mapping)" and the net amount.

### C2. The agreed advance on a work order is paid with a hand voucher

- **Source:** Zoho Books, [vendor advance](https://www.zoho.com/in/books/help/payments-made/vendor-advance.html): Payments Made has a Vendor Advance tab with "the reason and percentage of tax deducted at source (if applicable)".
- **Evidence:** a work order has `advancePaise` and a recovery rate (`contracts/work-orders.ts:195-196`), and its page shows the advance paid by reading 1140 for the contractor (`:385`). There is no pay route: the accountant drafts a payment voucher by hand and must pick 1140 and the contractor, or the recovery logic never sees it.
- **Limitation:** whether TDS is deducted on the advance itself or on the bills that recover it is for the CA. This item drafts the voucher without TDS and says so.
- **Gap:** the first contractor on a site always asks for a mobilisation advance. A voucher posted to the wrong ledger leaves "advance to recover" wrong on every running bill.
- **Proposed workflow:** an issued work order with an unpaid agreed advance gains **Pay advance**. It drafts a payment voucher, Dr 1140 for the contractor and the order's project, up to agreed less paid less waiting, linked to the order (as Pass 8 links Pay to bills), with "TDS on advances: CA to confirm. TDS is deducted on the running bills."
- **Acceptance test:** an order with a ₹50,000 advance and nothing paid drafts ₹50,000 on 1140 for the contractor. A second press while it waits returns 409 `NOTHING_LEFT_TO_PAY`. After it posts, the order shows "₹50,000 paid, ₹0 recovered".

### C3. The 1% construction cess is not tracked per project

- **Source:** [Code on Social Security, 2020](https://www.indiacode.nic.in/bitstream/123456789/16823/1/aA2020-36.pdf), section 2(6): building or other construction work does not include work "employing less than ten workers in the preceding twelve months", or "related to own residential purposes of an individual" where "the total cost of such work does not exceed fifty lakhs rupees". Studycafe (secondary), [1% construction cess notification](https://studycafe.in/1-construction-cess-now-mandatory-centre-issues-fresh-labour-code-notification-420487.html): S.O. 2322(E) of 8 May 2026 under section 100(1) says employers "shall pay a cess equal to one per cent. of the total cost of construction."
- **Evidence:** a search for `cess`, `BOCW` and `welfare` in the API and shared code finds only GST cess fields in GSTR-2B. Projects carry no cess status.
- **Limitation:** the notification was read only through a secondary source. Whether the Ruchika house is exempt as an individual's own residence under ₹50 lakh, and who pays when a builder builds it, are for the CA. So this item **shows and records**; it posts nothing.
- **Gap:** if the cess applies, it is 1% of cost and payable to the MP board; the firm would learn of it at assessment.
- **Proposed workflow:** each project gets **Construction cess**: "Applies", "Exempt (reason)" or "CA to confirm" (the default). The contracts summary shows, for "Applies" and "CA to confirm", "1% of cost to date: ₹x", where cost to date is the project's posted 5xxx cost. Paying it is an ordinary voucher.
- **Acceptance test:** a project with ₹20,00,000 posted cost shows ₹20,00,000 and ₹20,000. Marking it "Exempt" without a reason returns 422. Supervisors get 403.

---

## M9 Direct labour

### L1. A new labourer cannot be added from the site (U)

- **Source:** Procore, [add a worker (Android)](https://support.procore.com/procore-mobile-android/user-guide/crews-android/tutorials/add-a-worker-android): from the app, "tap the quick create icon and choose Worker", with first and last name required (paraphrased).
- **Evidence:** the attendance screen with no labourers says "Add them under Masters → Parties → Labour" (`labour/AttendancePage.tsx:468`), but `masters.write` is owner, manager and accountant only (`permissions.ts:6`), and supervisors have no Masters menu (`nav.ts`). A labourer needs a daily rate above zero (`schemas/masters.ts`, `partyRules`), which supervisors are not meant to set.
- **Limitation:** Procore records workers, not wages. Aghora keeps the rate with the office.
- **Gap:** a new mason arrives on Monday. The supervisor cannot mark him present, so his day is written on paper and typed in later, or lost.
- **Proposed workflow:** the attendance screen gains **New labourer**: name, phone (optional), skill. It creates an active labour party with no daily rate, marked "Rate to be set by the office", and he can be marked present at once. The wage sheet refuses to submit while any labourer on it has no rate: "Set the daily rate for 1 new labourer". The office sees new labourers on the Labour page with **Set rate**. (Owner decision 3.)
- **Acceptance test:** a supervisor adds "Ramesh (fictional)", skilled, and marks him present; the party has `dailyRatePaise === null`. Submitting a wage sheet that includes him returns 422 `LABOUR_RATE_MISSING`. After the office sets ₹800, the sheet submits.

### L2. Nobody on site can see how many days each labourer has this week (U)

- **Source:** Frappe HR, [reports](https://docs.frappe.io/hr/human-resources-reports): "Monthly Attendance Sheet shows you the employee-wise attendance status."
- **Evidence:** the API already returns a date range per labourer and drops the rate and wage sheet for supervisors (`attendanceGrid`, `labour/attendance.ts:252-297`; `labour/routes.ts:61-66`). The screen asks for one day only (`AttendancePage.tsx:96-100`), and a search for "week" finds only the weekday label (`:35`). Wage sheets and balances are office-only (`routes.ts:68`, `:142`). So this is a screen to finish, not an API to build.
- **Gap:** on payday each labourer asks the supervisor how many days he has, and the supervisor counts on paper.
- **Proposed workflow:** attendance gains **This week**, reading the existing range for Monday to Sunday: one row per labourer, a mark per day (P, H, A or blank), days worked and OT hours. No rates or money, so supervisors see it for their sites.
- **Acceptance test:** P, P, H, A, P, P from Monday 2027-01-04 gives 4.5 days. The response contains no `ratePaise` or amount field for any role.

---

## M10 Site reporting and site cash

### R1. The supervisor's New menu and phone tabs leave out the Pass 8 site work (U)

- **Source:** Procore's quick create (L1) puts the field user's frequent records one tap away.
- **Evidence:** `createItems` gives a supervisor Indent, Delivery, Measurement, Mark attendance, Daily report, Wastage and Snag (`components/Layout.tsx:71-91`), but not **Issue material** or **Cash spend**, which Pass 8 made daily tasks. The supervisor's phone tabs are Dashboard, Labour, Daily reports and Deliveries (`nav.ts`, `MOBILE_PRIORITY`); Site cash and Site stock sit under More.
- **Gap:** the two money-and-material records a supervisor makes most often take the longest to reach.
- **Proposed workflow:** the New menu adds **Issue material** (`stock.issue`) and **Cash spend** (`site_cash.record`), and **Delivery without an order** (P1). The supervisor's tabs become Dashboard, Labour, Daily reports, Site cash. Deliveries moves under More but stays in New.
- **Acceptance test:** `createItems('supervisor')` includes "Issue material" and "Cash spend"; `mobileNav('supervisor').tabs` paths equal `['/', '/labour', '/dpr', '/site-cash']`.

### R2. The accountant approves site cash but the Approvals inbox never shows it (U)

- **Evidence:** site cash is approved by the owner or the accountant (`permissions.ts:476-481`). `inboxFor` returns an empty list for any role but owner and manager (`approvals/workflow.ts:428-429`), and the header count is fetched only for owners and managers (`components/Layout.tsx:51-55`). The accountant has the Approvals menu (`nav.ts`) and finds it empty.
- **Gap:** checked site cash waits for an accountant who has no list of it, so the supervisor's cash at site does not go down and the next top-up is argued over.
- **Proposed workflow:** the inbox works for the accountant: every registered document whose next step the accountant may take (today: verified site cash; and payment vouchers made by Pay where the rules allow) is listed, with the count in the header and on the phone's Approvals tab for the accountant.
- **Acceptance test:** a site cash spend recorded by a supervisor and checked by a manager appears in the accountant's `GET /api/approvals/inbox`, and not in the supervisor's. The accountant's header shows 1.

---

## M11 Quality and handover

### QA1. Keys can be handed over with the client's last stage unpaid

- **Source:** RERA Act 2016, section 19(6) ([India Code](https://www.indiacode.nic.in/bitstream/123456789/19012/1/reraact.pdf)): allottees "shall be responsible to make necessary payments in the manner and within the time as specified" in the agreement.
- **Evidence:** submitting a handover checks only that every snag is closed and the checklist is handed or explained (`quality/handovers.ts:212-219`). It reads nothing from the booking. The default schedule's last stage is "Handover", 10% (`packages/shared/src/sales.ts:165`).
- **Limitation:** section 19(6) is for registered projects. For a turnkey house the same rule comes from the agreement's payment schedule. The owner may still hand over with money due; the system only makes it a recorded decision.
- **Gap:** once keys are handed over, the last 10% and any agreed extras are much harder to collect.
- **Proposed workflow:** the handover shows "Client balance: demanded ₹x, received ₹y, not yet demanded ₹z (agreed value and agreed extras)". If anything is unpaid or not demanded, only the owner can issue it, with "Hand over with ₹x due" ticked and a note. Managers see the figure and "The owner issues a handover with money due".
- **Acceptance test:** a booking of ₹40,00,000 with ₹36,00,000 received and the Handover stage not demanded: a manager's issue returns 409 `HANDOVER_DUES_OWNER`; the owner's with the tick and a note posts and writes an audit row with ₹4,00,000. Fully paid, the manager issues as today.

### QA2. The client gets nothing to keep at handover

- **Source:** Buildertrend, [warranty overview](https://buildertrend.com/help-article/warranty-overview/): "Active Clients can submit claims directly through their portal."
- **Evidence:** the handover certificate snapshot has the warranties and closed snag count (`schema/quality.ts:205-218`). There is no share, and the client is not told how to report a defect in the defect liability period.
- **Limitation:** there is no client portal. The client reports on WhatsApp and the office opens a DLP ticket, as today.
- **Proposed workflow:** an issued handover gains **Handover pack**: a print and WhatsApp text with the certificate number, DLP end date, each warranty (item, supplier, until), and "To report a defect, WhatsApp {office number} with a photo." The office number is a new setting.
- **Acceptance test:** a handover with two warranties gives a text with both, "DLP till 14 Feb 2028" and the office number; no rupee amount.

---

## M12 Documents and escalation

### D1. Quarterly TDS statements and quarterly GST filing are not on the due list (Pass 8 known gap)

- **Source:** the [TDS return calendar](https://incometaxindia.gov.in/Documents/Tax-Calendar/Filing-of-TDS-return.htm) above. GST portal, [IFF FAQ](https://tutorial.gst.gov.in/userguide/returns/FAQs_IFF.htm): under QRMP "The taxpayer must have opted to file both Form GSTR-1 and Form GSTR-3B, on quarterly frequency", and "For M1 and M2 (first two months of the quarter), IFF is to be filed by 13th of succeeding month."
- **Evidence:** `COMPLIANCE_KINDS` is TDS deposit, GSTR-1 and GSTR-3B, monthly (`packages/shared/src/compliance.ts:9-17`, "Monthly filing assumed. CA to confirm."). `compliance_filings_kind_check` allows only those three (`schema/compliance.ts:21`).
- **Limitation:** the quarterly GSTR-1 and GSTR-3B days for MP were not read from the portal. They are entered in Settings by the owner from the CA, not built in.
- **Gap:** the firm's first 26Q is due on 31 January 2027 and is not tracked. If the CA puts the firm on QRMP, the due list shows monthly returns that do not exist.
- **Proposed workflow:** a new kind **TDS statement (26Q)** per quarter, due 31 July, 31 October, 31 January and 31 May, with the filing record taking the token number. Settings gains **GST filing: monthly or quarterly (QRMP)**. Quarterly shows IFF for the first two months by the 13th and the quarter's GSTR-1 and GSTR-3B on the days entered in Settings ("CA to confirm"). The escalation source and Month close read the same helper.
- **Acceptance test:** `dueDates('2026-12')` includes `{ kind: 'tds_return', period: '2026-Q3', dueOn: '2027-01-31' }`. With QRMP and days 13 and 22 entered, October gives IFF on 2026-11-13 and the quarter gives GSTR-1 on 2027-01-13 and GSTR-3B on 2027-01-22; with QRMP and no days entered, the due list says "Enter the quarterly days in Settings".

### D2. A drawing cannot be shared with a contractor from the documents page

- **Source:** MDN Web Share as in Q1.
- **Evidence:** Pass 8 sends new drawing versions to the site's users and records "Seen on site" (`dms`, migration 0073). `DocumentsPage.tsx` has no share. Contractors are not users.
- **Proposed workflow:** a document version gains **Share on WhatsApp** where files can be shared (the file itself), otherwise a download and a `wa.me` text naming the document and version. Sharing writes an audit row with the contractor, if one was chosen.
- **Acceptance test:** for a PDF drawing version 3, `navigator.share` receives that file; the audit row names the version. Without file sharing, the text contains "version 3".

### D3. Escalation summary lines for the new sources

- **Evidence:** the WhatsApp summary (`alerts/text.ts`) lists each source's count. B1 and B3 add two sources.
- **Proposed workflow:** "Stages ready to demand: n" (office only) and "Client choices due: n" (supervisors too). `supervisorTicket` also excludes `demand_not_raised` by name.

---

## M13 Analytics

### AN1. One company default dashboard for everyone can land a supervisor on a design he cannot use (U)

- **Source:** Microsoft Dynamics 365 Business Central, [manage user profiles](https://learn.microsoft.com/en-us/dynamics365/business-central/admin-users-profiles-roles): "The typical business use of a profile is a role", each profile has "The Role Center that the profile uses", and "Use as default profile" covers users "who aren't assigned a specific role".
- **Evidence:** `dashboard.default_design` is one value for the company (`dashboard/routes.ts:24`). If the owner sets Supplier review, a supervisor's home says "Supplier balances require report access." (`dashboards/SupplierReview.tsx:36`); Month close answers a supervisor with 403 (`MonthClose.tsx:88`). A user can change their own design in My account, but a supervisor is not told.
- **Gap:** the owner picks a design for himself and the accountant, and every supervisor's phone opens on a refusal.
- **Proposed workflow:** Settings → Dashboard gains **Default per role** (owner, manager, accountant, supervisor), each a design the role can read. A design declares the roles it serves; the picker for a role offers only those. The company default stays as the fallback. A user's own choice still wins.
- **Acceptance test:** with the company default "supplier-review" and the supervisor default "site-day", a supervisor's `effective` is "site-day". Saving "month-close" as the supervisor default returns 422 `DESIGN_NOT_FOR_ROLE`.

### AN2. Dashboard design 9

See [docs/research/dashboards/pass-09.md](../dashboards/pass-09.md), which proposes design 9 "Collections". Its "Done, not demanded" widget is the same question as B1, so the plan has it read B1's list. The plan keeps a slot (4.9) and migration 0092 for it.

---

## Usability sweep

Walked in the code and the Pass 8 screenshots at 390 px for the two people who use the app most on a phone: the site supervisor and the accountant. Each finding names where it is fixed.

| # | Who | What happens today | Where | Fix |
| --- | --- | --- | --- | --- |
| U1 | Supervisor | Issue material and Cash spend are not in New; Site cash is under More | `Layout.tsx:86-91`, `nav.ts` | R1 |
| U2 | Supervisor | Five forms to issue the materials for one pour | `schemas/procurement.ts:324` | S1 |
| U3 | Supervisor | "Add them under Masters" points to a menu he does not have | `AttendancePage.tsx:468` | L1 |
| U4 | Supervisor | Home page can open on a refusal | `SupplierReview.tsx:36` | AN1 |
| U5 | Supervisor | A load of sand with no order cannot be recorded | `schema/procurement.ts:305` | P1 |
| U6 | Accountant | Approvals is empty although site cash waits for him | `approvals/workflow.ts:428` | R2 |
| U7 | Accountant | Bills are entered from Bills → New with four choices the order already knows | `router.tsx:248` | P2 |
| U8 | Accountant | Every demand asks "why early" when the stage name differs from the site's milestone | `bookings.ts:714` | B1 |
| U9 | Everyone | TDS sections without the section 393 note on most screens | `BillForm.tsx:409` and others | A2 |
| U10 | Code | Eight files build WhatsApp links, two with their own `waNumber` | see Q1 | Q1 helper, adopted by every group |

Also noted, not changed: the supervisor's attendance, daily report and site cash forms already keep a draft across a closed app (Pass 7, 4.6), and the real-phone walk is still outstanding from Passes 6 to 8.

---

## Pass 8 carry-overs

- **M-3, second part** (RERA from designation): J1.
- **M-4, second part** (Rule 37 month): waits for the CA.
- **Quarterly GST and TDS return dates:** D1.
- **Real-phone walk:** R1, S1, S2, L1, L2 and P1 change the supervisor's phone screens. The Pass 9 review must include the walk Passes 6 to 8 left open.
- **Unassigned site cash** from before Pass 8: the accountant's work after deploy, not code.

## Known gaps after this research

- Mapping TDS labels to section 393 of the 2025 Act waits for the CA (A2 only labels them).
- Rule 37 reversal month, TDS on contractor advances (C2), cess applicability (C3) and the 2025 Act sections for cash limits (A1) wait for the CA.
- Paying the landowners' share from the statement waits for the CA.
- MP RERA's quarterly form and due date were not read (J2 gives the counts only).
- One reorder level per item, not per site. With one live site this waits.
- An offline queue for site forms remains Android-app scope.
- M-11 (supervisors see hire supplier names) stays accepted.
