# Pass 11 · The first day of real use

Research done on 25 December 2026 on branch `pass-11` at 76ec54d. That commit is Pass 10, which is live at erp.urjaai.in.

The live books hold a few leads and quotations, and no project or voucher yet. The first real job is one G+1 turnkey villa. So Pass 11 asks one question of every module: **what will stop, confuse or mislead a person who is using this part for the first time?** That covers setting up the firm, bringing in what already exists (balances, stock, tools, work half done), the supervisor's phone, finding things, and keeping the data safe. Most items finish or join something that already exists.

How each gap was chosen:
- Every gap was confirmed in the code on `pass-11`. Its location is given as file and line.
- Nothing repeats a Pass 7, 8, 9 or 10 delivery or gap. Where a gap sits next to one, the evidence says what exists and what is still missing.
- Each gap cites a page that was opened: help pages of Buildertrend, Procore, Zoho Books, ERPNext, Tally and Microsoft Dynamics 365, or an official Indian source (GST portal tutorial, the Income Tax Department, India Code, the Ministry of Labour, ESIC). Pages were read as text through a page reader, which may serve a stored copy. A product page shows what a product does; it is not advice on Indian law.
- Tax rates, sections and treatments are "CA to confirm", following [the design](../../superpowers/specs/2026-12-11-aghora-erp-design.md) §10. Every TDS label carries "CA to confirm: section 393 mapping".
- Nothing on the live server was looked at. Where a gap depends on how the server is set up (backups), it says so.
- First-time flows of the owner, accountant and supervisor are swept at the end ([Usability sweep](#usability-sweep)). Items found there are marked **(U)**.

The dashboard study for design 11 is a separate file, [dashboards/pass-11.md](../dashboards/pass-11.md).

**Before the first real entry.** Four things need no build: type the firm's address and GSTIN in Settings (Q1); add the bank account as a ledger under Masters (A2); type the month tax tracking should start from (A4); and check that the nightly backup copies off the server and that its private key is kept elsewhere (D3).

Paths below are under the repository root.

---

## M1 Quotation

### Q1. A quotation can go to a client with no address and no GSTIN, and still add GST

- **Source:** Zoho Books, [organisation profile](https://www.zoho.com/in/books/help/settings/organization-profile.html). The Tax ID (GSTIN), address and logo of the organisation are shown on its transaction PDFs.
- **Evidence:** the seed leaves `company.address` empty and `company.gstin` null (`apps/api/src/db/seed.ts:119-122`). Approval copies whatever is there into the quotation, with no warning (`apps/api/src/sales/quotations.ts:478-486`). The PDF drops the missing parts silently (`apps/web/src/routes/sales/pdf/quotationPdf.ts:185`). The invoice, months later, is refused without a GSTIN (`apps/api/src/bills/sales.ts:317`).
- **Limitation:** whether the firm is registered yet is a fact only the owner knows. An unregistered firm must not charge GST (CA to confirm).
- **Gap:** the client may be quoted tax that the app will not let the firm invoice, on a paper with no address. The snapshot keeps it that way after Settings are corrected.
- **Proposed workflow:** at submit and approval, list what is missing (address; GSTIN when the quote adds GST), with a link to Settings. An empty address blocks approval. A missing GSTIN with GST asks the approver to confirm, and the confirmation is recorded.
- **Acceptance test:** with both empty, approval returns 422 naming the address. With an address and no GSTIN at 18%, approval needs the confirmation. With GSTIN filled, the PDF footer prints both.

### Q2. The rate card arrives with draft wording and no cost rate

- **Source:** Buildertrend, [estimate overview](https://buildertrend.com/help-article/estimate-overview/). An estimate holds builder cost beside price, shows profit and margin for review, and "Send to Budget" fills the job costing budget from it.
- **Evidence:** the three tiers are seeded with rates of Rs 1,450, 1,550 and 1,700 per sq ft and no cost rate (`apps/api/src/db/seed.ts:330-342`, `packages/shared/src/sales.ts:45`). The specification wordings are marked as first drafts for the owner to correct (`sales.ts:47-51`). The budget split is null (`seed.ts:164`). The rate card page only says "Our cost: not entered" (`apps/web/src/routes/sales/RateCardPage.tsx:51`).
- **Limitation:** the system cannot know the firm's cost or correct its specifications.
- **Gap:** the first quotation can print specification text nobody has read, and the first project gets no margin and no budget from it. Nothing says so.
- **Proposed workflow:** each tier gains "Checked by owner on {date}". Until then the quotation screen shows "Specifications not yet checked". The cost rate and budget split are asked for on the same page, and can be skipped.
- **Acceptance test:** a fresh install shows the notice on a new quotation. After the owner confirms all three tiers it goes. Editing a specification leaves it confirmed only if the owner made the edit.

---

## M2 Sales and bookings

### B1. Money taken before the ERP cannot be entered without raising a new tax invoice

- **Source:** ERPNext, [opening invoice creation tool](https://docs.frappe.io/erpnext/opening-invoice-creation-tool): outstanding customer and supplier invoices are brought in so that ageing is kept and opening balances reconcile. Zoho Books, [opening balances](https://www.zoho.com/books/help/settings/opening-balances.html), takes balances as on the day the books start.
- **Evidence:** raising a stage demand always creates a sales invoice (`apps/api/src/sales/bookings.ts:736`, `:761`). No route marks a stage as demanded or collected earlier.
- **Limitation:** if a token or advance was taken and already taxed, how it is carried in is the CA's decision. CA to confirm.
- **Gap:** for a client who has paid a token or a first stage, the office either raises a second invoice or leaves the booking showing the stage as never demanded.
- **Proposed workflow:** on a booking, **Already received before the ERP**: per stage, the date, amount, old document number and a filed proof. It posts against the opening balance account, raises no invoice, adds nothing to GSTR-1, and counts in the client statement and dues. Owner only, once per stage.
- **Acceptance test:** Rs 1,00,000 entered against stage 1 reduces the client balance by that amount, creates no `sales_invoices` row, and leaves GSTR-1 for the month unchanged. A second entry for the stage returns 409.

### B2. Converting a quotation opens a project that nothing else is set up for

- **Source:** Procore, [set up a project](https://support.procore.com/getting-started-with-procore/set-up-a-project-in-procore). After the project is created, its setup lists the directory (people), documents and mobile.
- **Evidence:** the convert drawer sends the code, name, site address and state only (`apps/web/src/routes/sales/ConvertDrawer.tsx:88`), and the server inserts just that (`apps/api/src/sales/bookings.ts:525`). Supervisors are assigned on a different page (`apps/web/src/routes/users.tsx:248`, `apps/api/src/masters/users.ts:185-205`).
- **Limitation:** a geofence needs someone at the site, so it cannot be required at conversion.
- **Gap:** the first villa has no supervisor, no geofence and no budget until someone remembers each. The supervisor's phone shows no site.
- **Proposed workflow:** the conversion ends on a short list for that project: assign supervisor, set site location, set budget, file the signed agreement, ask for the first site float. Each reads Done from the record and links to the screen. The same list stays on the project page until all are done.
- **Acceptance test:** converting a quotation shows five open items. Assigning a supervisor ticks the first without any manual tick. A supervisor never sees the money items.

---

## M3 JV land and RERA

These two apply to development projects only. The villa on the client's own plot is a works contract; the CA should confirm that RERA does not apply to it.

### J1. A flat can be booked in a project with no RERA number

- **Source:** India Code, [Real Estate (Regulation and Development) Act, 2016](https://www.indiacode.nic.in/bitstream/123456789/19012/1/reraact.pdf), section 3(1): no promoter shall market, book or sell in a project without registering it. Section 3(2) exempts some small projects, including land up to 500 sq m or up to eight apartments.
- **Evidence:** a unit booking checks the unit's status and owner share only (`apps/api/src/sales/bookings.ts:466-480`). `reraNo` is optional on the project (`apps/api/src/db/schema/masters.ts:105`) and nothing in quotations, units or bookings reads it.
- **Limitation:** the exemption limits and MP's own rules decide whether a project needs registration. CA or RERA consultant to confirm.
- **Gap:** the first development project can take a booking before registration, with no warning.
- **Proposed workflow:** a development project records either a RERA number or "Exempt" with the reason. With neither, booking a unit is refused. Turnkey projects are not asked.
- **Acceptance test:** a unit booking returns 422 with neither; succeeds with a number; succeeds with a recorded exemption. A turnkey booking is unaffected.

### J2. A landowner deposit already paid cannot be marked paid

- **Source:** Zoho Books, [opening balances](https://www.zoho.com/books/help/settings/opening-balances.html): amounts that already exist on the start date are entered as opening balances, not as new transactions.
- **Evidence:** a tranche is paid only by creating a new payment voucher (`apps/api/src/jv/routes.ts:575-604`).
- **Limitation:** this matters only if a JV agreement was signed and money paid before the books began.
- **Gap:** entering the payment again counts it twice against the opening balance. Not entering it leaves the tranche overdue and a "Land payment due" escalation running.
- **Proposed workflow:** a tranche can be marked **paid before the ERP** with date, amount, reference and proof. No voucher is made. The opening journal carries the money.
- **Acceptance test:** marking a Rs 5,00,000 tranche this way clears it and its ticket, and no bank balance changes.

---

## M4 Accounts and tax

### A1. Opening dues have no document, so the dues screens are wrong from day one

- **Source:** ERPNext, [opening invoice creation tool](https://docs.frappe.io/erpnext/opening-invoice-creation-tool), imports outstanding invoices so that ageing is preserved. Zoho Books, [opening balances](https://www.zoho.com/books/help/settings/opening-balances.html), has a set opening date, per-customer and per-vendor opening balances, and shows any difference in an adjustment account.
- **Evidence:** there is no opening-balance screen. The only route is a journal. `allocate()` spreads a party's ledger balance over posted bills or invoices, newest first (`apps/api/src/analytics/outstanding.ts:38-89`, `:91`, `:109`). A balance entered by journal matches no document.
- **Limitation:** the books still show the right total in the trial balance. The fault is in Bills to pay, Receivables and ageing.
- **Gap:** an old vendor due does not appear, and it can make a newer, paid bill look open.
- **Proposed workflow:** an **Opening balances** screen: start date; bank and cash balances; per party, one row per unpaid old bill or invoice with its number, date and amount; partners' capital; a difference line that must be zero. Old bills are listed as dues with their own dates, claim no input tax and add nothing to GSTR-1. CA to confirm the treatment.
- **Acceptance test:** an old vendor bill of Rs 40,000 dated 1 November shows in Bills to pay aged from that date. Paying a newer bill in full leaves only the old one open. Posting with a difference returns 422.

### A2. A wrong ledger cannot be fixed, and adding the bank account is hidden

- **Source:** Zoho Books, [configure the chart of accounts](https://www.zoho.com/books/kb/accountant/configure-coa.html): accounts can be edited, deleted or marked inactive; some system accounts are locked.
- **Evidence:** `apps/api/src/accounting/accounts.ts:34` and `:39` offer list and create only, though the table already has an `active` column (`apps/api/src/db/schema/accounting.ts:22`). The seed makes "Bank Accounts" (1120) a group with no bank ledger under it (`apps/api/src/db/seed.ts:27`). Voucher cash and bank lists show active cash or bank ledgers only (`apps/web/src/routes/vouchers/fields.tsx:12`), so a new firm sees Cash and Site imprest.
- **Limitation:** an account with postings should be made inactive, not deleted.
- **Gap:** a misspelt or duplicate ledger stays for ever. The accountant has to guess that a bank is added as a ledger in Masters.
- **Proposed workflow:** rename, and make inactive, for ledgers that are not system ledgers. **Add bank account** (name, number's last digits, IFSC) on the bank reconciliation page and in the voucher picker when no bank exists.
- **Acceptance test:** renaming keeps the history. A system ledger returns 422. After Add bank account, it appears in a payment voucher without any other step.

### A3. The firm's PAN and TAN have nowhere to go

- **Source:** Income Tax Department, [tax deduction account number](https://www.incometaxindia.gov.in/w/tax-deduction-account-number): TAN must be quoted in TDS statements, challans and certificates, with a penalty of Rs 10,000 for failure. The page cites the 1961 Act; CA to confirm the matching provision of the 2025 Act.
- **Evidence:** the Company section of Settings holds name, GSTIN, state code and address only (`apps/web/src/routes/settings.tsx:263-266`). There is no company PAN or TAN setting anywhere.
- **Limitation:** the app does not file the statement.
- **Gap:** the accountant keeps both numbers outside the books, and exports and certificate records cannot carry them.
- **Proposed workflow:** add PAN and TAN to Company settings, check their format, print PAN where the firm's tax number is wanted, and put TAN on the TDS register and its CSV. Label "CA to confirm: section 393 mapping".
- **Acceptance test:** an invalid TAN is refused. With TAN set, the TDS register CSV header carries it.

### A4. Tax dates are watched from the month of the upgrade, not from registration

- **Source:** GST portal, [GSTR-3B manual](https://tutorial.gst.gov.in/userguide/returns/GSTR3B.htm), FAQ 5: GSTR-3B must be filed even if there was no business in the period.
- **Evidence:** tracking starts at `compliance.start_period`, else the current month (`apps/api/src/alerts/statutoryDue.ts:101-108`). Migration 0074 set it to the month of that deploy (`apps/api/src/db/migrations/0074_compliance_start_period.sql:5`). The app holds no registration date (`apps/web/src/routes/settings.tsx:237`).
- **Limitation:** the filing frequency and whether the firm is registered are for the CA.
- **Gap:** if the firm registered before that month, the earlier nil returns are never raised, and late fees run unseen.
- **Proposed workflow:** ask for the GST registration date and TAN allotment date. Tracking starts from the earlier month it applies to. Each earlier month shows as "not recorded" until filed or marked filed outside the ERP.
- **Acceptance test:** registration 10 October 2026 lists October and November as not recorded, with no rupee figure. Recording a filing clears the month.

---

## M5 Procurement

### P1. The item list starts empty, and the screen says to run a server command

- **Source:** Procore, [import cost catalog items](https://support.procore.com/products/online/user-guide/company-level/cost-catalog/tutorials/import-cost-catalog-items): download a CSV template and import catalogue items from the screen.
- **Evidence:** the empty state reads "Add the materials you buy, or load the starter list with the seed-items command." (`apps/web/src/routes/purchase/ItemsPage.tsx:130`). The command is a server tool (`apps/api/src/cli.ts:124-127`) and the list is already in the code (`apps/api/src/procurement/items.ts:53`). With no items the indent form has an empty picker.
- **Limitation:** the starter GST rates need the CA's check.
- **Gap:** the owner cannot do what the screen says. The first indent from site fails.
- **Proposed workflow:** a **Load starter list** button for owner and accountant, showing the items and rates before adding, beside CSV import.
- **Acceptance test:** pressing it on an empty list adds the starter items; pressing again adds none. A manager and a supervisor cannot.

### P2. A vendor without a GSTIN blocks the first order, with no way through from the screen

- **Source:** Zoho Books, [place of supply error](https://www.zoho.com/in/books/kb/gst/place-of-supply-error-in-gst.html): the place of supply should be the exact location where goods are delivered.
- **Evidence:** a party's state is filled only from its GSTIN (`packages/shared/src/schemas/masters.ts:121`). A purchase order or bill with GST is refused without it (`apps/api/src/procurement/purchase-orders.ts:116`, `apps/api/src/bills/purchase.ts:110`). The order form says "Set the vendor’s state or GSTIN in Masters first", with no link (`apps/web/src/routes/purchase/PoForm.tsx:277`).
- **Limitation:** the state decides CGST and SGST against IGST, so it must be the vendor's real state. CA to confirm unregistered purchases.
- **Gap:** the small local supplier, the most likely first vendor, stops the order. The half-typed form is lost on leaving.
- **Proposed workflow:** state is a picker on the party form, preset to Madhya Pradesh (23) and changeable. On the order and bill, the message opens the vendor in a side panel.
- **Acceptance test:** a new vendor without GSTIN has state 23. An order with GST saves. Choosing state 27 applies IGST.

---

## M6 Vendors and items

### V1. Parties cannot be imported or exported

- **Source:** Tally, [import data](https://help.tallysolutions.com/tally-prime/import-data/import-data-in-tally/): masters are imported from a file, matched on set fields, with an exceptions report. Zoho Books, [import](https://zoho.com/books/help/import-export/import.html): choose the module, use a sample file, preview before import.
- **Evidence:** only items have CSV import (`apps/api/src/procurement/items.ts:212-217`, `apps/web/src/routes/purchase/ItemImport.tsx:71`). Clients, vendors, contractors and labourers are typed one at a time, and there is no party export.
- **Limitation:** the firm's first list is small. Labourers are L1.
- **Gap:** the vendor list already in a phone or spreadsheet is retyped, and cannot be handed to the CA.
- **Proposed workflow:** one party import with a template, preview, per-row errors and duplicate flags (V2), and nothing saved until confirmed. A CSV export of each party type for owner and accountant; bank details only for them.
- **Acceptance test:** a file of 20 vendors with one bad GSTIN shows 19 ready and one error. Exporting and reimporting adds nobody.

### V2. The same unregistered vendor can be added twice without a word

- **Source:** Microsoft Dynamics 365 Business Central, [set up contacts](https://learn.microsoft.com/en-sg/dynamics365/business-central/marketing-setup-contacts): a duplicate search runs automatically when a contact is created, matching on a set likeness level.
- **Evidence:** `possibleDuplicates` compares GSTIN and PAN only, and returns nothing when both are blank (`apps/api/src/masters/parties.ts:97-114`).
- **Limitation:** two people can share a name. It must stay a warning.
- **Gap:** a sand supplier with no GSTIN becomes two vendors, and his dues split.
- **Proposed workflow:** also warn on the same ten-digit phone, or the same name ignoring case and spaces within one type. Show the matches; "Create anyway" as today.
- **Acceptance test:** "Ram Traders" after "ram  traders" returns the 409 warning; so does the same phone with +91. Confirming creates it.

---

## M7 Stock and assets

### S1. Opening stock can only go in as an audit difference, often at Rs 0

- **Source:** ERPNext, [opening stock](https://docs.frappe.io/erpnext/opening-stock) and [stock reconciliation](https://docs.frappe.io/erpnext/stock-reconciliation): opening stock is posted by setting the quantity and valuation of items in a warehouse as on a date.
- **Evidence:** the movement types have no opening entry (`packages/shared/src/schemas/procurement.ts:20`). A stock audit values a difference at the site average, else the last receipt rate, else zero (`apps/api/src/inventory/audits.ts:64-74`), and posts it to Stock Audit Variance (`apps/api/src/db/seed.ts:94`).
- **Limitation:** material already charged to the client or expensed should not be brought back into stock. CA to confirm.
- **Gap:** shuttering or cement already on the villa site enters at no value and as a "variance".
- **Proposed workflow:** **Opening stock** per site: item, quantity, rate, date, posted once against the opening balance account. It is refused after the site has movements.
- **Acceptance test:** 50 bags at Rs 350 give a stock value of Rs 17,500 and no entry in 5620. A later audit of 48 values the difference at Rs 350.

### S2. Tools already owned are registered one by one, and need a balance first

- **Source:** ERPNext, [asset](https://docs.frappe.io/erpnext/asset.md): "Existing Asset" is chosen when bringing an already-owned asset in, with the depreciation booked before the move typed on it.
- **Evidence:** assets are added singly (`apps/api/src/inventory/assets.ts:765`). "Cost already in the books" is refused until an opening balance has been entered by hand (`assets.ts:283`, `apps/web/src/routes/assets/AssetForm.tsx:225`).
- **Limitation:** partners' own tools brought into the firm are capital introduced, which the CA should value.
- **Gap:** a mixer, vibrator and scaffolding the firm already has take a journal and a form each, in the right order, with nothing to say so.
- **Proposed workflow:** the opening balances screen (A1) takes an asset list by CSV or rows, and posts the balance and the register together.
- **Acceptance test:** three assets entered there appear in the register, and the asset ledger equals their sum.

---

## M8 Civil contracts

### C1. No work order can start until the contractor's rate card is typed line by line

- **Source:** Procore, [import a subcontractor schedule of values from a CSV](https://support.procore.com/products/online/user-guide/project-level/commitments/tutorials/import-a-subcontractor-schedule-of-values-from-a-csv): the lines of a subcontract are imported from a file.
- **Evidence:** the work order form asks to "Choose a rate card" and says "This contractor has no rate card yet: add one on their page" (`apps/web/src/routes/contracts/WoForm.tsx:407`, `:855`). Cards are created through `apps/api/src/contracts/rate-cards.ts:273`; the contractor page offers no copy or import.
- **Limitation:** rates are negotiated per contractor; a copy still needs checking.
- **Gap:** the first civil labour contract of a villa has many items, and the order form is left and re-entered to add them.
- **Proposed workflow:** on a new rate card: copy another contractor's card, or import CSV (item, unit, rate). Open the card from the work order form without losing the draft.
- **Acceptance test:** copying a 15-line card gives 15 editable lines; the source card is unchanged.

### C2. Work already done and paid before the ERP would be billed again

- **Source:** ERPNext, [asset](https://docs.frappe.io/erpnext/asset.md). For records brought in from before, it keeps what was "already booked before migration" apart from what the system books (an analogy; no vendor page on half-done contracts was read).
- **Evidence:** a measurement's previous quantity is only the sum of earlier measurement books in the ERP (`apps/api/src/contracts/measurements.ts:207-216`).
- **Limitation:** needed only if a contractor started before the work order was entered.
- **Gap:** to show progress the office must record the old work as a measurement, which then goes to an RA bill and is payable twice.
- **Proposed workflow:** a posted work order takes **done and settled before the ERP** per item, once, with the signed statement filed. It counts towards the order quantity and progress and is never billed. TDS already deducted is typed for the yearly total (CA to confirm: section 393 mapping).
- **Acceptance test:** an item of 100 with 40 settled earlier shows previous 40; a first book of 20 bills 20 only; 61 more is refused under today's over-quantity rule.

---

## M9 Direct labour

### L1. A gang is added one person at a time, and each rate separately

- **Source:** Zoho Books, [import](https://zoho.com/books/help/import-export/import.html): upload a list with a sample file and preview it before saving.
- **Evidence:** a labourer is added singly (`apps/api/src/labour/routes.ts:85`) with no daily rate (`:120`), which is set one at a time later (`:139`). A wage sheet fails without it (`apps/api/src/labour/wages.ts:49`).
- **Limitation:** the supervisor does not set rates, and should not.
- **Gap:** fifteen workers on day one mean fifteen forms on the phone and fifteen rate entries in the office, and the gap is found on pay day.
- **Proposed workflow:** the office adds a gang in one grid (name, trade, skill, phone, rate) with the minimum wage check. Supervisor additions show in one "Rates missing" list on the labour page.
- **Acceptance test:** a grid of 15 saves 15 with rates. A rate under the minimum for the skill warns as it does today. No "rate missing" error at the first wage sheet.

### L2. Nothing says when headcount may bring a registration

- **Source:** Ministry of Labour, [Occupational Safety, Health and Working Conditions Code, 2020](https://www.labour.gov.in/static/uploads/2025/07/36fcfa5d8e6b9145e282bf7b950d6c47.pdf): "establishment" covers a place with ten or more workers (section 2), and registration is applied for within 60 days (section 3). ESIC, [coverage](https://esic.gov.in/coverage), gives thresholds for factories and notified establishments with a wage ceiling of Rs 21,000; the page does not mention construction.
- **Evidence:** attendance counts people per day (`apps/api/src/db/schema/labour.ts:119`), and nothing compares the count with any threshold.
- **Limitation:** whether contractor workers count, and which state rules and schemes apply, is for a labour consultant or the CA.
- **Gap:** a villa site can pass ten workers in the first week without anyone being told to ask.
- **Proposed workflow:** an owner setting for the headcount to watch (default 10). The first day it is reached, raise one note: "Ask your labour consultant about registration." Record the answer and date.
- **Acceptance test:** nine present raises nothing; ten raises one ticket only; recording the answer closes it.

---

## M10 Site reporting and site cash

### R1. A user saved with +91 cannot sign in by typing ten digits (U)

- **Source:** Buildertrend, [account and mobile app setup](https://buildertrend.com/help-article/account-and-mobile-app-setup/): a new user's first steps are to get the app and sign in. (Cited for the flow; it says nothing about number formats.)
- **Evidence:** users may be saved as `+91` plus ten digits (`apps/api/src/masters/users.ts:40-43`, `apps/web/src/routes/users.tsx:56`). Sign-in compares the text exactly (`apps/api/src/auth/routes.ts:55`), while the box asks for a "10-digit mobile number" (`apps/web/src/routes/login.tsx:72`).
- **Limitation:** foreign numbers must keep their country code.
- **Gap:** the supervisor's first act fails with "Invalid phone or password".
- **Proposed workflow:** store Indian mobiles as ten digits, and strip `+91` or a leading 0 at sign-in too. A migration normalises existing rows and reports any clash.
- **Acceptance test:** a user created as +919800000000 signs in with 9800000000 and with +91. Two users differing only by +91 are refused.

### R2. A new phone gets no help to install, allow location or find its site (U)

- **Source:** Buildertrend, [mobile app FAQs](https://buildertrend.com/help-article/mobile-app-faqs/): the app asks for location before clock in, and keeps the user signed in for 30 days.
- **Evidence:** the app is installable (`apps/web/vite.config.ts:13-14`) but no screen offers to install it or explains location and camera permission. The user form sets no project (`apps/web/src/routes/users.tsx:103-105`), so a new supervisor sees "No sites assigned" (`apps/web/src/routes/dashboard.tsx:490`).
- **Limitation:** install steps differ by phone, and a real-phone walk is still not done (Passes 6 to 10).
- **Gap:** the office has to stand beside the supervisor, and cannot tell from the desk whether his phone is ready.
- **Proposed workflow:** assign projects in the New user form. On first sign-in, a supervisor gets three steps: add to home screen, allow location at the site, open today's attendance. The office sees "Never signed in" or the last sign-in beside each user.
- **Acceptance test:** a supervisor created with one project lands on it. Refusing location shows how to turn it on and still lets attendance save with the flag.

### R3. The sign-in page says the owner can reset a password; the owner has no button (U)

- **Source:** Zoho Books, [users](https://www.zoho.com/books/help/settings/users.html): an admin can edit a user and mark one inactive.
- **Evidence:** "Trouble signing in? Ask the owner to reset your password." (`apps/web/src/routes/login.tsx:116`). The Users menu has Assign projects, Revoke sessions and Activate or Deactivate only (`apps/web/src/routes/users.tsx:246-251`). The API already accepts name, phone, role and password changes (`apps/api/src/masters/users.ts:56-66`, `:116`).
- **Limitation:** the owner signs in through urjaai SSO, so this is about staff.
- **Gap:** a forgotten password or a changed number needs a developer, or a second user with a split history.
- **Proposed workflow:** **Edit user** and **Reset password** in the menu, ending that user's sessions, with an audit row that does not hold the password.
- **Acceptance test:** after a reset the old password fails, the new one works and old sessions end. A user without `users.manage` gets 403.

### R4. Nothing tells the office to give the site its first cash (U)

- **Source:** Microsoft Dynamics 365 Commerce, [cash management](https://learn.microsoft.com/en-us/dynamics365/commerce/cash-mgmt): a float entry and a declared start amount record where the till's cash comes from.
- **Evidence:** a spend saves whatever the site's cash is (`apps/api/src/site/siteCash.ts:74`). The first float is a contra voucher to Site Imprest with the site chosen (`apps/web/src/routes/vouchers/VoucherForm.tsx:505-507`), which the site cash page does not mention or link (`apps/web/src/routes/site/SiteCashPage.tsx:73`).
- **Limitation:** blocking a spend made from the supervisor's own pocket would hide a real event.
- **Gap:** the first screen shows Rs 0, then a negative figure, and nobody knows that a voucher is wanted.
- **Proposed workflow:** **Give site float** on the site cash page for the office, which opens the contra voucher filled in. A spend that takes the site below zero is saved with a plain note to both.
- **Acceptance test:** the button's voucher shows Rs 10,000 at that site after posting. A Rs 500 spend at Rs 0 saves and shows "Cash short Rs 500".

---

## M11 Quality and handover

### QA1. Places are free text, so one room has many names

- **Source:** Procore, [add multi-tiered locations to a project](https://support.procore.com/products/online/user-guide/project-level/admin/tutorials/add-multi-tiered-locations-to-a-project): locations are set up for a project and linked to items, to identify exactly where a defect was seen.
- **Evidence:** a snag's unit is a text box (`apps/web/src/routes/quality/SnagPages.tsx:229`), and handover matches it by normalised text (`apps/api/src/quality/handovers.ts:105-109`, `:265`).
- **Limitation:** one villa needs a flat list, not a tree.
- **Gap:** "First floor bath", "FF toilet" and "1F bathroom" cannot be listed together, and a mistyped unit drops out of the handover.
- **Proposed workflow:** a short place list per project, filled from the quotation's floors with common rooms, picked on snags and inspections, with "Other" allowed.
- **Acceptance test:** a G+1 project offers ground floor and first floor. Snags on one place filter together.

### QA2. A new project has no list of inspections to do

- **Source:** Procore, [add company inspection templates to a project](https://support.procore.com/products/online/user-guide/project-level/inspections/tutorials/add-company-level-inspection-templates-to-your-project): company templates are imported into each project.
- **Evidence:** starter templates are seeded (`apps/api/src/quality/starter-templates.ts:205`), and each inspection is started by choosing one (`apps/web/src/routes/quality/InspectionsPage.tsx:166`). The empty page does not say which come first (`:120-124`).
- **Limitation:** the order of checks is the engineer's call.
- **Gap:** footing and reinforcement checks cannot be done after the concrete is poured. Nothing lists them beforehand.
- **Proposed workflow:** when a project opens, offer the templates as its planned list in build order, each tied to a client stage if wanted. Unstarted ones show as "Not started".
- **Acceptance test:** choosing six templates lists six not started. Starting one moves it. Removing one needs no reason before any work is recorded.

---

## M12 Documents and escalation

### D1. In a small office an alert can go to nobody

- **Source:** Microsoft Dynamics 365 Business Central, [set up approval users](https://learn.microsoft.com/en-us/dynamics365/business-central/across-how-to-set-up-approval-users): each approver has a substitute, with the direct approver and the approval administrator as later fallbacks.
- **Evidence:** escalation sends to active users holding the level's role (`apps/api/src/alerts/escalations.ts:80-90`, `apps/api/src/alerts/notifications.ts:60-78`). If there is none, the list is empty.
- **Limitation:** Aghora has role levels, not named approvers, and should keep them.
- **Gap:** with an owner and one supervisor, a level-1 rule for accountant or manager tells no one until a higher level is due.
- **Proposed workflow:** when a role has no active user, send to the owner and say why. Settings lists the rules whose roles are unfilled.
- **Acceptance test:** with no manager, a level-1 manager breach notifies the owner. After adding a manager it goes to the manager.

### D2. Approvals wait silently until someone opens the app

- **Source:** Procore, [manage push notifications for inspections on iOS](https://support.procore.com/procore-mobile-ios/user-guide/inspections-ios/tutorials/manage-push-notifications-for-inspections-ios): push alerts when an item is created, assigned, due or overdue.
- **Evidence:** `notify()` writes an in-app row only (`apps/api/src/alerts/notifications.ts:33`). There is no web push or email.
- **Limitation:** the owner has ruled that nothing is sent to outside parties automatically. An alert to the firm's own staff is a different thing, but it still needs his yes.
- **Gap:** the supervisor's first indent sits until the office happens to look.
- **Proposed workflow:** ask the owner. If yes, opt-in web push to staff phones with no amounts or names on the lock screen. If no, give the requester a "Tell on WhatsApp" button that he presses himself.
- **Acceptance test:** with the button, submitting an indent offers a message with its number and link, and sends nothing by itself.

### D3. The owner cannot see whether his data is backed up

- **Source:** Zoho Books, [back up your data](https://www.zoho.com/books/help/import-export/backup-your-data.html): the whole organisation's data is exported as a compressed set of CSV files, with a backup history in the product.
- **Evidence:** `deploy/backup.sh` writes its result to a log file on the server (`deploy/RUNBOOK.md:446`), copies off the server only if `BACKUP_REMOTE` is set (`deploy/backup.sh:76-85`), and is set up by hand. Nothing in the API or web app reads or shows any of it, and there is no export of all records.
- **Limitation:** the live server was not checked, so this does not say the off-site copy is missing. The private key is rightly not on the server.
- **Gap:** backups can stop, or live only on the same disk as the data, and the owner would not know until he needs one.
- **Proposed workflow:** the script writes a small status file the API can read: last success, size, off-site yes or no. Settings shows it to the owner, warns after 36 hours, and records the date of the last restore drill. Add an owner-only CSV export of masters and ledgers.
- **Acceptance test:** a failed run shows "Last backup failed"; no off-site copy shows "On this server only". A manager gets 403. The status file holds no secrets.

### D4. Every change is logged, and nobody can read the log

- **Source:** Zoho Books, [activity logs and audit trail](https://www.zoho.com/in/books/help/reports/activity.html): a report of who did what, when and where, with versions compared; entries cannot be changed.
- **Evidence:** `writeAudit` records changes (`apps/api/src/audit/audit.ts:19`). No route or screen lists them; only the partner and bank pages read single rows.
- **Limitation:** the CA should say what audit trail the firm's books must keep.
- **Gap:** in the first weeks, when wrong entries are most likely, the owner cannot answer "who changed this?".
- **Proposed workflow:** an owner and accountant page filtered by date, person and record, and a History link on a document. Secrets and bank numbers are masked.
- **Acceptance test:** renaming a vendor appears with old and new values. A supervisor gets 403.

---

## M13 Analytics

### AN1. On day one the home page says "You're all caught up" (U)

- **Source:** Microsoft Dynamics 365 Business Central, [onboarding checklist](https://learn.microsoft.com/en-my/dynamics365/business-central/dev-itpro/administration/onboarding-checklist): a banner with "Get started" and a short list of setup items that open the right page, with progress shown.
- **Evidence:** the classic dashboard shows "You're all caught up" and "No postings yet" (`apps/web/src/routes/dashboard.tsx:136`, `:176`) with zero money tiles.
- **Limitation:** the list must come from the books, not from ticks, or it goes stale.
- **Gap:** an empty system looks finished. Nothing says what to do first.
- **Proposed workflow:** design 11 ([dashboards/pass-11.md](../dashboards/pass-11.md)), and a one-line link to it on the classic dashboard until the first project has a voucher.
- **Acceptance test:** a fresh database shows the link and no "all caught up"; after setup and a first voucher the link goes.

### AN2. There is no way to search across the app (U)

- **Source:** Microsoft Dynamics 365 Business Central, [search data](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-search-data): one search finds records in many tables from keywords, showing the most recent few of each.
- **Evidence:** the top bar has no search (`apps/web/src/components/Layout.tsx:231`). Searching is per list, so the user must know the list first. The owner's sidebar has about 40 entries (`apps/web/src/nav.ts`).
- **Limitation:** results must respect role and project scope.
- **Gap:** "Where is Sharma's quotation?" takes knowing whether he is a lead, a quotation or a booking.
- **Proposed workflow:** one box over names, phones and document numbers in leads, quotations, bookings, parties, projects, bills and vouchers; five of each; screens too ("bank" opens bank reconciliation).
- **Acceptance test:** a client's phone finds his lead and quotation. A supervisor finds no sales or money records and only his projects.

### AN3. There is no help on any screen (U)

- **Source:** Microsoft Dynamics 365 Business Central, [onboarding experiences](https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/administration/onboarding-experiences): a checklist and short teaching tips on pages.
- **Evidence:** there is no help page or first-use tip in `apps/web/src/routes`. Empty states say what is empty, not always what to do, and terms such as indent, MB, RA bill and imprest are not explained.
- **Limitation:** long manuals will not be read on site, and tax help must not read as advice.
- **Gap:** each new person learns by asking the owner.
- **Proposed workflow:** a "What is this?" line on each main screen (two sentences and the step before and after), empty states with one button to the right next step, and a word list. Supervisor screens first. Hindi is a separate owner decision.
- **Acceptance test:** every list page reachable by a supervisor has the line and, when empty, a next step that his role can do.

---

## Usability sweep

Walked in the code, not on a real phone or with real users. The flows: the owner's first setup, the accountant's first entries and the supervisor's first day.

| # | Who and what they meet | Where | Fix |
| --- | --- | --- | --- |
| U1 | Owner: a home page of zeros saying all is done | `apps/web/src/routes/dashboard.tsx:136`, `:176` | AN1, design 11 |
| U2 | Owner: about 40 menu entries before any data | `apps/web/src/nav.ts` | Mark or fold sections with nothing yet; search (AN2) |
| U3 | Owner: "load the starter list with the seed-items command" | `routes/purchase/ItemsPage.tsx:130` | P1 |
| U4 | Owner: the login page promises a reset he cannot do | `routes/login.tsx:116` | R3 |
| U5 | Owner: a new supervisor has no site until a second screen | `routes/users.tsx:103-105`, `:248` | R2 |
| U6 | Accountant: no bank in the first payment voucher | `routes/vouchers/fields.tsx:12` | A2 |
| U7 | Accountant: no place for opening balances | `apps/api/src/analytics/outstanding.ts:38` | A1 |
| U8 | Accountant: "Set the vendor's state" with no link, after filling the order | `routes/purchase/PoForm.tsx:277` | P2 |
| U9 | Supervisor: typed number refused if saved with +91 | `apps/api/src/auth/routes.ts:55` | R1 |
| U10 | Supervisor: "No sites assigned", with no one to tap | `routes/dashboard.tsx:490` | R2 and D2 |
| U11 | Supervisor: site cash Rs 0, then below zero | `routes/site/SiteCashPage.tsx:73` | R4 |
| U12 | Supervisor: an empty material picker | indent form, items list | P1 |

---

## Pass 9 and 10 carry-overs

From the "Known gaps" of [reviews/pass-09.md](../../reviews/pass-09.md) and [reviews/pass-10.md](../../reviews/pass-10.md):
- **Real-phone walk:** still not done. It should happen before the supervisor's first day; R1, R2 and R4 are on that walk.
- **One date on an RA bill:** a contractor's bill that arrives after the month is locked needs a reopen. Worth fixing before the first month close.
- **No offline queue for site forms:** say on the screen that the entry was not saved.
- **Forms 140 and 131, section 393 mapping, TDS on contractor advances, cess, Rule 37 month, cash limit sections under the 2025 Act:** still wait for the CA.
- **MP RERA quarterly and yearly forms:** still not read.

## Known gaps after this research

- The live server was not inspected: off-site backup, stored keys and current settings are unverified.
- No page was read on how half-done contracts are brought into a construction system (C2 rests on an analogy).
- EPF, BOCW registration and MP's own labour rules were not read; L2 only prompts the question.
- Whether pre-ERP advances were already taxed, and how to carry them, is for the CA (B1, A1).
- Hindi labels were not studied.
- Importing Tally data is left out: the firm is new and has no old books.
