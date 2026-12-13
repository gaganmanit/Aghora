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

Aghora's booking receipt and advance adjustment handlers lock the booking, but a lost reply can lead to a second submission. A JV request already has a key scoped to its creator. Switching accounts inside an open payment dialog can make a different creator's lookup appear empty. These are source-review findings to reproduce.

- Try concurrent identical requests and a retry after the original reservation has consumed the outstanding advance. Return only the original voucher. Keep its reference after cancellation. Require an independent key for a genuine second payment. Reject a changed amount, narration, operation or account under the same key.
- Pin the opening account on lookup and creation. Switch staff accounts during a delayed lookup and after an interrupted payment. An account mismatch must never mean that a payment is missing. Require fresh access checks and prevent a later reply from exposing the other account's draft.
- Recover through a saved opaque identifier scoped to operator and record. Never persist amounts, narration or customer details for this purpose.

## Recovering a statement line

[Zoho Books bank matching](https://www.zoho.com/us/books/help/banking/matching-transactions.html) distinguishes removing a match to an existing payment from undoing categorisation that created a transaction. Its [deletion example](https://www.zoho.com/in/books/kb/banking/deleting-transaction-matched-error.html) shows that uncategorising can delete the associated entry. In Aghora a discarded voucher must retain its own cancellation and audit history.

The proposed recovery acts only on a pending line whose exact linked voucher is already cancelled. Test a changed link, live draft, approval and posting, insufficient permission, another operator, a simultaneous auto-match and a lost success reply. The expected effect is one explicit, audited return to unmatched. No posting, deletion or automatic rematch is required.

## Remaining research

Continue with supplier rates, goods receipts, transfers, attendance photos, repair evidence and document audiences. The [dashboard research](../dashboards/pass-04.md) separately records ten published examples for the quality and handover view.
