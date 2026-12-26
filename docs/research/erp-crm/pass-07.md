# Pass 7 · Daily work a small builder actually does

Research done on 22 December 2026 against `release-1` at ea0350e, the Pass 6 release that is live on erp.urjaai.in. Pass 7 follows the code check of 14 Dec (`/mnt/project-files/erp/reviews/code-check-2026-12-14.md`, "accounting core sound; simplify before building more"). So this pass looks for gaps that the office or a site supervisor will hit in a normal week. It does not look for more defensive machinery.

How each gap was chosen:
- Each gap was confirmed in the code before it was listed. The code location is given.
- Product examples come from the vendors' own help pages. Indian tax rules come from the Income Tax Department.
- One source is a forum post that quotes the CPWD clause. It is marked as such.
- Where a source does not cover a point, the limitation says so.
- Tax rates, sections and treatments are for the CA to confirm before any return is filed from the system. This was already the rule in the [design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10.

The [implementation checklist](../../superpowers/plans/2026-12-22-pass-07.md) turns each gap into a test-first work item. Dashboard research for "design 7" is in a separate file, [dashboards/pass-07.md](../dashboards/pass-07.md).

---

## M1 Quotation

### Q1. The approver sees the discount but not the margin

- **Source:** [Buildertrend estimate overview](https://buildertrend.com/help-article/estimate-overview/). Each estimate line has a "Builder Cost" and a "Client Price". Markup or margin can be added as a percentage of cost. The send-to-budget step shows "the Total Price, Builder Cost, Profit, and Margin."
- **Evidence in Aghora:** the rate card (`quote_tiers`, `apps/api/src/db/schema/sales.ts:33`) holds only the selling rate per sq ft. The approval record (`apps/api/src/sales/quotations.ts:326-336`) passes `discountBps` and the manager's discount limit. Nothing carries cost.
- **Limitation:** Buildertrend costs each line item. Aghora quotes a rate per sq ft for each package, so the comparable figure is one internal cost per sq ft per package. Buildertrend does not say who may see cost. Aghora must never print it.
- **Gap:** a 5% discount on a package with thin cost cover is riskier than a 5% discount on a rich one. The approver cannot tell the two apart.
- **Proposed workflow:** in Rate card, the owner enters "Our cost per sq ft (never printed)" for each package. A new quotation copies that cost onto its own tier rows, so later rate-card changes do not rewrite it. The approval screen and the quotation page show "Margin 18% (₹400 per sq ft)". It is shown only. It does not block approval (see owner decision 3 in the plan).
- **Acceptance test:** cost ₹1,800 and quoted rate ₹2,200 give a margin of 18.18% (1818 bps) on the approval. A quotation made before costs were entered shows "Margin not known". The printed quotation and its PDF contain no cost figure.

### Q2. Sending a quotation leaves no follow-up

- **Source:** [HubSpot, use quote data in other tools](https://knowledge.hubspot.com/quotes/use-quote-data-in-other-tools). Segments on quote status and expiration date feed workflows that "automatically create a task for the quote owner". One example targets published quotes with "Expiration date: is less than 7 days from now."
- **Evidence:** `POST /api/quotations/:id/send` (`apps/api/src/sales/quotations.ts:456-470`) sets `sentAt`, logs an activity and moves the lead to "quoted". It creates no follow-up in `lead_follow_ups`. The sales summary counts open quotations (`sales/summary.ts:27-35`) but nothing lists the ones about to lapse.
- **Limitation:** HubSpot builds this from user workflows. Aghora has no workflow builder, so the rule must be fixed and simple.
- **Gap:** a sent quotation can lapse on day 30 with nobody having called the client. Accepting it then fails with `QUOTE_EXPIRED`.
- **Proposed workflow:** sending books "Call about QT-0007 v2" for the lead's owner 3 days later. The call is never later than the validity date. If an open call for that lead is already due by then, no second call is added. The follow-up queue shows "Quotes ending this week" with a count.
- **Acceptance test:** sent on 22 Dec and valid to 21 Jan, the quotation gets one open call due 25 Dec. Valid only to 23 Dec, the call is due 23 Dec. With an open call already due 24 Dec, sending adds nothing.

### Q3. A revised quotation cannot show what changed

- **Source:** [Zoho Books, track changes on quotes](https://www.zoho.com/books/kb/quotes/track-changes-on-quotes.html). "Click View Audit Trail to view the version history and compare different versions of a quote."
- **Evidence:** `QuotationDetailPage.tsx:381` lists the versions and links to each one. No endpoint or screen compares two versions. `POST /api/quotations/:id/revise` (`quotations.ts:437`) copies the whole quotation into a new draft.
- **Limitation:** Zoho compares through an audit trail. Aghora should compare the business fields: rates, areas, extras, stages, validity and terms.
- **Gap:** negotiation commonly runs to three or four versions. The client asks "what is different from last time?" and the office has to compare two PDFs by eye.
- **Proposed workflow:** each version after the first shows a "What changed from v1" card. Example lines: "Smart rate ₹2,200 → ₹2,100 per sq ft", "Added: boundary wall, 120 rft", "Ground floor 1,200 → 1,250 sq ft". It is read-only and uses no new tables.
- **Acceptance test:** v2 lowers the Smart rate and adds a boundary wall. The card lists exactly those two changes. A first version shows no card.

---

## M2 Sales and bookings

### B1. Withdrawing a signed copy leaves the booking executed (Pass 6 known gap)

- **Source:** [Buildertrend proposal approval](https://buildertrend.com/help-article/how-to-approve-a-proposal/), already cited in Pass 5. There, a client's signature is what completes approval. Aghora's own rule is that a turnkey booking is executed only on a copy signed by both parties (`signedCopyRequired`, `sales/signedAgreement.ts:45`).
- **Evidence:** `withdrawSignedCopy` (`sales/signedAgreement.ts:155`) inserts the withdrawal and an audit row. It leaves `bookings.stage = 'booked'`, `agreement_date` and any commission status unchanged. The corrected copy goes through `awaitsCorrectedCopy` (`:142-147`) and the `correcting` branch (`sales/bookings.ts:440-448`). That branch keeps the old agreement date. [Pass 6 known gaps](../../reviews/pass-06.md#known-gaps) records all three effects.
- **Limitation:** no source covers a wrongly uploaded signature. The safe behaviour below is a judgement, explained in the plan.
- **Gap:** after a withdrawal the system still says the agreement is executed. A partner's commission stays eligible, and the date can come from the wrong file.
- **Proposed workflow:** when no active signed copy remains, the withdrawal returns the booking to "Waiting for the signed agreement", clears the agreement date and returns an eligible commission to "accrued". An approved commission that is not yet paid stays approved, but it cannot be paid until a signed copy is on record again. While a commission payment voucher is in progress, the withdrawal is refused, as booking cancellation already does. A commission that is already paid stays paid and the booking page says so. Recording the corrected copy then executes the booking normally, with the corrected copy's date.
- **Acceptance test:** see plan item 2.1, which covers the five commission states and the repair migration.

### B2. A stage demand can be raised before the site has done the stage

- **Source:** [Procore, construction progress billing](https://procore.com/library/construction-progress-billing). Progress billing works by "verifying it against the project's physical status". The checks "prevent the owner from paying for work that's not completed."
- **Evidence:** `POST /api/bookings/:id/stages/:stageId/demand` (`sales/bookings.ts:608-643`) checks only that the booking is not cancelled and the stage is not already demanded. It does not read `work_order_milestones.achieved_on` (`schema/contracts.ts:230-231`) or passed inspections (`qa_inspections.result`).
- **Limitation:** Procore bills by percentage against a schedule of values. Aghora bills by named stages ("Plinth", "First floor slab"), so the link is by stage name, as the quality gate already matches stages (`normalizeMilestone`).
- **Gap:** a demand for a slab that is not cast embarrasses the firm with a client who visits the site.
- **Proposed workflow:** the booking page shows "Done on site 14 Dec (work-order stage)" or "Passed inspection 16 Dec" next to each payment stage. If neither exists, the demand still works but asks one question first: "The site has not recorded this stage as done. Why raise it now?" The answer goes into the invoice notes and the lead history.
- **Acceptance test:** a stage named "First floor slab" with no matching milestone or pass returns 422 `STAGE_NOT_DONE_ON_SITE` without a reason, and 201 with a 5-character reason. With the civil work order's "First Floor Slab" milestone achieved, the demand needs no reason.

### B3. A receipt cannot record TDS deducted by the client

- **Source:** [Income Tax Department, TDS on purchase of immovable property](https://incometaxindia.gov.in/w/tds-from-sum-paid-to-buy-an-immovable-property). A buyer deducts 1% when the consideration or stamp duty value is ₹50 lakh or more, and deposits it through Form 26QB. Business clients also deduct 194C on construction work ([TDS rates](https://incometaxindia.gov.in/w/tds-rates-1)). [Business Central India, TDS for customer](https://learn.microsoft.com/en-us/dynamics365/business-central/localfunctionality/india/tds-calculation-for-customer) posts a receipt of 50,000 with 2% TDS as customer −50,000, TDS Receivable 1,000 and bank 49,000.
- **Evidence:** `bookingReceiptSchema` (`packages/shared/src/schemas/sales.ts:322-332`) has one amount. The receipt voucher (`sales/bookings.ts:548-559`) debits cash or bank with the full amount. Account 1180 TDS Receivable exists in the chart (`db/seed.ts:40`) and no code posts to it.
- **Limitation:** Aghora is a new firm, and today's turnkey clients are mostly individuals who do not deduct. The first development project and any company client will deduct.
- **Gap:** with 1% deducted, the bank gets 99%, the booking stays 1% short for ever, and the 26AS credit has no ledger to match against.
- **Proposed workflow:** the receipt dialog gains "TDS deducted by the client" (amount and section: 194-IA or 194C). The voucher debits bank for the net amount and 1180 for the TDS, and credits the client for the full amount.
- **Acceptance test:** a ₹50,00,000 stage payment with ₹50,000 TDS under 194-IA posts ₹49,50,000 to bank and ₹50,000 to 1180. The booking's outstanding amount falls by ₹50,00,000. TDS equal to or above the amount is refused.

---

## M3 JV land

### J1. Units for the landowners' share can be sold

- **Source:** the [ICAI Expert Advisory Committee opinion on a joint development agreement](https://eacopinion.icai.org/html/99/16.pdf) treats the arrangement as a jointly controlled operation. The landowner's income "arise[s] from the sale of apartments to the prospective purchasers... and not by sharing the apartments in pre-determined ratio". So which units fall in whose share is a contract fact the books must follow.
- **Evidence:** `jv_agreements.share_model` and `owner_share_bps` (`schema/jv.ts:26-27`) are only shown (`JvDetailPage.tsx:108`, `:274`). `units` (`schema/sales.ts:294-325`) has no owner-share flag, and `POST /api/bookings` (`sales/bookings.ts:340-365`) books any available unit.
- **Limitation:** the ICAI opinion is about the landowner's accounts, not the developer's. Unit-level allotment follows the supplementary agreement of each JV, so Aghora records it rather than computing it.
- **Gap:** under an area-share JV, a salesperson can book a flat already promised to the landowner.
- **Proposed workflow:** an owner or manager marks an available unit "Landowner share" with a note. Booking it is refused. The JV page shows "Landowner units 2,400 of 2,400 sq ft agreed (40% of 6,000)".
- **Acceptance test:** booking a landowner unit returns 409 `UNIT_LANDOWNER_SHARE`. With 6,000 sq ft of units and a 40% share, marking 2,400 sq ft shows "2,400 of 2,400".

### J2. Nobody can see what the landowners are owed under a revenue share

- **Source:** [Income Tax Department TDS rates](https://incometaxindia.gov.in/w/tds-rates-1) list section 194-IC, "monetary consideration under Joint Development Agreements", at 10%.
- **Evidence:** tranche payments post to 1400 deposit or 1410 advance (`jv/routes.ts:276-291`, `:511-546`). Nothing totals collections on the JV project or applies `owner_share_bps` to them.
- **Limitation:** whether the advance is adjusted against the share, and when, depends on each agreement. Aghora shows the arithmetic and leaves the payment to a voucher.
- **Gap:** before each payout the owner must work out by hand the share of collections minus advances already paid.
- **Proposed workflow:** a read-only "Landowner statement" on the JV page shows collections on the project to date, the landowners' share, the land advance already paid and the balance. It carries the note "TDS under 194-IC at 10% applies to money paid. CA to confirm."
- **Acceptance test:** collections of ₹1,00,00,000, a 30% share and a ₹10,00,000 advance give a share of ₹30,00,000 and a balance of ₹20,00,000.

---

## M4 Accounts and tax

### A1. There is no Profit and Loss or Balance Sheet

- **Source:** [ERPNext Balance Sheet](https://docs.frappe.io/erpnext/balance-sheet) shows the current-period profit as its own line ("Provisional Profit") until the period is closed. It points to the Profit and Loss report to explain how that profit was earned. [TallyPrime Profit & Loss](https://help.tallysolutions.com/tally-prime/accounting-financial-reports/profit-and-loss-statement-tally/) "summarises the revenues, costs, and expenses for a specific period".
- **Evidence:** reports (`apps/api/src/reports/routes.ts:140-210`) are day book, ledger, trial balance, project cost, GST summary, invoice and input reversals, and untagged retention. Neither statement exists, though §8 Phase 1 of the design requires both.
- **Limitation:** grouping follows Aghora's chart (`accounts.kind` and the parent group). Schedule III layout is the CA's job.
- **Gap:** the partners and the CA must rebuild both statements from the trial balance in a spreadsheet.
- **Proposed workflow:** Reports gains "Profit and loss" (period) and "Balance sheet" (as at a date). The profit of the current financial year shows under partners' funds as "Profit this year (not yet shared)". Both have CSV export.
- **Acceptance test:** capital of ₹10,00,000, a purchase of ₹1,18,000 and an invoice of ₹2,36,000 give a profit of ₹1,00,000. The balance sheet totals ₹12,54,000 on both sides.

### A2. TDS deducted is never compared with TDS deposited

- **Source:** [TallyPrime TDS outstandings and challan reconciliation](https://help.tallysolutions.com/tds-outstanding-challan/) show pending TDS by nature of payment with "Due On" and "Overdue By Days", plus a party view and challan reconciliation.
- **Evidence:** TDS is credited to 2140 by purchase bills (`bills/purchase.ts:564`), RA bills (`contracts/ra-bills.ts`) and commissions (`sales/commissions.ts:235`). No report groups it by section, month or deductee. Deposits are only debit lines on 2140.
- **Limitation:** Aghora does not file returns, as the design rules out filing (§3). The register is for paying on time and for the CA.
- **Gap:** TDS paid after the 7th of the next month carries interest. Today the accountant cannot see what is due.
- **Proposed workflow:** Reports gains "TDS" for a financial year. Each month and section shows deducted, deposited, short, the due date (7th of the next month, 30 April for March) and status. A party view lists PAN, and a missing PAN is flagged.
- **Acceptance test:** November TDS of ₹3,500 (₹2,000 under 194C-OTH, ₹1,500 under 194C-IND) with ₹2,000 deposited on 5 Dec shows ₹1,500 short, due 7 Dec, overdue on 8 Dec.

### A3. Purchase bills accept only 194C

- **Source:** [Income Tax Department TDS rates](https://incometaxindia.gov.in/w/tds-rates-1): 194I is 2% for plant and machinery and 10% for land, building or furniture; 194J is 10% for professional fees and 2% for technical services.
- **Evidence:** `TDS_SECTIONS = ["194C-IND", "194C-OTH"]` (`packages/shared/src/schemas/bills.ts:13`). The database check is `purchase_bills_tds_section_check` (`schema/bills.ts:85`).
- **Limitation:** thresholds and the no-PAN rate need the CA. The register in A2 flags missing PANs but does not change rates.
- **Gap:** the architect's and structural engineer's fees (194J) and JCB or shuttering hire (194I) are everyday bills for a builder. Today they need a hand journal for the TDS.
- **Proposed workflow:** the bill's TDS list adds "194J professional 10%", "194J technical 2%", "194I machinery hire 2%" and "194I building rent 10%". Rates stay in the `tds.sections` setting.
- **Acceptance test:** an architect's bill of ₹50,000 + 18% GST under 194J professional shows TDS ₹5,000 and payable ₹54,000.

---

## M5 Procurement

### P1. An approved purchase order cannot be changed

- **Source:** [ERPNext, amending a purchase order after submit](https://docs.frappe.io/erpnext/amending-purchase-order-after-submit). "Update Items" changes quantity or rate in "a controlled dialog". "Quantity cannot be reduced below what has already been received." "Rate cannot be changed for quantity already billed."
- **Evidence:** `updatePurchaseOrder` refuses anything but a draft (`procurement/purchase-orders.ts:383`). Only short-close (`:626`) or cancel is available after approval.
- **Limitation:** ERPNext keeps the same document. Aghora also needs a numbered record of each change, because the supplier holds the earlier printout.
- **Gap:** steel rates move weekly and site quantities grow. Today the office short-closes and raises a new PO, which splits deliveries and bills across two orders.
- **Proposed workflow:** "Change order" on an approved, open PO. Quantities can be raised, or lowered but not below what was received. Rates can change on unbilled lines, and lines can be added. A reason is needed. The new total goes through the same owner limit (`po.owner_approval_threshold_paise`). The print shows "Amendment 1, 22 Dec: reason". Each amendment is kept.
- **Acceptance test:** 100 bags with 60 received, raised to 150, leaves 90 open and shows amendment 1. Lowering to 50 is refused. Changing the rate of a billed line is refused.

### P2. Returns and price claims need the whole bill cancelled

- **Source:** [Zoho Books vendor credits](https://www.zoho.com/books/help/vendor-credits/) are "credits that you receive from your vendor as an equivalent of the amount that they owe you". The example is damaged goods. Credits can be applied to later bills or refunded.
- **Evidence:** bill actions are the workflow's `cancel` only (`bills/routes.ts:122-130`, `approvals/workflow.ts:300`), which reverses the whole bill. `gstr2b_imports` notes credit notes as "not reconciled" (`schema/gst.ts:22`).
- **Limitation:** GSTR-2B credit-note matching stays out of this pass and is listed as a known gap.
- **Gap:** 20 damaged bags out of 200 already billed, or an agreed ₹1,000 rate cut, means cancelling and re-entering the bill. If the bill was paid, that is not possible at all.
- **Proposed workflow:** a "Supplier debit note" against a posted bill, with lines taken from the bill. Each line has a quantity returned, or an amount only for a price claim. On approval it reduces the supplier's balance, reverses the input GST, takes returned goods out of site stock at the bill rate, and stops a line being returned twice.
- **Acceptance test:** returning 20 cement bags at ₹380 + 18% GST lowers the supplier by ₹8,968 (₹7,600 + ₹684 CGST + ₹684 SGST) and site stock by 20 bags. Returning more than was billed is refused.

---

## M6 Vendors and items

### V1. Payments to small suppliers have no 45-day watch

- **Source:** [Zoho MSME settings](https://www.zoho.com/en-in/erp/help/settings-and-configurations/taxes-and-compliance/msme-settings.html) store a vendor's registration type and Udyam number to "view your unpaid bills". Under section 43B(h), a purchase paid after 45 days is deductible only on payment. [Zoho's guide](https://www.zoho.com/in/books/academy/taxes-and-compliance/msme-45-days-payment-rule.html) adds: "If there is no agreement between the buyer and the MSME seller, the buyer must make the payment within 15 days."
- **Evidence:** `parties` (`schema/masters.ts:39-75`) has `credit_days` but no MSME type or Udyam number. No report ties bill dates to a statutory limit.
- **Limitation:** medium enterprises fall outside 43B(h). Only micro and small count, so this list is for the CA to confirm.
- **Gap:** cement and sand dealers in Bhopal are often micro enterprises. A late payment to one can add the purchase back to taxable profit for the year.
- **Proposed workflow:** the vendor form gains "MSME: micro, small or medium" and "Udyam number". "MSME bills due" lists unpaid bills from micro and small suppliers. Each is due on the bill date plus the agreed credit days, capped at 45, or 15 if none were agreed.
- **Acceptance test:** a micro supplier's bill of 1 Nov with 60 credit days is due 16 Dec. With no credit days it is due 16 Nov. "UDYAM-MP-1-123" is refused as invalid.

### V2. The same supplier or item can be entered twice

- **Source:** [Business Central contact setup](https://learn.microsoft.com/en-sg/dynamics365/business-central/marketing-setup-contacts). "When you create a contact, Business Central can automatically search for duplicates."
- **Evidence:** `parties` has no unique or duplicate check on GSTIN or PAN (`schema/masters.ts`, `masters/parties.ts`). `items` is unique only on `code` (`schema/procurement.ts:37`). Creation does not compare names (`procurement/items.ts:162-180`).
- **Limitation:** two parties can rightly share a PAN, for example branches with different GSTINs. So this warns and asks for confirmation. It does not refuse.
- **Gap:** a second "Sharma Traders" splits the ledger, risks paying the same bill twice and breaks GSTR-2B matching by GSTIN. "PPC Cement 50kg" next to "Cement PPC (50 kg bag)" splits site stock.
- **Proposed workflow:** creating a party with a GSTIN or PAN that already exists shows the matches and asks "Create anyway?" Creating an item whose name matches another once case, spaces and punctuation are ignored does the same.
- **Acceptance test:** a second vendor with GSTIN 23ABCDE1234F1Z5 returns 409 `PARTY_POSSIBLE_DUPLICATE` listing the first, and 201 with `confirmDuplicate: true`. "PPC cement, 50 kg" against "PPC Cement 50kg" returns 409 `ITEM_POSSIBLE_DUPLICATE`.

---

## M7 Stock and assets

### S1. Material is entered twice: once at issue, again in the daily report

- **Source:** the [Procore daily log](https://v2.support.procore.com/product-manuals/daily-log-project/tutorials/copy-a-daily-log) exists to save re-entry "when the same vendors or workers are on site." The principle applies to any field form.
- **Evidence:** a supervisor issues stock through `POST /api/stock/issues` (`procurement/stock.ts:254`), which has no contractor (`stockIssueSchema`, `packages/shared/src/schemas/procurement.ts:305-315`). The DPR then asks for the same material again, split by contractor (`dpr_materials`, `schema/site.ts:161-177`). Submit refuses a split above the issued amount (`site/dpr.ts:568-577`, `MATERIAL_NOT_ISSUED`).
- **Limitation:** Procore has no stock ledger. This item joins two existing Aghora steps and adds no new ones.
- **Gap:** two entries of the same cement on one phone, with an error if they disagree.
- **Proposed workflow:** the issue form gains an optional "Given to (contractor)". A new daily report starts with the day's issues already split by contractor. The supervisor only corrects them.
- **Acceptance test:** 40 bags issued to contractor A and 10 unassigned show as two prefilled rows, 40 for A and 10 for direct work. A report that already has material rows is not overwritten.

### S2. Hired machinery is not tracked

- **Source:** [Procore equipment entries](https://support.procore.com/products/online/user-guide/project-level/daily-log/tutorials/create-equipment-entries) record "Hours Operating" and "Hours Idle" for each piece of equipment. Procore's [idle and operating hours update](https://www.procore.com/whats-new/track-idle-and-operating-equipment-hours) separates standby time from productive time.
- **Evidence:** the asset register (`site_assets`, `schema/inventory.ts:250-311`) holds owned tools and machinery only (`ASSET_SOURCES = ["site_stock", "direct"]`). Hire bills post to 5400 (`db/seed.ts:82`) with nothing to check them against. The DPR's machinery is free text (`dailyReports.machinery`).
- **Limitation:** Procore logs hours. Most hire in Bhopal is by day or month, so days on hire is the first need.
- **Gap:** a JCB or a set of shuttering plates left on hire after the work ends costs money every day, and the hire bill cannot be checked.
- **Proposed workflow:** Site assets gains a "Hired" tab with supplier, item, rate per day or month, and on-hire date. The supervisor marks "Off hire" with a date. The office sees days on hire and the expected charge. Supervisors never see the rate.
- **Acceptance test:** a JCB on hire 1–10 Dec at ₹4,500 a day expects ₹45,000. Off-hire before on-hire is refused. A supervisor's list has no rate field.

---

## M8 Contracts

### C1. An issued work order cannot take extra work

- **Source:** [Procore commitment change orders](https://v2.support.procore.com/en-ca/product-manuals/commitments-project/tutorials/create-a-commitment-change-order-cco) alter "the terms of an existing purchase order or subcontract". Their number "increases by one by default", and the designated reviewer approves them.
- **Evidence:** `updateWorkOrder` refuses anything but a draft (`contracts/work-orders.ts:472`). Measurements can exceed a quantity with a reason (`contracts/measurements.ts:357-366`), but an item not on the order cannot be measured at all.
- **Limitation:** Procore ties change orders to budget codes. Aghora only needs the order's own lines to change.
- **Gap:** a chajja, an extra lintel or a changed wall thickness is ordinary site work. Today it needs a second work order for the same contractor.
- **Proposed workflow:** "Variation" on an issued, open order adds lines or changes quantities, with a reason. It goes through the work-order approval. When approved it is numbered "Variation 1", the new lines can be measured, and the print shows it.
- **Acceptance test:** after variation 1 adds "Chajja 0.6 m" with 12 rm at ₹450, a measurement on it is accepted. Reducing a line below its measured quantity is refused.

### C2. Running bills ignore material use against the norm

- **Source:** CPWD clause 42, as quoted in a [civil4m forum post](https://civil4m.com/posts/19566/) (secondary source quoting the CPWD Works Manual). It allows a variation of "3% plus/minus" on cement for works up to ₹25 lakh, and says to reconcile "with each running bill".
- **Evidence:** norms (`material_norms`, `schema/contracts.ts:61-84`) and daily alignment flags (`dpr_alignments`, `schema/site.ts:206-231`) exist. `excess_material` is a deduction kind (`packages/shared/src/schemas/contracts.ts:63`). The RA preview (`contracts/ra-bills.ts:626-646`) returns neither the issued nor the expected quantity.
- **Limitation:** the clause is a public-works rule. Private labour contracts adopt their own allowance, which in Aghora is the norm's `tolerance_pct`.
- **Gap:** the bill is the only moment the firm can recover excess cement from a labour contractor. Today the accountant cannot see the figure there.
- **Proposed workflow:** the RA bill form shows, for each item with a norm, the expected use for the work measured to date, the material given to the contractor, the allowed limit and the excess. One button adds an "Excess material" deduction at the average issue cost, less anything deducted on earlier bills.
- **Acceptance test:** a norm of 8 bags per cum at 3%, with 25 cum measured, expects 200 bags and allows 206. With 218 bags given, the excess is 12 bags, so ₹4,560 at ₹380.

---

## M9 Direct labour

### L1. Paying a wage sheet means one voucher per labourer

- **Source:** [Frappe HR, make bank entry from payroll entry](https://docs.frappe.io/hr/payroll-articles/make-bank-entry-from-payroll-entry). From the submitted payroll entry, "Make Bank Entry" debits payroll payable and credits the bank. "Once submitted, the Bank Entry records the salary payment".
- **Evidence:** wage sheets post wages to 2120 (`labour/wages.ts`). The labour balance subtracts payments and 1150 advances (`labour/wages.ts:206-247`). There is no pay action on the sheet (`labour/routes.ts:67-104`, `WageSheetDetailPage.tsx`).
- **Limitation:** Frappe pays salaried staff through the bank. Aghora's Saturday payout is mostly cash and sets off kharchi advances.
- **Gap:** twenty labourers means twenty vouchers, or one hand-built voucher, and advance set-off is done by memory.
- **Proposed workflow:** "Pay this wage sheet" on an approved sheet makes one draft payment voucher. It has a line per labourer and optionally sets off each labourer's open advance. It goes through the usual voucher approval, and the sheet shows the voucher.
- **Acceptance test:** wages of ₹4,200, ₹3,500 and ₹2,800 with a ₹1,000 advance for the second labourer give debits of ₹10,500 to 2120, ₹1,000 credited to 1150 and ₹9,500 from cash.

### L2. Unsaved attendance is lost when the phone closes the app

- **Source:** [MDN sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage). "Closing the tab/window ends the session and clears the data in `sessionStorage`."
- **Evidence:** `attendanceDraft.ts:30-49` keeps unsaved marks in `sessionStorage`. On Android an installed web app is closed whenever the phone needs memory.
- **Limitation:** a full offline queue is Android-app scope (design §6). This keeps a draft and sends nothing.
- **Gap:** a supervisor marks 30 people with weak signal, takes a call, and returns to a blank page.
- **Proposed workflow:** keep the draft in `localStorage` under the same per-user, per-site, per-day key, drop it after 48 hours, and keep the existing "Unsaved attendance restored" review.
- **Acceptance test:** marks survive unmount plus `sessionStorage.clear()`. A draft saved 49 hours ago is dropped.

---

## M10 Site reporting

### R1. Each daily report starts empty

- **Source:** [Procore, copy a daily log](https://v2.support.procore.com/product-manuals/daily-log-project/tutorials/copy-a-daily-log). "Copy Records From" a past date copies manpower and similar logs. "The Weather log and Photos can't be copied."
- **Evidence:** `GET /api/projects/:id/dpr-context/:date` (`site/dpr.ts:649-684`) returns attendance, receipts, issues, open blockers and work-order lines, but not the previous report. `DprForm.tsx` only fills a new crew row with the last contractor chosen (`:570`).
- **Limitation:** none beyond Procore's own: weather and photos are never copied.
- **Gap:** the same five crews and two machines are typed again every evening on a phone.
- **Proposed workflow:** "Start from 21 Dec report" copies crews, headcounts, machinery and the work lines (without quantities). It never copies photos, weather or blockers.
- **Acceptance test:** yesterday's three crews and two work lines appear with blank quantities. The photo requirement still applies.

### R2. There is nothing to send a turnkey client about progress

- **Source:** [Buildertrend daily logs](https://buildertrend.com/help-article/daily-logs-overview/) have a "Client" permission that "Allows the client(s) assigned to the job to view the daily log." [WhatsApp click to chat](https://whatsapp.com/faq/en/general/26000030) opens a chat from `https://wa.me/<number>?text=…`.
- **Evidence:** there is no client login and no progress summary. No route in `site/*.ts` or `apps/web/src/routes/site` produces one.
- **Limitation:** Aghora has no client portal (design phase 6), so this is a page the office prints or shares.
- **Gap:** turnkey clients ask every week for photos and progress. The office forwards supervisors' WhatsApp photos by hand.
- **Proposed workflow:** the project gains "Progress update" for a chosen week. It shows work done by day, stages completed and up to 12 photos, with no money and no rates. Print or "Send on WhatsApp" goes to the client's number.
- **Acceptance test:** the update for 15–21 Dec lists that week's work lines and photos. The response contains no field ending in `Paise`.

---

## M11 Quality and handover

### QA1. Billing is held only by a failed inspection, never by a missing one

- **Source:** [Odoo quality control points](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/quality/quality_management/quality_control_points.html) "create quality checks at predetermined intervals". A check is "requested every time the conditions of the QCP are met."
- **Evidence:** `loadQualityGate` (`quality/gate.ts:76-118`) reads only `result = 'fail'`. A stage that nobody inspected is billable.
- **Limitation:** Odoo's page does not say whether the operation is blocked. Aghora decides that per project, for named stages.
- **Gap:** a contractor's slab can be billed and paid with no inspection on record. That defeats the gate built in Passes 2 to 6.
- **Proposed workflow:** per project, an owner or manager ticks the stages that "need a passed inspection before billing" (for example plinth beam, each slab, waterproofing). Marking such a stage done, or approving an RA bill for it, needs a passing inspection of that contractor's work or of the whole site.
- **Acceptance test:** a ticked stage with no pass returns 409 `QA_PASS_REQUIRED`. After a pass linked to the work order it returns 200. A pass on another contractor's order does not count.

### QA2. Overdue snags and unresolved failures do not escalate

- **Source:** [Procore daily log emails](https://support.procore.com/faq/why-do-i-receive-action-oriented-emails-for-daily-logs) send action emails when a log is rejected or a delay is recorded. Aghora's own escalation matrix (design §8 phase 5) already supports more sources; this adds two quality ones.
- **Evidence:** the escalation sources are `approval_pending`, `bank_unreconciled`, `document_expiry` and `gst_mismatch` (`alerts/escalations.ts:253`, `bank/reco.ts:488`, `dms/routes.ts:470`, `gst/reconcile.ts:510`). Snags have `due_date` (`schema/quality.ts:176`). Failed inspections stay open until a re-inspection.
- **Limitation:** the Procore page covers daily logs, not snags. The rule for snags is Aghora's own, reusing its escalation levels. Escalation stays inside the app until M12 D2.
- **Gap:** a snag past its due date before handover, or a failed slab check left a week, reaches nobody.
- **Proposed workflow:** two new sources, "Snag past due date" and "Failed inspection not re-inspected", each with a default rule the owner can change.
- **Acceptance test:** a snag due 20 Dec and still open on 22 Dec raises a level 1 ticket. Closing it resolves the ticket.

---

## M12 Documents and escalation

### D1. Silence from a site goes unnoticed

- **Source:** [Procore daily log emails](https://support.procore.com/faq/why-do-i-receive-action-oriented-emails-for-daily-logs) tell people about rejected, completed and delayed logs. That page does not mention reminders for missing logs (limitation). Aghora's own escalation matrix (design §8 phase 5) is the fit.
- **Evidence:** there is no escalation source for a missing daily report or an overdue client demand (see QA2 for the list). The sales summary counts overdue follow-ups but not overdue demands.
- **Gap:** a day with no report usually means no supervisor or no work. A demand unpaid past its due date is cash the firm is waiting for.
- **Proposed workflow:** new sources "No daily report by 7 pm" (active projects with attendance or an open work order that day) and "Client demand past due".
- **Acceptance test:** an active project with attendance on 22 Dec and no submitted report raises a ticket at 19:00 IST. Submitting the report resolves it.

### D2. Alerts never leave the app

- **Source:** [WhatsApp click to chat](https://whatsapp.com/faq/en/general/26000030). `https://wa.me/?text=urlencodedtext` lets the user pick a contact. Procore sends [action emails](https://support.procore.com/faq/why-do-i-receive-action-oriented-emails-for-daily-logs) for daily-log events.
- **Evidence:** the API depends on no mail or push library (`apps/api/package.json`). Notifications and tickets are only rows in `notifications` and `escalation_tickets`.
- **Limitation:** a wa.me link needs a person to press Send. Automatic sending needs email or push, which is owner decision 1 in the plan.
- **Gap:** the owner sees escalations only when he opens the ERP.
- **Proposed workflow:** the Escalations page gains "Send today's summary on WhatsApp", a short plain-text summary filtered by role. Automatic email waits for the owner's decision.
- **Acceptance test:** with one missing report and two overdue demands, the text contains "Daily reports missing: 1 (SITE-A)" and "Client demands overdue: 2". A supervisor's text contains no rupee amount.

### D3. Phone photos upload at full size

- **Source:** [Dynamics 365 Field Service, compress image uploads](https://learn.microsoft.com/en-us/dynamics365/release-plan/2023wave1/service/dynamics365-field-service/compress-image-uploads-mobile-devices). Images "often exceeding 5 MB" take long to upload, so compression became the default.
- **Evidence:** `PhotoPicker.tsx` and `Attachments.tsx` upload the camera file unchanged. Searching for `toBlob`, `createImageBitmap` or `compress` in `apps/web/src` finds only jsPDF. DPR, GRN, quality and attendance group photos all go through these components or their own `capture="environment"` inputs (`GrnForm.tsx:599`, `VendorDetailPage.tsx:523`, `site/parts.tsx:256`).
- **Limitation:** EXIF data is lost on resizing. The server's upload time and the app's own GPS capture stay as the record.
- **Gap:** a 6 MB photo on site 3G takes a minute and often fails. The DPR cannot be submitted without one.
- **Proposed workflow:** one `shrinkPhoto` helper resizes JPEG, PNG and WebP to at most 1600 px on the long edge as JPEG at quality 0.8. It keeps the original when that is already small, when it is not a photo, or when resizing fails.
- **Acceptance test:** a 4000×3000 photo uploads as 1600×1200. A 300 KB photo and a PDF upload unchanged.

---

## M13 Analytics

### AN1. Budget against actual ignores money already committed

- **Source:** [Procore, read a budget](https://support.procore.com/products/online/user-guide/project-level/budget/tutorials/read-a-budget). "Committed Costs" are approved subcontracts and purchase orders. "Projected Costs" are "Committed Costs + Direct Costs + Pending Cost Changes".
- **Evidence:** `budgetVsActual` (`analytics/analytics.ts:41-83`) adds only posted ledger lines. Open purchase-order balances and the unbilled value of issued work orders are not counted.
- **Limitation:** Aghora has no pending change orders until C1 and P1 land. Their approved effect flows in through the PO and work-order lines.
- **Gap:** a project looks under budget the day after ₹8 lakh of steel is ordered.
- **Proposed workflow:** each project and cost head shows Actual, Committed (open PO value for material, unbilled work-order value for subcontract) and Expected cost.
- **Acceptance test:** 100 bags at ₹380 with 40 received commits ₹22,800. A work order of 50 cum at ₹1,200 with ₹24,000 billed commits ₹36,000. A short-closed PO commits nothing.

### AN2. No screen shows expected margin per project

- **Source:** [Buildertrend estimate overview](https://buildertrend.com/help-article/estimate-overview/) shows "Profit, and Margin" next to builder cost. Procore's budget shows "Projected Over/Under" ([read a budget](https://support.procore.com/products/online/user-guide/project-level/budget/tutorials/read-a-budget)).
- **Evidence:** `budgetVsActual` returns `revenuePaise`, which is posted 4100 only, but not the contract value. `bookings.agreement_value_paise` is never read by analytics.
- **Gap:** the design's first goal is "true cost vs quote at any moment" (§1). Today it needs a spreadsheet.
- **Proposed workflow:** the Analytics budget table and the project performance design add Contract value (the live booking's agreement value), Expected cost (AN1) and Expected margin.
- **Acceptance test:** a ₹30,00,000 contract, ₹4,00,000 actual and ₹58,800 committed show an expected margin of ₹25,41,200.

---

## Pass 6 carry-overs used in the plan

- **Signed copy withdrawal** (B1 above).
- **The same sentence in a banner and in the body.** `FixesCard.tsx:176` shows the error in `ErrorBanner`, and the body repeats `RECOVERY.otherLogin`. `AttendancePage.tsx:397` banners `ATTENDANCE_CHANGED`, and every `AttendanceReview` card repeats it (`AttendanceReview.tsx:49`). 37 route files render both an `ErrorBanner` and a `CONFLICT_MESSAGES` or `RECOVERY` text. The plan adds one test helper and a `shownBelow` option so that each screen says a thing once.
- **Supervisor copy read on a real phone.** This stays a manual check in the Pass 7 review. Plan items S1, L2, R1 and D3 change the supervisor's flows, so they are the screens to walk.

## Known gaps after this research

- GSTR-2B credit-note matching for supplier debit notes (P2).
- Partner year-end entries: interest on capital and remuneration within section 40(b) limits (design §10). They are due by 31 March 2027 and belong in the next pass.
- Automatic email or push alerts wait on owner decision 1.
- An offline queue for site forms remains Android-app scope.
