# Pass 2 · From selected quotation to signed construction agreement

Research and implementation notes, 12 December 2026. This is one part of the whole-product pass. The [quotation and booking review](pass-02-sales.md) covers six additional vendors and records the pre-editor gaps. The [dashboard study](../dashboards/pass-02.md) covers ten visual references. This review concerns product workflows. It makes no claim about the legal sufficiency of any signing method.

## What the products actually do

| Published product workflow | Observation from the primary source | Consequence for Aghora |
| --- | --- | --- |
| [Zoho Contracts · offline signatures](https://help.zoho.com/portal/en/kb/contracts/user-guide/signature/articles/obtaining-a-signature-offline) | Staff attach a returned copy, record a signing date and can supply a certificate. Effective dates affect activation. A replacement can be uploaded only before activation. | Keep a separate saved revision, printable agreement and retained original. Aghora has no certificate service or post-execution replacement flow. |
| [Autodesk Build · construction contracts](https://help.autodesk.com/cloudhelp/ENU/Build-Cost/files/budgets-and-contracts/Cost_Work_with_Contracts.html) | Sending informs the supplier. An administrator separately records execution and some fields then lock. Review can return the contract for changes. | An approved quotation and recorded customer package permit preparation for signing. Save negotiation history and keep a pre-booking unsigned until both parties have signed. |
| [Adobe Acrobat Sign · physically signed documents](https://helpx.adobe.com/sign/web/settings-configuration/global-settings/upload-signed-document.html) | The original sender can submit a physical copy when this option is enabled. The audit report records the upload and the configured workflow decides which steps remain. | Record the staff member separately from the two signatories. Enforce Aghora's approval permission and existing owner-only price decision on the server, even when an older browser sends the request. |

These observations come from public help pages. We did not operate vendor accounts or send agreements through any of these services.

## Local gap and acceptance criteria

At `099f73c` a turnkey conversion could carry a signing date. A second endpoint could later advance a booking on a date alone. Neither path proved a copy existed. The new flow uses the same quotation and agreement records already edited by Sales. The proposed business terms still await owner adoption.

| Risk | Behaviour and regression |
| --- | --- |
| An old tab still offers a signed checkbox | Both date-only turnkey paths reject the request. The same quotation can then create one unsigned booking. Unit sales retain their independent workflow. See [API regressions](../../../apps/api/src/sales/signedAgreement.test.ts) and [conversion controls](../../../apps/web/src/routes/sales/ConvertDrawer.test.tsx). |
| A different package, revision or amount is attached | Verify the posted quotation ID, version, client-accepted tier, agreement revision and pre-tax booking value in a locked transaction. Reject mismatches and missed approval. Revision zero identifies a paper agreement outside the editor. |
| One signature is missing or attributed to staff | Require two names, dates and independent confirmations. The later date determines execution. The approver is recorded separately. See [signing form cases](../../../apps/web/src/routes/sales/SignedAgreement.test.tsx). |
| File goes missing after a failure or two clicks | Keep the PDF, evidence, audit event and booking change in one transaction. Block repeat use of a file, updates, deletion and truncation. Recompute the SHA-256 digest on download. Exercise simultaneous submissions, missing or truncated files, ambiguous fields, permissions and recovery from a database dump. |
| An unsigned replacement is printed after execution | Return the retained original from the booking and agreement. Recheck server state before producing a fresh PDF for signing. The [mobile workflow](../../../e2e/agreements.spec.ts) compares downloaded bytes and the stored digest after reload. |
| A project appears under the wrong reporting date | [Dashboard tests](../../../apps/web/src/dashboards/ProjectPerformance.test.tsx) cover changing the project in a mounted Analytics page and browser Back. The [browser test](../../../e2e/project-performance.spec.ts) covers persisted personal choice, narrow-screen totals and the supporting report. |

## Limits and outstanding work

A staff member must compare the document with the negotiated terms and check the actual signatures. File structure checks and a digest cannot authenticate handwriting or identify a substituted page before upload. A matching digest establishes that the retrieved bytes are the ones filed. Historical bookings with a date alone remain identifiable and do not acquire evidence automatically. Backfilling historical copies and correcting a misfiled signed original require a separate audited process. Dates before recorded package acceptance or before the relevant saved revision are currently rejected.

The wider review still needs field work, project billing, financial reconciliation, permissions and saved-draft recovery. [Pass status and verification](../../reviews/pass-02.md) track those separately.
