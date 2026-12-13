# Pass 2 gap analysis (release-1 @ ab953e6, 12 Dec 2026)

Method: read the master prompt (`/mnt/user-data/uploads/c98c5e70-Agora_Buildcon_Crm_Erp_Project_Prompt.md`), the spec (`docs/superpowers/specs/2026-12-11-aghora-erp-design.md`), the pass-1 briefs and `review-01.md`, then checked the code with grep/sed. Every gap below names the file(s) that show it. Status words: **missing** (no code), **shallow** (exists, but a required part is absent), **partial** (works but a rule or link is not enforced).

Baseline verified on a fresh worktree of ab953e6 (`/home/user/wt2-a`): `pnpm typecheck` exit 0; `pnpm -r test` with TEST_DATABASE_URL=…/test2_a: shared 176, web 179, api 495 tests, all passing (850 in total).

Review-01 findings: all 19 (C1, I1–I8, M1–M10) have fix commits on release-1 (c6079d2 … 9ec3ff0). Decision 11 in review-01 (advances not tagged per work order) is still open by design; it is listed under M8.

---

## Cross-cutting gaps (all modules)

| # | Gap | Evidence | Status |
|---|---|---|---|
| X1 | **Lint not configured.** Both apps have `"lint": "echo 'no lint configured'"`; no ESLint config anywhere. | `apps/web/package.json`, `apps/api/package.json` | missing |
| X2 | **One 1.7 MB JS chunk.** `router.tsx` statically imports 104 modules and has 0 `lazy(` calls; `apps/web/dist/assets/index-DGCONRgr.js` is 1.7 MB (Vite warns >500 kB). | `apps/web/src/router.tsx`, `apps/web/vite.config.ts` (no `manualChunks`) | missing |
| X3 | **No Hindi.** No i18n library, no dictionaries, no language switch; grep for `i18n`/Hindi in `apps/web/src` finds nothing. Spec §4: Hindi + English for site staff. | `apps/web/src` | missing |
| X4 | **PWA is install-only, not offline.** Manifest + app-shell precache exist; `runtimeCaching: []`, no outbox, no IndexedDB, no idempotent replay, no install prompt, no offline banner. Master prompt §6: GRN, attendance, DPR, QA photos must queue offline and sync with device time + GPS. | `apps/web/vite.config.ts:28-33`; grep `offline|indexeddb|outbox|beforeinstallprompt` → only two error-message comments | missing |
| X5 | **Device time / GPS not in the audit trail.** `audit_log` has ip + user-agent only; master prompt §6 asks for IP/device metadata (and the spec: device time + GPS on site records). | `apps/api/src/db/schema/documents.ts` (audit_log), `apps/api/src/audit/audit.ts:33` | shallow |
| X6 | **No audit view.** `audit_log` is written everywhere but no route reads it (`grep "'/api/audit"` → none) and no screen lists it. Per-document `DocHistory` shows approval actions only. | `apps/api/src/audit/audit.ts`, `apps/web/src/components/DocHistory.tsx` | missing |
| X7 | **No global search.** No `/api/search`, no command palette; Layout has only the quick-create menu. List endpoints search their own table at most. | `apps/web/src/components/Layout.tsx:61` | missing |
| X8 | **Exports are CSV for 5 accounting reports only**, no Excel anywhere. Registers (POs, GRNs, MBs, RA bills, stock, leads, bookings…) cannot be exported. | `apps/api/src/reports/routes.ts:15,59,124`, `apps/web/src/routes/reports/controls.tsx:102` | shallow |
| X9 | **No imports** except bank CSV and GSTR-2B JSON. Items, parties/vendors, rate cards, BOQ/tasks, labour roster, units, leads, opening stock, opening balances must be typed one by one. Master prompt §5 asks Excel/JSON import-export. | `apps/api/src/bank/routes.ts`, `apps/api/src/gst/routes.ts` only | missing |
| X10 | **Print documents missing for many papers.** Print pages exist for invoice, PO, WO, RA bill, quotation, booking, handover certificate. None for payment/receipt voucher, GRN, MB abstract, DPR, wage sheet / muster roll, stock audit count sheet, transfer challan, wastage note, asset tag, QA inspection report, snag list, demand letter, client receipt, commission statement, JV tranche advice, P&L / balance sheet. Spec §6 says server-side PDFs; nothing renders PDF server-side (browser print only). | `apps/web/src/router.tsx:263,320,427,479,691,693`; `apps/web/src/routes/quality/HandoverPages.tsx:460`; grep `chromium|puppeteer|application/pdf` in `apps/api/src` → only file MIME checks | shallow |
| X11 | **Reports per module.** Accounting has day book, ledger, cash/bank book, trial balance, project cost, GST summary (`REPORT_TABS`). Missing: **P&L, balance sheet, project P&L, payables ageing, TDS register, purchase/sales registers, voucher register**, and every operational register/MIS per module (see each module). Spec §3 goal: TB, P&L, BS, project-wise P&L. | `apps/web/src/routes/reports/types.ts:91-98`, `apps/api/src/reports/` (5 files) | shallow |
| X12 | **Supervisor dashboard has no module tiles.** `/api/dashboard/summary` returns 403 for supervisors (`dashboard.test.ts:99`); Pass01Dashboard shows a supervisor block of deliveries/low stock/indents only (`Pass01Dashboard.tsx:769`); no attendance-today, DPR-due, MB-to-record, QA-due, snags-assigned tiles. | `apps/api/src/dashboard/dashboard.test.ts:99`, `apps/web/src/dashboards/Pass01Dashboard.tsx:769` | shallow |
| X13 | **Escalation sources** registered: approval_pending, bank_unreconciled, document_expiry, gst_mismatch only. Master prompt M12 triggers missing: material variance/wastage above threshold, failed QA unresolved, overdue JV tranches, overdue DLP tickets (and useful: MB awaiting verification, DPR not submitted, overdue follow-ups, unit hold expiring, overdue demands). | grep `registerEscalationSource(` → `bank/reco.ts:408`, `dms/routes.ts:384`, `gst/reconcile.ts:452`, `alerts/escalations.ts:218` | partial |
| X14 | **e2e** covers a smoke only. | `e2e/smoke.spec.ts` | shallow |

