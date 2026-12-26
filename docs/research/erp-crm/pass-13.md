# Pass 13 · The first months of real use

Research done on 26 December 2026 on branch `pass-13-plan`, based on `pass-13` at 0e3cecc. That commit is Pass 12 (b9f6fd6, the works jobs pass, now going live) plus Pass 13 Group 0 (the T-1 and T-2 fixes, migration 0159; see [reviews/pass-13.md](../../reviews/pass-13.md)).

Pass 12 asked whether the firm can run one trade works job end to end. Pass 13 asks a wider question: **what will hurt in the first months of daily use, across the whole firm?** Supervisors will enter work on phones with weak signal. The office will bill, collect, buy, pay labour and close each month. The owner will read a few screens each morning. The firm is also starting plotting, and a partnership firm has monthly staff as well as daily labour.

In short: most gaps below are small, and each one either removes a daily step from the office or stops money being entered wrong. Five are about tax or law. Each of those is marked **CA to confirm**, and the app warns rather than decides.

How each gap was chosen:
- Every gap was confirmed in the code at 0e3cecc. Its location is given as file and line.
- Nothing repeats a gap or a delivery of Passes 7 to 12. Where a gap sits next to one, the evidence says what exists and what is still missing. The research of Passes 7 to 12 was read for this; for example, a cheque or UTR number on a voucher (Pass 8), WhatsApp demands with bank details (Pass 9) and one reorder level per item exist, and the gaps below start from them.
- The gaps spread over all 13 modules, two or more in each. They favour the first months of real use: phones on site, billing and collections, buying and stock, labour, the month's accounts and tax, what the owner reads, CRM follow-up and clean data.
- Each gap cites a page that was opened in this session: help pages of Jobber, Zoho Books, Zoho Expense, Odoo, ERPNext (Frappe), Procore, TallyPrime and MDN, or an official Indian source (CBIC, the GST Council, the Income Tax Department, India Code, ESIC, a BIS standard, a state financial handbook). Pages were read as text through a page reader, which may serve a stored copy. A product page shows what a product does; it is not advice on Indian law.
- Tax rates, sections and treatments are **CA to confirm**, following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10. Every TDS label carries "CA to confirm: Income-tax Act 2025 section 393 mapping".
- Nothing on the live server was looked at, and no test was run. This is reading only.

The dashboard study for design 13 is a separate file, [dashboards/pass-13.md](../dashboards/pass-13.md).

**Suggested order.** The plan builds this in four groups: (1) the site and the phone (R1, R2, S1, S2, QA1, QA2, D1); (2) money coming in (Q1, Q2, B1 to B4, J1, J2); (3) money going out and tax on it (P1 to P3, V1, C1, C2, L1, L2, A1); (4) the month's close and what the owner reads (A2, A3, V2, D2, AN1, AN2 and design 13). Group 2 adds each project's GST scheme (J1), and Group 3 reads it (A1, P3), so Group 2 comes first.

Paths below are under the repository root.

---

## M1 Quotation

### Q1. A works quotation cannot offer optional items

