# Pass 4 · Work in progress

[Pass 3](pass-03.md#production-verification) is live. These first two checkpoints cover seven modules. They are outside the approved Pass 3 release. [Workflow research](../research/erp-crm/pass-04.md) and [ten dashboard references](../research/dashboards/pass-04.md) record the sources, examples and proposed tests.

## Quotations and agreements

The print tab could show an earlier status, even after the proposal had been withdrawn in another session. The print command now checks the exact quotation and refreshes the preview if something changed. A second deliberate click prints the reviewed copy. The PDF and preview share the status rules. Issued contacts still come from the approved snapshot. The page's print button cannot control a browser's own print shortcut.

Ten focused quotation cases first failed. A further two delayed-settings cases showed why a check before loading the renderer and company details was insufficient. The resulting 59-test group passed. A separate browser case caught an agreement download completing after access was withdrawn while its PDF module loaded. Both buttons now load the renderer before the final confirmation. [Withdrawn preview on desktop](pass-04/withdrawn-1440.png).

The negotiation editor keeps local terms and prices through an interrupted save. The operator can check the stored revision without sending another write. A newer revision requires a deliberate decision before replacing the local copy. Review exposed a stale profile error, lost terms after temporary access denial and a server-reported account switch that still exposed pricing. The editor removes denied content from view and its shared cache. Returning to the original account requires a successful check against the same document and revision. Local edits survive only in a mounted editor. Logging out or leaving the page clears that memory.

The agreement API now checks the new client's opening account. Its operator field is outside the commercial draft. A mismatch leaves the revision and audit record alone. All 36 focused page and recovery cases passed. The [phone recovery check](pass-04/agreement-recovery-390.png) retained ten upgraded units, ₹725.55 per unit and a ₹400 allowance. The read-only check left revision zero. A deliberate save created revision one with no acceptance or signature.

## Civil contracts

Two sheets of six units each could be approved against a ten-unit scope without giving an excess reason. An order could also close while a new measurement was committing. Cancellation racing a running account bill could cause a server error. Independent review extended the reproduction from new bills to draft updates.

Measurements and both new and revised bill claims now lock the work order before checking dependent rows. Seven [concurrent transaction cases](../../apps/api/src/contracts/measurementConcurrency.test.ts) and 35 other affected tests passed. Both commit orders were tested for closure and bill claims. Existing holds, stale revision checks and number allocation were checked. Other bill transitions remain outside this specific concurrency proof.

## Site reporting

Two operators editing the same task could undo each other's changes. When one closes and recodes a task, a rename in another tab now requires a [comparison on the phone](pass-04/task-compare-390.png). Keeping a rename preserves the new code and closed status. The task remains unavailable for attendance unless deliberately reopened.

Independent review found that token replacement in another tab could still attribute a write to a different operator. Task creation and editing now check the opening operator at the API. A different operator or ineligible site invalidates an earlier comparison. Nine focused API and ten focused UI cases passed. Existing clients that omit operator or task preconditions still receive the legacy behaviour.

## Browser and build checks

- The shared, API and web typechecks, strict [browser spec](../../e2e/negotiation-review.spec.ts) compilation, both builds and Caddy asset checks passed. No migration is needed for this checkpoint.
- Nine Chromium and nine WebKit checks ran on a disposable company. They covered negotiation, permission loss, closure conflicts, the saved wage snapshot, quotation layouts, actual PDF downloads, older contacts and recovery from a missing PDF module. Screenshots were reviewed at 390 and 1,440 pixels. The recovery layouts also passed a 320-pixel overflow check.
- Five separate checks switched the retained Pass 2 web client to this development build on loopback. Both engines opened a Premium comparison at 390 and 1,440 pixels and parsed the PDFs without quotation writes. Chromium also kept a local note while an update waited. The predecessor for final Pass 4 release testing is now the deployed Pass 3 client.
- The first full run spanned several long machine sleeps and hit expired test sessions and timeouts. A clean run with the same source passed all **2,153 tests** in 190 files, comprising 226 shared, 1,119 API and 808 web tests. No timeout or authentication checks were relaxed.

## Booking receipts and joint venture payments

A lost response used to leave the operator unsure whether a voucher existed. Two equal booking receipts with separate request references remain valid. Repeating a single reference now returns the original voucher, including after cancellation. An advance adjustment is checked before its own reservation can make the available balance appear too low.

- The [phone receipt](pass-04/recovered-token-390.png) and [desktop advance adjustment](pass-04/recovered-advance_adjustment-1440.png) each recovered one saved draft after the browser lost a committed response. Neither created another voucher or posted a journal.
- Only the opaque request reference is kept for recovery in tab storage. A deliberate retry requires a successful check. When storage is unavailable, recovery lasts only while the page stays open.
- A different signed-in operator cannot turn an existing booking or JV request into a new payment. Independent review found that an office user reassigned to a site role could still see cached buyer or parcel details. Both pages now remove those details and the dialog when office access is lost.
- The additive [receipt migration](../../apps/api/src/db/migrations/0036_booking_receipt_requests.sql) keeps legacy records intact. Old callers without a request identifier remain compatible. Their unkeyed payments cannot be identified as retries by matching the amount.

## Bank reconciliation

A discarded voucher left its statement line pending. The [release action](pass-04/bank-release-390.png) checks the account, user, statement line and exact cancelled voucher. It returns only that line to unmatched and records the release. The cancelled voucher and accounting history remain intact. When the response is lost, the operator can [check the line](pass-04/bank-recovered-1440.png) without another write.

Competing auto-match, manual match, unmatch, voucher creation and ignore actions now check the locked records. Tests reproduced a replaced link being cleared and two users competing for one journal line. A stale confirmation cannot remove a replacement. A delayed authority check cannot restore access after a newer role change. A failed read hides cached totals until refreshed.

## Material deliveries

A delivery with tomorrow's date could change stock and post a journal today. The [phone form](pass-04/delivery-date-390.png) keeps the photo and quantities while the operator fixes the date. The server also checks old drafts, including refused deliveries. A creator can repair an existing future date without posting the draft.

Review found an unconditional retry after a failed upload. A second tab could correct a date or quantity and the retry could overwrite it. Editing and posting now check the saved date and revision under lock. Two competing edits permit one change. A stale submission of seven bags left stock untouched. After a separate [review of the corrected delivery](pass-04/delivery-reviewed-1440.png), six bags at ₹400 produced one ₹2,400 stock movement. A lost submission response gets a read-only check.

## Second checkpoint verification

- The first checkpoint at [1e1d645](https://github.com/gaganmanit/Aghora/commit/1e1d6456adf45502eac52ed373aa453748b44da9) passed both [push](https://github.com/gaganmanit/Aghora/actions/runs/49069093989) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49069098664) checks.
- The shared, API and web typechecks, strict browser spec compilation, both builds and asset routing passed. The isolated browser company used the new migration. Production remains on the separately approved Pass 3 revision.
- Seventeen Chromium and seventeen WebKit scenarios passed on fictional records. These include the new [payments and bank](../../e2e/booking-bank-recovery.spec.ts) and [delivery](../../e2e/delivery-date.spec.ts) checks. Six WebKit cases ran separately after adding their specs to the local selection. Six captures were reviewed.
- Three Chromium and two WebKit upgrade checks switched the retained Pass 3 web release to the new client against the new local API. Both engines parsed Premium PDFs on both versions at 390 and 1,440 pixels without changing the quotation. Chromium also retained an unsaved note through a waiting service worker.
- One commission test read the button before React published the refreshed result. It now waits for the specific result and separately clicks before rendering to verify that the synchronous check stops payment. The complete rerun passed all **2,263 tests** in 196 files, comprising 226 shared, 1,169 API and 868 web tests.

## Supplier rates

A change of preference could reinstate a withdrawn price from an older tab. The [phone comparison](pass-04/supplier-compare-390.png) now names the current terms and shows what the operator entered. In the browser test, keeping preference 3 preserved the replacement ₹410 rate, 18% tax, revised start date and inactive status. A lost response to a new rate also has a read-only check. A second read checks absence again before a deliberate retry.

## Stock transfers

The form retains a reference before the first write. A [lost creation response](pass-04/transfer-create-390.png) leaves the recovered draft for explicit review or submission. A [lost submission response](pass-04/transfer-submit-1440.png) followed by a reload opens the existing record. Session storage contains opaque references. The original fields remain in memory while this page session lasts. Reloading does not reconstruct unsent fields from a reference.

The [browser scenarios](../../e2e/material-recovery.spec.ts) checked one creation and one submission in each case. No material arrived before approval. Approval moved three bags at ₹400 each from one site to the other and produced one journal entry. Migration 0037 preserves older transfers. API checks cover concurrent creation, exact replay, changed drafts, access and single posting.

Review caught a receiving supervisor unable to open the saved record after losing the sending site. The revised check permits read-only review at the receiving site and keeps the original local entries private. Review also removed an incorrect save message when opening an existing transfer. Screenshot checks caught a split rank label and date on narrow screens. The test now measures both. On WebKit, the recovery button appeared before submission completed. The test waits for the button to become enabled before reloading.

## Overdue document handoff

An existing escalation could stay open at its highest level without reaching the replacement operator. [The inbox](pass-04/document-handoff-390.png) now receives the current level once after access changes. The [handoff check](../../e2e/document-handoff.spec.ts) reopened the exact document from the notification and verified that the case kept its identity. Existing recipients keep their acknowledgement.

## Payment account change

A full run caught an intermittent failure in the JV payment test. With a lookup in flight, the previous account’s identity response could replace the new account in the cache before React rendered the switch. A stronger assertion reproduced the stale account directly. The form now checks the opening account before a follow-up read and checks for newer cache updates before publishing the answer. The original reference stays available. All 28 payment recovery tests passed.

## Third checkpoint verification

- [Checkpoint two](https://github.com/gaganmanit/Aghora/commit/17d275a35a4d9f9a8d98dbe41b0c486fa882ba2d) passed both [push](https://github.com/gaganmanit/Aghora/actions/runs/49072810280) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49072813489) checks.
- The focused fixes passed strict browser compilation, API and web typechecks and both builds. Asset retention checks passed. Shared packages ran 226 tests and the API ran 1,203 against isolated databases.
- The final web run passed all 898 tests. The three suites passed **2,327 tests** in 201 files.
- Twenty-one Chromium and twenty-one WebKit checks passed on fictional records. Four final captures are linked above. Three Chromium and two WebKit upgrade checks exercised the previous production client with the local API and then the new build. Premium PDFs were parsed in both browsers at phone and desktop widths. The waiting service worker left a local quotation note intact.

## Still open

Attendance evidence, repair recovery, the retained site quality and handover design, the final integrated checks and both GitHub runs remain open. Production is still on the separately authorised Pass 3 revision.
