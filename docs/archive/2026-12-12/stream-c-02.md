# Stream C, pass 2 — quotations, CRM, bookings, units, receivables, channel partners and their portal, commission, JV land (M1, M2, M3)
Worktree /home/user/wt2-c · branch pass2-c · API 3113 · web 5213 · DBs dev2_c / test2_c · shots /tmp/shots/pass02-c/

Read `common-02.md` first (same folder: /home/user/aghora-erp/.superpowers/passes/), then `gaps-02.md` sections M1, M2, M3 and X1–X14. Your code: `apps/api/src/{sales,jv}`, `apps/web/src/routes/{sales,jv}`, schema `sales.ts`, `jv.ts`; the new partner portal (`apps/api/src/partner/`, `apps/web/src/partner/`). Account range 1400–1449, 2400–2449, 4300–4399, 5700–5749. Sales invoices, receipts and their GST stay with stream D's code (`bills/sales.ts`, vouchers): you create them through the existing services, never duplicate GST logic. You may **read** stream B's release-1 `handovers` table (unit handover status) and stream A's release-1 `project_tasks` (none of their new columns).

Business facts: tiers **Essential / Smart / Premium**; client rate card ₹1,450 / 1,550 / 1,700 per sq ft ex-GST; never write "theka" (use "civil labour contract"). The costing workbooks are in `/mnt/project-files/costing/` (`Aghora_Costing_Bhopal_v4.xlsx`, `Aghora_Costing_Ruchika_House_v7.xlsx`) — read them for add-on items, spec lines and cost per sq ft per tier.

## 1. Quotation engine depth (M1)
- **Add-on library** per tier (masters page): item, UoM, rate per tier, pricing rule (per sq ft of built-up area, per unit, lump sum), GST rate, default on/off per tier; seed realistic items from the costing workbooks (e.g. extra floor height, lift, solar, boundary wall, rain-water harvesting, modular kitchen, premium tile upgrade per sq ft). Quotation picks add-ons per tier; lines priced by the rule, editable with the discount gate.
- **Spec overrides per quotation**: upgrade/downgrade a spec line of a tier (e.g. Smart with Premium tiles) with a price delta per sq ft or lump sum; shown on the print as "Customised".
- **Estimate and margin** (office only, never printed): cost per sq ft per tier (settings, seeded from the workbooks) + add-on costs → estimated cost, margin % per tier; quotation approval shows margin and blocks below a minimum margin setting unless the owner approves.
- **Validity**: sent quotations past `validUntil` become expired by an evaluator step; reminder follow-up auto-created 3 days before expiry; escalation `quotation_expiring`.
- **Share**: tokenised read-only public link to the client proposal (random token, expiry, revoke, view count/time logged), plus print-to-PDF; WhatsApp share text.
- The accepted tier, add-ons and spec overrides carry into the booking's contract value and payment schedule on conversion (approval rules from review-01 decision 7 unchanged).
- Reports: quotation register (export), win/loss by tier and by source, average discount and margin by tier.

## 2. CRM (M2)
- **Lead import** (Excel/CSV; portals/agencies): duplicate detection by phone (normalised Indian mobile) and email; merge duplicates (activities and follow-ups move; audit).
- **Assignment rules**: round-robin or by source/area to sales users; reassign with history.
- **Site visits**: schedule with date/time and attendee, calendar view (week), outcome logged; reminders as notifications; overdue follow-ups escalation `followup_overdue`.
- Reports: funnel by period (leads → site visit → quoted → pre-booked → booked), source performance (leads, conversion, booking value), salesperson performance, lost reasons, follow-up productivity. Exports.

## 3. Bookings, Path A and Path B (M2)
- **Hold expiry**: evaluator step (`registerEvaluatorStep`) releases expired unit holds (unit back to available, booking marked lapsed with audit), notifies 2 days before expiry; escalation `hold_expiring`.
- **Construction-linked demands**: mark a payment stage "reached" for a project (or tower/block) — manager action with date and evidence (photo/attachment) — which drafts demands for every live booking on it in one batch run (existing demand → sales invoice service), with a preview and maker-checker; **demand letter** print (stage, amount, GST, due date, bank details, interest clause); reminders at due/overdue; **interest on overdue** computed per setting (% p.a., grace days) and shown on reminders and the statement — charging it is a CA decision: implement the calculation and the letter; raise the charge only through the existing sales-invoice flow when the setting enables it, and record the decision.
- **Client receipt** print for each booking receipt; **statement of account** per booking (demands, receipts, adjustments, interest, balance) print and export.
- **Cancellation**: cancellation document with deduction per policy (setting: % of agreement value or fixed), refund amount, maker-checker (owner approves), draft refund **payment voucher**, unit released; channel-partner commission **claw-back** (unpaid → cancelled; paid → recoverable from the partner, tracked in the commission ledger with posting decision for the CA).
- **Final settlement and handover trigger**: settlement statement (total due vs received, refunds, adjustments, interest) and "ready for handover" when settled; show possession status from B's release-1 `handovers` (unit key) on the booking. Expose `GET /api/bookings/handover-ready?projectId` (office roles) for stream B to use after merge.
- **Units**: availability grid (tower × floor matrix coloured by status, click to book/hold), **price list versions** (base rate, floor rise, PLC — corner/park facing, parking) with effective dates; unit price computed from the version in force on the booking date; **cost sheet** print per unit; unit import (Excel).
- Reports: booking register, collection register (demanded vs collected by month), receivables ageing by project/tower (export), unit availability summary, cancellation register.