---

## M1 Three-tier quotation engine (stream C)
Exists: tiers Essential/Smart/Premium with spec matrix and rate card (`sales/tiers.ts`, `quote_tiers`), quotations with floors, three tiers, extras, stages, versions (revise), discount approval, send/accept/decline, A4 print (`QuotationPrintPage.tsx`).
Gaps:
1. **Itemised BOQ/add-on overrides per tier** are only free "extras" lines; no BOQ item library (e.g. lift, solar, boundary wall, extra floor height, premium tiles upgrade per sq ft) with default rates per tier. `quotation_extras` in `db/schema/sales.ts`. — shallow
2. **Spec-matrix override per quotation** (client chooses Smart but upgrades tiles) is not modelled; spec comes from the tier master only. — missing
3. **Cost/margin view** for the office: quotation vs estimated cost (costing model v4/v7 per tier) to show margin before approval. No estimate on quotation. — missing
4. Accepted quote → pre-booking: present (ConvertDrawer on `QuotationDetailPage.tsx:30,163`). Gap is only that the client's chosen add-ons/spec overrides (1, 2) do not carry into the booking value. — partial
5. **Share/send** is a status change; no WhatsApp/email share link or PDF download. Quotation register/export (X8) and win/loss by tier report missing. — missing
6. **Validity expiry**: no auto-expiry of sent quotations past `validUntil`, no reminder. — missing

