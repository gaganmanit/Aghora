# Pass 3 · Connecting changes to their original records

Research opened on 13 December 2026. This pass is in progress.

## Invoices reversed in another month

[Microsoft Dynamics 365 Finance](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/reverse-journal-posting) distinguishes a transaction’s original date from the date chosen for a reversal, including when the original period has closed. [ERPNext’s immutable ledger](https://docs.frappe.io/erpnext/immutable-ledger-in-erpnext) retains the history behind corrections and explains how to inspect cancelled entries. The products illustrate reconciliation workflows. Neither determines Aghora’s GST filing treatment.

Aghora's [GST summary](../../../apps/api/src/reports/gst-summary.ts) includes currently posted invoices by invoice date. Its [journal](../../../apps/api/src/accounting/posting.ts) keeps the original posting and a dated reversal. The isolated case confirmed that an invoice dated 18 November and cancelled on 5 December disappears from both months’ current posted-invoice output. The tax accounts still show ₹1,800 in November and −₹1,800 in December. This also occurs with November locked. Reversing in the same month nets to zero. Locking the reversal month rejects the attempt.

Show an additional read-only section in Reports → GST summary for cancellations spanning two months. Require report access. Match both sides to the exact invoice, preserve the signs of the selected month’s journal lines and offer a separate CSV. Test intrastate and interstate amounts, multiple invoices, year boundaries, zero tax, unrelated journals, same-month cancellation and a refused reversal. Preserve current posted summary totals, the ordinary CSV, outward statements and all ledger entries. Do not imply a new tax policy.

## Negotiated allowances

[Buildertrend’s selection workflow](https://buildertrend.com/help-article/selections-and-allowances-overview/) ties options to a client allowance and shows how much remains when the client approves a choice. [Its advanced selection guide](https://buildertrend.com/help-article/advanced-selections-overview/) describes comparing approved options against the original allowance. The references apply to the design of the comparison. They cannot set the commercial terms for Aghora.

The existing [agreement editor](../../../apps/web/src/routes/sales/AgreementFields.tsx) accepts a free-text description and an included amount per unit. A fictional flooring upgrade used ₹80 per sq ft while the package specification described ₹100. For 200 sq ft at ₹150, the entered allowance yields ₹14,000 and the package figure would yield ₹10,000 before GST. Both could be deliberate. Show the agreed specification while the operator negotiates, distinguish explicit overrides and preserve the saved terms with their revision. Never infer a rate solely from free text. Check that an edited allowance updates the net change once, the stage totals still balance and a previous agreement remains reproducible. Keep staff instructions out of client PDFs.