## 4. Channel partners, portal and commission (M2)
- **Partner portal** (master prompt role table): a separate login realm, not a staff role. `partner_accounts` linked to `channel_partners` (invite by office: phone + one-time setup link/password; argon2 as staff), tokens with audience `partner`; staff `app.authenticate` must refuse partner tokens and the partner guard must refuse staff tokens (tests both ways); rate-limited login; sessions revocable by office.
- Portal screens (`/partner/*`, own minimal layout, phone-first, in the design system): submit a lead (duplicate check by phone without revealing the other lead's owner), my leads with stage (no internal notes, no quotation values unless sent to client), my bookings (unit, agreement value, stage), my commission ledger (accrued → eligible → approved → paid, TDS, net) and statement print, KYC documents upload (PAN, RERA agent registration, bank proof) feeding the office KYC verification.
- **Commission depth**: payout batch (several approved commissions of one partner → one draft payment voucher paying the net, existing 194H TDS rule), partner statement print/export, claw-back on cancellation (above), commission register report.

## 5. JV land (M3)
- **Tranche prerequisites**: each tranche names its prerequisite checklist items; when the last one is verified (dual sign-off complete) the system **auto-drafts the payment voucher** (existing pay path) and notifies the owner (master prompt §4: "unlocks tranche → draft payment voucher → routes to User"); refuse manual payout before. Tests both paths.
- **Approval expiry** (diversion, TNCP, RERA, building permission): expiry dates on approvals feed an escalation source `jv_approval_expiring`; overdue tranches `jv_tranche_overdue`.
- **Landowner share**: area-share deals mark specific units as the landowner's share (excluded from sale inventory, shown in the grid); revenue-share deals compute the owner's share of collections on the JV project → landowner payable ledger and **landowner statement** print. Posting for revenue share needs a decision for the CA: propose Dr 4100 revenue share (or Dr 5700-range cost) / Cr 2410 "Landowner Share Payable" via system_key in your range; write it down and implement behind a setting that is off until the CA confirms.
- **JV partner infusions** (master prompt inflow category): contributions by a JV partner recorded through a receipt voucher draft to a contribution ledger in your range (e.g. 2420 via system_key), register per agreement; decision for the CA.
- Prints/exports: tranche payment advice, landowner statement, JV register, approvals tracker.
- `GET /api/jv/summary` additions: `landownerDuePaise`, `autoDraftedTranches`.

## 6. Summary contract, search, escalations
- `GET /api/sales/summary` additions: `funnel`, `collectionsByMonth`, `holdsExpiring7d` (common-02 contract).
- Search providers: leads (name, phone), quotations, bookings, units (unit no), channel partners, JV agreements (khasra/survey no).
- Escalation sources with default rules: `followup_overdue`, `quotation_expiring`, `hold_expiring`, `demand_overdue`, `jv_tranche_overdue`, `jv_approval_expiring`, `partner_kyc_pending`.
- Entity links and reports catalog entries for everything you add. Your screens are office-only (no Hindi needed), but must work on a phone at 390 px; the partner portal must be excellent on a phone.

## Acceptance checks (prove each with a test or a recorded command)
1. Add-ons priced by rule per tier; spec override delta flows to the total, print and booking value.
2. Margin below the minimum needs the owner; margin never appears in client print or public link.
3. Public quotation link works without login, expires, can be revoked; token is unguessable; view logged.
4. Lead import detects duplicates; merge keeps history.
5. Expired holds released by the evaluator; notification before expiry.
6. Stage-reached batch drafts demands for all live bookings on the project; demand letter prints; overdue interest computed.
7. Cancellation with deduction → refund voucher draft → unit released → commission clawed back.
8. Partner logs in to the portal, submits a lead, sees only own leads/bookings/commission; staff token refused on partner routes and vice versa.
9. JV tranche auto-drafts its voucher exactly when the last prerequisite is verified; manual payout earlier is refused.
10. Landowner share units excluded from inventory; revenue-share statement correct on seeded data (posting behind a setting).
11. Summary fields present and role-checked.
12. `pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` green; screenshots and print PDFs in /tmp/shots/pass02-c/.
