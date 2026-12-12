# Pass 2 · Progress on 12–13 December 2026

**In progress.** The release branch includes work beyond the deployed agreement editor. [Research and acceptance criteria](../research/erp-crm/pass-02.md) and [ten dashboard references](../research/dashboards/pass-02.md) accompany this checkpoint. [The 100-pass plan](../superpowers/plans/2026-12-12-100-passes.md) remains open.

## Release boundary

| Revision | State |
| --- | --- |
| `3d7228a` → `099f73c` | The earlier owner-authorised release added editable agreement revisions, negotiated pricing and signing PDFs after an encrypted backup. An isolated prior-version tab downloaded its first quotation PDF after the switch and kept Premium. Both GitHub runs for `099f73c` passed. |
| `4ded37b` | Signed-copy workflow, migration 0024, Caddy upload rule and Project performance choice. [Push](https://github.com/gaganmanit/Aghora/actions/runs/48985386538) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/48985390297) checks passed. |
| `1a6160f` | Attendance recovery and wage ledger correction. [Push](https://github.com/gaganmanit/Aghora/actions/runs/48991136401) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/48991140161) checks passed. |
| `c8da160` | Measurements, handover and retention. [Push](https://github.com/gaganmanit/Aghora/actions/runs/48997309380) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/48997312752) checks passed. |
| `e52dbe0` | Named inspection holds. [Push](https://github.com/gaganmanit/Aghora/actions/runs/48999253742) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/48999257480) checks passed. |
| `7dc8554` | Quotation pricing and replacement demands. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49001474778) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49001479941) checks passed. |
| `9434557` | Turnkey booking recovery. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49003275177) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49003279882) checks passed. |
| `2575292` | Approved quotation contacts and migration 0025. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49005055796) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49005059940) checks passed. |
| `7eed8e6` | Unit reservations, JV payments and migration 0026. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49007650814) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49007656305) checks passed. |
| `0491c21` | Short deliveries and open purchase orders. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49009777979) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49009782120) checks passed. |
| `130144c` | Supplier visits, purchasing permissions and migration 0027. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49011589686) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49011594444) checks passed. |
| `b18a5fb` | Competing purchases from an open indent. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49013506858) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49013512441) checks passed. |
| `ce7d07f` | Supplier rates on the purchase order date. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49014625660) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49014629651) checks passed. |
| `77c6e00` | Split supplier bills and receipt matching. [Push](https://github.com/gaganmanit/Aghora/actions/runs/49015796601) and [pull request](https://github.com/gaganmanit/Aghora/actions/runs/49015800984) checks passed. |
| Office cancellation during delivery or billing | Migrations 0025 to 0027 have only been tested on isolated databases. The last verified production revision is `099f73c`. Later work still requires release authorisation. No merge to main. |

No original client data, contract, signature image, credential or private browser session was used as a fixture. All customer names, projects and proof files below are synthetic.

## Agreement and dashboard findings

- A date alone could execute a turnkey booking. The API now requires an approver to record both signers, dates and confirmations and supply the checked copy. Execution, the booking, commission eligibility and the audit record share one transaction. The retained PDF is immutable and its digest is checked again when downloaded.
- A 3 MiB test PDF initially returned HTTP 413 at Caddy despite passing the application's size check. The signed agreement route now uses the attachment allowance. Ordinary JSON routes keep the 2 MB ceiling. The API caps each signed PDF at 15 MiB.
- Independent review identified stale project figures on a second Analytics link while the page stayed mounted. A failing query-only navigation test now passes, including browser Back and manual changes to unchanged fields.
- At 320 px three dashboard currency totals lost digits to an ellipsis. The browser regression failed with positive and negative values before the layout fix. It checks both the rendered amount widths and the page width.

## Agreement and dashboard verification

| Check | Evidence |
| --- | --- |
| Shared, API, web | 180 + 510 + 238 = 928 tests passing. Three typechecks passed. Production web and API builds succeeded, and 0024 was present in the API output. ShellCheck, Caddy validation and retained-asset tests passed. Existing Vite chunk-size and mock request warnings remain. |
| Chromium | 19 scenarios passed against the local built app behind Caddy, including 1440, 390 and 320 px checks. The negotiated Premium fixture reached ₹34,20,000 before GST and ₹40,35,600 with GST. The expected PDF text, saved revision, selected package, reload, digest and byte-for-byte signed-file download were checked. |
| WebKit | Both the mobile agreement and Project performance scenarios passed with the 3 MiB fixture and personal preference restoration. |
| Previous client | A separately built `099f73c` web client ran against the isolated candidate API. Its first agreement PDF export worked after switching the available shell. A date-only conversion returned 422. Retrying unsigned with the same project code succeeded. Reloading the new client exposed signed-copy recording. |
| Recovery | A PostgreSQL custom dump of the local fixture database was restored into a fresh disposable database. All six booking-to-file mappings, lengths and SHA-256 values matched, including the two larger PDFs. |
| Dashboard | At the screenshot cutoff, an independent query of project-tagged journal lines across 96 projects reconciled spend of ₹6,85,600, billing of ₹1,40,000 and a difference of −₹5,45,600. Cost debits less credits used 5xxx and 12xx. Billing used 4100 credits less debits. No budgets were set. The site role avoided financial queries. |

[Signing checks on mobile](pass-02/signing-review-mobile.png) · [Stored copy on mobile](pass-02/recorded-agreement-mobile.png) · [Desktop portfolio](pass-02/project-performance-desktop.png) · [Filtered mobile project](pass-02/project-performance-mobile.png)

## Attendance and accounts checkpoint

[Research and workflow decisions](../research/erp-crm/pass-02.md#direct-labour-and-accounts--12-december-2026) informed the following changes. These scenarios use fictional workers and isolated database records.

- **Concurrent entry.** An earlier phone save overwrote a competing mark with HTTP 200. The new client sends the first observed day, overtime and task. A mismatch returns 409 and rolls back all entries. The operator can review saved and attempted values, keep the saved mark or stage an unlocked edit for an explicit retry.
- **Payroll locking.** A disabled row displayed the rejected phone edit while payroll held a different mark. The screen now shows the saved values, retains the attempt separately and allows a retry for remaining eligible workers. An entirely blocked selection cannot submit an empty batch.
- **Recovery.** A genuine offline browser test on Chromium and WebKit disconnected the device and independently confirmed the server copy was unchanged. The same tab recovered the draft after reconnect and reload. No change was sent until the operator saved. Missing storage, closed tasks, date and project changes, explicit discard, failed loads and navigation during a slow save have regression coverage.
- **Operator identity.** Independent review exposed a delayed location lookup that could span a sign-in change. The browser checks an account change during that wait. The server also checks the initiating account on every new-client submission, including a retry. Mismatches leave attendance and its audit untouched.
- **Reporting.** Screenshot inspection caught the ledger ordering a payment and reversal ahead of the wage posting. The old intermediate balances were ₹500 Dr, ₹1,900 Dr and ₹1,400 Dr. The verified sequence is below. The correction affects report order and running balances. No journal amounts changed.

| User action on the isolated site | Wages payable in the ledger |
| --- | ---: |
| Accountant submits and manager verifies | ₹0 |
| Owner approves 1.5 days at ₹800 plus two hours at ₹100 | ₹1,400 Cr |
| Separately approved cash payment of ₹500 | ₹900 Cr |
| Wage sheet reversed and attendance released | ₹500 Dr |
| Payment reversed | ₹0 |

Duplicate approval and reversal requests returned 409. The final payable account contained four lines with ₹1,900 per side. The API and CSV tests cover same-day ordering, an earlier accounting date entered later, tied timestamps and a reversing transaction that began before the original posting. The Day book keeps its separate sort order.

**Verification.** 949 tests passed across shared (182), API (521) and web (246). All three typechecks, production builds, ShellCheck and asset retention checks passed. All 23 Chromium scenarios and four targeted WebKit scenarios passed, including 320, 390 and 1440 px layouts. One additional Chromium check loaded the previous `4ded37b` shell against the new API, verified that a wage-sheet lock still blocked a conflicting write, then reloaded the new client and saved a different worker with both identity and observation checks.

**Boundaries.** Session storage can recover a same-tab reload for the same operator, project and day. It does not guarantee recovery after closing a tab or losing the device. Previous clients without observations still use the legacy behaviour for unlocked updates. The comparison covers status, overtime and task. The report uses stored transaction start time within each accounting date, with an explicit source-before-reversal rule.

[Locked mark at 320 px](pass-02/attendance-locked-review-mobile.png) · [Restored phone draft](pass-02/attendance-restored-mobile.png) · [Concurrent edit on desktop](pass-02/attendance-changed-review-desktop.png) · [Posted wage sheet](pass-02/wages-posted-desktop.png) · [Reconciled ledger](pass-02/wages-reversed-ledger.png)

## Measurements, handover and retention

[Workflow research](../research/erp-crm/pass-02.md#contractor-retention-measurement-and-handover--12-december-2026) led to a payment amount check, a contractor release option and three new browser journeys.

**Reproduced on the prior code.** The defect liability check only determined whether release was permitted. A voucher for ₹100.01 passed submission against ₹100 held. Two simultaneous ₹80 approvals both succeeded against ₹120. Reversing the original withholding after release also succeeded. All six initial regressions failed on the isolated database.

**Protection.** New payments can select a contractor, tick **Release retention**, choose a project even after closure, and see the balance and any defect hold for the payment date. Staff can refresh the preview, retry a failed lookup and save drafts without reserving money. The server checks submission and locks competing reductions before posting or reversal. Account 2150 is resolved by system key. Every project and party has a separate balance, including unassigned entries. The calculation protects subsequent daily balances against backdated entries.

| Isolated check | Result |
| --- | --- |
| [Phone measurement through running account bill](../../e2e/measurement-billing.spec.ts) | The supervisor saw no rates. A photo and independent verification were required. The first bill measured 6.000 m³ less 0.400 m³. The next combined 5.600 m³ with 2.400 m³. A later bill prevented cancellation of the first until the later draft was discarded. |
| Journal and reversal | ₹6,720 debited to subcontract charges equalled contractor payable ₹6,316.80, retention ₹336 and TDS ₹67.20. All four balances returned to zero after reversal. Both measurement sheets became billable again. |
| [Handover and defect checks](../../e2e/handover-dlp.spec.ts) | An open snag held the certificate across differences in unit name spacing and case. A failed repair went back for new evidence. Only separate acceptance permitted issue. The defect period's expiry still left an unchecked repair on hold. |
| [Release on a closed site](../../e2e/retention-release.spec.ts) | The phone preview flagged ₹1,100 against ₹1,000. A ₹400 draft retained the chosen account, contractor and project after reload and editing. Three roles posted the payment. ₹600 remained. The source reversal was refused until the payment was reversed. Four journal lines reconciled to zero. |
| [Amount guard](../../apps/api/src/quality/retention.test.ts) and [RA cancellation](../../apps/api/src/contracts/contracts.test.ts) | The competing approvals now return one success and one refusal. The losing document stays verified with no journal entry. Coverage includes repeated lines, a later balance dip, future credits, relocated system code, inactive-account reversals and cancellation after a release. The bill and measurements stay in place after a refused reversal. |

**Independent review and screenshot fixes.** Review found the picker omitted closed sites and the simple form could drop tags from a custom draft. The form now keeps complex vouchers in the lines grid, including both project tags, the cash party, inactive party selections and line notes. The work order reports deductions to date because releases belong to the project and party. Phone screenshots exposed clipped ledger and contractor names. A 320 px assertion now checks the individual rows for overflow and keeps their amounts above the save button after scrolling.

**Verification.** 964 tests passed across shared (182), API (529) and web (253). All package typechecks, strict checks of the three new browser files, both production builds, ShellCheck and asset retention checks passed. All 26 Chromium scenarios and three targeted WebKit journeys passed. A separate Chromium check loaded the previous `1a6160f` shell against the new server. Submitting its ₹1,100 draft failed with no journal entry. After reload the new form retained the contractor, project and receipt. Correcting the amount to ₹300 left ₹700 after approval and both reversals brought the account to zero.

**Scope.** These are isolated accounting examples. The existing defect period and contractor assignment rules remain in force. The retention limit is by project and party, without individual work order allocation. The field checks cover the running account print preview and handover print layout. The next checkpoint covers inspection holds at the work order level.

[Posted running account bill](pass-02/measurement-bill-posted-desktop.png) · [Repair awaiting acceptance](pass-02/dlp-fix-awaiting-check-mobile.png) · [Handover print layout](pass-02/handover-certificate-desktop.png) · [Excess at 390 px](pass-02/retention-exceeded-mobile.png) · [Posting at 320 px](pass-02/retention-posting-phone.png) · [Recovered desktop draft](pass-02/retention-restored-desktop.png)

## Inspection holds on contractor bills

**Reproduction.** On `c8da160`, a failed brickwork inspection held the named wall in the quality register. The API still allowed staff to mark that milestone complete and post a verified running account bill. Both requests returned HTTP 200. Reversing the synthetic bill restored the ledger to zero.

**Scope and recovery.** The [matching rule](../research/erp-crm/pass-02.md#failed-inspections-and-contractor-billing--12-december-2026) uses the project and declared milestone name. Work orders and unposted bills link to the failing inspections. Any open failure on a declared stage holds the whole bill because measurements are pooled. Orders with no milestone names remain outside this check. It does not change earlier postings or block reversals.

**Independent review.** Review identified a race at approval and a way to re-inspect a different milestone. Inspection transitions and final approval now take the same transaction lock for the project. Reinspection checks the original project, template and milestone through sign-off. Staff can explicitly restore an older draft's original milestone while keeping entered results and notes. Clearing one failure leaves any other failure on the same stage in force. [Eight API regressions](../../apps/api/src/contracts/quality-gate.test.ts) cover these boundaries and office access.

**Older tab.** An isolated `c8da160` browser running against the updated API received HTTP 409 on milestone completion and bill approval. Its bill stayed verified with no entries on any of the four accounts. Reloading showed the matching inspection link. A passing reinspection awaiting sign-off still held the bill. After independent sign-off the same bill posted, and its reversal reconciled. The test served the archived shell with service workers blocked to isolate client compatibility.

**Verification.** All 978 tests passed across shared (182), API (537) and web (259). All package typechecks, strict checks of the three field scenarios, both production builds, ShellCheck and asset retention checks passed. The browser runs included 26 Chromium scenarios, three targeted WebKit journeys, the previous-shell check and a separate WebKit check at 320 px. The narrow view opened the exact failed inspection from the bill without horizontal overflow. The web tests still report missing mock handlers for some background requests.

[Bill with inspection link](pass-02/measurement-quality-hold-page-desktop.png) · [Refused posting](pass-02/measurement-quality-hold-desktop.png) · [Bill at 320 px](pass-02/inspection-link-320.png) · [Linked inspection at 320 px](pass-02/inspection-detail-320.png)

## Quotation pricing and replacement demands

**Reproduction.** On an isolated database the prior API changed a 2,200 sq ft draft's 18% GST to 12% during a note-only save. It also submitted a changed list rate or specification without a review. In a separate browser example, the old form created a draft after the displayed and actual catalogues diverged. [Research and test links](../research/erp-crm/pass-02.md#draft-pricing-concurrent-edits-and-replacement-demands--12-december-2026) explain the comparisons.

**Verified fix.** The [phone and desktop scenario](../../e2e/quotation-pricing.spec.ts) held the entered rate at ₹1,753.25 per sq ft across 2,000 sq ft. A simulated old card showed ₹39,27,280 at 12% GST. The first save returned HTTP 409. A side-by-side review showed the new specification, list rate and the ₹41,37,670 total at 18%. Applying it kept the floors, rate and note. Explicitly saving then created exactly one draft. The database tests also covered concurrent master updates and changes at submission.

**Previous release.** A tab using the archived `e52dbe0` web build saved a Premium draft. After reload, two current editors opened the same record. The first saved. The second kept its unsaved note and received a link to the saved copy without overwriting it. A separate old tab hid the replacement action for a discarded stage invoice. Reloading the same booking restored the action. One new invoice remained in draft with zero demanded. Both checks used loopback data with service workers blocked.

**Independent review.** Older forms omit the pricing comparison on creation and the edit timestamp on updates. The server still checks stored draft pricing against current data at update and submission. Staff compare competing edits manually. The stage replacement action respects the existing booking and invoice permissions. The prior invoice remains cancelled.

**Verification.** 1,003 tests passed across shared (185), API (549) and web (269). Browser verification included 27 Chromium scenarios, five WebKit quotation and PDF scenarios and two archived-release transitions. Typechecks, the strict browser test typecheck, both production builds, ShellCheck and retained asset checks passed. The web test suite still logs some unhandled background requests in its mock server.

[Phone pricing comparison](pass-02/pricing-review-phone.png) · [Desktop comparison](pass-02/pricing-review-desktop.png) · [Competing edits](pass-02/pricing-competing-tab.png) · [Replacement demand](pass-02/demand-replacement-phone.png)

## Turnkey booking recovery

**Reproduction.** In the previous web build, cancelling a Premium pre-booking restored conversion on the lead alone. The quotation still presented the cancelled record as active. A direct API check confirmed that an unsigned replacement was possible. [Research and decisions](../research/erp-crm/pass-02.md#cancelled-bookings-and-lost-responses--12-december-2026) cover the two recovery cases.

**Verified behaviour.** A 1,440 px browser loaded the archived `7dc8554` build with a cancelled booking, then reloaded the same quotation on the new build. The new view identified the cancelled booking and offered conversion. A [390 px phone scenario](../../e2e/booking-recovery.spec.ts) selected the existing client and supplied a new project code. The server committed the booking and returned HTTP 201. The browser lost that response. It read the quotation, linked to the new booking and sent no second conversion request. Both records remained on the lead. The original stayed cancelled. The replacement remained unsigned and had no receipts, demands or entries in the client's 1130 and 2160 ledgers.

**Independent review.** Five new tests first reproduced two gaps. Closing the recovered result on the lead left its booking list stale. The retry prompt also appeared after a withdrawn or superseded quotation, lost lead or changed package. The lead now refreshes when the drawer closes. A fresh ineligible quotation blocks submission and explains why. Failed reads preserve the entries and offer another lookup. When another operator may have booked first, staff inspect the active booking before proceeding.

**Verification.** 1,029 tests passed across shared (185), API (549) and web (295). The final browser run passed all 28 Chromium scenarios, five targeted WebKit scenarios and the previous-release transition. The initial Chromium run exposed a race in the test setup for old pricing. A background request could consume the simulated response. The test now scopes the stale catalogue to loading the form and removes both overrides before saving. It passed five further consecutive runs. Typechecks, strict checking of the two browser specifications, both production builds, ShellCheck and retained asset tests passed. Synthetic screenshots were inspected on phone and desktop.

[Cancelled booking on phone](pass-02/cancelled-booking-phone.png) · [Recovered booking on phone](pass-02/booking-response-recovered-phone.png)

## Approved quotation reprints

**Finding.** Downloading an approved proposal after editing its lead changed the customer on both the first and last pages, even though the quotation number, version and price were unchanged. A simulated replacement office also appeared in the footer. See [research and constraints](../research/erp-crm/pass-02.md#approved-quotation-reprints--12-december-2026).

**Decision.** Save the contacts that apply at approval on each quotation version. Keep current lead details in CRM. The [PDF and preview](../../apps/web/src/routes/sales/quotationDocument.ts) use the saved client, fallback location and issuer. Blank fields stay blank. Drafts and older versions lacking an approval record for these contacts retain their prior behaviour. Agreement revisions and signed files remain separate.

**Browser evidence.** The [phone test](../../e2e/quotation-pdf.spec.ts) downloaded a 2,000 sq ft proposal, edited its fictional lead and changed the office in a browser response. All four pages retained the original text. The [desktop preview](pass-02/issued-contacts-desktop.png) still showed the original client. A separate approval of version 2 picked up the revised name and email. Downloading from the open version 1 preview then put SUPERSEDED on every page and kept its original contacts. The figure for Premium remained ₹40,12,000. The [pricing tests](../../apps/api/src/sales/quotationPricing.test.ts) also verify that a rate card change leaves the approved tier prices intact.

**Upgrade boundary.** A quotation approved before migration 0025 retained a null contact record. The local API restart rotated the signing secret used by the test harness, so testing resumed after signing back in. Both builds could download the older quotation. For a newly approved quotation the archived `9434557` browser still used edited contacts. Refreshing the tab restored the approved fields on every page. A second check kept the test secret stable and kept the archived tab open during an API restart. Its first PDF download succeeded, as did the download after switching to the new build. Refresh open tabs on release.

**Concurrency review.** Forcing a duplicate approval to overlap a send or acceptance reproduced a database deadlock and HTTP 500. Quotation writes now lock the lead before the quotation. The lead lock also allows an agreement reader to finish recording related activity. [Controlled database tests](../../apps/api/src/sales/quotationContacts.test.ts) verified that send, acceptance and revision each succeed while a duplicate approval gets HTTP 409. They also verified that concurrent lead and company changes are read after commit. Independent review found no remaining blocker.

**Verification.** 1,050 tests passed across shared (185), API (561) and web (304). The built ERP passed 29 Chromium scenarios, eight WebKit scenarios and two previous-browser checks. The original and reprinted PDFs had identical extracted text across all four pages in both browsers. Visual checks included the contact and signature sections, page numbering, the superseded header, pricing tables and desktop preview. Typechecks, including strict checks for the three browser specifications, production builds, ShellCheck and retained asset tests passed. A second schema generation found no further changes.

## Unit reservations and JV payments

**Lost responses.** The previous app offered to submit again after the database had saved a booking or a partial payment. A second booking conflicts with the occupied unit. A second payment can still fit within the unpaid balance. [Product research](../research/erp-crm/pass-02.md#unit-reservations-and-jv-payments--12-december-2026) informed two different checks.

**Reservations.** The [phone](pass-02/unit-response-recovered-phone.png) and [desktop](pass-02/unit-response-recovered-desktop.png) views identify the current booking and ask staff to confirm its buyer and amount. An unavailable lookup keeps the entries and offers another read. A changed price requires fresh review. A failed lead lookup must succeed before booking can continue. The [browser test](../../e2e/unit-recovery.spec.ts) verifies that competing reservations return one success and one conflict, that cancellation releases the unit and that losing a separate success response creates one hold and no receivable or advance. [Database tests](../../apps/api/src/sales/unitRecovery.test.ts) protect registration, pending receipts, linked invoices, access limits and cancellation history. A posted token remains on the original buyer’s advance ledger.

**JV land.** The [phone](pass-02/jv-recovery-phone.png) and [desktop](pass-02/jv-recovery-desktop.png) views link to the voucher after a read-only check. In the [browser test](../../e2e/jv-payment-recovery.spec.ts), one ₹2,500 request against ₹10,000 produced one draft, ₹2,500 pending, ₹0 paid and no journal entry. [Repeat requests](../../apps/api/src/jv/paymentRequest.test.ts) with the same creator, tranche, reference and details return the original voucher, even after cancellation or reversal. Different details on a used reference return a conflict. [Submission and approval](../../apps/api/src/jv/paymentGuard.test.ts) both recheck the agreement, required approvals, linked amount, project, party, payment direction, deposit or advance ledger and active cash or bank account.

**Review and limits.** The [dialog tests](../../apps/web/src/routes/jv/PaymentRecovery.test.tsx) address all three independent review findings. A late response leaves a newer reference intact, a definite refusal restores editable fields and an ineligible tranche allows inspection only. The reviewer rechecked the fixes. Same-tab storage holds only the reference. When storage fails, keep the dialog open. Separate references, different operators and legacy requests without a key can represent separate payments. Inspect existing drafts before starting another one.

**Release transition.** In two local tests the archived `2575292` app lost a real success response. After refresh the new app opened the original booking and the original unkeyed draft through their respective records. Both remained single writes. Old tabs still run the previous submission logic and need a refresh before recovery. Migration 0026 preserves existing payment rows with empty request fields. A second schema generation reported no additional changes.

**Verification.** All 1,119 tests passed across shared (185), API (602) and web (332). The built application passed 31 Chromium and eight WebKit scenarios in addition to the two release transitions. Reviewed both recovery screens at 390 and 1,440 pixels. Full typechecks, strict checks on both browser specifications, builds, ShellCheck and retained asset tests passed.

## Short deliveries and open purchase orders

**Finding.** A supplier delivered 45 of 100 bags. The site refused five. With 40 accepted and the order short-closed, the original indent showed all 100 ordered and offered no way to order the outstanding 60. The dashboard omitted that indent. It also labelled the original order value as still due from the supplier after a partial delivery. See [research and examples](../research/erp-crm/pass-02.md#short-deliveries-and-open-purchase-orders--12-december-2026).

**Result.** The [phone indent](pass-02/reorder-indent-phone.png) offers a replacement order. The [desktop form](pass-02/reorder-quantity-desktop.png) starts at 60 bags, ₹400 each, worth ₹24,000. [The browser test](../../e2e/procurement-recovery.spec.ts) saves a linked draft, checks the indent is covered, discards the draft and sees the 60 bags available again. Stock stays at 40 bags worth ₹16,000. [Allocation tests](../../apps/api/src/procurement/indentAllocation.test.ts) verify that open and draft orders reserve their full quantity, cancelled orders release it, and short-closed orders retain accepted goods only. The ledger, billing eligibility and original order history remain intact.

**Amounts.** [Dashboard checks](../../apps/api/src/procurement/procurement.test.ts) cover overdue, undated, seven-day and fifteen-day boundaries, plus multiple lines and a 0.001 remainder. One outstanding bag and 5.5 kg of another item amounted to ₹1,249.59 including GST in both the dashboard and Cash forecast. Estimated amounts use the same line rounding to paise. Issued order totals retain their original document rounding. Monthly order values stay unchanged.

**Open forms and previous release.** The [form tests](../../apps/web/src/routes/purchase/purchase.test.tsx) check fresh quantities before opening and preserve entries on later changes or a failed indent read. An initially unapproved or covered indent can become eligible without losing the page. An archived `7eed8e6` browser short-closed the order and showed 60 on the updated API. Refreshing into the new build preserved the 60 and the linked draft and discard worked. The older dashboard still needs a refresh to show the new estimate. Two open order forms can propose the same quantity. The [allocation check](#competing-purchases-from-an-open-indent) below covers that case.

**Verification.** Independent review found no blocking issue after the initialization fixes. Local cloud storage temporarily made dependencies and the test database unavailable. Git integrity passed after the files were restored. A separate local build matched all 676 source and support files byte for byte. A new isolated database and frozen dependencies from the local package cache were used for the full rerun. All 1,132 tests passed across shared (185), API (609) and web (338), with 32 Chromium scenarios, nine WebKit scenarios and one archived-browser transition. The final run passed typechecks, strict browser specification compilation, production builds, ShellCheck and retained asset checks. Screenshots were reviewed at 390 and 1,440 pixels.

## Supplier visits and purchasing permissions

**Reproduction.** After uploading a visit photograph, another editor changed the supplier’s bank details. The original visit still verified the changed profile. A second test also issued a numbered order after the verified vendor or the ordered item became inactive. [Research and examples](../research/erp-crm/pass-02.md#supplier-visits-and-purchasing-permissions--13-december-2026) informed the corrections.

**Supplier identity.** The [visit tests](../../apps/api/src/procurement/vendorVerification.test.ts) check a revision at creation and again when recording a decision. A meaningful GSTIN or bank change advances the revision even for an unverified supplier. Reordered bank fields and unrelated edits preserve it. Overlapping decisions produce one saved result and one conflict. The original evidence remains attached to its own visit.

**Recovery.** The [phone](pass-02/vendor-change-phone.png) offers review after the conflict. The [desktop](pass-02/vendor-review-desktop.png) shows the supplier, registration, account holder when available, masked account and bank routing details. [The browser test](../../e2e/vendor-verification.spec.ts) checks that the stale photograph remains on the pending visit, only the new photograph is attached to the recorded visit, and no automatic discard or duplicate decision occurs. Earlier unsaved entries stay in the open drawer. A failed upload leaves the saved draft available. A lost recording response can be checked by reading the profile. Independent review led to the added bank details and account name. [UI tests](../../apps/web/src/routes/purchase/VendorVerification.test.tsx) also cover short identifiers and a delayed location result arriving after a fresh visit starts.

**Issue and access.** The [procurement tests](../../apps/api/src/procurement/masterConcurrency.test.ts) verify competing item creates and renames, duplicate rate mappings, staff permissions and deactivation between verification and issue. An inactive vendor, item or mapping leaves the PO verified without an issue date or number. Reactivation permits a clean retry. Order issue holds the applicable master records through the decision.

**Migration.** The test database held one posted visit with evidence and an unfinished rejection before migration 0027. An archived `0491c21` tab could still read the recorded visit. The updated API refused the legacy draft decision and kept the draft. After refresh both entries remained available and the attachment ID was unchanged. The two nullable revision columns require no reconstruction of historical details. Old callers omit the expected revision at creation. Only refreshed forms can detect changes since the drawer first opened. All callers receive the check at recording. A fresh visit is required for older drafts with no recorded revision.

**Verification.** All 1,167 tests passed across shared (185), API (634) and web (348). Chromium passed 33 scenarios, WebKit passed ten and the legacy transition passed. Reviewed 390-pixel and 1,440-pixel screenshots. Full typechecks, strict browser specification compilation, both production builds, ShellCheck and retained asset checks passed. Drizzle found no additional schema changes. All 643 non-document files matched the isolated verification copy.

## Competing purchases from an open indent

**Reproduction.** Two buyers opened the same 60-bag balance after a short delivery. Both saved 60 and the recorded allocation rose to 160 against the 100 requested. The original code checked the indent’s approval, item and project but never compared the amount each buyer saw. [Research and acceptance criteria](../research/erp-crm/pass-02.md#competing-purchases-from-an-open-indent).

**Recovery.** The [browser test](../../e2e/procurement-recovery.spec.ts) opens a desktop form and a phone form at 40 accepted out of 100. The desktop buyer saves 25. The phone buyer receives a conflict, sees 65 allocated and 35 remaining, then reduces the entered 60 to 35. Confirming updates the quantity used for the next check. A separate save produces the second draft. Both orders retain the intended quantities. Stock remains 40. An intentionally larger amount during review requires acknowledgement. See the [390-pixel phone](pass-02/order-conflict-phone.png) and [1,440-pixel desktop](pass-02/order-conflict-desktop.png).

**Transactions.** The [concurrency tests](../../apps/api/src/procurement/allocationConcurrency.test.ts) cover one accepted creation and one conflict for two simultaneous submissions, exact fractional comparisons, complete rollback on a conflict in a later line, changed links, cancellation, short-close and receipt reversal. Writers lock linked indents in a consistent order before the purchase order and delivery. If an order has moved to another indent while waiting, the caller must retry. A short-closed order consumes only accepted quantities.

**Review.** Two valid lines totalling 120,000,000,000.579 exposed an aggregate overflow. The server and browser now read combined allocations separately from the 11-digit limits on individual entries. A second finding showed that a failed supplier or rate refresh could erase the entire form. The [form tests](../../apps/web/src/routes/purchase/purchase.test.tsx) verify preserved fields and read-only retry during and after allocation review. Screenshot review found a discarded draft listed as a second draft. The review now excludes cancelled orders, identifies unnumbered order status, focuses the conflict and clears the earlier alert on confirmation. Independent re-review found no outstanding blocker for this creation flow.

**Compatibility.** A browser running `130144c` saved 25 without supplying the original allocation. The updated form detected the change and recovered. When the earlier tab reloaded into the new build, its saved draft still contained 25. The check applies to new orders created from an indent in the updated form. Older clients can omit the observed quantity. Existing draft edits are serialised with other writes but their form has no allocation check. No new purchasing ceiling, schema migration or change to approval roles.

**Verification.** All 1,192 tests passed across shared (186), API (650) and web (356). Production builds, all typechecks, strict compilation of both changed browser tests, ShellCheck and asset retention checks passed. The first Chromium run encountered a supplier beyond the first 25 records on the reused test database. Searching by name fixed the fixture. All 33 Chromium scenarios then passed, as did ten WebKit scenarios and one previous-release transition. All 646 non-document files matched the isolated verification copy.

## Supplier rates on the purchase order date

**Reproduction.** A supplier rate of ₹400 starting tomorrow was picked automatically for an order dated today. It also passed approval and received a number. The form and approval checked the active flag but ignored the start date. [Workflow research and decision](../research/erp-crm/pass-02.md#supplier-rates-on-the-purchase-order-date).

**Order entry.** The [form tests](../../apps/web/src/routes/purchase/purchase.test.tsx) check start dates, preferred supplier ranking and inactive suppliers. Changing the order date, reopening a draft or refreshing a rate keeps the entered amounts. When a mapping applies, the buyer can review the price and GST and choose **Use agreed rate**. During review we reproduced two cases where editing only one field made the other automatic value follow a supplier switch. The form now tracks the price and tax separately. For a supplier with no applicable rate it preserves each manually changed field, clears any previous automatic price and defaults automatic GST to the item. The [phone view](pass-02/supplier-rate-phone.png) shows the future start.

**Approval.** The [server tests](../../apps/api/src/procurement/rateValidity.test.ts) check the previous day, exact start, following day, mixed orders, inactive and missing mappings, and an edit in progress. The server reads the start under the existing rate lock. A refusal leaves the order verified with no issue date, number or approval entry. Existing issued orders retain their saved values. Independent review checked the comparisons and field behaviour.

**Across releases.** The [browser regression](../../e2e/supplier-rate-dates.spec.ts) applies an eligible rate, negotiates ₹389.25 per bag and returns to the earlier date. The [desktop refusal](pass-02/supplier-rate-desktop.png) identifies the item and start date. Correcting the supplier record to start on the order date with a rate of ₹475 allows the same order to issue at its negotiated ₹38,925 for 100 bags. A tab running `b18a5fb` still suggested the future price. The updated server stopped issue and a refresh retained the negotiated price and terms. The active catalog holds one start per supplier and item. Earlier price periods cannot be reconstructed from the current record.

**Verification.** All 1,209 tests passed across shared (186), API (658) and web (365). All 34 Chromium scenarios, 11 WebKit scenarios and the previous-release transition passed. Reviewed phone and desktop screenshots, confirmed both builds, all typechecks, strict browser test compilation, ShellCheck, asset retention and equality of the 648 non-document source files in the verification copy.

## Split supplier bills and receipt matching

**Reproduction.** One synthetic bill with two individually valid lines of 60 billion units against one order line failed with HTTP 500. Two independent drafts for the same order line could also save concurrently. Their combined quantity then caused both bill details, the purchase order, the billable balance and the unbilled receipts lookup to fail. Discard also failed and rolled back, leaving both drafts in place. [Research and regression criteria](../research/erp-crm/pass-02.md#split-supplier-bills-and-receipt-matching).

**Cause and recovery.** A sum of valid quantities can exceed the width of a single stored line. The [shared calculation](../../packages/shared/src/procurement.test.ts) and all readers of the billed sum use exact thousandths for aggregates. Individual entry limits stay fixed. The [API tests](../../apps/api/src/procurement/billedQuantity.test.ts) reproduce overlapping drafts, recover the correct available balance as each is discarded, prevent reversal of a billed delivery, require a reason for a mismatch and verify the approval record and reversal. One check compares the tolerance boundary with 0.001 more.

**Review.** The older screen reported each split line as the whole bill. The [match panel](../../apps/web/src/routes/bills/MatchPanel.tsx) groups the current bill by purchase order line and separates the amount on each line from this bill’s total and the total across bills. Review also found that cancelled bills used a comparison containing their own quantity. A cancelled view now explains how its comparison differs from the live balance. Posted and cancelled bills no longer prompt for approval. The [phone layout](pass-02/bill-match-390.png) uses cards. The [desktop table](pass-02/bill-match-1440.png) uses the full content width after a screenshot showed the final columns were hard to reach.

**Across releases.** The [browser test](../../e2e/bill-quantity-review.spec.ts) checks the three totals at 320, 390 and 1,440 pixels, discards a mismatched draft and checks the earlier bill again. For 100 accepted with 60 already billed, the available quantity returns to 40. The earlier `ce7d07f` tab can read the bill through the updated API. Refreshing displays the corrected comparison and the same draft can be discarded. No production data repair was attempted.

**Verification.** All 1,220 tests passed across shared (187), API (662) and web (371). Chromium passed 35 scenarios, WebKit passed 12 and the earlier-release transition passed. Typechecks, strict compilation of four browser specifications, both production builds, ShellCheck and retained asset checks passed. All 651 non-document files matched the verification copy. Independent review covered the cumulative calculation, approval controls and presentation. The [cancellation checks](#office-cancellation-during-delivery-or-billing) below cover concurrent changes.

## Office cancellation during delivery or billing

**Reproduction.** The office cancelled an order after a site delivery or supplier bill had read it. Both forms could still create linked drafts after the cancellation committed. Neither could then submit. The reverse sequence already protected the draft. [Research and intended behaviour](../research/erp-crm/pass-02.md#office-cancellation-during-delivery-or-billing).

**Transaction checks.** New deliveries, linked bill creation, changes to the linked order and submission of linked bills now hold a shared lock on the order until the transaction finishes. Two independent bills can proceed together. [Seven regressions](../../apps/api/src/procurement/orderCancellation.test.ts) check each ordering, rollback of a failed link, recovery of an older bill and a concurrent delivery edit. The edit keeps its existing lock order to avoid a deadlock with submission.

**At the gate.** The [phone](pass-02/cancelled-order-390.png) and [desktop](pass-02/cancelled-order-1440.png) views keep the selected order, 25.125 bags, challan, note and photograph in the open form after an office cancellation. The server rejected the save with `PO_NOT_OPEN`. A further check read the order without creating a delivery, uploading a file or receiving any stock. The form only permits a new write after a successful check shows an eligible order. The [browser test](../../e2e/delivery-order-recovery.spec.ts) and [form tests](../../apps/web/src/routes/purchase/GrnOrderRecovery.test.tsx) cover interruptions, closed orders and failed reads.

**Independent review.** A successful receipt could complete the order while the response was lost. Checking the order alone left the operator unable to identify the recorded delivery. The form now checks the saved receipt by ID, order, header and line quantities. Tests cover rounded display padding, lower-case vehicle entry and a draft that posts between lookup and retry. The browser deliberately lost the response after receiving 100 bags, then failed the first lookup. [Check delivery again](pass-02/delivery-check-390.png) found one posted receipt and one photograph with no second write. A confirmed draft still requires the operator to retry. If creation itself returns no ID, this check cannot identify the draft. Unsaved photographs are held only while the form stays open.

**Across releases.** A tab running `77c6e00` retained 12.375 bags after a rejected save. Switching that tab to the new build displayed the cancelled order without a delivery action. No live records were used.

**Verification.** All 1,247 tests passed across shared (187), API (669) and web (391). Chromium passed 37 scenarios, WebKit passed 14 and the previous-release transition passed. Both builds, typechecks, strict compilation of five browser specifications, ShellCheck and retained asset tests passed. All 654 non-document files matched the isolated copy.

## Module checklist

Passing an existing browser scenario is baseline evidence. Each module still needs the deeper review in the plan before the pass can close.

| Module | Evidence so far | Remaining work |
| --- | --- | --- |
| 1 · Quotation | Premium, Smart, saved draft, stale export, revised terms, signing version, pricing review, competing saves and version-specific reprints | Include the retained-browser refresh requirement in release checks |
| 2 · CRM and sales | Negotiated pre-booking, commercial checks, duplicate execution, immutable signed copy, unit booking, replacement demands and recovery of both turnkey and unit bookings, concurrent holds and cancellation history | Include refresh and active booking review in release checks |
| 3 · JV land | Parcel and scheduler, payment recovery, checklist and closure races, separate approvals, reversals and linked ledgers | Recheck legacy drafts and open tabs on release |
| 4 · Accounts and tax | Invoice, receipt, bank, GST, trial balance, labour posting, same-day running balances, payment reversals, linked JV payments and concurrent and backdated retention limits | Check rounding, locked periods and detailed sales and tax reversals |
| 5 · Procurement | Partial and refused deliveries, short-close, replacement drafts, competing saves, stock, cumulative bill matching, reversals and outstanding commitments, cancellation during linked saves and recovery after a lost receipt | Check edits to a saved order in two tabs and recovery when the creation response itself is lost |
| 6 · Vendors and items | Physical visit recovery, revisions, inactive suppliers, items and rates, concurrent item codes, duplicate mappings, date-aware rate selection and issue checks | Verify prior-period pricing requirements before adding rate history |
| 7 · Stock and assets | Count adjustments and transfers preserve quantity and value | Exercise wastage, asset custody and reversals |
| 8 · Civil labour contracts | Approved work order, phone measurement, verification, cumulative quantities, RA posting, retention, cancellation and named inspection holds | Verify linked site deductions and assess measurement-level allocation |
| 9 · Direct labour | Phone recovery, concurrent operators, wage locking, approval, cash payment, duplicate rejection and reversal | Verify geofence, dated-rate changes and longer disconnected site work |
| 10 · Site reporting | Daily report, task and photograph | Check failed uploads, offline recovery and assignment changes |
| 11 · Quality and handover | Photographed inspection, snag rejection, independent repair check, certificate, DLP, release gates and failed inspection links to contractor billing | Check concurrent changes at certificate issue |
| 12 · Documents and escalation | Document versions, reminders and signed agreement recovery | Check expiries, retry semantics and restricted visibility |
| 13 · Analytics | Third retained design, reporting-date drilldown, financial reconciliation, role tests and outstanding purchase estimates reconciled to the forecast | Cross-check missing baselines, credits and wastage against new project fixtures |

## Limits

Staff check the signatures and page contents manually. A file digest detects subsequent byte changes. Existing date-only executions remain unchanged and cannot be backfilled through the new execution endpoint. The current workflow rejects paper dates earlier than the recorded acceptance or selected revision. Business terms await owner adoption. The scheduled work should proceed with the outstanding modules without altering production.