## M2 Sales, CRM, dual-path booking, channel partners (stream C)
Exists: leads, activities, follow-ups + overdue view, stages with lost reason, convert, units (bulk), unit hold (`holdUntil`), bookings with stages, demand → sales invoice, booking receipts, receivables ageing, partners with KYC, commissions accrue/approve/pay (`apps/api/src/sales/*`).
Gaps:
1. **Unit reservation expiry is not enforced**: `holdUntil` is stored (`sales/bookings.ts:123,348`) but no job releases expired holds or warns before expiry. — partial
2. **Automated demand letters**: demands are raised one by one (`POST /api/bookings/:id/stages/:stageId/demand`); no "stage reached" trigger from project progress, no batch demand run, **no demand letter print**, no reminder/overdue interest. — shallow
3. **Client receipt print / statement of account** per booking: missing (X10).
4. **Final settlement & handover trigger** (Path B last step): no settlement statement (total due vs received, refunds, adjustments) and no link from fully-settled booking to stream B's handover. — missing
5. **Cancellation/refund**: `POST /api/bookings/:id/cancel` exists; no cancellation charges/refund voucher, no commission claw-back. — shallow
6. **Channel partner portal**: no partner login (ROLES = owner, manager, accountant, supervisor in `packages/shared/src/permissions.ts:1`). Master prompt role table + spec phase 6: partner submits leads, sees conversion and commission status. — missing
7. **Commission ledger stages**: Accrued → Eligible → Approved → Paid exist; **partner statement** (print/export) and commission register missing.
8. **Reports**: lead source/funnel conversion, follow-up productivity per salesperson, booking register, collection register (demanded vs collected by month), unit availability chart. Only receivables ageing exists (`sales/receivables.ts`). — shallow
9. **Lead import** from Excel/CSV (portal/agency leads), duplicate-phone detection. — missing

## M3 JV land acquisition (stream C)
Exists: agreements, landowners with share, tranches with due dates and gate, payments via draft vouchers, approvals checklist with dual sign-off (two people, `jv/routes.ts:265-274`), revoked numbers kept, summary.
Gaps:
1. **Checklist ↔ tranche link** is a gate on the whole checklist or per tranche? Master prompt: "tranche cannot move to voucher payout until its prerequisite checklist items are Verified" and "JV checklist stage verified → generates Draft Payment Voucher automatically → routes to User". Today payout is a manual `POST /api/jv/tranches/:id/pay` (`jv/routes.ts:431`). Auto-draft on unlock is missing. — partial
2. **Document-gated items**: approvals carry attachments (`jv/routes.ts:31-34,126`), but approval expiry dates (diversion, RERA, building permission) do not feed the DMS expiry alerts or an escalation source. — partial
3. **JV land P&L / landowner statement**: share of revenue/area owed to landowners from unit sales on the JV project (area-share units allotted to owner, revenue-share computed from bookings). No link from units/bookings to JV share. — missing
4. **JV partner infusions** (inflow category in M4) not modelled. — missing
5. **Print**: tranche payment advice, landowner statement; register export. — missing

## M4 Financial flows, GST on account, GSTR-2B (stream D)
Exists: vouchers (payment/receipt/contra/journal) with 3-step maker-checker and mandatory attachment (`vouchers/service.ts:295`), purchase bills / sales invoices with GST and TDS, GSTR-2B import + reconcile + holds (`gst/reconcile.ts`, `/api/gst/holds`), GST on advances with caps, GSTR-1-style outward summary (`gst/outward.ts`), bank reco, period lock (`accounting/periods.ts`).
Gaps:
1. **P&L, balance sheet, project P&L, cash-flow statement**: missing (X11). Partnership year-end: interest on capital and remuneration (accounts 5950/5960 exist) with sec 40(b) limit working and appropriation to partners' current accounts: missing.
2. **Credit/debit notes** (sales return, rate difference, retention adjustments): grep `credit_note|debit_note` → nothing. Master prompt M4 + spec phase 1. — missing
3. **GSTR-1 JSON export** (portal-uploadable) and **GSTR-3B working** (3.1, 4A/4B ITC, 4D ineligible, 6.1 payment): outward summary is on screen only; no JSON file, no 3B. Spec non-goal says the system produces GSTR-1 JSON and 3B figures. — missing
4. **Rule 42/43 common-ITC reversal** for development (unit-sale) projects: spec §10 says "before the first development project"; JV/units exist now. — missing
5. **ITC protection rule — payout hold not enforced**: `/api/gst/holds` lists holds, but `apps/api/src/vouchers/` never reads them (grep `gstHold|holds` → nothing), so a payment voucher can pay a held vendor in full. Master prompt: hold the GST portion of vendor payouts for mismatch/missing-in-2B invoices. — partial
6. **TDS**: sections only 194C-IND/OTH in bill/WO checks (`db/schema/bills.ts:85`, `db/schema/contracts.ts:35`) plus 194H commission; no 194I (rent: machinery hire, site office), 194J (professional: architect, CA), 194Q; no **TDS register / challan (281) tracking / 26Q working / Form 16A data**. — shallow
7. **Payables ageing** and vendor statement of account: not in reports. — missing
8. **Inflow/outflow categorisation** (token, milestone receipt, variation, JV infusion / JV tranche, vendor bill, machinery purchase, RA bill, labour cash, commission, site overhead): analytics shows money in/out by month (`analytics/analytics.ts`) but not by these master-prompt categories. — shallow
9. **Voucher print** with signatures; voucher register; cheque/UTR fields; **TDS on voucher lines**. — missing
10. **Bank reco**: presets HDFC/SBI/ICICI exist; reconciliation statement print/export and multi-month view. — shallow

