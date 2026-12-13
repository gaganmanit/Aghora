# Stream A, pass 2 — contracts, measurement book, RA bills, retention, DPR, labour, site tasks (M8, M9, M10)
Worktree /home/user/wt2-a · branch pass2-a · API 3111 · web 5211 · DBs dev2_a / test2_a · shots /tmp/shots/pass02-a/

Read `common-02.md` first (same folder: /home/user/aghora-erp/.superpowers/passes/), then `gaps-02.md` sections M8, M9, M10 and X1–X14. Your code: `apps/api/src/{contracts,site,labour}`, `apps/web/src/routes/{contracts,site (DPR, tasks, group photo),labour}`, schema `contracts.ts`, `site.ts`, `labour.ts`. Account range 1300–1349, 2300–2349, 5300–5349. You may **read** (never write) stream B's release-1 tables `site_assets`, `stock_movements`, `contractor_recoveries` and call B's existing functions `qualityGate` (`quality/gate.ts`) and `retentionGate` (`quality/handovers.ts`) — their signatures stay fixed this pass.

## 1. Contractor advances tagged per work order (M8, review-01 decision 11)
- New document **Contractor advance** (CA/FY/00001) against one WO: amount ≤ WO agreed advance − advances already paid on that WO; purpose, due date; maker-checker (accountant/manager prepares → manager verifies → owner approves). On approval it raises a **draft payment voucher** (Dr 1140 contractor, project; Cr bank) through `createVoucher` (pattern: `jv/routes.ts:431` tranche pay) and records the link; status follows the voucher (paid when posted, back to approved if the voucher is cancelled).
- RA bill advance recovery becomes per WO: recoverable = advances **paid on this WO** − recovered on this WO, still capped by the contractor's 1140 balance (keep the party-level check as a second guard, re-checked at approval under the party lock as today).
- Existing untagged 1140 balances: an owner/manager **allocates** them to a WO (allocation record, audited) so old advances can be recovered; refuse recovery of untagged money on a WO.
- WO page: advance agreed / paid / recovered / outstanding, with the advance documents and vouchers.

