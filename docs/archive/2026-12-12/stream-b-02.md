# Stream B, pass 2 — vendors, purchasing, GRN, site stock, wastage, site assets, quality, snags, handover, DLP (M5, M6, M7, M11)
Worktree /home/user/wt2-b · branch pass2-b · API 3112 · web 5212 · DBs dev2_b / test2_b · shots /tmp/shots/pass02-b/

Read `common-02.md` first (same folder: /home/user/aghora-erp/.superpowers/passes/), then `gaps-02.md` sections M5, M6, M7, M11 and X1–X14. Your code: `apps/api/src/{procurement,inventory,quality}`, `apps/web/src/routes/{purchase,site (stock control, assets, wastage, audits, transfers, recoveries, reconciliation),quality}`, schema `procurement.ts`, `inventory.ts`, `quality.ts`; plus the duplicate-GSTIN/PAN check in `masters/parties.ts` (one function, nothing else in masters). Purchase **bills** and the 3-way match accounting stay with stream D (`bills/`). Account range 1350–1399, 2350–2399, 5600–5699. You may **read** (never write) stream A's release-1 tables `material_norms`, `work_orders`, `work_order_items`, `measurement_books`, `dpr_work`, `daily_reports`. Keep the signatures of `qualityGate` (`quality/gate.ts`) and `retentionGate` (`quality/handovers.ts`) unchanged — stream A calls them this pass; deepen their internals only.

