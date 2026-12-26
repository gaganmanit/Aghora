# Pass 13

Pass 13 starts from `pass-12` at b9f6fd6. Nothing in it is deployed yet.

## Pass 13 Group 0: T-1 and T-2

The Pass 12 third check ([docs/reviews/pass-12.md](pass-12.md#third-check-d807934), and the "Third check" section of `.superpowers/review-pass-12.md`) left two known gaps. Neither one got money wrong. Both are now fixed, and each fix started from a test that failed on the old code.

### T-1: an old client invoice in the opening no longer holds signing for good

**Before.** `WORKS_FINAL_ACCOUNT_OLD_INVOICE` refused to sign a works final account whenever the opening's party dues held an old invoice of the client. That held for a row on the job's site and for a row with no site, whatever the dates. A posted opening cannot be edited, so that client's works jobs could never be signed.

**Now:**
- **Only rows that could be for this job count.** The row must be on the job's own site (`project_id` equals the booking's project). The opening must also start on or after the booking date, because a job booked after the start day cannot have been billed before the ERP. A row with no site no longer counts.
- **A row in an opening that is not approved yet** is corrected in the opening, as before, and signing says so.
- **A row in an approved opening, which cannot change, is checked by the owner once per booking.**
  - The owner gives a reason (5 to 300 characters) at `POST /api/bookings/:id/works-final-account/old-invoices/check`.
  - The check is stored in `works_old_invoice_acks` with the owner's name and time, and an audit entry (`old_invoices_checked` on the booking) is written.
  - After the check, signing goes ahead.
  - The same request id again returns the first check. The same id with other details gets 409 `WORKS_OLD_INVOICE_REQUEST_CHANGED`. A second check of an invoice already checked gets 409 `WORKS_OLD_INVOICE_CHECKED`.
  - The check takes the booking row and then the final account FOR UPDATE, the same lock order as signing.
  - A reopen keeps the check, because the old invoice has not changed.
- **On screen.** The final account card has "Old invoices from before the ERP". Each invoice reads, for example: "Invoice B-7 of 1 Nov 2026: ₹2,360.00 still due when the ERP started. Not checked yet: the owner checks it before the account is signed." Once checked it reads: "Checked by … on …: "…". Signing does not wait for it." Only the owner sees **Check old invoices**.
- **Pre-check.** `precheck.sql` section 18 applies the narrowed rule: the job's site, and an opening on or after the booking date. Its rows are now for the owner to check, not a deploy blocker. Section 18b, which runs only once 0159 is there, lists the owner's checks. The file is still one read-only transaction ending in ROLLBACK. It gave exit 0, 0 `ERROR` lines and ended in ROLLBACK on a database at 0133 (126 migrations) and on one at 0159.

This replaces the Pass 12 deploy note that section 18 "must have 0 rows", and the third check's office rule for such clients.

### T-2: a credit agreed after signing is no longer stuck

**Before.** Take a credit agreed after the account was signed, while the final bill was posted. If its draft credit note was discarded, the note could not be made again, the credit could not be withdrawn, and the account could not be reopened. The account showed −₹1,000 to bill and never reached Settled.

**Now:**
- Signing records the agreed credits that the signature counted, in `works_final_accounts.signed_credit_ids`. Reopening clears the list.
- A credit agreed after signing is not on that list. When it is waiting, its note can be made again (`noteAgain` is true, and the route no longer waits for a last stage demand), or the credit can be withdrawn.
- After the note posts and the balance is paid, the account reaches **Settled**. After a withdrawal and payment, it reaches Settled too.
- A credit that the signature counted keeps both refusals: `WORKS_SIGNED_NO_CREDIT_NOTE` and `WORKS_SIGNED_CREDIT_FIXED`. That includes a credit agreed after a first signature, once a reopen and a new signature have counted it.
- An account signed before 0159 has no list. On such an account, every agreed credit counts, which is the earlier, stricter rule.
- The credits card shows "Agreed, needs its credit note" with a plain-English line for a credit agreed after signing, and "Taken off by the final account" for a credit the signature counted. **Withdraw** is offered only for a credit agreed after signing.

### Migration 0159

`0159_works_old_invoice_acks.sql` is journal idx 147, with `when` 1797311500000. It only adds, using `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS`. It adds:
- the table `works_old_invoice_acks`, unique on (booking, opening row), with the reason CHECKed at 5 to 300 characters;
- the nullable column `works_final_accounts.signed_credit_ids uuid[]`.

It takes no long lock.

### Rules kept

- Nothing new posts. The new route writes no journal, so nothing new goes through `accounting/posting.ts`.
- Credit notes are still drafted through `createSalesCreditNote` and approved by maker-checker.
- Gapless numbering and period locks are unchanged.
- Messages are in `ERROR_MESSAGES` and `CONFLICT_MESSAGES`, in plain English.

### Tests

New tests:
- `apps/api/src/works/pass13Fixes.test.ts` has 6 tests:
  - T-1 O1: a job booked after the opening date signs.
  - T-1: an invoice on the job's own site holds signing until the owner checks it. This test covers the owner-only check, the reason, another site's row, the audit entry, a replay, a changed replay, a second check, section 18 and 18b, and a reopen.
  - T-1: a check after signing is refused.
  - T-2 C1: the note is made again, posted and paid, and the account reaches Settled.
  - T-2: the credit is withdrawn and paid, and the account reaches Settled.
  - T-2: a counted credit keeps its refusals, also after a reopen and a new signature.
- `apps/api/src/db/worksOldInvoiceAcksMigration.test.ts`: 0159 runs twice, only adds, and is the last journal entry.
- `works/reReviewFixes.test.ts`: the deploy note 2 test now expects a row with no site not to hold signing. A new test covers a row in an opening that is not approved: correct it there, because the owner cannot check it.
- `WorksFinalAccount.test.tsx` gained 2 tests: the owner checks, and a manager sees the invoices while an opening that is not approved asks for a correction. `BookingCredits.test.tsx` gained 1 test (T-2). `messages.test.ts` now checks the new conflict message.

Nine API tests failed on the old code before the fix: the migration test, the 6 Pass 13 tests and the 2 deploy note 2 tests. They pass now.

### Verification

This was one full run after the last code change (c249bef):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **5,275 tests, all green.** Shared had 37 files and 505 tests, the API 421 files and 2,939 tests, and web 297 files and 1,831 tests.
- `pnpm build`: green. The web entry is 137.76 kB, and the precache has 385 entries (5,742.09 KiB).
- **e2e:** `e2e/pass-12.spec.ts` ran on the production build of c249bef with a fresh database (`e2e_p13a`):
  - the built API on 3981 and `vite preview` on 5981;
  - `company.gstin` 23AAAFA1234B1Z9, an address, and `approval.owner_self_approve` on;
  - `E2E_P4_RECORDS=disposable-company` and `E2E_P12_OPENING=post-opening`.

  Result: **30 passed out of 30.** No e2e file was changed.

### Commits

- c249bef: Pass 13 Group 0, T-1 and T-2 (code, migration 0159, tests and `precheck.sql`).
- This note follows in its own commit.

## Group 1: the site and the phone

Group 1 builds tasks 1.1 to 1.8 of the plan on `pass-13`, from aca84ce. Migrations 0160 to 0166 are journal idx 148 to 154, with `when` = 1797304900000 + (n − 93) × 100000 (1797311600000 to 1797312200000), each later than 0159's 1797311500000. 0167 is left spare. Every migration only adds, and runs a second time without error (`pass8MigrationsRerun.test.ts` covers 0058 onward; `pass13Group1Migrations.test.ts` checks the journal and 0166).

The plan's own "Claude's call" decisions for Group 1 stand as written (no Background Sync; one liability account 2175 with the user on each row; the item's own level as the default; idle hours kept, not deducted; and the others). The calls below are the ones the plan left open, made while building.

### What was built

- **1.1 Outbox (930792b, fix 8a370b8).** Migration 0160 adds request ids to daily reports and site cash. A replay returns the first record with `replayed: true`; a changed body gets 409 `DPR_REQUEST_CHANGED` or `SITE_CASH_REQUEST_CHANGED`. The four kinds (daily report, site cash, job measurement, delivery without an order) go to an IndexedDB outbox on a save that gets no answer. `OutboxBar` shows "2 entries waiting to send · Send now" on every screen, sends on app start, on the `online` event and on Send now, and shows a refusal once with Open and Discard. Sign-out asks first. Attendance never enters it.
- **1.2 Own UPI (980cbbe).** Migration 0161 adds `paid_from`, `upi_ref`, `repaid_by_voucher_id`, account 2175 "Site spends to repay to staff", the setting `site.own_upi_allowed` (true) and `own_spend_repayments`. The spend posts Dr the head, Cr 2175, through `postEntry`. `/site-cash/own-spends` shows "Owed to you" to the supervisor and lets the office draft one repayment voucher.
- **1.3 Site reorder level (b8e427b).** Migration 0162 adds `item_site_levels`. Stock and low stock use the site's level, else the item's. The stock drawer sets it (`purchase.manage`), audited.
- **1.4 Hire by the hour or trip (0064529).** Migration 0163 widens the rate basis to hour and trip and adds `hire_meter_logs`. The supervisor records the day's meter or trips with photos; the hire shows hours or trips used, and the office sees the bill check ("1.5 hours more than recorded (₹1,650)").
- **1.5 Curing (f9b5971).** Migration 0164 adds the cement kind, curing and props-out dates, props-out fields, `curing_days`, the two settings and the `curing_due` rule (alerts now count 28 rules). New page `/quality/curing` (lazy).
- **1.6 Delivery line quality (309477d).** Migration 0165 adds `items.needs_certificate`, brand, grade, batch and certificate (or the reason) on delivery lines, and `pour_grn_lines`. Recording a delivery of such an item needs the certificate or a reason (`CERTIFICATE_OR_REASON`). A pour names the deliveries in it, so a failed cube lists the batches.
- **1.7 Hindi (756f7b7).** Migration 0166 adds `parties.language` ('en' by default, checked 'en' or 'hi'). `messages/shareTexts.ts` holds the quotation, demand, wage slip, payment advice, work order, RA bill and snag list texts in English and Hindi. The English texts are byte for byte as before (the existing share tests pass unchanged). Each share route takes `?lang=en|hi`, otherwise the party's language, and returns `lang`. The party form has "Messages in"; each share screen has a one-message हिंदी / English switch.
- **1.8 Adoption (68a0a03 and this note).** `e2e/pass-13.spec.ts`; screenshots in `docs/reviews/pass-13/group-1/`.

### Found by the browser check

With the phone offline, TanStack Query pauses a mutation until it is online again. The site cash save therefore never ran: the button spun and nothing reached the outbox. The unit tests had not seen it, because jsdom never fires `offline`. The site cash, job measurement and delivery-without-order saves now run with `networkMode: 'always'`, as the daily report already did. A new test in `SiteCashForm.test.tsx` sets TanStack's online manager to offline; it failed before the fix and passes now (8a370b8).

### Claude's call (owner can change)

Each can be changed later without a schema change unless it says otherwise.

1.1 Outbox
- **The outbox sends only while the app is open,** as the plan says, and every send repeats the create with its request id; the server replays it, so a send cut off half way makes one record.
- **The create goes before the photos,** with the record's id kept on the entry. *Reason:* photos are attached to a record, and the existing upload keys stop a photo being filed twice.
- **Open shows the saved record when there is one, else what was typed** (a dialog with the lines and the photo count). *Reason:* a refused create has no record to open.
- **A daily report or job measurement is queued only when it is a new record.** An edit of a saved one still says "Not saved" as before. *Reason:* an edit carries a revision the server may have moved past.
- **`OutboxBar` is mounted in `Layout` as a lazy chunk** (a small edit outside the owned files). The outbox module is loaded only by the bar and by `sendOrQueue`, never by the entry.
- **Known gap:** a form opened for the first time with no signal still needs its lists (sites, heads) loaded once.

1.2 Own UPI
- **Repayment rows are linked when the voucher is drafted,** freed if it is cancelled, and stay owed until it posts. *Reason:* `registerVoucherGuard` has no after-post hook; linking at draft also stops the same spend going on two vouchers.
- **`own_spend_repayments` was added to 0161** to hold the request id of each repayment.
- **The supervisor's name goes in the narration** of the posting line; the row is the sub-ledger.
- **"Owed to you" counts posted spends only;** waiting ones are shown apart.
- **The cash count's "spends waiting" leaves out own-UPI spends** (one line in `cashCount.ts`), since they take nothing from the site's cash.
- **Two more messages:** `OWN_UPI_SPEND_ONLY` (kharchi cannot be own UPI) and `OWN_SPEND_REPAY_FROM` (repay from cash or bank only).
- **2175 does not require a project** on its lines.

1.3 Site levels
- **A site level of 0 never lists the item as low on that site.**
- **The level is set from the stock drawer** by anyone with `purchase.manage`.

1.4 Hire meter
- **The quantity is not multiplied for hour or trip hires;** two machines are two hires.
- **Billed units are the billed amount at the hire's rate,** for the bill check.
- **A hire without a rate takes either reading** (hours or trips).
- **Two meter photos (start and end) or one trip-slip photo are asked on the phone;** the server treats a reading as a draft until its photos are in. The doc type `hire_meter_log` was added for them.
- **The permission is `dpr.create`** (whoever writes the daily report).
- **Readings before on-hire or after off-hire are refused.**

1.5 Curing
- **Props-out days are chosen by the element's text** (slab, beam, column, other), as the pour has no element type.
- **0164 adds three props-out columns** (`props_out_on`, `props_out_engineer`, `props_out_reason`).
- **Dates are stored when the pour is saved;** pours saved before 0164 use the current settings.
- **The `curing_due` rule starts at the supervisor,** then the manager, then the owner.
- **Not done:** "cubes may be zero" (a pour still needs at least one sample), and the curing line on the site day screen. `curingMissed` is exported for it, but `site/siteDay.ts` is not Group 1's file.

1.6 Delivery quality
- **Quality is saved by its own route** (`PUT /api/grns/:id/lines/:lineNo/quality`), on a draft only, and does not change the delivery's revision. *Reason:* it does not change quantities or money, so an open form is not refused.
- **The certificate is a photo on the delivery itself;** brand, grade and batch are optional. Only the certificate or the reason is required, and only when recording.
- **A pour's delivery options are the site's posted deliveries of the 90 days up to the pour date.**

1.7 Hindi
- **Only the seven texts in the plan have Hindi.** The booking extra and credit texts, the purchase order text and the balance confirmation stay in English. The after-job follow-up is Group 2's (2.6) and goes in the same file.
- **Trade, tier and section names, dates and figures stay as in English** ("Smart ₹1,850", "26 Dec 2026", "₹1,600").
- **A quotation goes to a lead, who has no language yet,** so it is English unless Hindi is chosen on the screen.
- **On a button that reads the text only when pressed** (wage slip, snag list, work order), the switch has a third choice, "Their language", which is the default and comes back after each message. On a screen that shows the link (payment advice, demand, RA bill), the switch shows the language of the text on screen.
- **Texts are cut on the server** (`clipShare`, 1,000 characters, "…and N more" in the text's language), so the screen's English cut never adds English to a Hindi text.
- **Not done:** switching labourers to Hindi in bulk from the labour list. Each party is set on its own form. *Reason:* the owner decides who gets Hindi, and nothing changes until then.

Other
- **The plan's review checklist lists 2180 as a new account,** but 2180 is already "Billed ahead of work". Group 1 adds only 2175, which was free under 2100 Current Liabilities in `seed.ts` and is now seeded there. Groups 2 and 3 should check any code they add.

### Screens and bundle

- `expectEachMessageOnce` runs on every new or changed Group 1 screen. The outbox bar with two entries and the own-UPI page, the own-UPI spend, the meter form, the curing page and the delivery line are checked at 390 px (`OwnSpendsPhone.test.tsx`, `SiteCashForm.test.tsx`, `HireMeter.test.tsx`, `Curing.test.tsx`, `GrnCertificate.test.tsx`).
- New screens are lazy: `/site-cash/own-spends`, `/quality/curing`, the meter dialog and the outbox bar.
- Entry script (`assets/index-*.js`): 139,123 bytes (Group 0: 137,760). With its 55 modulepreloads: 789,390 bytes, under 1.5 MB.
- Largest chunk: the lazy PDF fonts at 1,955,381 bytes, unchanged. Next: `framework` at 334,296. The precache has 394 entries (5,793.43 KiB).

### Screenshots

`docs/reviews/pass-13/group-1/`, each at 390 and 1280 px: the outbox bar with two entries, an own-UPI spend, "Owed to you", the office's repayment, a delivery line with its certificate and the recorded delivery, the site's reorder level, a meter reading, the hours used, the curing page with three missed days, and the wage register with the हिंदी switch. The Hindi slip itself opens WhatsApp, so its text is checked by the e2e test, not shown in a screenshot.

### Tests

New or extended for Group 1 (all written to fail first):
- API: `site/dprRequest.test.ts`, `site/siteCashRequest.test.ts`, `site/ownSpends.test.ts`, `procurement/siteLevels.test.ts`, `inventory/hireMeter.test.ts`, `quality/curing.test.ts`, `procurement/grnQuality.test.ts`, `messages/shareTexts.test.ts` (4), `labour/wageSlip.test.ts` (+1, Hindi and `?lang=en`), `db/pass13Group1Migrations.test.ts`; `alerts.test.ts` now counts 28 rules.
- Web: `offline/outbox.test.ts`, `DprOffline.test.tsx`, `SiteCashForm.test.tsx` (+2: own UPI, and a save with the phone offline), `OwnSpendsPhone.test.tsx`, `SiteLevel.test.tsx`, `HireMeter.test.tsx`, `Curing.test.tsx`, `GrnCertificate.test.tsx`, `WageRegisterPrint.test.tsx` (+1, the switch), `PaymentAdvice.test.tsx` (+1), `masters.test.tsx` (+1, "Messages in").

### Verification

One full run after the last code change (68a0a03):
- `pnpm typecheck`: green.
- `pnpm -r --workspace-concurrency=1 test`: **5,360 tests, all green.** Shared 37 files and 515 tests, the API 430 files and 2,992 tests, web 303 files and 1,853 tests.
- `pnpm build`: green. Entry 139,123 bytes; precache 394 entries (5,793.43 KiB).
- **e2e:** `e2e/pass-13.spec.ts` and `e2e/pass-12.spec.ts` on that production build with a fresh database (`e2e_p13g1`): the built API on 3982 and `vite preview` on 5982; `company.gstin` 23AAAFA1234B1Z9, an address, `approval.owner_self_approve` on; `E2E_P4_RECORDS=disposable-company`, `E2E_P12_OPENING=post-opening`. **37 passed out of 37** (7 of Pass 13, 30 of Pass 12). No Pass 12 file was changed.

### Commits

- 930792b 1.1, 980cbbe 1.2, b8e427b 1.3, 0064529 1.4, f9b5971 1.5, 309477d 1.6, 756f7b7 1.7, 8a370b8 the 1.1 fix the browser check found, 68a0a03 the e2e checks. This note and the screenshots follow in their own commit.