## 2. Recoveries and advance edge cases (M8)
- **Final RA bill** flag: must recover the whole outstanding advance of the WO and all open wastage recoveries of the contractor on that project (B's `contractor_recoveries`, already wired in RA bills), shows retention held to date. Only one final bill per WO.
- Deductions larger than one bill: instead of refusing (`DEDUCTIONS_EXCEED_BILL`), cap the advance recovery and recovery lines at what the bill can bear (net payable ≥ 0) and leave the balance open for the next bill, with a clear message on the form.
- RA bill cancel/reverse: reopens the wastage recoveries it closed and gives back the advance it recovered; tests for both.
- **WO close**: refuse while the WO has outstanding advance, open recoveries, verified-but-unbilled MB quantity, or a draft/submitted advance; message lists what blocks it.
- **Variation orders / WO amendment**: amend an issued WO (add items, change qty/rate, extend dates) as amendment v2, v3 … with re-approval; the WO keeps its number; the print shows "Amendment n"; RA bills use the rates in force on the MB date; amendment history on the WO page.
- Rate card revisions with an effective date; WO items keep their agreed rate.

## 3. Retention release (M8 + M11 gate) — new screen and document
- Retention ledger per contractor and WO: held (from posted RA bills), released, balance; due date (handover + DLP, from B's gate).
- **Retention release** document (RR/FY/00001): contractor, WO(s), amount ≤ balance, partial release allowed (setting `contracts.retention_release_stages`, default 100% after DLP; owner can configure e.g. 50% at handover / 50% after DLP). Calls `retentionGate(db, projectId, contractorId)` at submit **and** at approval; shows the gate's reasons on screen when shut. Maker-checker (accountant prepares, manager verifies, owner approves). Posting on approval: Dr 2150 Retention Payable (contractor, project) / Cr 2110 Sundry Creditors (contractor, project); payment then by an ordinary payment voucher (offer "Create payment voucher" from the release). Make sure the existing voucher gate on Dr 2150 still holds (it does not see this posting since it is not a voucher; test that a manual voucher on 2150 is still refused while the gate is shut).
- Screens: **Retention** page (tabs: due for release, held, released; filters project/contractor), release form, detail, A4 **retention release note** print.
- Contracts summary: `retentionReleasable`, `advancesOutstanding`, `qaBlockedBills` (common-02 summary contract).

## 4. QA gate on contractor billing (M8 ↔ M11)
- WO milestones and WO items get an optional QA milestone key (same keys as `quality/milestones`, `normalizeMilestone` in shared).
- RA bill submit and approval, and WO milestone "achieve", call `qualityGate(db, projectId, milestone)`; a failed, unresolved inspection on that milestone blocks with its reasons (inspection numbers, failed checks) — no override. RA bill form shows the gate state per line before submit. Tests: blocked, then re-inspection passes, then allowed.

## 5. Labour-only billing and DPR → MB (M8 ↔ M10)
- Labour-only WOs: RA bill lines from **verified contractor manpower** — reviewed DPR manpower rows (contractor, trade, headcount, days) for a period × the WO's man-day rate per trade (rate card items with UoM man-day). Rows billed are marked with the RA bill and cannot be billed twice; cancel frees them. Output-based labour-only (via MB) still allowed per WO (setting on the WO: `billing_basis` = measured | manpower).
- **MB from DPR**: on the MB form, "Fill from daily reports" proposes lines per WO item from reviewed DPR work rows of a date range not yet measured; the supervisor adds dimensions or keeps quantity entries; MB lines keep links to the DPR rows. Manager verification shows MB qty vs DPR-reported qty and flags a difference above a setting (`contracts.mb_dpr_tolerance_pct`, default 5%).
- **Test check**: the manager may record a check measurement on a sample of lines; deviation % is stored and printed on the abstract.

## 6. DPR depth (M10)
- **Machinery and tools become structured**: new DPR equipment rows — either a site asset from B's register at this project (read `site_assets`) or hired machinery (description, vendor optional); hours worked, idle hours, contractor using it. The old `machinery` text stays read-only on old reports ("Notes (old format)").
- **Contractor daily alignment** adds tools/equipment hours and compares material consumed against norms as today; materials-consumed rows can be **prefilled** from stream B's new endpoint `GET /api/stock/issues?projectId&date` (contract: `{ items: [{ itemId, itemName, uom, qty, contractorId, workOrderId, taskId }] }`, money-free). Fetch it tolerantly in the web form (404 → manual entry as today); do not depend on it server-side (merge wires it).
- **Progress vs plan**: project tasks become a BOQ/schedule: parent (block/floor/stage), UoM, planned qty, planned start/finish, weight, optional WO item link. DPR work rows link to a task; % complete per task = cumulative reviewed DPR qty / planned qty; project progress = weighted; planned % from dates. Screens: schedule list with progress bars, S-curve (planned vs actual by week), look-ahead (next 14 days), delayed tasks. **BOQ/task import** from Excel/CSV (import convention; test it on the real quantities in `/mnt/project-files/costing/Aghora_Costing_Ruchika_House_v7.xlsx` — read that workbook first and make the template fit its BOQ sheet).
- **DPR print** (A4, photos grid, manpower, equipment, work, materials, hindrances, signatures) and **weekly progress report** print for the owner/client (progress table, S-curve, photos of the week, hindrances).
- Escalation sources: `dpr_missing` (no DPR submitted for an active project by a cut-off hour, setting), `hindrance_open` (unresolved beyond SLA), `alignment_variance` (consumption above norm beyond tolerance), `mb_awaiting_verification`.
- `GET /api/dpr/summary` additions per the summary contract (`progress`, `attendanceTrend`, `dprMissingToday`).

## 7. Labour (M9)
- **Check-in / check-out** per labourer: in and out times, hours computed, OT from hours beyond `labour.hours_per_day`; optional individual selfie; server re-checks the geofence (as today) and records device time/GPS (contract-2 headers). Wage calculation uses hours when present.
- **Contractor labour count** per day (contractor, trade, headcount, photo) separate from direct labour; prefills DPR manpower.
- **Site imprest (petty cash)** — new: imprest advance to a holder (supervisor/staff user) through a payment voucher Dr 1160 Site Imprest (project) / Cr cash/bank, linked to the holder; holder logs spends offline (date, project, task optional, category → expense head 5500 Site Expenses / 5200 kharchi to labour via 2120 / 5600 transport …, amount, bill photo mandatory above a setting); **imprest statement** submitted by the holder → accountant verifies → manager approves → posting Dr expense heads (project) / Cr 1160; unspent cash returned by receipt voucher; imprest register per holder (advanced, spent, returned, balance) and ageing of unsettled advances; escalation `imprest_unsettled`. Decide and document whether a supervisor sees their **own** imprest balance (the master prompt keeps supervisors off financial totals; propose: own imprest only) — decision for the owner. If a per-holder sub-ledger is needed, use a code from your range via system_key.
- **Muster roll** print (register of workmen and attendance, monthly, per project), **wage register** and **wage slip** print, exports.
- **Labour roster import** (name, phone, trade, day rate, contractor optional) with duplicate-phone detection.

## 8. Site home for supervisors (with D)
- `GET /api/site/today` (common-02 contract): per assigned project, attendance marked/present, today's DPR status, MB drafts and awaiting verification, open hindrances, imprest open flag. Money-free, project-scoped, tested for each role.

## 9. Hindi, phone and offline (site screens you own)
After cherry-picking D's contracts: i18n namespaces `site`, `labour`, `mb`, `dpr` with full Hindi for every label a supervisor sees (attendance, check-in/out, contractor labour count, DPR form/list/detail, MB form/list, tasks/progress, imprest spends); offline submit through the outbox for attendance, check-in/out, contractor labour count, DPR (with photos), MB (with photos), imprest spends; cacheable reference GETs added to `offline/cacheable.ts` (my sites, labour list, tasks, WOs/WO items for MB, norms, site assets at project). Test: a DPR created offline replays once (idempotent) and lands with device time and GPS in the audit row. Hindi screenshots at 390 px.

## 10. Registers, exports, search
- Reports (catalog entries, filters, totals, CSV/Excel): WO register, MB register, RA bill register (gross, retention, TDS, advance, deductions, net by contractor/project/month), retention register, advance register, contractor statement of account (WOs, bills, payments, advances, recoveries, retention), labour cost by task (existing endpoint + export), attendance register/trend, DPR register, alignment variance report, imprest register.
- Print: MB measurement abstract per WO/RA (with test-check results), contractor advance slip, retention release note, DPR, weekly progress report, muster roll, wage register, wage slip (plus existing WO and RA bill prints updated for amendments and final bill).
- Search providers: contractors, WOs, MBs, RA bills, DPRs, tasks, labourers.
- Entity links for every new doc type.

## Acceptance checks (prove each with a test or a recorded command)
1. Advance for WO-A cannot be recovered on WO-B; allocated old advance can; per-WO outstanding shown.
2. Final RA bill recovers all outstanding advance and open recoveries; excess deductions carry forward without a negative net; cancel restores both.
3. WO close refused with outstanding advance / open recoveries / unbilled verified MB.
4. Retention release refused while the DLP gate is shut (reasons shown), allowed after; posting Dr 2150 / Cr 2110 balanced; print renders.
5. Failed QA on a milestone blocks RA bill submit/approval and milestone achieve; passes after re-inspection.
6. Labour-only RA bill from reviewed DPR manpower; rows cannot be billed twice.
7. MB filled from DPR; difference above tolerance flagged at verification.
8. DPR equipment rows from site assets; old text DPRs still display.
9. Progress vs plan computed from tasks; S-curve renders; BOQ import all-or-nothing with row errors.
10. Imprest advance → spends → statement → posting → return; register balances to zero; supervisor sees no amounts except per the decided rule.
11. Supervisor gets money-free `/api/site/today`, `/api/dpr/summary` rules unchanged for office roles.
12. Hindi DPR and attendance screens at 390 px; offline DPR replays exactly once.
13. `pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` green; screenshots in /tmp/shots/pass02-a/.
