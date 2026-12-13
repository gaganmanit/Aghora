# Pass 5 · In development

[Pass 4](pass-04.md#production-verification) is live at cfd2f44. Pass 5 began after both GitHub runs succeeded on that revision. Its changes require separate release approval. See the [ERP and CRM comparisons](../research/erp-crm/pass-05.md) and [ten supplier dashboard references](../research/dashboards/pass-05.md).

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

## Remaining work

This is a checkpoint in M1, M2 and M8. Verified but unbilled sheets can still be stranded when closing a contractor order. Check closure, billing, and the effect of later reversals. The supplier dashboard is researched and still needs implementation. The other modules, full local regression suites, cross-release checks on the finished pass and both final GitHub runs remain open. Pass 4 is the live version.
