# Pass 4 · Verified release branch

[Pass 4 is live](#production-verification). The four checkpoints cover all 13 modules. [Pass 3](pass-03.md#production-verification) was the previous production version. [Workflow research](../research/erp-crm/pass-04.md) and [ten dashboard references](../research/dashboards/pass-04.md) record the sources, examples and proposed tests.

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

## Direct labour and attendance

A supervisor could lose a project while an attendance save was waiting and still change marks. The [authority tests](../../apps/api/src/labour/attendanceAuthority.test.ts) first reproduced six successful writes after changes of site, role or account status. The transaction now checks the current operator and assigned project before locking attendance rows. A payroll lock, a simultaneous mark and an office role change completed without a deadlock. Closed wage lines stayed locked.

A phone can now [check a group photo](pass-04/group-photo-recovery-390.png) after losing the response. The check looks up each file by its original reference, attendance day and uploader. Continuing the batch left exactly two distinct photos after the first had reached storage. Choosing a different date, site or route offers a deliberate exit. Cancelling keeps the selection. A change to a different account clears unsent group photos.

Review found that a refused photo read followed by a server outage could restore a cached photo. It stays concealed until current access is confirmed. Upload checks also reproduced a former supervisor adding attendance and repair proof after becoming an accountant. Both writes now fail. The file and attendance operations take the user and document locks in the same order.

## Repairs and handover

[The interrupted repair](pass-04/repair-interrupted-1440.png) kept its note and selected file. Checking found the exact repair and upload receipt. The next action resumed that draft. Only the separate “Mark fixed” action submitted it. In the browser test a [different reviewer accepted it](pass-04/repair-accepted-1440.png) through the approvals inbox. The snag closed with one repair, one saved photo, one submission and one approval. An unrelated handover kept its original status and revision.

A [returned defect-period repair](pass-04/repair-returned-390.png) can continue with the original note and photo. The new submission added a second angle to the same repair. The ticket remained subject to review. The handover certificate retained its number and issue state.

Independent review found four more paths that could lose work or act on a different version.

- Closing the form or following another link could silently lose photos. The form protects pending work. If a different tab submits first, any unconfirmed local photos remain available for download.
- An earlier draft still offered a separate upload path. It now uses the same retained upload references as a new repair.
- A reviewer could approve a repair after it had been sent back and resubmitted. The decision checks the operator, source and repair revisions. Inbox decisions open the current evidence.
- Uploading a photo alone leaves the repair revision unchanged. A second photo arriving after review now blocks a stale submission or discard. The API compares the exact reviewed attachment IDs while holding the repair lock.

If a creation response is lost before the browser learns the repair ID, matching text cannot establish identity. The form leaves the unknown result for review and avoids automatic creation or upload. Local selections are held in memory. A closed or reloaded browser cannot restore unsent file bytes.

## Site quality and handover

The fifth retained dashboard is available in Settings and My account. The [desktop](pass-04/quality-1440.png) and [phone](pass-04/quality-390.png) views group current records by their next action. The filters, counts and links use the same snapshot. An unresolved failure from more than 90 days ago stays visible. Review takes precedence over an old due date for completed work awaiting confirmation.

A dashboard test moved an overdue snag to review. The total remained five and the repair linked back to the same snag. Returning from the source retained the filters. An interrupted refresh hid old totals and allowed another read. The [reassignment check](pass-04/quality-reassignment-390.png) exercised an open supervisor session. The old project disappeared and the replacement required an explicit selection. Removing every assignment produced an empty view.

Review also caught a disabled account retaining its worklist and the module tiles reusing a previous owner's totals. Both regressions now have tests. The Analytics page labels its current company figures separately from the project and reporting-period filters.

## Coverage by module

| Module | Evidence from this pass |
| --- | --- |
| 1 · Quotations and agreements | Rechecked print status, preserved Premium across releases and retained negotiated products, services and sections after a failed read. |
| 2 · Sales and bookings | Recovered token receipts and advance adjustments by the original operator and reference. Preserved distinct payments. |
| 3 · Joint ventures | Protected paid tranche classification and held back a delayed payment result after an account change. |
| 4 · Accounts and GST | Checked competing reconciliations and the effect of cancelled vouchers on bank links. Retested posting, reversal and tax periods. |
| 5 · Procurement | Rejected future-dated deliveries and stopped stale delivery edits and submissions before stock posting. |
| 6 · Vendors and items | Preserved current supplier terms and withdrawal while reviewing a changed preference. |
| 7 · Stock and assets | Recovered transfers before and after submission. Checked stock values, numbering, custody and posting. |
| 8 · Civil contracts | Serialised measurement approvals, work-order closure and running bill claims. Verified retained amounts and reversals. |
| 9 · Direct labour | Rechecked authority under lock and resumed attendance photos on the original day. |
| 10 · Site reporting | Preserved a task rename after a second user closed it and reconciled attendance with daily reports. |
| 11 · Quality and handover | Resumed submitted and returned repairs and checked the reviewed evidence before approval. |
| 12 · Documents and escalation | Delivered an existing escalation to the new recipient once and verified interrupted filings. |
| 13 · Analytics | Added the fifth dashboard, scoped totals to the current account and checked filters, dates and source links. |

## Final verification

- [Checkpoint three](https://github.com/gaganmanit/Aghora/commit/1abed44e27b256dca04037b684ea404ad54501a7) passed both [push](https://github.com/gaganmanit/Aghora/actions/runs/49075773808) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49075777089) checks. The push log recorded 2,327 tests.
- The exact production migration set at [45557dd](https://github.com/gaganmanit/Aghora/commit/45557dd1c7c2d1cf313a2328cf96c9d8337d9811) was applied in a disposable database, then populated with 191 synthetic rows. Running the built migrations twice advanced the database from 36 to 38 migrations and left it at 38. Checksums of the original columns in all 108 tables matched on each start. Both new request indexes were present. The receipt and transfer migration tests separately cover populated legacy documents.
- Shared, API and web typechecks, strict compilation of the changed browser checks, both production builds, deployment script syntax, retained assets and local Caddy asset routes passed. Vite still reports large chunks. The main JavaScript file was 2,093.17 kB before transfer compression and 564.34 kB with gzip.
- The full isolated run passed **2,442 tests** in 209 files. The 226 shared, 1,240 API and 976 web cases include 351 more tests than the Pass 3 release.
- **87 browser checks passed**. Chromium and WebKit each completed 41 scenarios on a disposable company. The final checks include the [attendance photos](../../e2e/group-photo-recovery.spec.ts), [repairs](../../e2e/repair-recovery.spec.ts) and [dashboard](../../e2e/site-quality-dashboard.spec.ts). Seven final phone and desktop captures were reviewed. Green tiles in the evidence examples are synthetic photo fixtures. Phone sizes were tested in browsers, without a physical device.
- The five upgrade checks used the retained production web client `index-Dsd-OlAV.js` and candidate `index-Sp1R7PtR.js` against the isolated new API. Chromium and WebKit parsed Premium PDFs before and after the switch at 390 and 1,440 pixels without writing to the quotation. A waiting service worker preserved a local quotation note.
- Independent review rechecked permissions, receipt identity, lock order, reviewed evidence, dashboard source consistency, and access loss after the corrections. No blocking finding remained in the reviewed paths.

## Release status

[cfd2f44](https://github.com/gaganmanit/Aghora/commit/cfd2f4452b3218b5aec5cf59cd89883bba7c82e0) passed the test and docker-images jobs in both the [push](https://github.com/gaganmanit/Aghora/actions/runs/49077739594) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49077744143) runs. The push log confirmed all 2,442 tests. Pass 5 started on this revision. Main remains unmerged. Production served Pass 3 until the owner specifically approved Pass 4. That permission covers cfd2f44 alone.

## Production verification

- On 13 December at 12:30 IST the ERP API and web services switched to cfd2f44. A clean Git archive and the frozen dependency set produced the images. The deployment verified the image IDs, previous checkout and site state. Both previous images were retained for rollback.
- The database and uploads were backed up separately with encryption. Before rollout the database dump was read through pg_restore and the upload archive was parsed, both in memory. No signing key or backup decryption key was moved to the server.
- The original database container remained in place. The API, web and database services reported healthy. The database had 38 migrations, two signed-copy controls and eight unique request indexes.
- The deployed script is `index-CxDoyksW.js`. The public app and both PDF modules matched the checked files for this and the previous release. The worker, application routes, SSO availability and redirect passed. Signed-out Chromium at 1,440 pixels and WebKit at 390 pixels reached the owner login. No credentials were entered or private production records opened.
- Before and after deployment the previous public client and the exact server-built candidate each generated readable Premium quotation PDFs on a disposable company. All five checks passed on each run, including the pending update with a local note. This verifies the built assets and upgrade path on isolated data, separate from public production health checks.
