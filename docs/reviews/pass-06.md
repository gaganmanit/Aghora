# Pass 6 · Code-check fixes

The [independent code check of 14 Dec](../../.superpowers/check-14dec.md) reviewed `release-1` at 7c0bf6a. It reported four important and eight minor findings. This pass fixes all twelve in 13 commits on `release-1`, 78f0c5d to 1dc6a47, plus this document. Each fix started from a reproduction and a test that failed on the old code. Nothing has been deployed. Pass 4 is still the live version. Migrations 0038 and 0039 run on the next deploy. Run the [pre-check](#before-deploying-run-the-pre-check) first.

## Web server at startup (I-3)

The web container ran `asset-retain && exec caddy`. Any failure in asset retention kept Caddy from starting: a full disk, a permission change, a symlink in the volume or a rebuilt file under an old name. Caddy also proxies `/api`, so the whole ERP went down. `deploy/web-start.sh` now runs the helper and logs an `ASSET RETENTION FAILED` block if it fails, then starts Caddy anyway. When the volume holds the whole build, Caddy serves the volume. Otherwise it serves the image's own copy. If a hashed file name comes back with different content, the retained file is kept and a warning is logged. The helper no longer exits. New shell tests cover these failure paths, and CI starts the built image on a broken volume and runs the route checks against it. `deploy/RUNBOOK.md` says which log lines to check after a deploy. Both shell suites pass ("Asset retention tests passed", "Web start tests passed").

## Purchase orders from older tabs (I-2)

Purchase order edits required `expectedUpdatedAt`. A tab opened before that check failed every save with 409 `PO_DRAFT_CHANGED` until a hard reload. The PWA and the seven-day asset retention keep such tabs alive on purpose. The version is now optional. When a tab sends it, the check still applies. The regression first failed with 409. The browser check `order-draft.spec.ts` passes ([second editor, 390 px](pass-06/order-draft-390.png)).

The check also asked for one approach on every endpoint. Daily reports and indents still require a version. Their mandatory checks were already in the Pass 4 deployment (32e8c1e and ce65ec1 are ancestors of cfd2f44), the live forms send the version, and accepting a daily report without one could overwrite its sections. A request without a version now gets a plain message: "This page is from an older version of the app. Reload the page, then make your change … again." The status is still 409.

## Quality holds on RA bills (I-1)

A failed inspection held every work order on the project that had a stage with the same name, for every stage, done or not. Six API regressions and one web regression failed first. In the reproduction, one contractor's failed slab sleeves held another contractor's verified foundation bill.

Migration 0038 adds `qa_inspections.work_order_id` (nullable) and `project_wide` (default false). When an inspection names a billing stage, the form asks whose work was checked. A failure holds a work order only when:
- the inspection is linked to that work order;
- it is marked as concerning the whole site; or
- it is an older inspection with no link and the stage name belongs to that contractor alone on the project.

A name shared by two contractors cannot say whose work failed, so it holds neither bill. RA bill approval checks the stages marked done, which is the work the bill pays for. Marking a stage done still checks that stage. The RA billing browser journey marks the billed stage done, shows a failure on a pending stage that does not hold the bill, and shows the [hold on the stage that is done](pass-06/quality-hold-1440.png).

## Plain messages and one revision helper (I-4)

The concurrency protections stay. Operator checks, revision checks and the locks are all unchanged. This pass changed how they are worded, how they are implemented and how they are tested.

**Messages.** `packages/shared/src/messages.ts` is the single map:
- `CONFLICT_MESSAGES` covers 68 conflict codes.
- `RECOVERY` holds the recovery phrases the screens share.

Every message says what happened and what to do next. For example, "Someone else changed this daily report while you had it open. Your entries are still here. Look at the latest daily report, then save again." The API now throws `conflict('CODE')`. This replaced 71 inline messages in 34 files, and a source scan stops new inline copies for codes in the map. About 45 screens use the same map.

A new web scan looks for engineering phrases such as "operator", "original account", "could not be confirmed" or "kept privately". On the code before this pass it found 102 of them. It now finds none. A shared test requires every message to have at least two sentences, none longer than 30 words. Tests that asserted the old wording were updated: 4 API files, about 17 web test files and `document-retry.spec.ts`. Three codes keep inline text on purpose:
- `BOOK_CHANGED` builds its text from the data.
- `COMMISSION_VOUCHER_CHANGED` and `JV_VOUCHER_CHANGED` are 422 rule messages, not conflicts.

The [attendance conflict](pass-06/attendance-conflict-1440.png) shows the new wording on a real screen.

**Revisions.** `apps/api/src/db/revision.ts` now has three helpers:
- `nextRevision(col)` bumps a version by at least 1 ms.
- `revisionChanged` compares instants, so the same moment written with an offset still matches.
- `ifMatchRevision` parses a quoted `If-Match` value.

These replace 12 per-table `next*Revision` helpers in 13 files. They also replace the inline bump SQL, local `If-Match` parsers and `Date.parse` comparisons in defects, leads, bookings, JV, vouchers, GRN, indents, vendors, purchase orders, files, DMS, wastage, assets, transfers, daily reports, work orders, RA bills, quotations and the approval workflow. The workflow hook that each document type set is now a `versioned` flag. Four things were left alone because they are not plain revisions:
- the item content hash, which detects real field changes;
- the GST decision hash;
- the small per-module wrappers that pick the error code;
- the operator checks, because removing them would change behaviour, which the brief excluded.

**Lock tests.** Fourteen test files waited for a lock by matching the waiting query's SQL text with `like`/`ilike` in `pg_stat_activity`. That text depends on Drizzle's generated SQL, and it caused the CI failure recorded in Pass 5. The new `test/locks.ts` reads the waiter's own backend PID and uses `pg_blocking_pids` to wait until that PID is blocked by the transaction that holds the lock. When a second waiter queues behind a first waiter, it counts blocked sessions without naming the holder. The fourteen files now use it, and a guard test fails if any test matches query text again. Twenty-eight test files still read `pg_stat_activity`. They only count sessions waiting on a lock in their own throwaway database and do not match SQL text. They were left because they do not depend on generated SQL. The guard does not cover them.

## Smaller fixes (M-1 to M-7)

| Finding | Reproduced | Fix |
| --- | --- | --- |
| M-1 bill approval re-runs the PO site check | Verified bill with a line on another site refused at approval | The refusal names both sites and says to send the bill back to draft, move the line and submit again. The pre-check lists these bills. |
| M-2 "missing in 2B" needs the other month reconciled | November bill in December's 2B shown missing until December was reconciled | A later month's current 2B import that carries the invoice now explains it, unless that month tied the record to another bill. |
| M-3 exact match within one financial year only | Bill booked 31 Mar against an invoice dated 1 Apr shown as missing on both sides | An exact GSTIN and invoice-number match within 7 days across the year end is a date difference. |
| M-4 every posted bill read on every run | Reconciliation read bills since inception | Reads the period's financial year and the one before. |
| M-5 untagged retention can never be released | A journal moving untagged 2150 to a contractor was refused | Reports > Retention to tag lists the balances and prepares a draft journal voucher. It posts only through submit, verify and approve. A refused release says how much untagged retention exists. |
| M-6 CSV formula guard in one export | Day book and ledger exports carried `=`, `+`, `-`, `@` text as typed | One shared `csvCell` quotes and guards every field in the API reports and the browser GSTR-1 download. Plain numbers are unchanged. |
| M-7 transfer revision compared as strings | Same instant with `+05:30` refused as `TRANSFER_CHANGED` | Uses `revisionChanged`. |

Three regressions for M-2 to M-4 failed first, along with one each for M-5, M-6 and M-7.

## Withdrawing a wrong signed copy (M-8)

The signed agreement table is append-only, so a wrong PDF could not be corrected. The booking was already booked, so recording again was refused. An owner can now withdraw the wrong upload with a reason of at least five characters.

Migration 0039 gives each signed copy its own ID. It adds `signed_agreement_withdrawals`, which is append-only and cannot be truncated, as the copies table is. Each withdrawal also writes an audit entry with the file's fingerprint. The PDF stays on record, but a withdrawn copy no longer counts as the signed copy. The booking summary, the agreements register and the download all skip it.

An owner or manager then records the correct copy without changing the booking stage. Recording the same wrong file again is refused, and a second recording without a new withdrawal is refused as before. Managers and accountants get 403. When two withdrawals race, one succeeds and the other gets 404.

All three new API tests failed first: the route did not exist. Two web tests cover the dialog and the withdrawn state. The agreements browser journey now:
1. withdraws the upload ([dialog](pass-06/withdraw-390.png));
2. shows [the withdrawn state](pass-06/withdrawn-390.png);
3. records a corrected copy;
4. finds the [withdrawn upload listed with its reason](pass-06/corrected-390.png).

## Verification

All runs were local, on throwaway databases with fictional records.

- `pnpm typecheck`: 3 successful. `pnpm build`: 2 successful.
- `pnpm -r test` with `TEST_DATABASE_URL=…/test_fix2`:
  - shared: "Test Files 25 passed (25) / Tests 392 passed (392)"
  - web: "Test Files 84 passed (84) / Tests 1130 passed (1130)"
  - API: "Test Files 133 passed (133) / Tests 1416 passed (1416)"
- Playwright in Chromium against the dev servers (API on 3500, web on 5500), with every fixture variable set to its disposable value. Every spec ran except `smoke.spec.ts`, which needs the production build: 118 tests, 113 passed and 5 failed.
  - Passed, among others: measurement billing, RA recovery, order draft, procurement and delivery recovery, retention release, agreements, asset and write-off transfer, stock retry, material recovery, GST evidence, input and invoice period, attendance, voucher, lead and order review, and document retry.
  - `supplier-rate-dates.spec.ts` submitted an indent without its version and failed with 409. It fails the same way on the code before this pass. The spec now sends the version, as the form does, and passes.
  - Four failures happen the same way on 0c9756a, run on a separate local server: `handover-dlp` (1), `repair-recovery` (1) and `booking-bank-recovery` (2). They come from older specs that no longer match the current repair-review and bank-release screens. They were not changed here.
  - `lead-order-review` › precache limit needs the production build, as `smoke.spec.ts` does.
- The pre-check ran cleanly against the dev database and against a database migrated only to 0037, the shape production has before this deploy.

## Before deploying: run the pre-check

[`pass-06/precheck.sql`](pass-06/precheck.sql) is read-only. It opens a read-only transaction and ends in `ROLLBACK`. Run it on the server before pulling the new images:

```sh
cd /opt/aghora/deploy
docker compose exec -T postgres psql -U aghora -d aghora -v ON_ERROR_STOP=1 -f - < ../docs/reviews/pass-06/precheck.sql > precheck-$(date +%F).txt
```

It lists:

1. Bills not yet posted that the purchase order site check will refuse (M-1), as counts by status and then one row per line. The accountant fixes each one by sending the bill back to draft, moving the line to the order's site and submitting again.
2. Untagged retention on 2150 (M-5), with held retention per project and contractor for comparison. Move each untagged balance with Reports > Retention to tag after the deploy.
3. Open failed inspections whose stage name several contractors share (I-1). After migration 0038 these hold no bill. Open each one after the deploy and say whose work it checked, or mark it as concerning the whole site.
4. The number and size of signed agreement copies (M-8). Compare this with the last backup size.

If a section returns rows, give them to the owner and accountant before the deploy.

## Known gaps

- Withdrawing a signed copy does not undo the booking's execution, its commission eligibility or the agreement date. A corrected copy does not change the agreement date either. Withdrawn PDFs still take database and backup space.
- Twenty-eight lock tests still count waiting sessions in `pg_stat_activity`. They do not match SQL text, but they are still timing based.
- The operator checks are unchanged, and daily reports and indents still require a version.
- The message copy was checked by tests and on the screenshots above. Nobody has walked the site-supervisor flows on a real phone. Some titles, such as "Check-in belongs to an earlier site assignment", should be read by a supervisor.
- The repair review dialog shows the same sentence in its error banner and its body. This was already so before this pass, and the [attendance](pass-06/attendance-conflict-1440.png) screen repeats the message in the same way.
- The four browser failures listed above are explained and fixed in [Browser checks that failed before Pass 6](#browser-checks-that-failed-before-pass-6).
- Nothing was deployed and no GitHub run was checked in this pass.

## Browser checks that failed before Pass 6

Four Playwright tests failed on a82ddcd and on 0c9756a. Pass 6 said they no longer matched the screens. That was right for one spec only. The other three found a real defect in two screens. It shows only in the development build.

Each failure was reproduced first on a fresh `dev_e2e4` database, with the API on 3600 and the Vite dev server on 5600. The company GSTIN was set to the fixture value through `PUT /api/settings/company.gstin`. Owner self-approval is on by default. The same specs were then run against a production build of the same commit, `vite build` served by `vite preview` on 5601.

| Spec › test | Dev build | Production build |
| --- | --- | --- |
| `handover-dlp` › photographed repairs before handover | failed | failed |
| `repair-recovery` › separate reviewer accepts | failed | passed |
| `booking-bank-recovery` › releases a discarded bank link once | failed | passed |
| `booking-bank-recovery` › pending replacement survives an old release | failed | passed |

### `handover-dlp`: stale spec (b)

The test waited for the "Record the fix" dialog to close after "Mark fixed" returned 200. The dialog stayed open and showed "Repair submitted for checking." with a Close button. Later, the test fed a sent-back repair through an `#fix-<id>` file input and a "Mark fixed" button on the page.

Both screens changed on purpose in Pass 4 (cfd2f44). The spec was last edited in 7e29213, before that. Before Pass 4 the dialog closed itself on success. Pass 4 replaced it with `FixRecoveryDialog`. That dialog stays open on its result so a photo it could not confirm can still be downloaded. Pass 4 also removed the separate upload path for a sent-back draft (pass-04.md, "An earlier draft still offered a separate upload path"). A sent-back repair now continues through "Continue repair" in the same dialog. `repair-recovery.spec.ts` was written in the same commit and already asserts the new behaviour. The production build failed in the same way, so this is not a dev-build effect.

The spec now asserts the intended flow, and the checks are stronger than before. Each submit must show "Repair submitted for checking." and no unconfirmed-photo warning. The user closes the dialog. The badge must read "Fixed, to check" and the after-photo must appear on the snag. The sent-back repair is continued through "Continue repair". The test checks that its saved note and photo are shown, then submits it again. The API must return the same repair, submitted, with both photos.

### `repair-recovery` and `booking-bank-recovery`: dev-build defect in the app (c, fixed in the app)

These failures were deterministic, not flaky. In the dev build, the reviewer's "Accept this fix?" dialog said "This review was opened by a different login on this phone or computer", and Accept stayed disabled. Only one person was signed in to that browser. The bank screen showed "Your login, site access or role changed while this bank statement was open" and listed no statement lines, so "Release cancelled voucher" never appeared.

Root cause: `main.tsx` renders the app in `StrictMode`. In the development build React mounts each component, runs its effect cleanups, then mounts it again with the same state. The repair review dialog (`FixesCard.tsx`), the bank page and the bank line check (`bankSafety.ts`) each bump a read epoch in an effect cleanup, so a reply that arrives after unmount cannot publish. The first mount starts the read under epoch 0. The simulated cleanup moves the epoch to 1. When `/api/me` answers, the read's own guard refuses it as a changed login. Nothing reads again: TanStack's `refetch()` joins the read already in flight while the query has no data. The epoch cleanups arrived in the same commits as these specs, cfd2f44 and 17d275a. Those runs used the production stack, where effects run once, so the defect was not seen.

Users of the deployed production build do not hit this today: all three tests pass there. Anyone running the dev server does hit it on every repair review and every bank reconciliation page. It also breaks React's rule that effects must survive a second setup and cleanup. A later React change could make production remount components in the same way. The specs were right, so they are unchanged.

Fix: a new `useRereadAfterRemount` hook (`apps/web/src/remount.ts`). When the same component mounts again, it cancels the refused read and starts a fresh read under the current epoch, once per remount. The epoch bump in the cleanup stays, so a reply that arrives after unmount still cannot publish. The hook is used by the repair review dialog, the bank statement lines and the bank line check. Two new web tests render these screens inside `StrictMode`. Both failed first in the same way as the browser: Accept stayed disabled, and the page showed the login-changed alert with no Release button. Both pass now. Other screens that bump an epoch in a cleanup (work order form, stock transfer form, agreement export) use it only for actions the user starts, not for a read at mount. Their specs pass in the dev build.

### Results after the fixes

- Dev build: the four target specs passed 8 of 8, and 24 of 24 when each was repeated three times. Related specs passed 6 of 6: `finance`, `measurement-billing`, `retention-release` and `site-quality-dashboard`.
- Production build: those seven specs passed 14 of 14.
- `pnpm typecheck`: 3 successful. The three changed specs also compile under strict TypeScript.
- `pnpm -r test` with `TEST_DATABASE_URL=…/test_e2e4`: shared 392, web 1,132 (two new) and API 1,416 tests, all passed.