## 1. Vendors and buying (M5, M6)
- **Duplicate GSTIN/PAN** across parties refused on create/update (same GSTIN = same party; same PAN allowed only for a different GSTIN of the same legal entity, with a warning); GSTIN state code must match the address state; backfill report of existing duplicates (no data change).
- **Vendor re-verification**: verification valid for a setting (default 12 months); expired vendors flagged in lists and blocked from new PO approval like unverified ones; escalation source `vendor_verification_expired`.
- **Request for quotation and comparative statement**: from an approved indent, request rates from 2–5 mapped vendors (record each quote: rate, GST, delivery days, terms, attachment), comparative statement (L1/L2/L3 per item, last purchase rate, agreed rate), select vendor with reason when not L1, create PO from the selection. Print the comparative statement.
- **Rate history** per item–vendor (agreed, quoted, PO, billed) with drift alert when a PO rate exceeds the agreed/last rate by a setting %.
- **Vendor scorecard** page and report: on-time %, in-full %, rejection %, average delay days, price variance, spend by project.
- **PO amendment**: revise qty/rate/date of an approved PO as v2, v3 … with re-approval (owner above threshold), number kept, history shown, print says "Amendment n"; GRNs and bills follow the amended lines.
- **PO dispatch**: share text for WhatsApp/email (PO number, items, delivery address, link to the A4 PO) and "sent" timestamp.
- **Indent form** shows site stock and open PO qty per item; reorder levels **per project–item** (setting per item as default); "suggest indent" from items below reorder level.
- **GRN depth**: weighment fields (slip no, gross, tare, net; net drives received qty for weighed items), rejection reasons per line, **GRN print** (goods receipt note A4 with photos thumbnails, signatures), **rejection / return-to-vendor note** print for rejected qty (D's debit notes will reference the GRN; expose `GET /api/grns/:id/rejections` read-only for that).
- Offline GRN on phone and Hindi (section 6).
- Imports: **item master** and **vendor item rate list** (Excel/CSV, import convention). Exports: vendor register, PO register, GRN register, open-GRN-not-billed by vendor (2170 by vendor, for the accountant).

## 2. Site stock control (M7)
- **Stock-period lock after a posted audit**: approving a stock audit locks the audited project–items through the count date (`stock_locks`); a DB trigger on `stock_movements` refuses any movement dated on or before the lock for that project–item (clear 422 from the API before the trigger fires: `STOCK_PERIOD_LOCKED`, naming the audit); owner can unlock with a reason (audited, notification to the accountant). Applies to GRN, GRN cancel, issues, returns, wastage, transfers, adjustments. Tests for each movement type.
- **Issue slips with tagging**: issues become a document (ISS/FY/00001) with lines, tagged to **contractor, work order, task** (each optional, validated against A's release-1 tables), receiver name + photo/signature; **return to stock** from a contractor; new nullable columns on `stock_movements` for contractor/WO/task. Contract endpoint for stream A: `GET /api/stock/issues?projectId&date[&contractorId]` → `{ items: [{ itemId, itemName, uom, qty, contractorId, workOrderId, taskId }] }`, money-free, supervisors allowed on their projects. Issue slip print.
- **Excess material vs norms**: per contractor/WO and period, issued qty (tagged issues) vs theoretical qty (A's `material_norms` × measured qty from verified MBs, or reviewed DPR qty when not yet measured) → excess over tolerance → proposed **recovery** (existing `contractor_recoveries`, valued at WAC) for manager approval; report page.
- **Negative-stock override** (master prompt §6): an issue beyond book qty is saved as pending; a manager approves it with a reason (allowed only when a GRN for that item is expected — open PO), posting with an override flag; overrides report; escalation if the shortfall is not covered by a GRN within N days (setting).
- **Wastage threshold**: wastage % of receipts per project–item above a setting raises escalation `wastage_above_threshold` and a manager alert.
- Registers and prints: **item stock card** (movements with running qty/value), **stock summary by project** (opening, receipts, issues, wastage, transfers, adjustments, closing — qty for all, value for office roles only), wastage register, transfer challan print (delivery challan for inter-site transfers), **blank count sheet** print for audits and the **variance report** print, issue slip print.
- **Opening stock import** per project (for sites running before go-live, e.g. Ruchika): Excel/CSV of item, qty, rate; maker-checker; posting decision for the CA (proposal: Dr 1195 Site Stock / Cr 5100 Materials of the project if the purchase was already booked as expense, else against the opening-balance account D defines — write the decision; do not post until the decision is stated in your report).

## 3. Site assets and machinery (M7)
- **Asset tags**: A4 label sheet with QR codes (asset tag + link to the asset page); scan to open via the camera (BarcodeDetector where available, manual code entry otherwise).
- **Maintenance and repair log**: event with vendor, cost (from a purchase bill link or noted), downtime days, condition change; under-repair assets listed with days down.
- **Hire-in register**: machinery hired from vendors (JCB, mixer, crane, scaffolding): vendor, rate per hour/day/month, start/end, daily hours log (supervisor, offline), expected bill = hours × rate; check against the vendor's bill (show variance on the hire record; D's bill screen may link later). DPR equipment rows (stream A) will reference hired machinery at merge — keep `id`, project and description on the hire record stable.
- **Utilisation report**: days on site per asset per project, idle days (no DPR usage — read A's release-1 data only where available), custody by custodian, verification due/overdue (escalation `asset_verification_overdue`).
- Imports: asset register import (tag, item, category, cost, project, custodian). Exports: asset register, custody list, write-offs.

## 4. Quality, snags, handover, DLP, warranty (M11)
- **Failed QA escalation** (master prompt §4): source `qa_failed_open` (signed-off fail without a passing re-inspection beyond SLA) + immediate manager alert on a failed sign-off.
- **Rework assignment** between fail and re-inspection: contractor/user, due date, photos of rework; re-inspection links (exists: `reinspection_of`).
- **DLP per sub-contractor**: DLP scopes per project and contractor (optionally WO), start at handover (or a set date), months per scope (default from setting), so retention of each contractor is gated by **its own** DLP end and its own open tickets. Keep `retentionGate(db, projectId, contractorId?)` signature; return per-contractor due date in its result (add fields, do not remove any).
- **Warranties**: expiry notifications at 60/30/7 days (evaluator step via `registerEvaluatorStep`), warranty claims log (date, issue, vendor response, closed), AMC flag.
- **DLP tickets**: overdue escalation `dlp_ticket_overdue`; ticket print for the contractor.
- Reports and prints: **inspection report** print (checks, photos, signatures), **snag list per unit** print, QA register export, pass rate by stage and by contractor, snag ageing, warranty register export, DLP status per project/contractor.
- Templates: template versioning (editing a template does not change past inspections) and template import (Excel: stage, check, acceptance criteria).

## 5. Supervisor tiles and summary contract
- `GET /api/stores/today` (common-02 contract), money-free, project-scoped, tested per role.
- `GET /api/inventory/summary` additions: `wastageByProject`, `assetsOnSite`, `stockLockedThrough`.
- `GET /api/quality/summary` keep fields; add `failedOpenByProject: Array<{ projectId, projectCode, count }>` and `dlpEndingSoon: number` (60 days).

## 6. Hindi, phone and offline (site screens you own)
After cherry-picking D's contracts: i18n namespaces `stores`, `grn`, `assets`, `quality` with full Hindi for every supervisor label (GRN, issue slip, return, wastage, transfer receive, asset custody/verification/hire hours, inspection, snag fix, DLP ticket rectification); offline submit through the outbox for GRN (photos), issue slips, wastage (photo mandatory), asset verification, hire hours, inspections (photos), snag fixes; cacheable GETs in `offline/cacheable.ts` (open POs for my sites with lines — no rates for supervisors, items, stock balances qty-only, assets at project, QA templates). Test: an offline GRN replays exactly once and keeps device time/GPS in its audit row. Hindi screenshots at 390 px.

## 7. Search, escalations, entity links
- Search providers: vendors (name, GSTIN, phone), items, indents, POs, GRNs, issue slips, assets (tag), wastage logs, inspections, snags, handovers, warranties, DLP tickets.
- Escalation sources (with default rules in a hand-written migration): `vendor_verification_expired`, `wastage_above_threshold`, `negative_stock_uncovered`, `asset_verification_overdue`, `qa_failed_open`, `dlp_ticket_overdue`, `warranty_expiring`.
- Entity links for every new doc type; reports catalog entries for every report.

## Acceptance checks (prove each with a test or a recorded command)
1. Duplicate GSTIN refused; GSTIN/state mismatch refused; duplicates report lists existing ones.
2. Expired vendor verification blocks PO approval.
3. RFQ → comparative statement → PO; non-L1 selection needs a reason; print renders.
4. PO amendment v2 re-approved; GRN against amended qty; history visible.
5. Movement dated on/before a posted audit's count date refused for every movement type; owner unlock works and is audited.
6. Issue slip tagged to contractor/WO/task; `/api/stock/issues` returns it money-free to a supervisor of that project and 403/empty for others.
7. Excess-vs-norm proposes a recovery valued at WAC; approval creates it; A's RA bill path still deducts it (existing tests stay green).
8. Negative-stock override needs a manager and an open PO; report lists it.
9. Asset QR labels print; hire-in hours × rate shown; utilisation report correct on seeded data.
10. Failed QA raises escalation and alert; per-contractor DLP gates retention per contractor (`retentionGate` result tested).
11. `/api/stores/today` money-free; summaries carry the new fields.
12. Hindi GRN and inspection at 390 px; offline GRN replays exactly once.
13. `pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` green; screenshots and print PDFs in /tmp/shots/pass02-b/.