## M5 Vendor registration & product mapping (stream B)
Exists: vendors with physical verification (geo photo, `vendor_verifications`), vendor_items with rate, GST, preferred_rank (`db/schema/procurement.ts:54-76`), unverified vendors cannot get approved POs.
Gaps:
1. **Duplicate GSTIN/PAN not detected**: `parties` has a unique `code` only (`db/schema/masters.ts:79`); `masters/parties.ts` has no duplicate GSTIN/PAN check, so the same supplier can be opened twice and the per-vendor duplicate-invoice rule is bypassed. Also no GSTIN-state vs address-state check. — missing
2. **Rate history and comparison** (quotes from 3 vendors per item, last purchase rate, rate drift alert vs agreed rate on PO). — missing
3. **Vendor performance** (on-time, in-full, rejection %, price variance) is on the pass-1 dashboard only; no vendor scorecard page/report. — shallow
4. **Vendor and item import** (Excel) and vendor register export. — missing (X8/X9)
5. **Re-verification expiry** (verification older than N months flagged). — missing

## M6 PO & direct site dispatch (stream B for PO/GRN; D for bills/3-way match accounting)
Exists: indents → PO with approval and owner threshold, PO print, GRN with challan/vehicle/photo, partial delivery, short-close, GRN cancel (owner), 3-way match on bills with tolerance (`procurement/*`, `bills/purchase.ts`).
Gaps:
1. **GRN print / goods receipt note** and **GRN register** export: missing (X10).
2. **Offline GRN on phone** (X4) and Hindi labels (X3): missing.
3. **Weighment slip** as a typed field (gross/tare/net for sand, aggregate, steel) — only photo. — shallow
4. **PO amendment** (revise qty/rate after approval with re-approval, keeping v1) — missing; **PO dispatch to vendor** (share link / WhatsApp text / email) — missing.
5. **Rejected qty → debit note / return to vendor** flow: rejected qty is recorded on GRN but no return challan or debit note (ties to M4.2). — missing
6. **Open GRN-not-billed report** per vendor (2170 by vendor) for the accountant. — missing
7. **Indent → stock check**: `IndentForm.tsx` shows no site stock or open-PO quantity (grep `stock|balance` → nothing). — missing

## M7 Inventory, wastage, site assets (stream B)
Exists: stock ledger (append-only), issues, audits with tolerance and as-of valuation, transfers at WAC, wastage with photo + contractor recovery, reconciliation report, asset register with custody/transfer/verification/write-off (`inventory/*`, `procurement/stock.ts`).
Gaps:
1. **No stock-period lock after a posted audit**: nothing stops a backdated GRN/issue/wastage dated on or before a posted audit's count date for that project-item (grep `locked_through|stock.*lock` in schema → none). — missing
2. **Issues are not tagged to contractor / work order / task**: `stock_movements` has no contractor, WO or task column (`db/schema/procurement.ts` stockMovements). DPR alignment therefore relies on hand-typed DPR materials (`site/dpr.ts:121,165`), and excess-material recovery against a contractor cannot be computed from the ledger. — missing
3. **Negative stock manager override** (master prompt §6) is not offered; stock outflows simply refuse. — missing
4. **Reorder levels** exist per item (`dashboard/summary.ts:97-98`, item `reorderLevel`) but are company-wide, not per project, and nothing suggests an indent from them. — shallow
5. **Asset tag labels (QR) print**, **asset utilisation** (days on site, idle), **hire-in register** (machinery hired from vendors, 5400) and **maintenance/repair log with cost**. — missing
6. **Wastage threshold escalation** (wastage % of receipts above a setting → escalation, X13). — missing
7. **Registers/exports**: item stock card, stock summary by project, wastage register, asset register export, transfer challan print, audit count sheet print. — missing