- **Source:** Jobber, [optional line items on quotes](https://help.getjobber.com/hc/en-us/articles/360046575473). The client can select or clear optional items; the total updates as they do; unselected items read "Not included" and are greyed out on the PDF.
- **Evidence:** a works quotation line has no optional flag (`apps/api/src/db/schema/sales.ts:369-395`). The quotation's total is the sum of all lines, and booking copies every line into the job (`createJobLines`, Pass 12 1.1).
- **Limitation:** no client login exists, so the client says what he picks on WhatsApp or in person and the office ticks it. The turnkey tiers Essential, Smart and Premium are a different kind of choice and stay as they are.
- **Gap:** "waterproofing coat, ₹18 a sq ft, if you want it" needs a second quotation or a line the client may refuse after booking.
- **Proposed workflow:** a works line can be marked **Optional**. The PDF and the WhatsApp text show optional lines below the total, with their own subtotal and "Not included unless you ask". At booking, the office ticks the options the client took; only those become job lines.
- **Acceptance test:** a quotation of ₹40,000 with an optional line of ₹6,000 shows ₹40,000 + GST and "Optional: ₹6,000"; booking with the option ticked makes job lines of ₹46,000; without it, ₹40,000.

### Q2. Our cost rate on the trade list is typed, not worked out

- **Source:** ERPNext, [valuation based on field in BOM](https://docs.frappe.io/erpnext/valuation-based-on-field-in-bom). A bill of materials can take each material's rate from the valuation rate, a price list or the last purchase rate.
- **Evidence:** a trade line's cost rate is typed (`apps/api/src/sales/tradeRates.ts:109`). Pass 12 linked material norms to trade lines (`apps/api/src/db/migrations/0148_trade_rate_norms.sql`), and an item's last prices can be read (`apps/api/src/procurement/items.ts:140`). Nothing puts the two together.
- **Limitation:** the norms are the firm's own figures; a wrong norm gives a wrong cost. Labour per unit is the owner's figure.
- **Gap:** margin on every quotation and on design 12 rests on a cost the owner typed months ago. When cement goes up, nothing says so.
- **Proposed workflow:** a **Rate analysis** panel on a trade line: material rows from its norms (quantity per unit × last paid rate, with the date of that rate), labour per unit, sundries, giving a worked cost. The owner can press **Use as cost rate**. The trade list marks a line whose worked cost is above its typed cost by more than 5%.
- **Acceptance test:** a tile line with norms 1.05 sq ft tile at ₹42 and 0.25 kg adhesive at ₹14, plus labour ₹18, works out at ₹65.60; a line with a norm whose item was never bought reads "No price yet" and does not count as zero.

---

## M2 Sales, bookings and CRM

### B1. A demand carries the UPI ID as text, with no QR code and no amount

- **Source:** NPCI, [UPI linking specification](https://www.labnol.org/files/linking.pdf) (version 1.6, November 2017, marked draft; a copy hosted outside NPCI). A `upi://pay` link has the payee address `pa`, name `pn`, amount `am` and note `tn`; a dynamic QR code carries the amount and bill number.
- **Evidence:** the demand screen prints "UPI {id}" as text (`apps/web/src/routes/invoices/DemandShare.tsx:80`), and the WhatsApp text adds the same (`apps/api/src/sales/demandShare.ts:28-30`). The app already ships a QR library for sign-in codes (`apps/web/src/routes/account/AccountPage.tsx:3`).
- **Limitation:** the spec read is an old draft from a third-party copy. A QR does not prove payment; the receipt is still entered by the office and matched to the bank.
- **Gap:** the client types the UPI ID and the amount by hand, and a wrong amount or a part payment follows.
- **Proposed workflow:** each posted demand and running bill shows a QR code for `upi://pay?pa=…&pn=…&am=…&cu=INR&tn={invoice no}`, on the demand screen and on the print. The share can attach it as an image. Amount is the invoice's unpaid figure.
- **Acceptance test:** a demand of ₹53,100 with ₹10,000 received gives a QR whose text has `am=43100.00` and `tn=` the invoice number; with no UPI ID in Settings no QR is shown and the existing note stays.

### B2. A call about an overdue demand leaves no note and no promised date

- **Source:** Odoo, [follow-up on invoices](https://www.odoo.com/documentation/18.0/applications/finance/accounting/payments/follow_up.html). Each customer has a next reminder date and a responsible person, and "the chatter keeps a full record of all follow-up actions".
- **Evidence:** design 9 lists overdue demands with Remind and Call (`apps/api/src/dashboard/collections.ts:21-40`). Nothing stores what the client said. The lead's follow-up tasks belong to the sale, not to money owed after booking.
- **Limitation:** none.
- **Gap:** "He said he will pay on the 5th" lives in the manager's head. The next call repeats the last one, or no one calls.
- **Proposed workflow:** on an overdue demand, **Log call**: what was said, a promised date and amount (optional), and the next call date. The collections list shows the last note and the promise. A promise not kept by its date raises one reminder to the person who logged it.
- **Acceptance test:** a promise of ₹50,000 by 5 January shows on the demand; if nothing is received by the end of 5 January a reminder appears on 6 January and clears when a receipt posts.

### B3. A cheque that comes back cannot be recorded as returned

- **Source:** Zoho Books, [bounced cheque](https://www.zoho.com/books/kb/banking/bounced-check.html). The payment recorded with the cheque is undone, and the invoice returns to Overdue.
- **Evidence:** a receipt holds a cheque or UTR number as text (`apps/api/src/db/schema/vouchers.ts:32`). It posts to the bank on the receipt date. There is no state for "received, not yet cleared" and no "returned" action.
- **Limitation:** how to recover bank charges from the client is the firm's choice. A returned cheque has legal steps of its own, which the app does not handle.
- **Gap:** a returned cheque is undone with a reversal that does not say why; the demand looks paid until someone notices; the client's receipt was already shared.
- **Proposed workflow:** a cheque receipt carries the cheque date and the client's bank. A **Cheques in hand** list shows cheques dated ahead and not yet deposited. **Returned** on a posted cheque receipt reverses its voucher (maker-checker as any reversal) with the reason, puts the demand back to overdue, and can draft a debit to the client for the bank's charge.
- **Acceptance test:** a ₹2,00,000 cheque marked returned reverses one voucher, the demand reads overdue again, and the receipt print says "Cheque returned on …".

### B4. A finished job asks for nothing, and a referral is not linked to who sent it

- **Source:** Jobber, [Reviews](https://help.getjobber.com/hc/en-us/articles/20621046897559). A review request goes after a job is closed or an invoice is paid, with up to two reminders, and at most once per client every six months.
- **Evidence:** lead sources include `referral` (`apps/api/src/db/schema/sales.ts:25`), but a lead does not say which client referred it (`apps/api/src/db/schema/sales.ts:134-168`). Nothing follows a settled job.
- **Limitation:** messages leave the app only by the share button (owner ruling 1). Nothing is sent by itself.
- **Gap:** a small firm grows by word of mouth, and the app forgets the happy client the day the job is settled.
- **Proposed workflow:** when a works job reads Settled or a turnkey house is handed over, a follow-up task is made for the manager 7 days later: "Ask Mrs A. Sharma for a referral or a Google review", with a WhatsApp text. A new lead from a referral can name the client who sent it; that client's page lists the leads they sent.
- **Acceptance test:** settling a job makes one task due 7 days later; a second job for the same client within six months makes none; a lead with "Referred by" appears on that client's page.

---

## M3 JV land, plotting and RERA

### J1. A plot can be sold only as a tax invoice at the unit GST rate

- **Source:** CBIC, [Circular 177/09/2022-TRU of 3 August 2022](https://delhitradetax.delhi.gov.in/sites/default/files/dvat/universal/178.pdf), paragraphs 14.2 to 14.4: sale of land, including land developed by levelling or laying drainage lines, is covered by Schedule III and does not attract GST; services for developing land are taxable.
- **Evidence:** a unit has a free-text type, a block and a floor, and nothing for a plot's size or road (`apps/api/src/db/schema/sales.ts:439-473`). A unit booking's GST rate must equal `sales.unit_gst_bps` (default 5%) unless the owner signs (`apps/api/src/sales/bookings.ts:478-479`). Every stage demand is a tax invoice line with SAC `DEFAULT_SAC` (`apps/api/src/sales/bookings.ts:871`). A project has no field saying what it sells (`apps/api/src/db/schema/masters.ts:89-114`).
- **Limitation:** the circular was read from a state tax site's copy. Whether a given plot sale is land, a developed plot with taxable development charges, or a plot with a house, is **CA to confirm** for each project. MP RERA's rules for plotted projects were not read.
- **Gap:** the firm is starting plotting. Today the office would charge 5% GST on land, or the owner would override the rate on every booking.
- **Proposed workflow:** each development project records its **GST scheme**: works with input credit, residential at the 5% or 1% rate without credit, or land sale. A unit can be a flat, a house or a plot; a plot records its length, breadth, road width, corner and survey or khasra number. On a land-sale project, a stage demand is raised as a **bill of supply** with no GST, its own number series, and a printed note that GST does not apply to the sale of land, "CA to confirm". Any development charge billed separately stays a tax invoice.
- **Acceptance test:** a plot booking on a land-sale project raises a demand with no GST line and the bill of supply number; the same on a residential project raises a tax invoice at the unit rate; GSTR-1 lists the land sale only in the exempt and non-GST total.

### J2. Registry and stamp money collected for the buyer is taxed as our price

- **Source:** CBIC, [CGST Rules rule 33](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter4/rule33_v1.00.html). Expenditure as a pure agent is left out of the value of supply when it is paid on the recipient's authorisation, shown separately on the invoice, and recovered at actual cost.
- **Evidence:** a unit's "other charges" are added to its price (`apps/api/src/sales/units.ts:26`), and the form's hint is "Parking, club, power backup" (`apps/web/src/routes/sales/UnitsPage.tsx:476`). The booking checks its value against that list price (`apps/api/src/sales/bookings.ts:473`), and GST is worked out on the whole agreement value (`apps/api/src/sales/bookings.ts:326`).
- **Limitation:** whether a given charge (registry fees, stamp duty, electricity deposit, society deposit) meets rule 33 is **CA to confirm**.
- **Gap:** a buyer who asks the firm to pay the registry and stamp duty is charged GST on it, or the money goes outside the books.
- **Proposed workflow:** a booking can hold **Paid for the buyer** charges: what, amount, paid to whom, the buyer's written authority (a filed document) and the receipt. They are demanded on their own lines, outside the taxable value, and posted to a buyer's deposit account, not to revenue. The payment to the registrar or the board clears it.
- **Acceptance test:** ₹3,40,000 of stamp duty collected and paid leaves revenue and GST unchanged, the client's ledger nets to zero for it, and the demand shows it on a separate line headed "Paid on your behalf".

---

## M4 Accounts and tax

### A1. Input credit is claimed by default even on a project sold without credit

- **Source:** GST Council, [FAQ on the real estate sector](https://www.gstcouncil.gov.in/sites/default/files/2024-02/faq-real-estate-sector.pdf), questions 1, 4 and 10: residential apartments in projects from 1 April 2019 pay 5% (or 1% affordable) without input tax credit; ineligible credit is to be reported in GSTR-3B.
- **Evidence:** every purchase bill line is `itc_eligible` true by default (`apps/api/src/db/schema/bills.ts:121`; `apps/web/src/routes/bills/BillForm.tsx:55`), and the GSTR-3B input figure counts those lines (`apps/api/src/reports/gst-summary.ts:222`). A project does not say it is sold without credit (`apps/api/src/db/schema/masters.ts:89-114`).
- **Limitation:** the FAQ is from 2019, and rates have changed since. Which projects take which scheme, and how common costs are split, is **CA to confirm**.
- **Gap:** a cement bill for a flat project at 5% claims credit the firm may not take. The error shows up only at the CA's review, after returns are filed.
- **Proposed workflow:** a purchase bill or RA bill line on a project whose GST scheme (J1) is without credit defaults to **No input credit**, with the reason printed. Changing it to eligible needs the accountant's reason and is audited. The GST summary shows "Credit not taken: project sold without credit" as its own row.
- **Acceptance test:** a bill line on a 5% project defaults to no credit and stays out of GSTR-3B input; a line on a turnkey project still defaults to eligible.

### A2. Several bank lines cannot be matched to one entry, or one line to several

- **Source:** Zoho Books, [match multiple transactions](https://www.zoho.com/books/kb/banking/match_multiple.html). Several book transactions can be matched to one statement line.
- **Evidence:** a statement line matches one journal line (`apps/api/src/db/schema/bank.ts:53-72`, check `bank_statement_lines_matched_check`).
- **Limitation:** the page shows many book entries to one statement line; the reverse (one entry, many statement lines) is our addition.
- **Gap:** a wage sheet paid to 12 labourers by UPI is 12 bank lines and one voucher (Pass 7 L1); a client who pays one demand in two transfers is two bank lines and one receipt; a contractor paid for several bills (Pass 12 V2) is one line and one voucher, but two contractors paid in one bank batch are one line and two vouchers. Each stays unmatched.
- **Proposed workflow:** select statement lines and book lines with equal totals and **Match together**. The group is kept, can be undone, and counts as reconciled.
- **Acceptance test:** 12 lines totalling ₹38,400 match one wage payment of ₹38,400; a group whose sides differ by one rupee is refused with the difference named.

### A3. Monthly expenses are typed afresh every month

- **Source:** Zoho Books, [make an expense recurring](https://www.zoho.com/books/help/expense/other-actions.html). A recurring expense is generated after each interval, from a start date to an end date or with no end.
- **Evidence:** no recurring entry exists anywhere in the app (no table, setting or job; searched `apps/api/src`, `apps/web/src`, `packages/shared/src` for "recurring"). Vouchers are made by hand (`apps/api/src/vouchers/service.ts`).
- **Limitation:** the amount of a utility bill changes each month, so the draft must be editable.
- **Gap:** office rent, the accountant's fee, internet and phone, the site guard: each is typed again, and one is missed before the month closes.
- **Proposed workflow:** **Repeat monthly** on a voucher or purchase bill: day of the month, end date or none. On that day the app makes a **draft** for the maker, never a posted entry, and lists it on Month close. Pausing or ending is one tap.
- **Acceptance test:** rent of ₹15,000 set on the 1st makes one draft on each 1st, not two after a restart, and none after its end date; the draft needs approval as any voucher.

---

## M5 Procurement

### P1. Dealers' quotes are compared on paper before an order

- **Source:** ERPNext, [supplier quotation](https://docs.frappe.io/erpnext/supplier-quotation). A quotation records the supplier's offer; the comparison covers price, tax, freight, delivery and terms; "Do not mark an offer as selected merely because it is cheapest"; the order is made from the chosen quote.
- **Evidence:** a vendor has one standing rate per item with a preferred rank (`apps/api/src/db/schema/procurement.ts:58-80`). There is no record of quotes asked for one indent (procurement routes, `apps/api/src/procurement/purchase-orders.ts:894-980`).
- **Limitation:** small purchases do not need three quotes; the rule should apply above an amount.
- **Gap:** "Why did we buy steel from this dealer at ₹62 when the other said ₹60?" has no answer, and the owner cannot see the other quotes.
- **Proposed workflow:** on an approved indent, **Get quotes**: record two or more dealers' rates, freight, GST, delivery days and a photo of each quote. The comparison shows landed cost per unit. **Order from this quote** drafts the purchase order; choosing one that is not the cheapest landed cost asks for a reason. Above a setting (`po.quotes_required_above_paise`, empty by default), an order without quotes asks the owner.
- **Acceptance test:** two quotes for 2 MT of steel show landed cost per kg; choosing the dearer asks for a reason that the order shows; below the setting no quote is asked.

### P2. An advance paid to a supplier is not tied to its order

- **Source:** ERPNext, [advance payment entry](https://docs.frappe.io/erpnext/advance-payment-entry): "Link a Sales Order or Purchase Order when the advance belongs to a specific commitment"; the advance is then allocated to the invoice.
- **Evidence:** a payment voucher can name a purchase bill, an RA bill or a work order advance, and nothing else (`apps/api/src/db/schema/vouchers.ts:35`, `:54-55`). An advance to a cement dealer is a voucher with no order.
- **Limitation:** settlement stays oldest first over the dealer's bills (Pass 11 decision 3), so the link is for watching, not for allocation.
- **Gap:** when the order is short-closed or the goods do not come, nobody sees that the dealer still holds our money.
- **Proposed workflow:** **Pay advance** on an approved purchase order (up to its value) makes a draft payment linked to it. The order shows "Advance paid ₹… · goods received ₹… · billed ₹…". A short-closed or cancelled order whose advance is more than its bills raises a reminder: "Get ₹… back or adjust it".
- **Acceptance test:** ₹1,00,000 advance on a ₹1,50,000 order, ₹60,000 received and billed, then short-closed: a reminder for ₹40,000; a refund receipt from the dealer clears it.

### P3. The 80% registered-supplier rule on a 5% project is not watched

- **Source:** GST Council, [FAQ on the real estate sector](https://www.gstcouncil.gov.in/sites/default/files/2024-02/faq-real-estate-sector.pdf), questions 8 to 10: a promoter at the new rates must buy at least 80% of inputs and input services from registered suppliers; the shortfall pays tax under reverse charge (18%, with cement at its own rate, given as 28% in 2019).
- **Evidence:** a purchase bill knows its vendor's GSTIN and its project (`apps/api/src/db/schema/bills.ts`), but nothing adds them up per project or year. The cement rate in the FAQ is out of date (rates changed in 2025).
- **Limitation:** what counts in the 80% (land, development rights and some fuels are left out), the period, and the current rates are **CA to confirm**.
- **Gap:** buying sand, aggregate and labour from unregistered sellers is normal on a small site. On a 5% project the tax on the shortfall arrives at the year end, as a surprise.
- **Proposed workflow:** for each project without credit (J1), a **Registered share** card: value bought from registered and unregistered suppliers in the year, the share, and the shortfall in rupees, with "CA to confirm" and a CSV for the CA. Below 85% it turns amber; below 80% it says so on Month close.
- **Acceptance test:** ₹8,00,000 registered and ₹2,50,000 unregistered reads 76.2% and a shortfall of ₹40,000 against 80%; a turnkey project shows no card.

---

## M6 Vendors, items and clean data

### V1. An item has one unit, though it is bought in another

- **Source:** ERPNext, [purchasing in a different unit](https://docs.frappe.io/erpnext/purchasing-in-different-unit). The purchase unit has a conversion factor to the stock unit; "Changing the UOM without checking the rate can multiply or divide the document value incorrectly."
- **Evidence:** an item has one `uom` (`apps/api/src/db/schema/procurement.ts:43`). The app refuses to change it once used, because quantities are stored "without a conversion factor" (`apps/api/src/procurement/items.ts:298`).
- **Limitation:** factors that vary (a trolley of sand, a brass) need the office's judgment each time.
- **Gap:** steel is ordered by the tonne and issued in kg; sand is bought by the brass (100 cft) or the trolley and used by the cft; cement is a bag or 50 kg. The office converts by hand, and stock goes wrong by a factor of 1,000.
- **Proposed workflow:** an item can list other units with a factor ("1 MT = 1,000 kg", "1 brass = 100 cft"). An order, a delivery and a bill line can use any listed unit; the stock record is always in the item's own unit, and both are printed.
- **Acceptance test:** 2 MT of steel ordered at ₹62,000 a tonne receives 2,000 kg into stock at ₹62 a kg; a unit not listed for the item is refused.

### V2. No one screen lists the records that are wrong or missing

- **Source:** Odoo, [Data Cleaning](https://www.odoo.com/documentation/17.0/applications/productivity/data_cleaning.html). Rules find duplicates and badly formatted fields; a dashboard shows each case to merge, fix or discard.
- **Evidence:** checks run only when a record is saved, for example the duplicate party check (`apps/api/src/masters/parties.ts:116-160`). Old records that slipped through, or became wrong later, are not listed anywhere.
- **Limitation:** merging records is not proposed; a wrong pair is fixed by hand or marked "not a duplicate".
- **Gap:** after a month of real use, a contractor with no PAN, an item with no HSN code, a labourer with no rate, two parties with one phone, and a trade line with no cost all hide until they cause a wrong bill.
- **Proposed workflow:** **Data checks** (office): one list of rules, each with its count and the records, each with a link to fix it. Rules: contractor or vendor with bills and no PAN; vendor with no GSTIN state; item used on a bill with no HSN code; labourer with attendance and no rate; two parties with the same phone, GSTIN or PAN; project with no supervisor; trade line with no cost rate; contractor with free-text trades only (Pass 12 4.1). The owner can mark a case "This is right" with a reason.
- **Acceptance test:** a contractor with a posted RA bill and no PAN appears under its rule; adding the PAN removes him; a case marked right stays off the list until the record changes.

---

## M7 Stock and assets

### S1. One reorder level per item, whatever the site

- **Source:** ERPNext, [auto creation of material request](https://docs.frappe.io/erpnext/auto-creation-of-material-request): "the re-order levels are set warehouse-wise".
- **Evidence:** an item has one `reorder_level` (`apps/api/src/db/schema/procurement.ts:46`), read by the low stock list (`apps/api/src/procurement/stock.ts:717`). This is a carried known gap of Passes 8 to 12.
- **Limitation:** none.
- **Gap:** a painting job needs 2 buckets of putty in hand; the villa needs 50 bags of cement. One number cannot serve both, so the low stock list is ignored.
- **Proposed workflow:** a level and an order quantity per item **per site**, set from the site's stock page. The low stock list and the material check read the site's level, and fall back to the item's.
- **Acceptance test:** cement with a villa level of 50 and no level on the painting job lists only the villa when both hold 40 bags.

### S2. A machine hired by the hour or by the trip cannot be recorded or checked

- **Source:** Procore, [create equipment entries](https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-equipment-entries): each entry has hours operating and hours idle, with a cost code and location.
- **Evidence:** a hire's rate is per day or per month only (`packages/shared/src/schemas/inventory.ts:336`; check `equipment_hires_rate_per_check`, `apps/api/src/db/schema/inventory.ts:455`).
- **Limitation:** the hour meter reading is what the operator shows; a photo is the only proof.
- **Gap:** a JCB is billed per hour and a tractor-trolley per trip. The supplier's bill of "11 hours" cannot be checked against anything the site wrote down.
- **Proposed workflow:** a hire's rate can also be per hour or per trip. The supervisor records, each day, the meter at start and end (with photos) or the number of trips. The hire bill check (Pass 8 S3) compares the bill with the recorded hours or trips.
- **Acceptance test:** readings of 1,204.5 and 1,210.0 give 5.5 hours; a bill for 7 hours at ₹1,100 shows "1.5 hours more than recorded (₹1,650)".

---

## M8 Civil labour contracts

### C1. A labour contractor's weekly payment is not tied to his work done

- **Source:** Uttar Pradesh Financial Handbook, [rule 311, payments for work done](https://budget.up.nic.in/Fin_H_Book/volume5/part1/142.html), and its [running account bill, form 34](https://budget.up.nic.in/fin_h_book/volume5/part1/293.html): intermediate payments are limited to a share (75%) of the approximate value of work done, may rest on "superficial or general measurement", and each later bill deducts what was already paid.
- **Evidence:** a work order has one agreed advance, and **Pay advance** pays only what is left of it (`apps/api/src/contracts/advancePay.ts:27-35`). A weekly payment beyond it is an unlinked voucher, which then blocks Pay advance (409 `ADVANCE_UNLINKED`, Pass 12 ruling 9).
- **Limitation:** the handbook is a government rule from another state, read as practice, not law that binds the firm. The share is the owner's choice.
- **Gap:** a labour contractor's gang is paid every Saturday, long before a measured RA bill. The office either raises the agreed advance each week or pays outside the order, and overpays without seeing it.
- **Proposed workflow:** **Weekly payment** on a work order: the office enters the approximate value of work done (or picks the last daily report figures), the app allows up to the order's on-account share (default 75%) of it less what is unpaid already, and makes a draft payment linked to the order. The next RA bill recovers all on-account payments in full and shows them.
- **Acceptance test:** work done ₹40,000 allows ₹30,000; a second week at ₹70,000 allows ₹22,500 more; the RA bill for ₹72,000 recovers ₹52,500 and pays the rest.

### C2. A contractor with no PAN is deducted at the normal TDS rate

- **Source:** Income Tax Department, [rate of tax where section 206AA applies](https://www.incometaxindia.gov.in/w/what-is-the-rate-of-tax-if-provisions-of-section-206aa-are-applicable-): if the recipient does not give his PAN, tax is deducted at the highest of the section's rate, the rate in force, or 20%.
- **Evidence:** the RA bill applies the section's rate from Settings whatever the PAN (`apps/api/src/contracts/ra-bills.ts:208-213`). The TDS register only notes "PAN missing (higher TDS may apply)" afterwards (`apps/api/src/reports/tdsRegister.ts:180`). Purchase bills do the same.
- **Limitation:** the page reads the 1961 Act; the 2025 Act section and rate are **CA to confirm: section 393 mapping**. A labour contractor may hold a PAN the office has not asked for.
- **Gap:** the firm deducts 1% where 20% is due, and the shortfall falls on the firm.
- **Proposed workflow:** a bill with TDS for a party with no PAN shows "No PAN: TDS at the higher rate in Settings, CA to confirm" and applies the setting `tds.no_pan_rate_bps` once the CA fills it in; until then it warns and the bill can be approved only by the owner, with a reason. Adding the PAN before approval returns the normal rate.
- **Acceptance test:** with the setting at 20%, a ₹50,000 RA bill to a contractor with no PAN deducts ₹10,000; with the setting empty, it deducts at the section's rate, warns, and needs the owner.

---

## M9 Direct labour and staff

### L1. Monthly staff have no salary sheet

- **Source:** ESIC, [coverage](https://web.esic.gov.in/web/esic/coverage): the scheme covers employees earning up to ₹21,000 a month in covered establishments, from 10 persons in many states; India Code, [Code on Wages 2019](https://www.indiacode.nic.in/bitstream/123456789/15793/1/aA2019-29.pdf), section 17: monthly wages are paid before the seventh day of the next month.
- **Evidence:** parties are client, vendor, contractor, labour or partner (`packages/shared/src/schemas/masters.ts:34`). The chart of accounts has wages for daily labour (5200) and "Office & Admin" (`apps/api/src/db/seed.ts:84`, `:101`), and no salary account. Searching the code for "salary" finds nothing.
- **Limitation:** whether ESIC or EPF applies to the firm, its MP registration, and TDS on salaries are **CA to confirm**. The firm's head count decides.
- **Gap:** a site engineer, a supervisor on ₹18,000 a month and an office assistant are paid by hand vouchers to "Office & Admin". Their cost never reaches the site that uses them, and an advance to one of them is forgotten.
- **Proposed workflow:** a **Staff** party type and a monthly **Salary sheet**: each person's monthly pay, days absent, advance recovered, deductions (empty until the CA says), net pay, and the site to charge (one or split). It posts through the sheet's own workflow to salaries (site staff to the project, office staff to the office). A sheet not paid by the 7th raises the existing unpaid wages reminder.
- **Acceptance test:** a supervisor on ₹18,000 with 2 days absent in a 30-day month and a ₹2,000 advance nets ₹14,800; posting charges the project and clears the advance; the sheet number is gapless.

### L2. A wage sheet is paid in one go with one reference, though labourers are paid one by one

- **Source:** India Code, [Code on Wages 2019](https://www.indiacode.nic.in/bitstream/123456789/15793/1/aA2019-29.pdf), section 15: wages may be paid in cash, by cheque, by credit to the employee's bank account, or by electronic mode.
- **Evidence:** paying a wage sheet takes one cash or bank account and one cheque or UTR number for all labourers (`packages/shared/src/schemas/labour.ts:97-105`). A labourer's UPI ID has nowhere to go.
- **Limitation:** the payment itself happens in the bank's or phone's app; the ERP records it.
- **Gap:** eight labourers take UPI and four take cash. The office makes the payment twice by hand, and the wage register cannot say who was paid how.
- **Proposed workflow:** **Pay** on a wage sheet lists each labourer with his net pay and his mode: cash (from the chosen cash account), UPI (his UPI ID, a copy button, and the UTR typed back) or bank. One voucher, with one line per mode, and each labourer's reference kept on his line. A labourer's UPI ID is kept on his record. The wage register prints the mode and reference.
- **Acceptance test:** 12 labourers, 8 by UPI and 4 cash, post one voucher with a bank line and a cash line; each UPI labourer's line holds his UTR; the bank side can be matched in one group (A2).

---

## M10 Site reporting and site cash

### R1. **(U)** An entry made with no signal is lost when the app closes

- **Source:** MDN, [offline and background operation](https://developer.mozilla.org/en-US/docs/Web/Progressive_Web_Apps/Guides/Offline_and_background_operation). Background sync asks the service worker to run a task when the device is back online; the browser may retry a limited number of times; a sync can be requested only while the app is open.
- **Evidence:** with no connection the app says "Not saved: … Your entry is still on this screen. Press Save again when there is signal." (`packages/shared/src/messages.ts:560`; `apps/web/src/routes/site/DprForm.tsx:425`). Only attendance keeps a local draft (`apps/web/src/routes/labour/attendanceDraft.ts:32`), and it is deliberately never sent by itself (`apps/web/src/routes/labour/AttendancePage.tsx:229`). Daily reports and site cash creates carry no request id, so a resend could make two (searched `apps/api/src/site/dpr.ts`, `siteCash.ts`). A known gap since Pass 7.
- **Limitation:** background sync is not in every browser, and iPhones in particular cannot be relied on; the queue must work with the app open and say plainly what waits.
- **Gap:** a supervisor in a basement or a village site types a daily report with photos, the phone locks, and the work is gone. He stops trusting the app.
- **Proposed workflow:** an **outbox** on the phone for a daily report, a site cash spend, a job measurement and a delivery without an order: with no signal the entry and its photos are kept on the phone, a bar says "2 entries waiting to send", and they go when the app is open and online, each with its request id, so a retry never makes two. Attendance stays out (its rule stands). The outbox survives the app closing, belongs to the signed-in user and is cleared on sign-out after a warning.
- **Acceptance test:** a daily report saved offline, the app closed and reopened online, is sent once; sending it twice with the same request id makes one report; signing out with entries waiting asks first.

### R2. A spend paid by UPI from the supervisor's own phone is entered as cash

- **Source:** Zoho Expense, [paid through accounts](https://www.zoho.com/expense/help/configuring-preferences/paid-through/): reimbursable expenses (paid by the employee) are separated from expenses paid by a company account.
- **Evidence:** a site cash spend is always paid from the site imprest (1160) (`apps/api/src/site/siteCash.ts:50-51`; `packages/shared/src/schemas/site.ts:303-319`). There is no "paid how".
- **Limitation:** a firm may forbid supervisors paying from their own money; the setting decides.
- **Gap:** sand for ₹1,200 paid by PhonePe from the supervisor's account goes in as cash, the site's cash count then shows ₹1,200 too little, and the supervisor is never paid back, or is paid twice.
- **Proposed workflow:** a spend says **Paid from: site cash / my own UPI**. Own UPI takes the UTR and a screenshot, credits the supervisor's own account (a staff or labour party, L1) instead of 1160, and the office pays it back with the next float or by UPI. The cash count ignores it.
- **Acceptance test:** a ₹1,200 own-UPI spend leaves site cash unchanged, shows ₹1,200 owed to the supervisor, and clears when the office pays it.

---

## M11 Quality and handover

### QA1. Curing and formwork removal after a pour are not dated

- **Source:** BIS, [IS 456:2000](https://law.resource.org/pub/in/bis/S03/is.456.2000.pdf), clause 13.5.1 (keep concrete wet at least 7 days with ordinary Portland cement, at least 10 days with blended cement or in dry, hot weather) and clause 11.3 (forms are not removed before the times of clause 11.3.1, for ordinary Portland cement and normal temperature).
- **Evidence:** curing is one tick in a checklist (`apps/api/src/quality/starter-templates.ts:52`, `:69`, `:86`). A pour is recorded with its date, element and grade for cube tests (`apps/api/src/db/migrations/0072_concrete_cubes.sql`), and nothing is dated from it except the cube tests.
- **Limitation:** the table in clause 11.3.1 was garbled in the copy read, so the app takes the days from the engineer's settings, not from the code. The engineer may set longer times.
- **Gap:** on the villa, the slab props come out early because the contractor needs them on another site, or curing stops on day 4. Nobody on site is reminded.
- **Proposed workflow:** a pour (the existing cube record, or a pour with no cubes) records the cement kind. From the pour date the app dates **Curing until** and **Props out not before**, from Settings (filled by the engineer). Each day of curing, the supervisor ticks "cured today" with an optional photo; a missed day shows on Site day. Removing props earlier asks for the engineer's name.
- **Acceptance test:** a slab poured on 2 January with PPC and settings of 10 days curing and 14 days props reads "Curing until 12 Jan, props out not before 16 Jan"; a day with no tick shows the next morning.

### QA2. Cement and steel arrive with no brand, batch or test certificate recorded

- **Source:** BIS, [IS 456:2000](https://law.resource.org/pub/in/bis/S03/is.456.2000.pdf), clause 10.1.3(a): the quality assurance plan's records include "test reports and manufacturer's certificate for materials".
- **Evidence:** a delivery line holds item, received and rejected quantities and a reason (`apps/api/src/db/schema/procurement.ts:351-371`). Nothing records brand, grade, batch or week of manufacture, or the certificate.
- **Limitation:** the firm decides which items need a certificate; most do not.
- **Gap:** when a cube fails, nobody can say which cement batch or which steel lot went into that slab.
- **Proposed workflow:** an item can be marked **Needs a certificate**. Its delivery line then asks for brand, grade, batch or week number and a photo of the certificate (or "not given", with a reason). The pour (QA1) can name the deliveries it used, and a failed cube lists them.
- **Acceptance test:** a TMT delivery without a certificate photo can be saved only with a reason; a cube below grade lists the batches of the deliveries its pour named.

---

## M12 Documents, messages and escalation

### D1. Every message to a client, contractor or labourer is in English

- **Source:** none needed; the evidence is the app's own texts. The firm works in Bhopal; many clients, contractors and labourers read Hindi first.
- **Evidence:** the share texts for a quotation (`apps/api/src/sales/quotations.ts:901`), a demand (`apps/api/src/sales/demandShare.ts:28-30`), a wage slip (`apps/api/src/labour/wages.ts:251`), a payment advice (`apps/api/src/vouchers/paymentAdvice.ts:20`), a work order and an RA bill (`apps/api/src/contracts/contractorShare.ts:74-81`) and a snag list (`apps/api/src/quality/defects.ts:450`) are English only. No party records a language. Hindi labels are a known gap of Passes 11 and 12.
- **Limitation:** PDFs are not proposed in Hindi: the Devanagari font would push the PDF chunk past its limit (Pass 12 left about 138 KiB under 2 MiB). Screens stay in English.
- **Gap:** a labourer cannot read his wage slip, and a client forwards an English demand to his son to explain.
- **Proposed workflow:** a party has a **language** (English or Hindi). The seven share texts have Hindi versions, chosen by the party's language, with figures and dates kept in the same digits and format. The office can switch the language of one message before sending.
- **Acceptance test:** a wage slip for a labourer set to Hindi is in Hindi, under 1,000 characters, with the same rupee figures as the English one; a client set to English gets English.

### D2. A full disk would stop uploads and backups without warning

- **Source:** Node.js, [file system API](https://nodejs.org/api/fs.html): `fs.statfs` returns a file system's block size and available blocks (`bavail`, `bsize`).
- **Evidence:** the server reports the last backup and its size (`apps/api/src/admin/backupStatus.ts:20`), but never the space left. Every site photo and filed document is stored on the server's disk (`apps/api/src/files/storage.ts`).
- **Limitation:** the live server's disk was not inspected.
- **Gap:** photos are the biggest data the firm makes. When the disk fills, uploads fail one by one, the database may stop, and the nightly backup cannot write.
- **Proposed workflow:** a daily check of free space on the data and file disk. Below 20% free a reminder goes to the owner; below 10% the owner's dashboard says so in red and the backup card shows it. The settings page shows used and free space.
- **Acceptance test:** with free space faked at 15%, one reminder is raised and not repeated the next day; at 25% it clears.

---

## M13 Analytics

### AN1. The owner cannot compare this month with last month

- **Source:** Zoho Books, [compare reports](https://www.zoho.com/books/kb/reports/compare-reports.html): the profit and loss report can be compared with a number of previous periods or years.
- **Evidence:** the profit and loss report takes one date range (`apps/api/src/reports/routes.ts:290`) and has no comparison (`apps/api/src/reports/financialStatements.ts`).
- **Limitation:** in the first months there is little to compare; the screen must say "No earlier month" rather than show 100% growth.
- **Gap:** "Did we make more this month than last?" means running two reports and subtracting.
- **Proposed workflow:** **Compare with** on the profit and loss report: previous month, same month last year, or the last 3 or 6 months, as columns with the change in rupees. A short **Month in figures** card (billed, received, spent by head, profit) on Reports reads from it.
- **Acceptance test:** December against November shows both columns and the change; a head with nothing in November shows a dash, not a percentage.

### AN2. Unusual entries reach the owner only if he reads the whole audit log

- **Source:** TallyPrime, [edit log](https://help.tallysolutions.com/edit-log-for-masters-transactions/) and the [edit log summary report](https://tallysolutions.com/tally/edit-log-summary-report/): counts of altered vouchers and masters, by user and period, with a drill to each change.
- **Evidence:** the audit log is readable and filterable by the owner and the accountant (`apps/api/src/audit/routes.ts:36`), but it lists every change alike. Nothing picks out the ones that move money unusually.
- **Limitation:** an exception is a prompt, not proof of wrongdoing. The list must stay short or it will be ignored.
- **Gap:** a back-dated entry, a reversed receipt, a bank account changed and paid the same week, a cash payment just under the limit, a manual journal to a revenue account: each is legal and each is where a wrong rupee hides. In a small office the maker and checker may be the same two people every day.
- **Proposed workflow:** an **exceptions** read with fixed rules: an entry dated more than 3 days before it was made; a reversal or cancellation of a posted document; a payment to a party whose bank details changed in the last 30 days; a cash payment over 80% of the day limit; a journal voucher touching revenue, cash or bank; an owner's override (a discount, a GST rate, an early demand, a no-PAN bill). Each shows who, when and why. The owner can mark each **Checked**, with an optional note, and it leaves the list. Design 13 shows it.
- **Acceptance test:** a receipt reversed yesterday appears once with its reason; marking it checked removes it for every user and writes an audit row; a normal posted voucher never appears.

---

## Carry-overs from Pass 12

From the "Known gaps" of [reviews/pass-12.md](../../reviews/pass-12.md) and [reviews/pass-11.md](../../reviews/pass-11.md):
- **Taken into this research:** no offline queue (R1); one reorder level per item (S1); Hindi labels (D1, for messages only); old free-text trades of contractors (listed by V2).
- **Real-phone supervisor walk:** still not done. It goes in the Pass 13 review checklist, together with R1 and R2.
- **Supervisors do not see the works reminders:** unchanged by choice (billing is office work).
- **A spend on transport or hire with a trade counts as material** (Pass 12 M-5 remainder): unchanged; R2 adds how a spend was paid, not its cost kind.
- **One GST rate per works job, cost by trade not by line, work in progress of a works booking, the 194C limits, forms 140 and 131, section 393 mapping, TDS on contractor advances, cess, Rule 37 month, cash limit sections:** still wait for the CA or are left as decided.
- **MP RERA quarterly and yearly forms, CPWD measurement book rules, CGST section 31(5):** still not read.

## For the owner and the CA

- **CA:** the GST scheme of each project, whether a plot sale is land (bill of supply) or a taxable supply, and development charges (J1); which charges paid for a buyer meet rule 33 (J2); input credit on projects sold without credit, and how common costs split (A1); the 80% registered-supplier rule, what counts, and today's reverse-charge rates (P3); the higher TDS rate with no PAN under the 2025 Act (C2); ESIC, EPF and TDS on staff salaries (L1).
- **Engineer:** curing days and props-out days by element and cement kind (QA1); which items need a test certificate (QA2).
- **Owner:** the on-account share for labour contractors (C1, default 75%); whether supervisors may pay from their own UPI (R2); who is on monthly salary (L1); which parties get Hindi messages (D1).

## Known gaps after this research

- The live server was not inspected, and no test or screen was run.
- MP RERA's rules for plotted projects were not read (J1). The NPCI specification read is an old draft from a third-party copy (B1).
- The IS 456 table of stripping times was garbled in the copy read (QA1); the days come from the engineer.
- No page was read on how Indian banks format UPI statement lines (A2, L2).
- Hindi share texts are proposed; Hindi screens and Hindi PDFs are not.
