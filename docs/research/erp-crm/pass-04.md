# Pass 4 ERP, CRM and construction research

Opened 13 December 2026. This is a working record. These sources document product behaviour. The failures and test cases below come from Aghora's own code and isolated examples. The sources do not describe the vendors' database locks or establish Aghora's commercial terms.

## Keeping issued material accurate

[Zoho Books quote preferences](https://www.zoho.com/us/books/help/quote/preferences.html) describes quote approval workflows and distinguishes what an employee can edit from what appears on a customer's PDF or portal. A zero-value line can remain in the editor while hidden from the customer. Visibility and approval therefore deserve separate checks.

Aghora's print tab could issue an old proposal after withdrawal. Download also had an interval during company or renderer loading in which the document could change. A paid upgrade adds a second concern. Losing a negotiated item on a failed refresh can change the intended price even though no saved revision changes.

- Refresh the exact quotation for the print command. If the output changes, show it first and wait for another deliberate print action. Compare the PDF and preview status, version and approved contacts. Block output after denial. Check the last read after the PDF module and draft settings are available.
- Interrupt a save of ten units at ₹725.55 with ₹400 included per unit. Keep the ₹3,255 difference before tax. A check must cause zero writes. A later explicit save must persist exactly one revision, with no inferred package acceptance, signature or booking. Repeat with edited section text, a changed revision, access loss, a different operator and a delayed agreement PDF module.
- These recovery guarantees concern a mounted editor. A logout or closed tab must not leave confidential local terms in persistent browser storage. An operating system print shortcut is outside the app's print button.

## Deliberate edits and closure

[Microsoft Dataverse optimistic concurrency](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/optimistic-concurrency) describes a compare-before-update option with separate mismatch and missing-version failures. Its [conditional Web API examples](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api) show a stale account update refused with HTTP 412. The useful principle is to attach the original version to the write and make the comparison on the server. A refresh on page focus alone leaves a second race.

[Procore task status](https://en-gb.support.procore.com/products/online/user-guide/project-level/tasks/tutorials/change-the-status-of-a-task) assigns distinct meanings to completed and void work and limits which assignees can close a task. In Aghora an inactive task no longer appears for marking attendance. A rename of a task loaded before someone else closed it could silently restore it to attendance.

- Compare the original task name, code and availability together under a lock. Use Aghora's existing 409 conflict path. New clients supply an expected state. Older clients without it cannot detect a stale edit.
- Exercise two sessions. One closes and recodes the task while the other renames it. Compare both copies. Keeping the rename must adopt the saved code and closure. Reopening requires a deliberate edit. Withhold the comparison if the original site or account loses access. A fresh read is required after restoration.
- Use the same principle for agreement revisions. A different authorized operator must not accidentally save the originating operator's draft. A failed condition must leave the saved revision and audit history untouched.

## Quantities and running account bills

[Procore's subcontractor invoice example](https://v2.support.procore.com/pt-br/product-manuals/invoicing-project/tutorials/create-an-invoice-on-behalf-of-an-invoice-contact/) describes a latest editable invoice, with unit-based changes to new quantity and cumulative completed value. [ERPNext over-delivery rules](https://docs.frappe.io/erpnext/allow-over-delivery-billing-against-sales-order-upto-certain-limit) check quantities against a preceding order and describe explicit allowances per item. Neither example supplies Aghora's approval policy.

The gap was a race between records. Two different measurement sheets could each pass against an old work-order balance. Checking each sheet in isolation misses a combined overrun. Use the work order as the common point of coordination, reread the relevant state after waiting and retain Aghora's requirement for a reason when work exceeds scope.

1. Approve two sheets of six units each against ten issued units. Only the first can proceed without a reason. The failed approval cannot consume a document number.
2. Race a new measurement against work-order closure in both orders. No active sheet may appear on a closed order.
3. Race sheet cancellation against creating and updating a running account bill. An already held sheet stays protected. A cancelled sheet cannot be claimed, no partial hold may leak and rejected changes must preserve the original draft. Check both commit orders and existing stale revision handling.

## One intended payment, one voucher

[ERPNext payment entries](https://docs.frappe.io/erpnext/payment-entry) identify the party, bank or cash account, reference and amount applied to a particular document. An advance can exist before its eventual allocation. Matching just the day and amount cannot identify whether a receipt is a retry or another payment.

[PayPal's timeout example](https://developer.paypal.com/api/rest/reference/idempotency/) describes returning the latest status of an earlier capture when the same request identifier is sent again. [Stripe's idempotency documentation](https://docs.stripe.com/api/idempotent_requests) describes rejecting reused keys when parameters differ and distinguishing pre-execution validation failures. These are design references only. No payment service is involved.

Aghora's booking receipt and advance adjustment handlers lock the booking, but a lost reply can lead to a second submission. A JV request already has a key scoped to its creator. Switching accounts inside an open payment dialog can make a different creator's lookup appear empty. Isolated tests reproduced two identical receipt drafts and a second partial JV payment under a different operator. Independent review also found that a role change could hide the payment dialog while leaving the buyer or parcel visible behind it.

- Try concurrent identical requests and a retry after the original reservation has consumed the outstanding advance. Return only the original voucher. Keep its reference after cancellation. Require an independent key for a genuine second payment. Reject a changed amount, narration, operation or account under the same key.
- Pin the opening account on lookup and creation. Switch staff accounts during a delayed lookup and after an interrupted payment. An account mismatch must never mean that a payment is missing. Require fresh access checks and prevent a later reply from exposing the other account's draft.
- Recover through a saved opaque identifier scoped to operator and record. Never persist amounts, narration or customer details for this purpose.

## Recovering a statement line

[Zoho Books bank matching](https://www.zoho.com/us/books/help/banking/matching-transactions.html) distinguishes removing a match to an existing payment from undoing categorisation that created a transaction. Its [deletion example](https://www.zoho.com/in/books/kb/banking/deleting-transaction-matched-error.html) shows that uncategorising can delete the associated entry. In Aghora a discarded voucher must retain its own cancellation and audit history.

The recovery acts only on a pending line whose exact linked voucher is already cancelled. Test a changed link, live draft, approval and posting, insufficient permission, another operator, a simultaneous auto-match and a lost success reply. The expected effect is one explicit, audited return to unmatched. No posting, deletion or automatic rematch is required.

## Receiving at site

[ERPNext Purchase Receipt](https://docs.frappe.io/erpnext/purchase-receipt) distinguishes received, accepted and rejected material. The delivery date records the arrival. Submitting updates stock and the outstanding order quantities. That distinction matters when a site supervisor enters the planned date instead of the date a truck arrived.

In the isolated ERP, a future delivery could post stock and a journal. Refusing all the bags still advanced the record. A correction made in another tab could be overwritten when the first tab retried an upload. Checking only the date also missed a change from seven bags to six on the same day.

- Test a future date on creation, editing and submission, including an old draft with only rejected goods. Reject before assigning numbers, changing the order, stocking goods or posting a journal.
- Keep the photo, quantity, challan and notes while fixing a date on a phone. Let the creator correct an old draft separately from posting.
- Check the reviewed revision after acquiring the delivery lock. Race two edits to the same revision and require one winner. A competing edit or a lost submission reply must lead to a read and an explicit review. Check the saved quantity and stock movement independently.

## Negotiated supplier terms

[ERPNext Item Price](https://docs.frappe.io/erpnext/item-price) uses supplier-specific prices and applicability dates. [NetSuite vendor selection](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N2367376.html) describes when the preferred vendor prepopulates an order. A stale preference change can therefore affect which price a buyer sees and which vendor is selected.

Aghora's rate editor submits price, tax, preference, validity and availability together. Reproduce a rank change from an older tab after another user withdraws the rate and revises the price. Keep the new terms intact and let the first user compare and explicitly reapply the intended preference. Check both simultaneous saves and the order that would subsequently use this rate.

## Transfers between sites

[ERPNext Stock Entry](https://docs.frappe.io/erpnext/stock-entry) links the source and target warehouses to the transfer document. Its [timeout guidance](https://docs.frappe.io/erpnext/stock-entry-or-stock-reconciliation-timed-out-with-many-items) recommends checking the existing document after a delayed submission. [Microsoft Dynamics inventory posting](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/inventory-posting) explains the paired issue and receipt.

Aghora currently creates a transfer before submitting it. Losing either response can lead to a fresh document on the next click. Simulate both failures, a simultaneous click and a reload. A known document should be checked by ID. An unknown creation requires a scoped reference. After approval verify one source movement, one target movement and one balanced journal even when enough stock exists to approve a duplicate.

## Field evidence

[Procore daily log attachments](https://support.procore.com/procore-mobile-android/user-guide/daily-log-android/tutorials/attach-files-to-a-daily-log-android) keep a photo with the selected project, day and log entry. [Procore punch list responses](https://support.procore.com/procore-mobile-android/user-guide/punch-list-android/tutorials/respond-to-a-punch-list-item-android) attach evidence to the assignee's response while leaving final closure to the reviewer.

Aghora's group camera clears the picker before the upload finishes. Test the first of two photos succeeding, the second failing and the phone reporting no response after storage. Preserve selected files for review and reuse a stable reference for each retry. Verify a change of site, day or user cannot redirect a pending photo.

The repair dialog starts a fix before attaching the photos. A second attempt can encounter an existing fix and strand the original draft. Test the saved fix ID, partial photo success, uncertain submission and approval by another user. Never identify an unknown draft by matching note text alone.

## Document escalation handoff

[ERPNext notifications](https://docs.frappe.io/erpnext/notifications) describe reminders relative to a document date. [Dynamics 365 approval steps](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/configure-approval-step-workflow) define escalation recipients and exclusions separately from the time allowed for a response.

Aghora checks current visibility on document alerts. An operator newly responsible for an overdue document can receive its ordinary reminder yet miss the escalation if it already reached the highest level. Test an unchanged open case when the audience changes. Check the current role and site, keep existing acknowledgements and prevent repeat alerts for a recipient who already received that level.

The [dashboard research](../dashboards/pass-04.md) separately records ten published examples for the quality and handover view.

## Results for supplier terms, stock movements and escalation

- [Supplier and transfer browser checks](../../../e2e/material-recovery.spec.ts) tested a withdrawn price, a lost creation response and a reload after a lost submission. [Transfer request tests](../../../apps/api/src/inventory/transferRequest.test.ts) cover the retained reference, current permissions, conditional submission and single posting.
- [Document handoff](../../../e2e/document-handoff.spec.ts) changed responsibility on an existing escalation. [Expiry lifecycle tests](../../../apps/api/src/dms/expiryLifecycle.test.ts) cover changed site visibility, repeat assignment and acknowledgement.
- [The review](../../reviews/pass-04.md#supplier-rates) records the amounts, screenshots and corrections made after testing.

## Project and issue filters

[Autodesk Insight card settings](https://help.autodesk.com/cloudhelp/ENG/Docs-Insight/files/Insight_Customize_Dashboards.html) let a user inspect when a card was last updated, select the scope of an issues card, filter by type, status or due date and go to the underlying issues. This is a documented workflow. It does not establish how Autodesk stores a pending repair or refreshes an open mobile session.

Aghora's Analytics page placed company summaries underneath a filtered project report. The cards made the boundary of the filters hard to see. A test also showed that switching accounts could reuse the previous account's cached total. The [summary hook](../../../apps/web/src/dashboards/modules.tsx) now separates accounts and roles. The page identifies which figures cover the company. [The dashboard tests](../../../apps/web/src/dashboards/dashboards.test.tsx) check that a replacement owner gets a fresh read and that a supervisor or inactive account cannot see the cached totals.

The [new quality queue](../../../apps/web/src/dashboards/SiteQuality.tsx) uses one [read-only snapshot](../../../apps/api/src/quality/worklist.ts) for inspections, snags, repairs, client defect tickets and handovers. A defect and its repair count once. The explicit due date applies while the item needs work. A submitted fix moves the same item to review. The displayed time is the browser's last successful read in India. The dashboard covers outstanding work. Historical pass rates remain in the quality summary.

[Browser checks](../../../e2e/site-quality-dashboard.spec.ts) switch projects, follow an exact source and return to its filters, remove site access on an open phone and interrupt a refresh. [Snapshot tests](../../../apps/api/src/quality/worklist.test.ts) cover older failures, same-day deadlines, concurrent changes and project boundaries.

## Evidence retained through interruptions

- [Group photo recovery](../../../e2e/group-photo-recovery.spec.ts) interrupts a successful first upload with a second file still on the phone. The check must identify the exact stored photo before continuing. [Attendance tests](../../../apps/api/src/labour/attendanceAuthority.test.ts) change the operator's permissions during a wait and verify the stored marks and audit entries remain unchanged.
- [Repair recovery](../../../e2e/repair-recovery.spec.ts) exercises the technician and reviewer separately and continues an existing defect-period repair. The [conditional action tests](../../../apps/api/src/quality/fixRecovery.test.ts) add a photo after review. Submission and discard must stop until the operator reviews the complete set again.
- The [attachment endpoint](../../../apps/api/src/files/routes.ts) checks an upload reference against the document and operator. A successful status on the repair alone cannot prove which local photos were received. Unsaved files stay in the open form. There is no permanent offline photo store.