## M8 Contractors & sub-contractors (stream A)
Exists: contractor profiles (sqft_rate / labour_only / both), rate cards, WOs with milestones, retention, advance and recovery %, TDS; MBs with L×B×H and deductions and verification; RA bills with retention, advance, TDS, GST, wastage deductions, print (`contracts/*`).
Gaps:
1. **Retention release screen**: none. Release is only possible by hand-writing a voucher that debits 2150; the DLP gate blocks bad ones (`quality/handovers.ts:266-284`) but there is no "retention due for release" list per contractor/WO, no release document, no print. Web has only "Retention held" stat (`ContractorDetailPage.tsx:154`). — missing
2. **Advances not tagged per work order**: WO stores `advancePaise`; the paid advance sits on the contractor's 1140 balance (`contracts/ra-bills.ts:161-163`); payments carry no WO, so an advance for WO-A can be recovered on WO-B (review-01 decision 11). — partial
3. **Recoveries/advances edge cases**: WO close refuses only a waiting MB or open RA bill (`contracts/work-orders.ts:423-424`); it does not check an unrecovered advance, open wastage recoveries or retention still held. Also to cover with tests and rules: final RA bill must recover the whole remaining advance; RA bill cancel must reopen wastage recoveries and give back the advance recovered; excess deductions are refused (`DEDUCTIONS_EXCEED_BILL`, `contracts/ra-bills.ts:181`), so a recovery larger than one bill can never be carried forward to the next bill — it should be capped and the balance kept open. — partial
4. **QA gate not enforced on contractor billing**: the gate is called only in the sales-invoice path (`bills/sales.ts:26`); `contracts/ra-bills.ts` and `contracts/work-orders.ts` (milestone achieve) never call `qualityGate`. Master prompt §4: "QA fails → blocks linked contractor milestone & RA bill". — missing
5. **Labour-only billing on headcount/output**: labour-only WOs bill through MB quantities like sq-ft WOs; no RA bill from verified contractor manpower days (DPR manpower × day rate) (grep `labour_only` in `contracts/ra-bills.ts` → none). — missing
6. **DPR → MB feed**: master prompt §4 "daily progress → feeds verified quantities into MB"; MB has no link to DPR work rows (grep `dpr|daily` in `contracts/measurements.ts` → none). — missing
7. **Rate card revisions / escalation clause**, WO amendment (variation orders: extra items, qty change with re-approval) — missing.
8. **Contractor statement of account, WO register, MB register, RA bill register, retention register, measurement abstract print** — missing (X8/X10/X11).

## M9 Labour, geo-attendance, cash (stream A)
Exists: attendance per labourer with lat/lng and outside-geofence flag, attendance day with group photo, task link, wage sheets, kharchi as payments on 2120, labour balances (`labour/*`, `site/tasks.ts`).
Gaps:
1. **Check-in / check-out times and hours** are not captured (attendance has status + OT hours only; `db/schema/labour.ts` attendance). — missing
2. **Selfie / individual photo** option and face of the marker — only a group photo per day. — shallow
3. **Site imprest (petty cash) ledger**: account 1160 exists (`db/seed.ts:36`) but there is no imprest issue → itemised spend → unspent return → accountant reconciliation workflow or screen. Master prompt M9 "cash advances to site supervisors, itemised payouts, unspent returns, voucher reconciliation". — missing
4. **Task cost roll-up** exists (`GET /api/projects/:id/task-costs`); no BOQ quantities/planned dates on tasks (`project_tasks` has code/name only, `db/schema/site.ts`). — shallow
5. **Muster roll / wage register print & export**, labour register (Form XIII-style), contractor labour count from DPR vs attendance — missing.
6. **Offline attendance + Hindi** (X3, X4). — missing

