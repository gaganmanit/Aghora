# Pass 12 · Running trade-works jobs end to end

Research done on 25 December 2026 on branch `pass-12` at 39a7109. That commit is Pass 11, which is live at erp.urjaai.in and erp.aghorabuildcon.com.

The firm has started real use and has no posted entry yet. Its first jobs will be small trade works (brickwork, painting, flooring, or any mix) quoted from the trade rate list, and one G+1 turnkey villa. Pass 11 made it possible to **quote** a trade job. Pass 12 asks whether the firm can then **run** it: measure the work on site, bill the client for what was measured, add extra items at list rate, pay the labour contractor line by line, track the material, see the profit on each trade line, close with a final bill, and do all this for many small jobs at once.

In short: a works quotation can be booked and billed by percentage stage, and nothing after that knows the quoted lines. Most gaps below come from that one break. The quotation already prints "Work is measured on site and billed at the rates in this quotation" (`packages/shared/src/trades.ts:280`), and no screen can do it.

How each gap was chosen:
- Every gap was confirmed in the code on `pass-12`. Its location is given as file and line.
- Nothing repeats a Pass 7, 8, 9, 10 or 11 delivery or gap. Where a gap sits next to one, the evidence says what exists and what is still missing. The worthwhile "Known gaps" of the Pass 10 and Pass 11 reviews are taken in (B2, A1, C3).
- Each gap cites a page that was opened: help pages of Buildertrend, Procore, Zoho Books, ERPNext, Tally, Fergus, Tradify and Jobber, or an official Indian source (CBIC, India Code, the GST portal tutorial, the GST Council, the Income Tax Department, the Ministry of Labour). Pages were read as text through a page reader, which may serve a stored copy. A product page shows what a product does; it is not advice on Indian law.
- Tax rates, sections and treatments are "CA to confirm", following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10. Every TDS label carries "CA to confirm: section 393 mapping".
- Nothing on the live server was looked at, and no test was run. This is reading only.
- The daily flow of a manager and a supervisor on a small job is swept at the end ([Usability sweep](#usability-sweep)). Items found there are marked **(U)**.

The dashboard study for design 12 is a separate file, [dashboards/pass-12.md](../dashboards/pass-12.md).

**Suggested order.** Four pieces carry the rest: (1) client-side measurement against the quoted lines (C1); (2) running and final bills from it (B1, B2); (3) extra items by quantity (B3); (4) profit per line (C2, AN1). Do A1 with B1, because both change the invoice lines. Until C1 and B1 exist, bill small jobs by stage, as today.

Paths below are under the repository root.

---

## M1 Quotation

### Q1. Quantities are typed as one number, with no length, breadth and height

- **Source:** Buildertrend, [takeoff measuring tools](https://buildertrend.com/blog/takeoff-measuring-tools/). Area, linear and count measurements are taken first and flow into the estimate.
- **Evidence:** each works line has a single quantity box (`apps/web/src/routes/sales/WorksQuotationForm.tsx:367`). The line stores only `qty` (`apps/api/src/db/schema/sales.ts:362-385`).
- **Limitation:** the takeoff page is about drawings on a screen. A site visit uses a tape, so only the idea of kept measurements carries over.
- **Gap:** the office adds up walls and rooms on paper and types the total. When the client asks "how did you get 1,450 sq ft?" the app cannot say, and the rows are typed again at measurement time.
- **Proposed workflow:** an optional "measure" panel on a line: rows of place, numbers, length, breadth, height or deduction, giving the quantity. Keep the rows with the line. Offer them as the starting rows of the measurement book (C1).
- **Acceptance test:** two walls of 10 x 10 ft less one 3 x 7 ft door gives 179 sq ft; the rows are still there after revising the quotation; a typed quantity with no rows still works.

### Q2. A works quotation cannot be copied to another client

- **Source:** Zoho Books, [other actions on a quote](https://www.zoho.com/us/books/help/quote/other-actions.html). A quote can be cloned.
- **Evidence:** the only way to start from an old quotation is Revise, which makes the next version for the same lead (`apps/api/src/sales/quotations.ts:698`). There is no copy route among the quotation routes (`:675-807`).
- **Limitation:** rates and GST can change between copies, so a copy must reprice from today's list.
- **Gap:** a firm quoting the same bathroom, flat repaint or boundary wall types every line again.
- **Proposed workflow:** "Copy to another lead" keeps trades, descriptions, units and quantities, takes today's list rates and flags each line whose rate differs from the source.
- **Acceptance test:** copy a six-line quotation; the new draft has a new number, version 1, today's rates, and the source is unchanged.

---

## M2 Sales and bookings

### B1. The client cannot be given a running bill for the quantity actually done

- **Source:** Procore, [create an owner invoice](https://support.procore.com/products/online/user-guide/project-level/prime-contracts/tutorials/create-an-owner-invoice) (bills work completed in the period, line by line); Zoho Books, [progress invoice](https://www.zoho.com/us/books/help/quote/progress-invoice.html) (bills per line item and shows what remains); CBIC, [FAQ on GST](https://cbic-gst.gov.in/aces/Documents/faq-on-gst.pdf), chapter 5, question 18, on when to invoice a continuous supply of services.
- **Evidence:** a demand is a percentage stage and makes one invoice line, "... stage (x% of the agreement value)" (`apps/api/src/sales/bookings.ts:766`, `:802`). The quoted lines, their units and their SAC are not read.
- **Limitation:** whether a two-week painting job is a "continuous supply" at all, and when each bill must be raised, is for the CA. The statutory definition read speaks of more than three months with periodic payments; section 31(5) itself was not read.
- **Gap:** the terms promise billing by measurement. The app can only bill 50% and 50%.
- **Proposed workflow:** on a works booking, "Raise running bill" lists each quoted line with quoted, measured (C1), billed before and billed now. The bill is a sales invoice with one line per quoted line. An amount taken at "Start of work" is recovered in proportion. Booking the job keeps a choice: stages or measurement.
- **Acceptance test:** quoted 1,000 sq ft at Rs 12; 400 measured gives a bill of Rs 4,800 plus GST; 650 measured later gives Rs 3,000 only; no quantity can be billed twice.

### B2. A works booking has no final account

- **Source:** Zoho Books, [progress invoice](https://www.zoho.com/us/books/help/quote/progress-invoice.html) ("invoice the remaining balance"); Fergus, [progress payments](https://help.fergus.com/en/articles/10445429-invoicing-progress-payments) (the last invoice takes the remainder).
- **Evidence:** the final account is refused for a works booking with `FINAL_ACCOUNT_BY_TRADE_LATER` (`apps/api/src/sales/finalAccount.ts:66`, `:132`, `:140`), and the screen says it comes later (`apps/web/src/routes/sales/FinalAccount.tsx:102-105`). This is a known gap of the Pass 11 review.
- **Limitation:** none of the pages shows a final account by trade with measured quantities.
- **Gap:** less work than quoted leaves the client over-billed by stages; more work is never billed. The job cannot be closed cleanly.
- **Proposed workflow:** final account by trade: quoted quantity, final measured quantity, rate, amount, extras, less billed, less advances, balance or credit. Build on the existing turnkey final account and client credits.
- **Acceptance test:** 1,000 quoted, 920 measured, 1,000 billed by stage gives a credit note draft for 80 units; the booking reads settled only when the balance is zero.

### B3. Extra and changed work is a lump sum, not quantity at list rate

- **Source:** Buildertrend, [change orders](https://buildertrend.com/help-article/change-order-overview/). A change order holds line items or a flat fee, the client approves it, and it can be invoiced on approval. The page notes that a flat fee is not split to cost codes.
- **Evidence:** an extra is a description and an amount (`packages/shared/src/schemas/sales.ts:505-512`; `apps/api/src/sales/extras.ts:107-110`). Its demand line uses the default SAC and the booking's GST rate (`apps/api/src/sales/extras.ts:187`).
- **Limitation:** client consent is recorded today as a note or a file; no e-signature is proposed.
- **Gap:** "20 sq ft more tile at list rate" is worked out on a calculator. It has no unit, no cost rate, and never appears against its trade.
- **Proposed workflow:** an extra can hold lines picked from the trade rate list (or typed), each with unit, quantity and rate. The total is the sum. A reduction is a negative line. An agreed extra's lines join the job's lines for measurement and billing.
- **Acceptance test:** add 20 sq ft of flooring at list rate; the client's sheet shows unit, quantity and rate; after agreement it can be measured and billed like a quoted line.

### B4. A works job's stages never have site evidence, so demands are always "early"

- **Source:** CBIC, [FAQ on GST](https://cbic-gst.gov.in/aces/Documents/faq-on-gst.pdf), chapter 5, question 18: where payment is linked to an event, the invoice follows the event.
- **Evidence:** a stage counts as done only if its name matches a milestone of a labour contractor's work order or an inspection (`apps/api/src/sales/readyToDemand.ts:34-48`). The works defaults are "Start of work" and "On completion" (`packages/shared/src/trades.ts:272-275`). A demand without a match needs a typed early reason (`apps/api/src/sales/bookings.ts:783`).
- **Limitation:** evidence is a prompt, not proof. A booking advance is not tied to site work at all.
- **Gap:** a job done with the firm's own labour never appears in "ready to demand", and every demand asks why it is early.
- **Proposed workflow:** let a works stage be "on booking", "on first attendance or measurement", or "when all lines are measured", and read these from the records.
- **Acceptance test:** "Start of work" becomes ready after the first attendance on the job, with no early reason; "On completion" stays early while any line is short.

---

## M3 JV land and RERA

### J1. Extra work for a land owner in their own share unit cannot be billed

- **Source:** Buildertrend, [change orders](https://buildertrend.com/help-article/change-order-overview/): extra work is agreed and then invoiced. This is an analogy; the page does not deal with joint ventures.
- **Evidence:** a land owner's share unit cannot be booked (`apps/api/src/sales/bookings.ts:496`), and extras exist only on a booking.
- **Limitation:** this matters only if the firm does a joint-venture project. How the work is taxed is for the CA.
- **Gap:** a land owner who asks for better flooring in their flat has no place to be quoted or billed.
- **Proposed workflow:** allow a works quotation to the land owner tagged with the project and unit, converting to a works job under that project instead of a new one.
- **Acceptance test:** quote extra tiling for unit 201 (owner's share); it bills to the land owner, the cost lands on the JV project, and the unit is still not saleable.

### J2. An extra on a booked flat does not record whether it changes the sanctioned plan

- **Source:** India Code, [RERA Act 2016](https://www.indiacode.nic.in/bitstream/123456789/19012/1/reraact.pdf), section 14(2): no addition or alteration in sanctioned plans and specifications without the allottee's consent; minor changes need an architect's or engineer's verification and intimation; other changes to the building need two-thirds of allottees' written consent.
- **Evidence:** an extra records only description, amount, choice and agreement (`packages/shared/src/schemas/sales.ts:505-512`); nothing about a plan change (`apps/api/src/sales/extras.ts:107-110`).
- **Limitation:** whether section 14 applies to a given project, and MP's rules, are for a RERA consultant. MP RERA forms were not read.
- **Gap:** a moved wall and a tile upgrade look the same on file.
- **Proposed workflow:** on a registered project, ask "Changes the sanctioned plan or specification?" If yes, require the signed consent file and an architect's note before agreeing.
- **Acceptance test:** "yes" with no file is refused; a turnkey villa on the client's own plot is not asked.

---

## M4 Accounts and tax

### A1. One GST rate and one SAC for the whole works job

- **Source:** GST portal, [advisory on HSN validation](https://tutorial.gst.gov.in/downloads/news/updated_advisory_on_hsn_validation_21.01.25.pdf) (from the February 2025 period, a turnover up to Rs 5 crore must report at least 4-digit HSN or SAC in GSTR-1); GST Council, [service rate schedule](https://gstcouncil.gov.in/sites/default/files/2024-02/gstservicerates.pdf), where heading 9954 carries more than one rate.
- **Evidence:** every quotation takes one rate from the setting `sales.gst_bps` (`apps/api/src/sales/quotations.ts:105-110`), though each line keeps its own `sac` and `gstBps` (`apps/api/src/db/schema/sales.ts:362-385`). The demand uses `DEFAULT_SAC` and the booking's rate (`apps/api/src/sales/bookings.ts:802`). A code comment says per-line GST waits for the CA (`packages/shared/src/trades.ts:374-375`). Known gap of the Pass 11 review.
- **Limitation:** the correct rate and SAC for labour-only, labour with material, and each trade are **CA to confirm**. The schedule read is a stored file and may be out of date.
- **Gap:** if the CA says two trades differ, the app cannot quote or bill it. Today it only warns.
- **Proposed workflow:** after the CA answers, carry each line's SAC and rate from the list into the quotation, the running bill and the final account. Print a rate-wise summary. Invoices already hold a rate per line.
- **Acceptance test:** two lines at different rates give two tax rows on the PDF, and GSTR-1's HSN summary shows both.

### A2. TDS on a labour contractor ignores the 194C limits

- **Source:** Income Tax Department, [minimum amounts for TDS](https://www.incometaxindia.gov.in/w/is-there-any-minimum-amount-upto-which-tax-is-not-deducted-) (no TDS under 194C when a single payment is not above Rs 30,000 and the year's total is not above Rs 1,00,000); ERPNext, [tax withholding category](https://docs.erpnext.com/docs/user/manual/en/tax-withholding-category) (single and cumulative thresholds).
- **Evidence:** a RA bill applies the section's rate whenever the work order has a section (`apps/api/src/contracts/ra-bills.ts:206-211`). No threshold is read there or in the TDS code.
- **Limitation:** the page names the older Income-tax Act. The limits and the section under the 2025 Act are **CA to confirm: section 393 mapping**. Deducting early is not unlawful, but it takes money from a small labour contractor who must then claim it back.
- **Gap:** small painting and tiling bills are exactly the ones below the limit.
- **Proposed workflow:** two settings for the limits, filled only after the CA confirms. Below both, the bill shows "TDS not deducted: below limit"; on crossing the yearly limit it asks about catching up earlier bills.
- **Acceptance test:** a Rs 20,000 bill, first of the year, deducts nothing; the bill that takes the year past Rs 1,00,000 deducts and says why.

---

## M5 Procurement

### P1. No material list comes from a quoted job

- **Source:** ERPNext, [material request](https://docs.frappe.io/erpnext/material-request.md): a submitted sales order can create a purchase material request for the customer's items.
- **Evidence:** material norms are used only for items of a labour contractor's work order (`apps/api/src/contracts/materialCheck.ts:104`, `:123`). No sales code reads them. An indent is item, quantity and note, typed by hand (`apps/api/src/db/schema/procurement.ts:149-164`).
- **Limitation:** norms need to be entered and checked by the firm; wrong norms give wrong orders.
- **Gap:** 1,450 sq ft of tile work does not suggest tile, adhesive or grout.
- **Proposed workflow:** link a trade rate to a material norm. On a works job, "Draft indent" multiplies the open quantity by the norm and leaves the office to edit it.
- **Acceptance test:** 100 units with a norm of 1.1 drafts 110; a line with no norm is listed as "no norm", not skipped.

### P2. Material bought with site cash records no item

- **Source:** Buildertrend, [purchase orders and bills](https://buildertrend.com/help-article/purchase-orders-bills-overview/): a bill from a receipt is coded to a cost code and job.
- **Evidence:** a site cash spend is a head, an amount and a note (`packages/shared/src/schemas/site.ts:301-311`). A goods receipt without an order needs a vendor (`packages/shared/src/schemas/procurement.ts:330-334`).
- **Limitation:** not every Rs 200 purchase is worth an item line.
- **Gap:** small jobs buy much of their material this way, so material per trade and rate history miss it.
- **Proposed workflow:** an optional "what was bought" on a site cash spend: item, quantity, trade. It counts in the job's material and is marked "bought in cash, not in stock".
- **Acceptance test:** Rs 850 of putty appears under the putty line of the job; the books are unchanged.

---

## M6 Vendors and items

### V1. A labour contractor cannot be picked by trade or compared with our cost

- **Source:** ERPNext, [item price](https://docs.erpnext.com/docs/user/manual/en/item-price): a buying price list can be for a named supplier.
- **Evidence:** a contractor's trades are free text (`apps/api/src/db/schema/contracts.ts:47`; `apps/web/src/routes/contracts/ContractorsPage.tsx:319`). Rate card items carry no trade (`apps/api/src/db/schema/contracts.ts:108`). The work order form shows the text only (`apps/web/src/routes/contracts/WoForm.tsx:821`).
- **Limitation:** past text entries need tidying by hand.
- **Gap:** "who does false ceiling, and at what rate?" has no answer, and nothing compares the rate with the trade list's cost.
- **Proposed workflow:** pick trades from the same list as the rate list; let a rate card item name its trade; show each contractor's rate beside our cost when building a work order (owner and manager only).
- **Acceptance test:** filtering by "Painting" lists two contractors with their rates; a rate above our cost is marked.

### V2. A labour contractor with bills on several jobs is paid one bill at a time

- **Source:** Zoho Books, [one payment for several bills](https://www.zoho.com/us/books/kb/payments/multi-payment.html).
- **Evidence:** payment is per RA bill (route `/api/ra-bills/:id/pay`, `apps/api/src/contracts/ra-bills.ts:716`). The contractor page shows "Payable now" but no pay action (`apps/web/src/routes/contracts/ContractorDetailPage.tsx:160`).
- **Limitation:** TDS is already taken at the bill, so the payment only settles.
- **Gap:** one Saturday transfer for four jobs becomes four vouchers that do not match the bank line.
- **Proposed workflow:** "Pay" on the contractor page: tick bills, one bank amount, one voucher with one party line per job.
- **Acceptance test:** Rs 42,000 across three bills posts one voucher, settles all three, and matches one bank statement line.

---

## M7 Stock and assets

### S1. Material supplied by the client cannot be received or tracked

- **Source:** ERPNext, [subcontracting inward](https://docs.frappe.io/erpnext/subcontracting-inward): raw material received from the customer is recorded without affecting the books.
- **Evidence:** the only receipt without an order needs a vendor, and is a purchase (`packages/shared/src/schemas/procurement.ts:330-334`).
- **Limitation:** the value of free material in the tax value of the service is a CA question.
- **Gap:** on a laying-only job, the client's tiles arrive with no record of how many came, broke or were left.
- **Proposed workflow:** "Client material" on a job: received, used, returned, broken, in quantity only, with a photo and no value.
- **Acceptance test:** receive 500 tiles, use 470, return 30; the balance is zero and no journal entry exists.

### S2. A stock issue does not say which trade or line it was for

- **Source:** Procore, [quantity entries](https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-quantity-entries): each quantity carries a cost code and location.
- **Evidence:** an issue holds project, item, quantity, note, contractor and work order (`packages/shared/src/schemas/procurement.ts:352-365`).
- **Limitation:** cement serves several trades; some issues will stay unassigned.
- **Gap:** material cost cannot be read per trade line, only per project.
- **Proposed workflow:** on a works job, ask for the trade (pre-picked when the item or the work order points to one). Keep "not assigned" as a visible row.
- **Acceptance test:** issues to two trades show separately in the job's P&L, and the three rows add up to the project's material cost.

---

## M8 Civil contracts

### C1. There is no measurement book against what the client was quoted

- **Source:** Procore, [productivity entries](https://en-ca.support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-productivity-entries): the site records quantity put in place against a contract line item.
- **Evidence:** a measurement book requires a work order and a contractor (`apps/api/src/db/schema/contracts.ts:282-293`; `apps/api/src/contracts/measurements.ts:60`, `:81`; `apps/web/src/routes/contracts/MeasurementsPage.tsx:129`). Its lines point at work order items only.
- **Limitation:** CPWD's measurement-book rules could not be read (see Known gaps), so nothing here claims to follow them.
- **Gap:** a job done with the firm's own labour cannot be measured at all. Even with a labour contractor, what is measured is his scope, not the client's.
- **Proposed workflow:** a job measurement: date, photos, rows against quoted lines (place, numbers, length, breadth, height, quantity). Partial entries add up. The supervisor records, the manager verifies. Running total against quoted, with a warning past quoted that asks for an extra (B3). One tap copies verified rows into the contractor's measurement book at his rate.
- **Acceptance test:** two entries of 300 and 250 sq ft show 550 of 1,000; the supervisor sees no money; a verified entry cannot be edited, only reversed.

### C2. A work order is not built from the quoted lines, so no line shows profit

- **Source:** Procore, [schedule of values from the budget](https://support.procore.com/products/online/user-guide/project-level/prime-contracts/tutorials/create-a-prime-contract-sov-from-the-project-budget) (each budget line makes a contract line); Buildertrend, [purchase orders](https://buildertrend.com/help-article/purchase-orders-bills-overview/) (a PO made from the estimate).
- **Evidence:** work order items come from a rate card (`apps/api/src/contracts/work-orders.ts:166`; `apps/api/src/db/schema/contracts.ts:196-204`). Nothing links them to a quotation line.
- **Limitation:** the contractor's units may differ from the client's (per wall area against per floor area).
- **Gap:** the office types the lines again, and no one is warned when the labour rate is above the cost the quotation assumed.
- **Proposed workflow:** "Work order for this job": tick quoted lines, keep the link on each item, type or take the contractor's rate, warn above our cost.
- **Acceptance test:** two ticked lines give a work order with two linked items; a rate above cost shows a warning and still saves with a reason.

### C3. An advance already with a labour contractor is not linked to any work order

- **Source:** Zoho Books, [opening vendor advance](https://www.zoho.com/us/books/kb/opening-balance/excess-payment.html): it shows as unused credit of that vendor, ready to apply.
- **Evidence:** a RA bill recovers only the advance written on its own work order (`apps/api/src/contracts/ra-bills.ts:218`), and then caps it by the ledger balance (`:219`). An opening advance on 1140 has no work order. Known gap of the Pass 11 review.
- **Limitation:** TDS on contractor advances is still open with the CA.
- **Gap:** money already paid is never taken back from the bill unless someone remembers.
- **Proposed workflow:** when a work order is made, show the contractor's unlinked advance and let the office apply part of it.
- **Acceptance test:** an opening advance of Rs 10,000 applied to a work order is recovered on its first bills and not offered again.

---

## M9 Direct labour

### L1. A labourer cannot work half a day on each of two jobs

- **Source:** Tradify, [costs and profitability on jobs](https://help.tradifyhq.com/hc/en-us/articles/50626376797849-Understand-Costs-Profitability-on-Jobs) (time logged to each job); Ministry of Labour, [labour codes handbook](https://www.labour.gov.in/static/uploads/2026/02/83978455025732b99b0165def80ab171.pdf) (attendance register cum muster roll, kept five years).
- **Evidence:** one attendance row per labourer per day (`apps/api/src/db/schema/labour.ts:147`). A second project is refused with `ATTENDANCE_CONFLICT` (`apps/api/src/labour/attendance.ts:127`, `:204`).
- **Limitation:** the handbook leaves the daily fields to the rules; MP's rules were not read. The one-row rule also stops double pay, which must stay.
- **Gap:** small jobs are done half a day at a time. One job gets the whole cost and the other none.
- **Proposed workflow:** allow two half rows on two projects, with the day's total never above one full day plus overtime.
- **Acceptance test:** half on A and half on B pays one day; a third row or two full days is refused.

### L2. Own labour cost cannot be read per trade line

- **Source:** Tradify, [costs and profitability on jobs](https://help.tradifyhq.com/hc/en-us/articles/50626376797849-Understand-Costs-Profitability-on-Jobs): actual cost includes time logged to the job.
- **Evidence:** attendance may name a project task (`apps/api/src/db/schema/labour.ts:143`), and tasks are typed by hand per project (`apps/api/src/db/schema/site.ts:34`). They are not made from the quotation.
- **Limitation:** asking for a trade on every row slows marking.
- **Gap:** a brickwork and painting job shows one labour figure.
- **Proposed workflow:** make one task per quoted trade when the job is created; let the supervisor set it for the whole gang in one tap.
- **Acceptance test:** wages of ten rows split across two trades and match the project's wage cost.

---

## M10 Site reporting and site cash

### R1. **(U)** The supervisor cannot see what the job includes

- **Source:** Procore, [schedule of values on mobile](https://support.procore.com/procore-mobile-android/user-guide/commitments-android/tutorials/view-a-commitments-schedule-of-values-sov-android); Jobber, [field workers](https://help.getjobber.com/en/articles/fieldworkers-how-jobber-works-for-different-roles-in-a-company/) (they see the job and its checklists; prices only with permission).
- **Evidence:** quotations and bookings are office screens (`apps/web/src/nav.ts:67-71`). The only scope a supervisor can reach is a contractor's work order.
- **Limitation:** rates must stay hidden, and the read must be filtered on the server.
- **Gap:** the scope reaches the site by phone call. Unquoted work is done for free.
- **Proposed workflow:** a "Job" screen for the assigned supervisor: client, address, each line's description, quantity, unit and place, done so far, agreed extras. No money.
- **Acceptance test:** the response holds no rate or amount field; another site's job returns 404.

### R2. The daily report's quantities do not reach the client's lines

- **Source:** Procore, [productivity entries](https://en-ca.support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-productivity-entries).
- **Evidence:** a report's work row links to a work order item or a norm, not to a quoted line (`apps/api/src/db/schema/site.ts:139-153`). The client's progress update takes work text and contractor milestones, with no quantities (`apps/api/src/site/progressUpdate.ts:47-72`).
- **Limitation:** a daily estimate is rougher than a measurement and must never be billed.
- **Gap:** "what is left?" cannot be answered between measurements.
- **Proposed workflow:** on a works job, the report's activity can be picked from the job's lines, with a rough quantity. Show it beside measured, marked "from daily reports".
- **Acceptance test:** picking a line fills unit and name; billing ignores these quantities.

---

## M11 Quality and handover

### QA1. Trades such as painting have no checklist, and none is picked from the quotation

- **Source:** Procore, [add inspection templates to a project](https://support.procore.com/products/online/user-guide/project-level/inspections/tutorials/add-company-level-inspection-templates-to-your-project): templates can be filtered by trade.
- **Evidence:** the starter list has brickwork, plaster and flooring, but no painting, false ceiling, doors and windows or demolition template; paint is one line inside "Finishing before handover" (`apps/api/src/quality/starter-templates.ts:102`, `:117`, `:175`, `:189-196`). The project's plan is a hand-picked list (`apps/api/src/quality/inspectionPlan.ts:21`).
- **Limitation:** the check items should come from the firm's engineer.
- **Gap:** a painting job starts with an empty plan.
- **Proposed workflow:** tag templates with a trade; add the missing starters; preselect the plan from the job's trades.
- **Acceptance test:** a brickwork and painting job proposes those two checklists and no RCC ones.

### QA2. Handing over a painting job uses the house checklist

- **Source:** Buildertrend, [job management](https://buildertrend.com/help-article/job-management/): a job has a warranty status of its own.
- **Evidence:** handover needs a "unit" (`apps/web/src/routes/quality/HandoverPages.tsx:187`) and prefills "Main door and room keys", meter readings and occupancy papers (`packages/shared/src/schemas/quality.ts:93-100`; `HandoverPages.tsx:278`). The defect period defaults to 12 months (`apps/api/src/quality/dlpDefault.ts:61`), and the works terms mention none (`packages/shared/src/trades.ts:278-285`).
- **Limitation:** how long a defect period a trade job should carry is the owner's decision.
- **Gap:** the client is handed a list that does not fit, and a promise they never saw is recorded.
- **Proposed workflow:** a works completion note: lines and final quantities, snags closed, client's signature, and a defect period that the owner sets and the quotation prints.
- **Acceptance test:** no unit or door keys asked; the months on the note match the printed terms; "none" is allowed and printed.

---

## M12 Documents and escalation

### D1. The client does not confirm the measured quantity before the bill

- **Source:** Buildertrend, [change orders](https://buildertrend.com/help-article/change-order-overview/): the client approves, with a signature, before invoicing.
- **Evidence:** no client measurement exists, and the only client acceptance on a booking is for extras (`apps/api/src/db/schema/sales.ts:664-693`).
- **Limitation:** a signature on paper photographed back is enough; no client login is proposed.
- **Gap:** a quantity dispute appears after the invoice and needs a credit note.
- **Proposed workflow:** a measurement sheet PDF (quantities, optional rates, signature line) to share by the phone's share button; attach the signed copy. The bill screen says "not signed by client" when it is missing.
- **Acceptance test:** the PDF's totals equal the verified rows; billing without a signed copy asks for a reason.

### D2. Nothing reminds anyone of work done and not billed

- **Source:** Jobber, [jobs list and key metrics](https://help.getjobber.com/hc/en-us/articles/39133110680343-Jobs-List-Page-and-Key-Metrics): a job status "Requires Invoicing".
- **Evidence:** the escalation sources include a stage demand not raised (`apps/api/src/sales/readyToDemand.ts:118`), which never fires for works with own labour (B4). Nothing watches measured or finished work (`apps/api/src/alerts/escalations.ts:295`).
- **Limitation:** depends on C1.
- **Gap:** with many small jobs, the last bill is the one forgotten.
- **Proposed workflow:** two alerts: measured and not billed for 7 days; all lines measured and no final account for 14 days.
- **Acceptance test:** each appears once, goes to the manager, and clears when the bill is posted.

---

## M13 Analytics

### AN1. There is no page for one job's profit, on the phone or elsewhere

- **Source:** Tally, [job work analysis](https://help.tallysolutions.com/job-work-analysis/) (revenue, cost and profit per job, broken up); Tradify, [costs and profitability](https://help.tradifyhq.com/hc/en-us/articles/50626376797849-Understand-Costs-Profitability-on-Jobs) (quoted against actual).
- **Evidence:** project cost is a date-range report over all projects, split by account head (`apps/api/src/reports/project-cost.ts:27-40`; `apps/web/src/routes/reports/panels.tsx:426`). Project pages are only setup, RERA and file (`apps/web/src/router.tsx:828`, `:951`, `:970`, `:1014`).
- **Limitation:** shared costs cannot honestly be split to lines.
- **Gap:** the owner cannot open a job and see whether painting made money.
- **Proposed workflow:** a job page: per line, quoted, measured, billed, labour, material and margin against our cost rate, plus "not assigned". See design 12.
- **Acceptance test:** line costs plus "not assigned" equal the ledger's project cost; the page reads in one column at 390 px.

### AN2. A works job cannot get its budget from the quotation

- **Source:** Buildertrend, [job costing budget](https://buildertrend.com/help-article/job-costing-budget-overview/): the estimate is sent to the budget.
- **Evidence:** the read joins the accepted tier (`apps/api/src/analytics/routes.ts:88`). A works booking has none, so it answers `NO_QUOTED_BOOKING` (`:92`), although its lines carry cost rates.
- **Limitation:** cost rate is one figure per line; the split into material and labour uses the existing setting.
- **Gap:** project setup asks for a budget that the app has the data for and will not fill. **(U)**
- **Proposed workflow:** for a works booking, total quantity x cost rate over the lines, then the same split.
- **Acceptance test:** two lines of Rs 8,000 and Rs 12,000 cost give a Rs 20,000 budget; a line with no cost rate is named.

### AN3. **(U)** Many small jobs cannot be listed or filtered

- **Source:** Buildertrend, [job management](https://buildertrend.com/help-article/job-management/) (filters, chosen columns; Open, Warranty and Closed; closed hidden); Jobber, [jobs list](https://help.getjobber.com/hc/en-us/articles/39133110680343-Jobs-List-Page-and-Key-Metrics) (status and type filters, search).
- **Evidence:** the booking filter offers "Turnkey houses" or "Unit sales", with no trade works (`apps/web/src/routes/sales/BookingsPage.tsx:151-153`), and the phone card calls a works job "Turnkey" (`:168`). The projects list has search only (`apps/web/src/routes/masters/ProjectsTab.tsx:36`) and returns closed ones too (`apps/api/src/masters/projects.ts:39-47`).
- **Limitation:** none.
- **Gap:** after a few months, live jobs are lost among finished ones.
- **Proposed workflow:** a "Trade works" kind and label; status filter (running, finished not billed, awaiting payment, closed); closed hidden by default.
- **Acceptance test:** filtering "Trade works, running" shows only those; a closed job appears only when asked.

---

## Usability sweep

Walked in the code, not on a real phone or with real users. The flow: a painting and flooring job from quotation to money.

| # | Who and what they meet | Where | Fix |
| --- | --- | --- | --- |
| U1 | Manager: adds up room quantities on paper before typing | `routes/sales/WorksQuotationForm.tsx:367` | Q1 |
| U2 | Manager: project code is proposed as `TK-SURNAME`, so a second job for the same client, or another with that surname, is refused as a duplicate | `routes/sales/ConvertDrawer.tsx:20` | Propose the next free code, `TK-SHARMA-2` |
| U3 | Manager: a repaint is named "Sharma Residence" | `routes/sales/ConvertDrawer.tsx:113` | Name from surname and trades: "Sharma: painting, flooring" |
| U4 | Manager: setup asks for a budget that "from quotation" refuses | `api/src/analytics/routes.ts:92` | AN2 |
| U5 | Manager: every job needs its own supervisor assignment | project setup | Offer "assign my usual supervisor" at conversion |
| U6 | Supervisor: cannot see the scope | `nav.ts:67-71` | R1 |
| U7 | Supervisor: two jobs in one day, but a labourer can be marked on only one | `api/src/labour/attendance.ts:127` | L1 |
| U8 | Supervisor: Measurements is not in the phone's bottom bar (Home, Labour, DPR, Site cash) and needs a work order | `nav.ts:146`, `routes/contracts/MeasurementsPage.tsx:129` | C1; put "Measure" on the Job screen |
| U9 | Manager: the demand asks why it is early on every works job | `api/src/sales/bookings.ts:783` | B4 |
| U10 | Manager: the handover asks for a unit and door keys | `routes/quality/HandoverPages.tsx:187` | QA2 |
| U11 | Manager: no list of just the running works jobs | `routes/sales/BookingsPage.tsx:151` | AN3, design 12 |

Paths in the table without a prefix are under `apps/web/src`; `api/src` means `apps/api/src`.

---

## Pass 10 and 11 carry-overs

From the "Known gaps" of [reviews/pass-10.md](../../reviews/pass-10.md) and [reviews/pass-11.md](../../reviews/pass-11.md):
- **Taken into this research:** final account by trade (B2), per-line GST on works quotes (A1), opening contractor advance (C3).
- **"The list has changed since" on a works quotation:** the edit screen does not yet say a list rate moved. Small; do it with Q2.
- **Labourer's trade not recorded:** L2 works around it by recording the trade of the work.
- **Real-phone supervisor walk:** still not done. Do it before the first job starts.
- **No push messages and no offline queue:** unchanged; say on screen when an entry was not saved.
- **Work in progress is worked out per turnkey booking:** a works booking is stored as turnkey, and how the 31 March worksheet treats it was not checked (CA).
- **Forms 140 and 131, section 393 mapping, TDS on contractor advances, cess, Rule 37 month, cash limit sections:** still wait for the CA.
- **MP RERA quarterly and yearly forms:** still not read.

## For the owner and the CA

- **CA:** GST rate and SAC per trade, with and without material (A1); the value of client-supplied material (S1); the 194C limits and **section 393 mapping** (A2); when running bills on a short job must be invoiced, and how GST on a start-of-work advance is shown (B1).
- **RERA consultant:** consent for changes on a booked unit (J2).
- **Owner:** the works quotation promises no defect repair period. Decide one, or say "none" (QA2). Until B1 and B2 are built, agree with the client that billing is by stage, or raise the difference by hand.

## Known gaps after this research

- The live server was not inspected, and no test or screen was run.
- Not readable in this session: CPWD Works Manual rules on measurement books and extra items (only the start of the manual was seen), the MP PWD Schedule of Rates, CGST section 31(5), MP RERA forms, and any EPFO or ESIC page on small construction works.
- Rates on the trade list were not compared with any published schedule.
- No page was read on how small Indian contractors present a measurement sheet to a house owner.
- Hindi labels were not studied.
