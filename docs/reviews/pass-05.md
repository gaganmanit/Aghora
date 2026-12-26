# Pass 5 · Release verification

[Pass 4](pass-04.md#production-verification) at cfd2f44 is the deployment baseline. Pass 5 began after both GitHub runs succeeded on that revision. The owner subsequently authorised Pass 5 for production and asked to stop after this release. See the [ERP and CRM comparisons](../research/erp-crm/pass-05.md) and [ten supplier dashboard references](../research/dashboards/pass-05.md).

## Quotation customer and negotiated scope

An approved quotation for customer A could generate a negotiated agreement for B after an edit to the CRM contact. Two API cases and twelve web and PDF checks first failed. The agreement now takes its customer from the issued version, including optional fields that were deliberately blank. Existing revisions and signed files remain untouched. Quotations without a historical contact snapshot still use the available lead details. The system cannot reconstruct an unrecorded contact.

The download checks access and the saved version after generating the PDF. A changed account, withdrawn permission or revised document stops the handoff. A file already downloaded remains outside the application's control. On conversion, the accepted customer supplies the initial new-client details. A comparison in the ERP identifies differences from the CRM. Operators may still select an existing client or deliberately change editable details. Neither action records acceptance or a signature.

## Lead review and follow-ups

Two editors could save a full form over one another. The stale one could reverse a phone, budget or owner update, or reopen a lead after someone had marked it lost. Initial regressions failed eight API checks and nine web checks. The updated form and stage commands carry the opening user and version. Time advances at least one millisecond per relevant edit even if an application clock runs behind the stored value. A conflicting save leaves the server record and audit history unchanged.

A failed refresh keeps the draft available while the same user checks again. If only one person edited the notes, they can carry those notes to the newly loaded details. When both changed them, the form shows the latest saved notes before replacement. A denied read removes the contact details from view. This recovery lasts while the editor is mounted. The duplicate prompt uses phone or email matches from the lead register. It does not merge people or infer that an interrupted request succeeded. A synthetic double submit produced two lead requests before the fix.

The [follow-up lifecycle](../../apps/api/src/sales/followUpLifecycle.test.ts) tests reproduced a database deadlock between a completed call and closing the lead. The lead is now locked before the task. A successor needs an open lead and a valid office assignee. Otherwise the operation preserves the original outcome, task and history. Existing tasks on won leads remain available for deliberate completion or cancellation.

## Contractor orders

A work order can return to Verified with different terms or quantities. Six failing browser component cases showed that the same approval dialog could continue to issue a revised scope. The detail page now binds decisions to the reviewed order and operator. The inbox directs the reviewer to the full work order. A changed revision closes the old decision, closure and milestone dialogs. The API also checks current permission after obtaining the order lock. Older clients omitting both new headers keep their original behaviour.

The contractor print button rechecks the order and company details. A cancellation or other change first updates the preview. Printing requires a second deliberate click. A failed read hides the article. This check applies to the app's Print button. A browser's native print shortcut remains outside its control.

## Installed app and browser checks

The first production build failed because the generated entry file reached 2,103.87 kB, over Workbox's 2 MiB limit. React and TanStack now build into a separate shared file. The initial corrected build produced a 334.26 kB framework file and a 1,639.72 kB entry. The worker retained its existing file-size limit, waiting behaviour and API exclusions. Vite's large-chunk advisory remains.

The [five new Playwright checks](../../e2e/lead-order-review.spec.ts) first failed on the previous local release. Both the stale contact edit and the stale contractor approval had returned success. The first corrected build passed all five in Chromium and all five in WebKit. A disposable company was used throughout, including an explicit test-only Premium choice. The PDF contained the original customer and negotiated quartz upgrade. The test created no signed document. Phone sizes were emulated in a browser.

## Independent review and corrections

- An operator's permission could be withdrawn while a lead, task or staff change was waiting. These requests now check the acting user after they obtain the locks. An owner role change also conflicted with a lead assignment that referenced the owner. The narrower PostgreSQL row lock still serialises changes to owners and permits the foreign key check. The two-owner concurrency case retains at least one active owner. This work covers the tested lead and task operations and staff updates. It does not establish that all administrator routes recheck queued requests.
- A contractor's draft can be compared field by field with the current order. The operator can carry selected changes across after checking the saved version again. A lost response to a draft edit can be reconciled against the saved details. A new order with an unknown result still needs review in the register because creation does not have a replay key.
- The detail page originally removed the editor on loss of access. A later outage could return a blank or stale form. The sticky footer could also expose the total after access to contractor data was denied. Three regressions reproduced these issues. The page now keeps the form state in memory and removes the fields, total and save controls from view. Only a successful check by the same eligible operator restores the comparison. Tests include a 403 or 404 followed by a 503 during edits to the title, rate, quantity and terms. Closing the tab or switching users can still discard unsaved edits.

## First checkpoint verification

- The initial local shared and API runs passed 226 and 1,280 tests respectively. After the permission review, targeted runs passed 54 and 38 tests with some overlap. The web build and 174 tests in 11 affected suites passed after the final editor correction. All 18 work order editor cases passed. These runs have different scopes and should not be added together.
- Shared, API, web and the new Playwright file passed TypeScript checks. Both applications built. The final local web entry was 1,649.67 kB with a 334.26 kB framework file and 24 entries in the worker cache. The asset retention tests passed.
- On the rebuilt client, all five new checks passed in Chromium and all five in WebKit. Reviewed the [390 px conflict](pass-05/lead-conflict-390.png), [duplicate prompt](pass-05/existing-lead-390.png), [1,440 px agreement](pass-05/approved-contact-1440.png) and [contractor preview](pass-05/contractor-review-1440.png). The lead actions fit the phone width and the agreement shows the negotiated difference. The contractor preview shows the cancellation. In the rapid test the brief success message from the earlier approval was still on screen when the cancellation arrived. It is excluded from print. Check that transition in the next contractor review.
- The last upgrade run used the deployed Pass 4 entry `index-CxDoyksW.js` and the local Pass 5 entry `index-DaPywfCG.js` against isolated test records. Three Chromium and two WebKit checks passed. Premium PDFs parsed at 390 and 1,440 pixels on both releases without writing to the quotation. The waiting-worker test also preserved a local quotation note in Chromium.

## Scope at the first checkpoint

This is a checkpoint in M1, M2 and M8. Verified but unbilled sheets can still be stranded when closing a contractor order. Check closure, billing, and the effect of later reversals. The supplier dashboard is researched and still needs implementation. The other modules, full local regression suites, cross-release checks on the finished pass and both final GitHub runs remain open. Pass 4 is the live version.

## Attendance concurrency check

Both the [push](https://github.com/gaganmanit/Aghora/actions/runs/49118340483) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49118344085) jobs for fc330e5 failed the same payroll test. The test waited for the attendance row and staff row using a single SQL lock name. Staff editing now uses the narrower lock described above. Locally one of the nine attendance tests failed the same way. The [correction](https://github.com/gaganmanit/Aghora/commit/16f98e3c7239c60c60cde1f4bb18011dc149f71d) checks each table and its actual lock separately. It preserves the assertions that payroll succeeds, attendance refuses an edit after payroll locks it, and the authorised staff change finishes. All 47 targeted tests passed after the correction.

Both [push](https://github.com/gaganmanit/Aghora/actions/runs/49119620235) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49119624623) succeeded on 16f98e3. Each run passed the tests and image builds. Logs from both show the same 2,579 tests, comprising 226 shared, 1,303 API and 1,050 web tests. This verifies the first checkpoint only.

## Work remaining at contractor closure

An older open tab could finish a work order after a new measurement had been verified. That sheet could no longer go onto a running account bill. Four API regressions and four browser component tests failed. The original browser sequence returned a successful close. An independent review confirmed the missing check. The proposed change keeps verified work available for billing. It also preserves the option of explicitly cancelling an invalid measurement through the existing authorised workflow.

The server checks for verified sheets without a bill under the order lock, after the existing checks for pending work and open bills. A refusal leaves the order, history and audit unchanged. The detail page links to the affected measurements and withdraws an open close dialog when a new sheet arrives. Milestones can still be recorded. A test exercises release of measurements from a disputed bill, legitimate rebilling and successful closure.

Cancelling a posted bill after closure still works. Office users see the released measurements and the reason recorded at closure. The order stays closed. Issuing a replacement bill would need an explicit correction or reopening workflow. No accounting reversal, reopening or cancellation happens automatically.

Screenshot review also showed that the success message from issuing an order could briefly remain beside a newer cancellation. The message now confirms that an approval was recorded. The current preview continues to show the cancellation. The original reason for closing is labelled separately from the current billing position.

## JV approval rounds

An owner could open a verified approval, leave it on screen and then sign off a replacement round without seeing its new reference or papers. The original browser run returned success after another session had rejected, edited and reverified it. Nine new server tests initially failed. The updated application sends both the operator and the reviewed version. The API checks current access under lock and advances the revision on a new upload, a draft edit or a decision. Replaying the same upload does not advance it. Older clients omitting both headers retain their original behavior.

Staff now open the full details from the approval inbox. A conflict shows the new reference and papers. The operator must review before a new decision is available. The review button does not approve anything. The newer round stays verified, without a sign-off number, and its payment gate stays closed. Staff can compare an older draft, carry selected values forward and review the current record again before saving.

Independent review identified an editor that remained unavailable when an approval was rejected or revoked. Both cases failed before correction. Additional regressions cover a clean draft moving to review, explicit dismissal of an older local edit and a failed opening read with previously cached evidence. The first phone screenshot also showed the refreshed decision button without a persistent explanation. The correction now keeps the refusal on screen until the user chooses to continue.

## Second checkpoint verification

- 198 API tests passed across 15 suites for work orders, measurements, JV, file handling, payroll and staff access. A separate 113 web tests passed across seven suites. TypeScript checked the API, web and both Playwright files. The API and web built, and the asset retention tests passed. The latest local entry is `index-Bmz2JsuN.js` at 1,654.87 kB. The worker includes 24 entries.
- All seven checks passed in both Chromium and WebKit against a disposable company. These include the [revised sign-off](pass-05/jv-changed-390.png), [work awaiting billing](pass-05/unbilled-390.png) and [closed order review](pass-05/closed-review-1440.png). The 390 px views show the revised reference and the linked measurement. The desktop view separates the earlier closure reason from the current billing exception. The JV check stops after reading the revised evidence. It does not grant the new approval.
- The first desktop Chromium upgrade attempt hit the 15-second wait for a pending service worker. Its trace showed no failed asset or worker HTTP responses. One local worker request took 5.96 seconds. A second complete upgrade run used the same client files, test code and timeouts, with other test jobs paused. All three Chromium and both WebKit checks passed. The browser read Premium PDFs before and after the update at both widths and preserved the unsaved quotation note. The timeout's exact cause was not established.

GitHub [push](https://github.com/gaganmanit/Aghora/actions/runs/49122583641) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49122587527) both passed tests and image builds for [6f3392d](https://github.com/gaganmanit/Aghora/commit/6f3392d773172bd0679a1ab11db91186e7685358). Both logs recorded 226 shared, 1,322 API and 1,073 web tests, or 2,621 in each run.

## Draft voucher review

An office user added a note to a payment after another tab had changed the supplier and amount. The original browser run returned 200 and replaced the correction. The updated editor sends the opening version and operator on each draft update. A conflict preserves local work, offers a comparison and requires a new save. A second change during comparison requires another review. An access or account change hides the underlying details as well as the form. Existing clients that send neither header still use the legacy edit path. New voucher creation is unchanged.

Eight API regressions initially failed. The web tests reproduced lost entries, stale payment and journal edits and a visible detail page after access was withdrawn. Independent review found that retaining a local amount could still display and submit the other tab’s amount on payment and contra forms. Both tests failed before the editor started deriving the amount from the chosen lines. Screenshot review then found duplicate conflict messages. A new assertion confirmed two messages where one was expected. The corrected screen replaces the message with the comparison when the saved copy loads.

In the phone check, the operator kept a local note and accepted supplier B and ₹1,200. On desktop, the operator explicitly kept supplier A and ₹1,165.23. Both tests checked the saved version, amounts and absence of a journal entry before and after the final draft save. They used a disposable company.

## Supplier bills and project costs

The original API accepted a linked line for another site on creation and editing, submission of an older draft and final approval. A quantity match could consume the entire receipt with the clearing entry and variance charged to the wrong project. All four cases now fail before the write. Independent charges keep their own project. Reversing a historical posting still reverses its original journal.

The phone test simulated an older read with one conflicting line. The previous form offered the entire project list on that row. The new [correction screen](pass-05/bill-project-390.png) shows both projects and asks which change to apply. Correcting the order row left the unrelated charge at its original site. Only the final save sent a write. The bill remained in draft. Independent review also found that choosing an order could move manual charges that inherited a different site. Tests now cover that path and unfinished entries.

## Third checkpoint verification

- 140 API checks passed in nine suites. All 48 voucher and purchase bill web checks passed in five suites. Four previously unhandled test reads now use explicit empty fixtures. TypeScript checked the changed browser files, API and web. Both builds and asset retention passed. The client was `index-CtxDADdz.js`.
- All three draft tests ran successfully in both Chromium and WebKit. The [phone](pass-05/voucher-conflict-390.png) and [desktop](pass-05/voucher-conflict-1440.png) comparisons showed the checked fields, saved amounts and disabled save until review. When the machine’s cached browser path became unavailable, verification used an isolated Playwright install. The first browser selectors were corrected to use accessible roles for the amount and party.
- Upgrades from the deployed Pass 4 client passed three Chromium and two WebKit checks on isolated records. Both versions produced parsable Premium PDFs at both widths and a waiting update preserved an unsent note.

The third checkpoint [33497bc](https://github.com/gaganmanit/Aghora/commit/33497bc7d5678282164d9aa291fb844db9d80a75) passed [push](https://github.com/gaganmanit/Aghora/actions/runs/49126155362) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49126159588) image and test jobs. Both logs reported 226 shared, 1,338 API and 1,093 web tests.

## Item and equipment records

**M6.** A second edit to the same item could undo a corrected GST rate. Seven initial API checks and six web checks failed. The new [item review](pass-05/item-review-390.png) compares the saved contents with the operator's entries. Keeping a rate change preserves an unrelated rename and a deactivation. The revision compares current master fields. It cannot identify edits that returned to exactly the same content. A lock probe confirmed that waiting for staff authority could block unrelated item reads. The item editor now checks authority first, matching the purchase request path.

**M7.** A move, change of holder or condition report could apply instructions issued for the previous site. Eleven new API checks failed before correction. Stale writes now return a conflict without creating a new event. The [asset review](pass-05/asset-current-390.png) retains the note and displays the current site, holder and condition before a deliberate save. Four additional failures found in review covered access recovery without a dialog. A fresh check by the original operator is required before revealing hidden details again.

## Site and office controls

| Module | Reproduced failure | Regression result |
| --- | --- | --- |
| M9 payroll | Wage sheet creation queued under a former role could reserve attendance after the operator lost permission. | Revoked and inactive accounts cannot create a sheet or leave a hold. The audit records the current eligible role. |
| M10 daily reports | One resolution was copied to two blockers with identical wording. | Each resolution stays with its own row. The form adopts replacement IDs after a confirmed save or a checked recovery. Ambiguous older edits fail safely. |
| M11 quality | An inspection could combine a former stage with the next checklist. | Reads and creation use one template snapshot, including concurrent replacement or retirement. |
| M12 documents | A former owner could turn off expiry escalation while waiting for the rule. | The API checks current authority before taking the rule lock. A denied change leaves the rule, open cases and audit intact. |

## Supplier review

**M13.** The sixth design in Settings groups estimated open supplier bills by due date. It allocates each supplier's ledger balance to newer bills first across all projects, using creation order and ID to break same-day ties. It then filters and totals the results before pagination. The view excludes contractor running bills and future settlements. A cancelled supplier bill remains identifiable until a future reversal takes effect. Review found and reproduced this missing liability before the date and status label were added.

The [desktop preview](pass-05/suppliers-1440.png) shows three fictional bills totalling ₹16,000. The [phone view](pass-05/suppliers-390.png) drills into ₹6,000 due today. Back preserved the filter. Preview did not change the saved preference. The dashboard requires report access. Failure or loss of access hides cached amounts. These are balance estimates. The worklist neither initiates payments nor assigns a payment to a specific invoice.

## Whole release checks

The local suite passed 2,744 tests in 234 files. This includes 226 shared, 1,394 API and 1,124 web tests. TypeScript checked all three packages and the changed browser tests. The API and web builds and asset retention checks passed. The local client entry was `index-iYyYwXSf.js`. The 25 precached entries totalled 4,533.21 KiB. Older test fixtures still emit warnings about unhandled mock requests. The release has no new database migration.

The previous disposable company had used all reserved GST months. A new throwaway database initially lacked its fictional GST registration. Both guard failures were retained in local evidence. The final run seeded the fixture on a new database before opening the app. No live return or accounting period was used.

The final run passed 60 Chromium and 60 WebKit scenarios, with desktop and phone viewports. This included the new item, asset, supplier, voucher, JV, order and project checks, the existing GST and cancellation checks, signed-copy controls using synthetic evidence, Premium PDF downloads and interrupted uploads. Five additional upgrade checks passed between the deployed Pass 4 files and the final local web build. Chromium and WebKit each opened PDFs before and after the switch at 390 and 1,440 px. Chromium also retained an unsent note during an update. Total browser checks were 125. Reruns on older checkpoints are excluded.

The release requires successful GitHub checks on the pushed commit, the exact production image upgrade rehearsal, verified encrypted database and file backups, pinned rollback images and live checks. Deployment evidence is kept separately so the tested release commit stays identical to the live revision. The owner requested a stop after Pass 5.