## M10 DPR & sub-contractor alignment (stream A)
Exists: DPR with weather, manpower, work rows (WO item link), materials, hindrances, photos, review, alignment with norms and variance (`site/dpr.ts`, `dpr_alignments`).
Gaps:
1. **Machinery on DPR is free text**: `daily_reports.machinery text` (`db/schema/site.ts:94`). Should list site assets (stream B register) and hired machinery with hours, per contractor. — shallow
2. **Tools used per contractor** in alignment (master prompt: progress vs materials vs tools) — missing (follows from 1 and B's custody).
3. **Materials consumed** typed by hand instead of from tagged issues (see M7.2). — partial
4. **Progress vs plan**: no planned quantities/dates, so no "% complete vs planned", no look-ahead. — missing
5. **DPR print / weekly progress report / photo report** for owner and client — missing.
6. **DPR not submitted by cut-off** escalation (X13). — missing
7. **Offline DPR + Hindi** (X3, X4). — missing

## M11 Quality, handover, warranty, DLP (stream B)
Exists: QA templates (seeded starter set), inspections with pass/fail, photos, sign-off; gate API; snags with photos and fixes; handover + certificate print; warranties; DLP tickets with rectifications; retention gate in vouchers (`quality/*`).
Gaps:
1. **Gate enforcement on contractor side** — see M8.4 (A calls B's existing `qualityGate`).
2. **Failed QA → escalation SLA + manager alert** (master prompt §4) — no escalation source for failed inspections (X13). — missing
3. Re-inspection exists (`qa_inspections.reinspection_of`, `db/schema/quality.ts:84-105`). Gap: no rework assignment to a contractor with due date between fail and re-inspection. — shallow
4. **DLP per sub-contractor** (master prompt: per unit/project and per sub-contractor): DLP is per project/handover; tickets route to a contractor but DLP start/end is not per contractor/WO. — shallow
5. **Warranty expiry alerts** exist in summary; no notification/escalation; no warranty claim log. — shallow
6. **Inspection report print, snag list print per unit, QA register export**, pass-rate by contractor/stage report — missing.
7. **Offline QA + Hindi** (X3, X4). — missing

## M12 DMS, escalations, alerts (stream D)
Exists: DMS folders/versions/expiry/allowed roles, escalation rules + tickets + timer (`server.ts:36`), notifications with bell and page.
Gaps:
1. **Escalation sources** from other modules (X13) — each stream registers its own; D provides the cookbook and the evaluator UI.
2. **DMS ↔ module documents**: module attachments (`attachments` table) and DMS documents are separate; no "all documents of project X" view combining both; no bulk upload. — shallow
3. **Notification preferences** (per user: which events, digest), **WhatsApp/SMS/email** channels — none (in-app only). Web push for the PWA is missing. — missing
4. **Escalation ticket detail page** with history and override (owner "escalation overrides" in role table). — shallow

## M13 Executive dashboard & analytics (stream D, fed by all)
Exists: Analytics page with in/out flows, forecast, GST, ITC at risk, budget vs actual, module tiles (`analytics/*`, `dashboards/modules.tsx`); two selectable designs (Classic, Procurement control).
Gaps:
1. **Design #2** (project control: budget vs actual, progress vs plan, cash flow, site status) — this pass.
2. **Role-tailored dashboards**: supervisor (X12) and accountant views are thin.
3. **Daily progress vs planned schedule**, **labour attendance trends**, **active asset custody**, **wastage % per project**, **pre- vs post-booking conversion funnel** — data partly missing (M9.4, M10.4) and not charted.
4. **Project P&L / margin per project** on the dashboard (revenue billed vs cost) — needs X11 project P&L.

---

## Pass-2 ownership (same as pass 1)
- **A**: M8, M9, M10 (+ site tasks/BOQ, retention release, contractor advances).
- **B**: M5, M6 (vendors, items, indents, POs, GRNs), M7, M11.
- **C**: M1, M2, M3.
- **D**: M4 (+ purchase bills, sales invoices, vouchers, TDS, bank), M12, M13, reports hub, and platform: i18n core, PWA offline core, lint, bundle splitting, search, audit view, export/import helpers, supervisor dashboard, dashboard design #2.
