# Findings, stream q (quotation tiers and proposal PDF)

Worktree /home/user/wt-q, branch fix-q (from ab953e6). Dev DB dev_q, test DB test_q, API 3401, web 5401.

## Q1 (high) Quotation cannot offer only Premium or Smart; no way to choose or recommend a tier
- Owner's words: "in quotation i cant select premium or smart option in erp".
- Steps (fresh company, browser, owner): Leads > New lead, Tier of interest = Premium (select works, saves, hint on the quotation form reads "likes Premium") > New quotation. The form shows three tier cards (Essential, Smart, Premium) with rate boxes and nothing to choose: no checkbox, radio or toggle (0 radios, 0 checkboxes on the page). Clearing the Essential and Smart rates to quote only Premium gives "Enter the rate" twice and the draft will not save. Footer total reads "Smart tier"; the payment schedule says "amounts shown for the Smart tier". The only tier choice in the whole flow is "Record acceptance" on the detail page after approval and Mark sent (that dialog works: Premium can be picked and is recorded).
- Root cause: the quotation model has no notion of offered or recommended tiers. packages/shared/src/schemas/sales.ts `quotationFields.tiers` is `.length(3, "Price all three tiers")` + "Each tier once"; the API `prepare()` maps over all QUOTE_TIERS; the form, detail, proposal and acceptance dialog loop over all three and hard-code 'smart' as the headline (footer, schedule, approvals amount via `smartTotal` SQL, sales summary open value, acceptance default).

## Q2 (medium) Quotation form "Save draft" silently does nothing for a blank floor name or a long approver note
- Steps: New quotation, fill both floor areas, then either clear "Ground floor" name, or type 1,500 characters in "Note for the approver" (the box allows 2,000). Click Save draft: no request, no message, nothing visibly wrong (Playwright: 0 POSTs, 0 visible errors).
- Root cause: the form validates the whole body with quotationCreateSchema but only renders errors for some paths; `floors.N.name` and `notes` errors are never shown, and the notes Textarea maxLength (2000) disagrees with the schema (text(1000)).
