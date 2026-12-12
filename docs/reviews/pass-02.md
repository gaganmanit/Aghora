# Pass 2 · Progress on 12 December 2026

**In progress.** The release branch includes work beyond the deployed agreement editor. [Research and acceptance criteria](../research/erp-crm/pass-02.md) and [ten dashboard references](../research/dashboards/pass-02.md) accompany this checkpoint. [The 100-pass plan](../superpowers/plans/2026-12-12-100-passes.md) remains open.

## Release boundary

| Revision | State |
| --- | --- |
| `3d7228a` → `099f73c` | The earlier owner-authorised release added editable agreement revisions, negotiated pricing and signing PDFs after an encrypted backup. An isolated prior-version tab downloaded its first quotation PDF after the switch and kept Premium. Both GitHub runs for `099f73c` passed. |
| This checkpoint on `release-1` | Built and verified locally. The signed-copy workflow, migration 0024, Caddy upload rule and Project performance choice require a separate release decision. Production remains at `099f73c`. No merge to main. |

No original client data, contract, signature image, credential or private browser session was used as a fixture. All customer names, projects and proof files below are synthetic.

## Findings fixed

- A date alone could execute a turnkey booking. The API now requires an approver to record both signers, dates and confirmations and supply the checked copy. Execution, the booking, commission eligibility and the audit record share one transaction. The retained PDF is immutable and its digest is checked again when downloaded.
- A 3 MiB test PDF initially returned HTTP 413 at Caddy despite passing the application's size check. The signed agreement route now uses the attachment allowance. Ordinary JSON routes keep the 2 MB ceiling. The API caps each signed PDF at 15 MiB.
- Independent review identified stale project figures on a second Analytics link while the page stayed mounted. A failing query-only navigation test now passes, including browser Back and manual changes to unchanged fields.
- At 320 px three dashboard currency totals lost digits to an ellipsis. The browser regression failed with positive and negative values before the layout fix. It checks both the rendered amount widths and the page width.

## Verification

| Check | Evidence |
| --- | --- |
| Shared, API, web | 180 + 510 + 238 = 928 tests passing. Three typechecks passed. Production web and API builds succeeded, and 0024 was present in the API output. ShellCheck, Caddy validation and retained-asset tests passed. Existing Vite chunk-size and mock request warnings remain. |
| Chromium | 19 scenarios passed against the local built app behind Caddy, including 1440, 390 and 320 px checks. The negotiated Premium fixture reached ₹34,20,000 before GST and ₹40,35,600 with GST. The expected PDF text, saved revision, selected package, reload, digest and byte-for-byte signed-file download were checked. |
| WebKit | Both the mobile agreement and Project performance scenarios passed with the 3 MiB fixture and personal preference restoration. |
| Previous client | A separately built `099f73c` web client ran against the isolated candidate API. Its first agreement PDF export worked after switching the available shell. A date-only conversion returned 422. Retrying unsigned with the same project code succeeded. Reloading the new client exposed signed-copy recording. |
| Recovery | A PostgreSQL custom dump of the local fixture database was restored into a fresh disposable database. All six booking-to-file mappings, lengths and SHA-256 values matched, including the two larger PDFs. |
| Dashboard | At the screenshot cutoff, an independent query of project-tagged journal lines across 96 projects reconciled spend of ₹6,85,600, billing of ₹1,40,000 and a difference of −₹5,45,600. Cost debits less credits used 5xxx and 12xx. Billing used 4100 credits less debits. No budgets were set. The site role avoided financial queries. |

[Signing checks on mobile](pass-02/signing-review-mobile.png) · [Stored copy on mobile](pass-02/recorded-agreement-mobile.png) · [Desktop portfolio](pass-02/project-performance-desktop.png) · [Filtered mobile project](pass-02/project-performance-mobile.png)

## Module checklist

Passing an existing browser scenario is baseline evidence. Each module still needs the deeper review in the plan before the pass can close.

| Module | Evidence so far | Remaining work |
| --- | --- | --- |
| 1 · Quotation | Premium, Smart, saved draft, stale export, revised terms and signing version | Reprint after contact updates and test open tabs across rate and GST changes |
| 2 · CRM and sales | Negotiated pre-booking, commercial checks, duplicate execution, immutable signed copy and unit booking | Cover cancellations, re-booking and recovery after interrupted submission end to end |
| 3 · JV land | Parcel and scheduler smoke path | Verify tranche approval, duplicate posting and reversal boundaries |
| 4 · Accounts and tax | Invoice, receipt, bank, GST and balanced trial balance | Reconcile reversals, rounding and locked periods across sales and labour |
| 5 · Procurement | Indent approval and delivery to stock | Check partial deliveries, matching and outstanding commitments |
| 6 · Vendors and items | Item creation and purchase path | Test master changes and concurrent duplicate entries |
| 7 · Stock and assets | Count adjustments and transfers preserve quantity and value | Exercise wastage, asset custody and reversals |
| 8 · Civil labour contracts | Approved work order | Exercise measurements through running account billing, recovery and retention |
| 9 · Direct labour | Attendance and overtime with navigation protection | Exercise wage approval, payout, duplicates and ledger reversal |
| 10 · Site reporting | Daily report, task and photograph | Check failed uploads, offline recovery and assignment changes |
| 11 · Quality and handover | Photographed inspection and sign-off | Verify snag gates, handover and defect liability |
| 12 · Documents and escalation | Document versions, reminders and signed agreement recovery | Check expiries, retry semantics and restricted visibility |
| 13 · Analytics | Third retained design, reporting-date drilldown, financial reconciliation and role tests | Cross-check missing baselines, credits and wastage against new project fixtures |

## Limits

Staff check the signatures and page contents manually. A file digest detects subsequent byte changes. Existing date-only executions remain unchanged and cannot be backfilled through the new execution endpoint. The current workflow rejects paper dates earlier than the recorded acceptance or selected revision. Business terms await owner adoption. The scheduled work should proceed with the outstanding modules without altering production.
