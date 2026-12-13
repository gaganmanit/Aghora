# Pass 4 · Work in progress

[Pass 3](pass-03.md#production-verification) is live. This checkpoint covers three parts of the product. It is outside the approved Pass 3 release. [Workflow research](../research/erp-crm/pass-04.md) and [ten dashboard references](../research/dashboards/pass-04.md) record the sources, examples and proposed tests.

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

## Still open

Work on booking payments, JV recovery, bank statements, supplier rates, receiving, transfers, attendance evidence, repairs, document access and the retained quality and handover dashboard is pending. All modules require the final integrated checks and both GitHub runs before this pass is complete.
